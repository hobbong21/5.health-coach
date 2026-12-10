import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/voice_button.dart';
import '../shell/messenger_controller.dart';
import 'consultant_view.dart';
import '../../main.dart' show showAppToast;
import 'relations_view.dart' show relationLabel;

/// 건강 홈 가운데의 AI 컨설턴트 닥터 대화창(홈의 주인공).
/// - 위: 닥터 · 오늘의 브리핑/새 메시지/할 일/리듬 바로가기
/// - 가운데: 최근 대화(없으면 인사와 예시 질문)
/// - 아래: 크게 강조한 입력창
/// 같은 서버 대화(/api/consultant/chat)를 쓰므로 닥터 › 상담 탭과 내용이 이어진다.
class HomeDoctorChat extends StatefulWidget {
  const HomeDoctorChat({super.key, required this.consultant, this.family = const [], this.shared = const []});
  final Map consultant;
  /// 관계 네트워크의 가족(수락 대기 포함)
  final List<Map> family;
  /// 나에게 건강정보 공유를 켠 가족(/health/family의 members)
  final List<Map> shared;

  @override
  State<HomeDoctorChat> createState() => _HomeDoctorChatState();
}

class _HomeDoctorChatState extends State<HomeDoctorChat> {
  // 홈이 새 닥터 메시지로 다시 그려져도 대화가 깜빡이지 않게 마지막 상태를 기억한다.
  static final List<Map> _messages = [];
  static bool? _configured;
  static bool? _consent;
  static Map? _briefing; // 오늘의 브리핑(첫 말풍선)
  static String? _briefingDate;
  (String, String)? about; // 지금 묻는 가족 (userId, 호칭)
  final input = TextEditingController();
  final scroll = ScrollController();
  bool busy = false;

  @override
  void initState() {
    super.initState();
    load();
  }

  @override
  void dispose() {
    input.dispose();
    scroll.dispose();
    super.dispose();
  }

  Future<void> load() async {
    final api = context.read<AppSession>().api;
    // 브리핑은 날씨를 불러오므로 하루 한 번만 다시 받는다(실패해도 대화창은 연다).
    final today = DateTime.now().toIso8601String().substring(0, 10);
    if (_briefingDate != today) {
      api.get('/consultant/briefing').then((value) {
        if (!mounted) return;
        setState(() {
          _briefing = (value as Map)['briefing'] as Map?;
          _briefingDate = today;
        });
      }).catchError((_) {});
    }
    final data = await guard(context, () => api.get('/consultant/chat')) as Map?;
    if (!mounted || data == null) return;
    setState(() {
      _configured = (data['ai'] as Map)['configured'] == true;
      _consent = data['aiConsent'] == true;
      _messages
        ..clear()
        ..addAll((data['messages'] as List).cast<Map>());
    });
    toBottom();
  }

