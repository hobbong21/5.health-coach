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

/// 건강 홈 가운데의 AI 컨설턴트 닥터 카드: 최근 한마디 + 입력창. 전체 대화는 닥터 › 상담.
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
  bool busy = false;

  @override
  void initState() {
    super.initState();
    load();
  }

  @override
  void dispose() {
    input.dispose();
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
  }

  Future<void> send([String? preset]) async {
    final text = (preset ?? input.text).trim();
    if (text.isEmpty || busy) return;
    final pending = {'role': 'user', 'content': text, 'source': 'user', 'pending': true};
    setState(() {
      busy = true;
      _messages.add(pending);
      input.clear();
    });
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
    // 홈에는 최근 한마디만 보이므로 답(응급 안내 · 바로 하기 버튼 포함)은 큰 대화 화면에서 전부 보여 준다.
    if (result != null) open('chat');
  }

  Future<void> agree() async {
    if (await attempt(context, () => context.read<AppSession>().api.put('/consultant/settings', {'aiConsent': true})) && mounted) setState(() => _consent = true);
  }

  /// 카드에 보일 최근 한마디: 마지막 대화 → 오늘의 브리핑(묶음마다 첫 줄) → 먼저 확인할 일 → 인사.
  String latest(List<Map> todo) {
    if (_messages.isNotEmpty) return '${_messages.last['content']}';
    final lines = [
      for (final section in ((_briefing?['sections'] as List?) ?? const []).cast<Map>())
        if (section['key'] != 'fun' && ((section['lines'] as List?) ?? const []).isNotEmpty) '· ${(section['lines'] as List).first}',
    ];
    if (lines.isNotEmpty) return lines.take(3).join('\n');
    if (todo.isNotEmpty) return '먼저 확인할 일: ${todo.first['title']}';
    return '오늘 컨디션은 어떠세요? 기록을 보고 함께 살펴봐 드릴게요.';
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
    final onHero = context.cs.onSurface;
    final soft = context.gp.secondaryText;
    final confirmedFamily = widget.family.where((relation) => relation['status'] == 'confirmed').toList();

    Widget chip(IconData icon, String label, VoidCallback onTap, {bool strong = false}) => Material(
          color: strong ? context.cs.primary.withValues(alpha: .1) : context.gp.secondaryBg,
          borderRadius: BorderRadius.circular(16),
          child: InkWell(
            borderRadius: BorderRadius.circular(16),
            onTap: onTap,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(icon, size: 16, color: strong ? context.cs.primary : soft),
                const SizedBox(width: 6),
                Text(label, style: TextStyle(color: strong ? context.cs.primary : onHero, fontSize: 13, fontWeight: FontWeight.w600)),
              ]),
            ),
          ),
        );

    final (String, VoidCallback?)? notice = _configured == false
        ? ('AI 상담 연결을 준비하고 있습니다. 지금은 응급 신호 안내만 동작합니다.', null)
        : _configured == true && _consent == false
            ? ('상담하려면 내 건강 기록 요약(나이·질환·복용약·바이탈·가족 병력·움직임·수면)을 AI(Anthropic Claude)에 보내는 데 동의해 주세요. 이름·연락처는 보내지 않습니다.', agree)
            : null;

    return Padding(
      padding: EdgeInsets.fromLTRB(narrow ? 12 : 16, 14, narrow ? 12 : 16, 4),
      child: DecoratedBox(
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(16),
          color: context.cs.surface,
          border: Border.all(color: context.gp.border),
        ),
        child: Padding(
          padding: EdgeInsets.all(narrow ? 14 : 18),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              Container(
                padding: const EdgeInsets.all(3),
                decoration: const BoxDecoration(color: Colors.white, shape: BoxShape.circle),
                child: Badge(isLabelVisible: unread > 0, label: Text('$unread'), child: const DoctorAvatar(size: 40)),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(kDoctorName, style: TextStyle(color: onHero, fontSize: 18, fontWeight: FontWeight.w600)),
                  const SizedBox(height: 2),
                  Text('AI 건강 컨설턴트 · 내 기록을 보고 답해요', style: TextStyle(color: soft, fontSize: 13)),
                ]),
              ),
              IconButton(tooltip: '대화 크게 보기', onPressed: () => open('chat'), icon: Icon(Icons.open_in_full, size: 20, color: soft)),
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
                    child: Text('가족에 대해\n묻기', style: TextStyle(color: soft, fontSize: 12, height: 1.3, fontWeight: FontWeight.w600)),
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
                              decoration: BoxDecoration(shape: BoxShape.circle, color: selected ? context.cs.primary : context.gp.secondaryBg),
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
                                    style: TextStyle(color: onHero, fontSize: 12, fontWeight: selected ? FontWeight.w600 : FontWeight.w500)),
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
            if (notice != null) ...[
              Row(children: [
                Expanded(child: Text(notice.$1, style: TextStyle(fontSize: 13, height: 1.45, color: soft))),
                if (notice.$2 != null) TextButton(onPressed: notice.$2, child: const Text('동의')),
              ]),
              const SizedBox(height: 8),
            ],
            if (busy)
              Row(children: [
                const DoctorAvatar(size: 28),
                const SizedBox(width: 10),
                Text('닥터가 기록을 살펴보는 중…', style: TextStyle(color: soft)),
              ])
            else if (_messages.isNotEmpty && _messages.last['source'] == 'safety')
              // 응급 안내는 줄이지 않고 119 · 109 전화 버튼까지 그대로 둔다.
              DoctorBubble(message: _messages.last)
            else
              Material(
                color: context.gp.secondaryBg,
                borderRadius: BorderRadius.circular(12),
                child: InkWell(
                  borderRadius: BorderRadius.circular(12),
                  onTap: () => open('chat'),
                  child: Padding(
                    padding: const EdgeInsets.all(12),
                    child: Text(latest(todo), maxLines: 4, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 14, height: 1.5)),
                  ),
                ),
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
                borderRadius: BorderRadius.circular(999),
                border: Border.all(color: context.gp.border),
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
                      hintText: '건강 고민 물어보기',
                      counterText: '',
                      border: InputBorder.none,
                      enabledBorder: InputBorder.none,
                      focusedBorder: InputBorder.none,
                      filled: false,
                    ),
                  ),
                ),
                VoiceButton(color: soft, onText: (words) => input.text = words),
                const SizedBox(width: 2),
                IconButton.filled(
                  tooltip: '보내기',
                  iconSize: 22,
                  style: IconButton.styleFrom(backgroundColor: context.gp.fill, minimumSize: const Size(48, 48)),
                  onPressed: busy ? null : send,
                  icon: const Icon(Icons.arrow_upward, color: Colors.white),
                ),
              ]),
            ),
            const SizedBox(height: 8),
            Text('진단이 아닙니다 · 응급하면 119, 마음이 힘들면 109', textAlign: TextAlign.center, style: TextStyle(color: soft, fontSize: 12)),
          ]),
        ),
      ),
    );
  }
}