  void toBottom() => WidgetsBinding.instance.addPostFrameCallback((_) {
        if (scroll.hasClients) scroll.animateTo(scroll.position.maxScrollExtent, duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
      });

  Future<void> send([String? preset]) async {
    final text = (preset ?? input.text).trim();
    if (text.isEmpty || busy) return;
    final pending = {'role': 'user', 'content': text, 'source': 'user', 'pending': true};
    setState(() {
      busy = true;
      _messages.add(pending);
      input.clear();
    });
    toBottom();
    final result = await guard(context, () => context.read<AppSession>().api.post('/consultant/chat', {
          'message': text,
          if (about != null) 'aboutUserId': about!.$1,
          if (about != null) 'aboutLabel': about!.$2,
        })) as Map?;
    _messages.remove(pending);
    if (result != null) _messages.addAll((result['messages'] as List).cast<Map>());
    if (!mounted) return;
    setState(() {
      busy = false;
      if (result == null) input.text = text; // 실패하면 다시 보낼 수 있게 되돌린다
    });
    toBottom();
  }

  Future<void> agree() async {
    if (await attempt(context, () => context.read<AppSession>().api.put('/consultant/settings', {'aiConsent': true})) && mounted) setState(() => _consent = true);
  }

  /// 오늘의 브리핑에서 묶음마다 첫 줄만 뽑아 닥터가 먼저 건네는 말로 만든다.
  String? briefingSummary(String name) {
    final sections = ((_briefing?['sections'] as List?) ?? const []).cast<Map>();
    final lines = [
      for (final section in sections)
        if (section['key'] != 'fun' && ((section['lines'] as List?) ?? const []).isNotEmpty) '· ${(section['lines'] as List).first}',
    ].take(4).toList();
    if (lines.isEmpty) return null;
    return '${name.isEmpty ? '' : '$name님, '}좋은 하루예요. 오늘 먼저 챙길 것을 정리했어요.\n${lines.join('\n')}';
  }

  void askAbout(Map relation) {
    final id = '${relation['toUserId']}';
    final label = relationLabel(relation);
    final shares = widget.shared.any((member) => '${(member['user'] as Map)['id']}' == id);
    final name = '${(relation['to'] as Map?)?['name'] ?? '가족'}';
    if (!shares) {
      showAppToast('$name님이 건강정보를 나에게 공유하면 그 정보를 보고 함께 상담할 수 있어요.');
      return;
    }
    setState(() {
      about = (id, label.isEmpty ? '가족' : label);
      if (input.text.trim().isEmpty) input.text = '$name님($label) 건강에서 제가 챙겨 드릴 점이 있을까요?';
    });
  }

  void open(String tab) {
    ConsultantView.tab = tab;
    context.read<MessengerController>().setView('consultant');
  }

  @override
  Widget build(BuildContext context) {
    final narrow = MediaQuery.sizeOf(context).width <= 760;
    final messages = (widget.consultant['messages'] as List).cast<Map>();
    final unread = messages.where((message) => message['readAt'] == null).length;
    final checks = (widget.consultant['checks'] as List).cast<Map>();
    final todo = checks.where((check) => check['level'] == 'action').toList();
    final name = context.read<AppSession>().displayName;
    final accent = Color.lerp(context.cs.primary, const Color(0xFF2BA57A), .55)!;
    const onHero = Colors.white;
    final soft = Colors.white.withValues(alpha: .85);
    final confirmedFamily = widget.family.where((relation) => relation['status'] == 'confirmed').toList();

    Widget chip(IconData icon, String label, VoidCallback onTap, {bool strong = false}) => Material(
          color: Colors.white.withValues(alpha: strong ? .28 : .16),
          borderRadius: BorderRadius.circular(20),
          child: InkWell(
            borderRadius: BorderRadius.circular(20),
            onTap: onTap,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(icon, size: 16, color: onHero),
                const SizedBox(width: 6),
                Text(label, style: const TextStyle(color: onHero, fontSize: 13, fontWeight: FontWeight.w600)),
              ]),
            ),
          ),
        );

    // 대화가 없을 때: 닥터 인사와 오늘 먼저 볼 것(서버 상태 확인에서 온 사실).
    final greeting = <Widget>[
      DoctorBubble(message: {
        'role': 'assistant',
        'source': 'ai',
        'content': '${name.isEmpty ? '' : '$name님, '}안녕하세요. 오늘 컨디션은 어떠세요?\n'
            '내 건강 기록과 가족력, 오늘 날씨를 보고 함께 고민해 드릴게요.'
            '${todo.isEmpty ? '' : '\n\n먼저 확인할 일: ${todo.first['title']}'}',
      }, actions: false),
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
        child: Wrap(spacing: 8, runSpacing: 8, children: [
          for (final example in const ['오늘 운동해도 괜찮을까요?', '가족력 때문에 챙길 검진이 있나요?', '요즘 잠을 설쳐요'])
            ActionChip(
              avatar: Icon(Icons.chat_bubble_outline, size: 16, color: context.cs.primary),
              label: Text(example),
              onPressed: busy ? null : () => send(example),
            ),
        ]),
      ),
    ];

    final (String, VoidCallback?)? notice = _configured == false
        ? ('AI 상담 연결을 준비하고 있습니다. 지금은 응급 신호 안내만 동작합니다.', null)
        : _configured == true && _consent == false
            ? ('상담하려면 내 건강 기록 요약(나이·질환·복용약·바이탈·가족 병력·움직임·수면)을 AI(Anthropic Claude)에 보내는 데 동의해 주세요. 이름·연락처는 보내지 않습니다.', agree)
            : null;

    return Padding(
      padding: EdgeInsets.fromLTRB(narrow ? 12 : 16, 14, narrow ? 12 : 16, 4),
      child: DecoratedBox(
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(26),
          gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [context.cs.primary, accent]),
          boxShadow: [BoxShadow(color: context.cs.primary.withValues(alpha: .28), blurRadius: 24, offset: const Offset(0, 10))],
        ),
        child: Padding(
          padding: EdgeInsets.all(narrow ? 14 : 18),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              Container(
                padding: const EdgeInsets.all(3),
                decoration: const BoxDecoration(color: Colors.white, shape: BoxShape.circle),
                child: Badge(isLabelVisible: unread > 0, label: Text('$unread'), child: const DoctorAvatar(size: 50)),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  const Text(kDoctorName, style: TextStyle(color: onHero, fontSize: 22, fontWeight: FontWeight.w800)),
                  const SizedBox(height: 2),
                  Text('AI 건강 컨설턴트 · 내 기록을 보고 답해요', style: TextStyle(color: soft, fontSize: 13)),
                ]),
              ),
              IconButton(tooltip: '대화 크게 보기', onPressed: () => open('chat'), icon: const Icon(Icons.open_in_full, color: onHero)),
            ]),
            const SizedBox(height: 12),
            Wrap(spacing: 8, runSpacing: 8, children: [
              chip(Icons.wb_sunny_outlined, '오늘의 브리핑', () => open('briefing'), strong: true),
              if (unread > 0) chip(Icons.mark_chat_unread_outlined, '새 메시지 $unread', () => open('briefing')),
              if (todo.isNotEmpty) chip(Icons.checklist, '할 일 ${todo.length}', () => open('briefing')),
              chip(Icons.bedtime_outlined, '리듬', () => open('rhythm')),
            ]),
            if (confirmedFamily.isNotEmpty) ...[
              const SizedBox(height: 12),
              SizedBox(
                height: 64,
                child: ListView(scrollDirection: Axis.horizontal, children: [
                  Padding(
                    padding: const EdgeInsets.only(right: 10, top: 12),
                    child: Text('가족에 대해\n묻기', style: TextStyle(color: soft, fontSize: 11.5, height: 1.3, fontWeight: FontWeight.w600)),
                  ),
                  for (final relation in confirmedFamily)
                    Builder(builder: (context) {
                      final id = '${relation['toUserId']}';
                      final shares = widget.shared.any((member) => '${(member['user'] as Map)['id']}' == id);
                      final selected = about?.$1 == id;
                      return InkWell(
                        borderRadius: BorderRadius.circular(12),
                        onTap: () => askAbout(relation),
                        child: SizedBox(
                          width: 58,
                          child: Column(children: [
                            Container(
                              padding: const EdgeInsets.all(2),
                              decoration: BoxDecoration(shape: BoxShape.circle, color: selected ? Colors.white : Colors.white.withValues(alpha: shares ? .45 : .15)),
                              child: Opacity(
                                opacity: shares ? 1 : .55,
                                child: Avatar(name: '${(relation['to'] as Map?)?['name'] ?? '?'}', url: (relation['to'] as Map?)?['avatarUrl'] as String?, size: 38),
                              ),
                            ),
                            const SizedBox(height: 3),
                            Row(mainAxisSize: MainAxisSize.min, children: [
                              if (!shares) Icon(Icons.lock_outline, size: 10, color: soft),
                              Flexible(
                                child: Text(relationLabel(relation), maxLines: 1, overflow: TextOverflow.ellipsis,
                                    style: TextStyle(color: onHero, fontSize: 11, fontWeight: selected ? FontWeight.w800 : FontWeight.w500)),
                              ),
                            ]),
                          ]),
                        ),
                      );
                    }),
                ]),
              ),
            ],
            const SizedBox(height: 14),
            Container(
              height: narrow ? 340 : 400,
              decoration: BoxDecoration(color: context.cs.surface, borderRadius: BorderRadius.circular(20)),
              clipBehavior: Clip.antiAlias,
              child: _configured == null
                  ? const Center(child: CircularProgressIndicator())
                  : ListView(controller: scroll, padding: const EdgeInsets.only(bottom: 14), children: [
                      if (notice != null)
                        Padding(
                          padding: const EdgeInsets.fromLTRB(14, 14, 14, 0),
                          child: Container(
                            padding: const EdgeInsets.fromLTRB(12, 10, 8, 10),
                            decoration: BoxDecoration(color: context.cs.primary.withValues(alpha: .07), borderRadius: BorderRadius.circular(12)),
                            child: Row(children: [
                              Icon(notice.$2 == null ? Icons.cloud_off_outlined : Icons.privacy_tip_outlined, size: 20, color: context.cs.primary),
                              const SizedBox(width: 10),
                              Expanded(child: Text(notice.$1, style: const TextStyle(fontSize: 12.5, height: 1.45))),
                              if (notice.$2 != null) TextButton(onPressed: notice.$2, child: const Text('동의')),
                            ]),
                          ),
                        ),
                      if (briefingSummary(name) case final summary?)
                        DoctorBubble(message: {'role': 'assistant', 'source': 'ai', 'content': summary}),
                      if (_messages.isEmpty) ...greeting else for (final message in _messages) DoctorBubble(message: message),
                      if (busy)
                        Padding(
                          padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
                          child: Row(children: [
                            const DoctorAvatar(size: 28),
                            const SizedBox(width: 10),
                            Text('닥터가 기록을 살펴보는 중…', style: TextStyle(color: context.gp.secondaryText)),
                          ]),
                        ),
                    ]),
            ),
            const SizedBox(height: 12),
            if (about != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Row(children: [
                  InputChip(
                    avatar: const Icon(Icons.family_restroom, size: 18),
                    label: Text('${about!.$2}의 공유 건강정보를 보고 답해요'),
                    onDeleted: () => setState(() => about = null),
                  ),
                ]),
              ),
            Container(
              padding: const EdgeInsets.fromLTRB(18, 4, 6, 4),
              decoration: BoxDecoration(
                color: context.cs.surface,
                borderRadius: BorderRadius.circular(30),
                boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: .12), blurRadius: 10, offset: const Offset(0, 3))],
              ),
              child: Row(children: [
                Expanded(
                  child: TextField(
                    controller: input,
                    minLines: 1,
                    maxLines: 4,
                    maxLength: 1000,
                    textInputAction: TextInputAction.send,
                    onSubmitted: (_) => send(),
                    style: const TextStyle(fontSize: 16),
                    decoration: const InputDecoration(
                      hintText: '닥터에게 건강 고민을 물어보세요',
                      counterText: '',
                      border: InputBorder.none,
                      enabledBorder: InputBorder.none,
                      focusedBorder: InputBorder.none,
                      filled: false,
                    ),
                  ),
                ),
                VoiceButton(color: context.cs.primary, onText: (words) => input.text = words),
                const SizedBox(width: 2),
                IconButton.filled(
                  tooltip: '보내기',
                  iconSize: 22,
                  style: IconButton.styleFrom(backgroundColor: context.cs.primary, minimumSize: const Size(48, 48)),
                  onPressed: busy ? null : send,
                  icon: const Icon(Icons.arrow_upward, color: Colors.white),
                ),
              ]),
            ),
            const SizedBox(height: 8),
            Text('진단이 아닙니다 · 응급하면 119, 마음이 힘들면 109', textAlign: TextAlign.center, style: TextStyle(color: soft, fontSize: 11.5)),
          ]),
        ),
      ),
    );
  }
}
