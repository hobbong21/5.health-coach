import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/kit.dart';
import '../../widgets/voice_button.dart';
import '../shell/messenger_controller.dart';
import 'relations_view.dart';
import 'services_view.dart';

/// AI 컨설턴트 닥터(자료: CHON 혈연관계 유전체 바이오뱅크 팸플릿, BIOKOREA 2026).
/// - 브리핑: 날씨 · 움직임 · 생체 리듬 · 가족력 · 오늘 할 일을 모은 오늘의 안내(정한 시각에 닥터 메시지로도 온다).
///   상태 확인과 닥터 메시지(consultant_messages)도 이 탭에 있다.
/// - 상담: 내 기록을 바탕으로 AI(Anthropic Claude)가 답한다. 동의한 사람만, 응급 신호는 서버 규칙이 바로 119·109를 안내.
/// - 리듬: 측정 기반 생체 리듬(수면 · 걸음 · 컨디션 14일)과 재미용 전통 바이오리듬.
/// - 설정: 아침 브리핑 시각 · 날씨 지역 · 재미용 바이오리듬 · AI 상담 동의.
class ConsultantView extends StatefulWidget {
  const ConsultantView({super.key});

  /// 다른 화면에서 특정 탭으로 열 때 쓴다.
  static String tab = 'briefing';

  @override
  State<ConsultantView> createState() => _ConsultantViewState();
}

class _ConsultantViewState extends State<ConsultantView> {
  String get tab => ConsultantView.tab;
  set tab(String value) => ConsultantView.tab = value;

  @override
  Widget build(BuildContext context) {
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      PillTabs(
        items: const [('briefing', '브리핑'), ('chat', '상담'), ('rhythm', '리듬'), ('settings', '알림 설정')],
        selected: tab,
        onSelect: (value) => setState(() => tab = value),
      ),
      Expanded(
        child: switch (tab) {
          'chat' => _ChatTab(key: const ValueKey('chat'), onSettings: () => setState(() => tab = 'settings')),
          'rhythm' => _RhythmTab(key: const ValueKey('rhythm'), onSettings: () => setState(() => tab = 'settings')),
          'settings' => const _SettingsTab(key: ValueKey('settings')),
          _ => _BriefingTab(key: const ValueKey('briefing'), onSettings: () => setState(() => tab = 'settings')),
        },
      ),
    ]);
  }
}

class _BriefingTab extends StatefulWidget {
  const _BriefingTab({super.key, required this.onSettings});
  final VoidCallback onSettings;

  @override
  State<_BriefingTab> createState() => _BriefingTabState();
}

class _BriefingTabState extends State<_BriefingTab> {
  final loader = GlobalKey<LoaderState>();
  int? version;
  bool sending = false;

  Future<void> sendNow() async {
    setState(() => sending = true);
    final ok = await attempt(context, () => context.read<AppSession>().api.post('/consultant/briefing', {}));
    if (!mounted) return;
    setState(() => sending = false);
    if (ok) {
      toast(context, '오늘의 브리핑을 닥터 메시지로 보냈습니다.');
      context.read<MessengerController>().refreshDoctor();
    }
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    // 새 메시지가 실시간으로 오거나 다른 기기에서 읽으면 다시 불러온다.
    final current = context.select<MessengerController, int>((chats) => chats.doctorVersion);
    if (version != null && version != current) WidgetsBinding.instance.addPostFrameCallback((_) => loader.currentState?.reload());
    version = current;
    return Loader<(Map, Map)>(
      key: loader,
      load: () async => (await api.get('/consultant') as Map, (await api.get('/consultant/briefing') as Map)['briefing'] as Map),
      builder: (context, loaded, _) {
        final (data, briefing) = loaded;
        final checks = (data['checks'] as List).cast<Map>();
        final messages = (data['messages'] as List).cast<Map>();
        final settings = briefing['settings'] as Map;
        return WorkspaceList(children: [
          const DoctorIntro(),
          Section(
            title: '${briefing['title']}',
            trailing: QuietButton(sending ? '보내는 중…' : '지금 받기', onPressed: sending ? null : sendNow),
            children: [
              for (final (index, section) in (briefing['sections'] as List).cast<Map>().indexed) ...[
                if (index > 0) const Divider(height: 22),
                _BriefingSection(section: section),
              ],
              const SizedBox(height: 14),
              _Notice(
                icon: settings['briefingEnabled'] == true ? Icons.alarm_on : Icons.alarm_off,
                text: settings['briefingEnabled'] == true
                    ? '매일 ${settings['briefingTime']}에 이 브리핑을 닥터 메시지로 보내 드립니다.${settings['aiConsent'] == true && (settings['ai'] as Map)['configured'] == true ? ' AI가 읽기 좋게 다듬어 보냅니다.' : ''}'
                    : '아침 브리핑이 꺼져 있습니다. 설정에서 시각을 정하면 매일 알려 드립니다.',
                action: settings['briefingEnabled'] == true ? null : ('설정', widget.onSettings),
              ),
            ],
          ),
          Section(
            title: '상태 확인',
            trailing: CountChip('할 일 ${checks.where((check) => check['level'] == 'action').length}'),
            children: [for (final (index, check) in checks.indexed) ...[if (index > 0) const Divider(height: 20), _Check(check: check)]],
          ),
          Section(
            title: '닥터 메시지',
            trailing: CountChip('안 읽음 ${data['unread'] ?? 0}'),
            padding: messages.isNotEmpty,
            children: [
              if (messages.isEmpty)
                const EmptyHint('아직 받은 메시지가 없습니다. 닥터가 브리핑이나 추천·상태 확인 메시지를 보내면 여기에 쌓입니다.', icon: Icons.mark_chat_unread_outlined)
              else
                for (final (index, message) in messages.indexed) ...[
                  if (index > 0) const Divider(height: 20),
                  // 읽으면 하단 메뉴의 안 읽음 수도 맞춘다(목록은 그 결과로 다시 불러온다).
                  _Message(message: message, onRead: () => context.read<MessengerController>().refreshDoctor()),
                ],
            ],
          ),
          const _Upcoming(),
          const Footnote('닥터의 안내는 건강 관리를 돕는 정보이며 진단이 아닙니다. 증상이 있거나 결정을 내려야 할 때는 의료진과 상담하세요.'),
        ]);
      },
    );
  }
}

const _sectionIcons = {
  'weather': Icons.wb_cloudy_outlined,
  'movement': Icons.directions_walk,
  'rhythm': Icons.bedtime_outlined,
  'family': Icons.family_restroom,
  'todo': Icons.checklist,
  'fun': Icons.auto_awesome_outlined,
};

class _BriefingSection extends StatelessWidget {
  const _BriefingSection({required this.section});
  final Map section;

  @override
  Widget build(BuildContext context) => Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Icon(_sectionIcons[section['key']] ?? Icons.info_outline, color: context.cs.primary, size: 22),
        const SizedBox(width: 12),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('${section['title']}', style: const TextStyle(fontWeight: FontWeight.w700)),
            const SizedBox(height: 4),
            for (final line in (section['lines'] as List))
              Padding(padding: const EdgeInsets.only(top: 2), child: Text('$line', style: const TextStyle(height: 1.5))),
          ]),
        ),
      ]);
}

class _Notice extends StatelessWidget {
  const _Notice({required this.icon, required this.text, this.action});
  final IconData icon;
  final String text;
  final (String, VoidCallback)? action;

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.fromLTRB(12, 10, 8, 10),
        decoration: BoxDecoration(color: context.cs.primary.withValues(alpha: .07), borderRadius: BorderRadius.circular(12)),
        child: Row(children: [
          Icon(icon, size: 20, color: context.cs.primary),
          const SizedBox(width: 10),
          Expanded(child: Text(text, style: const TextStyle(fontSize: 13, height: 1.45))),
          if (action != null) QuietButton(action!.$1, onPressed: action!.$2),
        ]),
      );
}

/// 닥터 얼굴(건강 홈 카드와 이 화면 머리에 함께 쓴다).
/// 닥터 캐릭터 이름(바꾸려면 여기 한 곳만).
const kDoctorName = '닥터 온';

/// 닥터 캐릭터 '닥터 온': 파랑→초록 원 안의 둥근 얼굴, 이마 반사경, 웃는 눈과 입, 볼 홍조.
class DoctorAvatar extends StatelessWidget {
  const DoctorAvatar({super.key, this.size = 48});
  final double size;

  @override
  Widget build(BuildContext context) => SizedBox(
        width: size,
        height: size,
        child: CustomPaint(painter: _DoctorFace(context.cs.primary, Color.lerp(context.cs.primary, const Color(0xFF2BA57A), .55)!)),
      );
}

class _DoctorFace extends CustomPainter {
  _DoctorFace(this.from, this.to);
  final Color from, to;

  @override
  void paint(Canvas canvas, Size size) {
    final r = size.width / 2;
    final c = Offset(r, r);
    canvas.drawCircle(c, r, Paint()..shader = LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [from, to]).createShader(Offset.zero & size));
    // 얼굴
    final face = Offset(r, r * 1.08);
    canvas.drawCircle(face, r * .66, Paint()..color = const Color(0xFFFFF4EA));
    // 이마 반사경(의사 머리띠 거울)
    canvas.drawLine(Offset(r * .5, r * .62), Offset(r * 1.5, r * .62), Paint()..color = Colors.white..strokeWidth = r * .09..strokeCap = StrokeCap.round);
    canvas.drawCircle(Offset(r, r * .6), r * .2, Paint()..color = Colors.white);
    canvas.drawCircle(Offset(r, r * .6), r * .12, Paint()..color = to.withValues(alpha: .9));
    // 웃는 눈
    final eye = Paint()..color = const Color(0xFF2B3440)..style = PaintingStyle.stroke..strokeWidth = r * .08..strokeCap = StrokeCap.round;
    for (final dx in [-.26, .26]) {
      canvas.drawArc(Rect.fromCenter(center: Offset(r + r * dx, r * 1.06), width: r * .24, height: r * .2), math.pi, math.pi, false, eye);
    }
    // 볼
    final cheek = Paint()..color = const Color(0xFFFF9C9C).withValues(alpha: .55);
    canvas.drawCircle(Offset(r - r * .42, r * 1.24), r * .09, cheek);
    canvas.drawCircle(Offset(r + r * .42, r * 1.24), r * .09, cheek);
    // 입
    canvas.drawArc(Rect.fromCenter(center: Offset(r, r * 1.26), width: r * .34, height: r * .26), .15, math.pi - .3, false, eye);
  }

  @override
  bool shouldRepaint(_DoctorFace old) => old.from != from || old.to != to;
}

class DoctorIntro extends StatelessWidget {
  const DoctorIntro({super.key});

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 18, 16, 0),
        child: Row(children: [
          const DoctorAvatar(size: 56),
          const SizedBox(width: 14),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              const Text('$kDoctorName · AI 건강 컨설턴트', style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700)),
              const SizedBox(height: 2),
              Text('내 건강정보와 가족 관계를 살펴 필요한 확인과 추천을 꾸준히 알려 드립니다.',
                  style: TextStyle(fontSize: 13, height: 1.45, color: context.gp.secondaryText)),
            ]),
          ),
        ]),
      );
}

/// 상태 확인의 '바로 하기' 단추가 여는 화면.
void openConsultantAction(BuildContext context, String? action) {
  final chats = context.read<MessengerController>();
  switch (action) {
    case 'health':
      HealthcareView.tab = 'health';
      chats.setView('healthcare');
    case 'family':
      RelationsView.tab = 'family';
      chats.setView('relations');
    case 'share':
      chats.setView('home');
    case 'vitals' || 'meds' || 'appointments' || 'journal' || 'genetics' || 'activity' || 'screening' || 'visits':
      HealthcareView.tab = action!;
      chats.setView('healthcare');
    case 'care-family':
      HealthcareView.tab = 'family';
      chats.setView('healthcare');
    case 'call119' || 'call109':
      launchUrl(Uri(scheme: 'tel', path: action == 'call119' ? '119' : '109'));
  }
}

/// 닥터 답 아래에 붙일 '바로 하기' 버튼(답에 나온 말로 고른다, 최대 3개).
List<(String, String, IconData)> doctorActions(Map message) {
  final text = '${message['content']}';
  if (message['source'] == 'safety') {
    return [
      ('call119', '119 전화', Icons.call),
      if (text.contains('109')) ('call109', '109 상담전화', Icons.support_agent),
    ];
  }
  if (message['role'] != 'assistant') return const [];
  const rules = [
    (r'혈압|혈당|맥박|체온', 'vitals', '바이탈 기록하기', Icons.monitor_heart_outlined),
    (r'복약|복용|약을|약은|약이', 'meds', '복약 확인', Icons.medication_outlined),
    (r'검진|내시경', 'screening', '검진 보기', Icons.fact_check_outlined),
    (r'예약|병원|진료', 'appointments', '예약 보기', Icons.event_outlined),
    (r'잠|수면|걸음|걷기|운동|활동', 'activity', '활동·수면 기록', Icons.directions_walk),
    (r'컨디션|피로|스트레스', 'journal', '건강 일지 쓰기', Icons.edit_note),
    (r'가족력|유전', 'care-family', '가족력 보기', Icons.diversity_3),
  ];
  return [
    for (final (pattern, action, label, icon) in rules)
      if (RegExp(pattern).hasMatch(text)) (action, label, icon),
  ].take(3).toList();
}

class _Check extends StatelessWidget {
  const _Check({required this.check});
  final Map check;

  @override
  Widget build(BuildContext context) {
    final (icon, color) = switch (check['level']) {
      'action' => (Icons.error_outline, const Color(0xFFE89A2E)),
      'ok' => (Icons.check_circle_outline, const Color(0xFF2BA57A)),
      _ => (Icons.info_outline, context.cs.primary),
    };
    final action = check['action'] as String?;
    return Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Icon(icon, color: color),
      const SizedBox(width: 12),
      Expanded(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('${check['title']}', style: const TextStyle(fontWeight: FontWeight.w600)),
          const SizedBox(height: 2),
          Text('${check['body']}', style: TextStyle(fontSize: 13, height: 1.45, color: context.gp.secondaryText)),
        ]),
      ),
      if (action != null) QuietButton('바로 하기', onPressed: () => openConsultantAction(context, action)),
    ]);
  }
}

const _kinds = {'advice': '추천', 'status': '상태 확인', 'reminder': '알림', 'briefing': '브리핑'};

class _Message extends StatelessWidget {
  const _Message({required this.message, required this.onRead});
  final Map message;
  final VoidCallback onRead;

  @override
  Widget build(BuildContext context) {
    final unread = message['readAt'] == null;
    return InkWell(
      onTap: !unread
          ? null
          : () async {
              if (await attempt(context, () => context.read<AppSession>().api.patch('/consultant/messages/${message['id']}/read', {}))) onRead();
            },
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        const DoctorAvatar(size: 36),
        const SizedBox(width: 12),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              CountChip(_kinds[message['kind']] ?? '메시지'),
              const SizedBox(width: 8),
              Text(dateTimeShort(message['createdAt']), style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
              const Spacer(),
              if (unread)
                Container(width: 8, height: 8, decoration: BoxDecoration(color: context.cs.primary, shape: BoxShape.circle)),
            ]),
            if ('${message['title'] ?? ''}'.isNotEmpty) ...[
              const SizedBox(height: 6),
              Text('${message['title']}', style: TextStyle(fontWeight: unread ? FontWeight.w700 : FontWeight.w600)),
            ],
            const SizedBox(height: 4),
            Text('${message['body']}', style: const TextStyle(height: 1.5)),
            if (unread) Text('눌러서 읽음으로 표시', style: TextStyle(fontSize: 11.5, color: context.gp.secondaryText)),
          ]),
        ),
      ]),
    );
  }
}

/// 상담: 내 기록을 바탕으로 AI가 답한다. 응급 신호는 서버가 규칙으로 바로 안내한다(AI가 꺼져 있어도).
class _ChatTab extends StatefulWidget {
  const _ChatTab({super.key, required this.onSettings});
  final VoidCallback onSettings;

  @override
  State<_ChatTab> createState() => _ChatTabState();
}

class _ChatTabState extends State<_ChatTab> {
  final input = TextEditingController();
  final scroll = ScrollController();
  final messages = <Map>[];
  bool loaded = false;
  bool configured = false;
  bool consent = false;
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
    final data = await guard(context, () => context.read<AppSession>().api.get('/consultant/chat')) as Map?;
    if (!mounted || data == null) return;
    setState(() {
      loaded = true;
      configured = (data['ai'] as Map)['configured'] == true;
      consent = data['aiConsent'] == true;
      messages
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
      messages.add(pending);
      input.clear();
    });
    toBottom();
    final result = await guard(context, () => context.read<AppSession>().api.post('/consultant/chat', {'message': text})) as Map?;
    if (!mounted) return;
    setState(() {
      busy = false;
      messages.remove(pending);
      if (result != null) {
        messages.addAll((result['messages'] as List).cast<Map>());
      } else {
        input.text = text; // 실패하면 다시 보낼 수 있게 되돌린다
      }
    });
    toBottom();
  }

  Future<void> agree() async {
    if (await attempt(context, () => context.read<AppSession>().api.put('/consultant/settings', {'aiConsent': true})) && mounted) setState(() => consent = true);
  }

  Future<void> clear() async {
    if (!await confirm(context, '대화 지우기', '닥터와 나눈 상담 기록을 모두 지울까요?', action: '지우기', danger: true) || !mounted) return;
    if (await attempt(context, () => context.read<AppSession>().api.delete('/consultant/chat')) && mounted) setState(messages.clear);
  }

  @override
  Widget build(BuildContext context) {
    if (!loaded) return const Center(child: CircularProgressIndicator());
    const examples = ['가족 중에 고혈압이 많은데 무엇을 챙겨야 할까요?', '요즘 잠을 설치는데 생활에서 바꿀 수 있는 게 있을까요?', '오늘 미세먼지가 나쁘면 운동은 어떻게 하죠?'];
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Expanded(
        child: ListView(controller: scroll, padding: const EdgeInsets.only(bottom: 12), children: [
          ContentWidth(
            maxWidth: 880,
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              if (!configured)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 14, 16, 0),
                  child: _Notice(icon: Icons.cloud_off_outlined, text: 'AI 상담 연결을 준비하고 있습니다. 지금은 응급 신호 안내만 동작합니다.'),
                )
              else if (!consent)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 14, 16, 0),
                  child: _Notice(
                    icon: Icons.privacy_tip_outlined,
                    text: '상담하려면 내 건강 기록 요약(나이·질환·복용약·바이탈·가족 병력·움직임·수면)을 AI(Anthropic Claude)에 보내는 데 동의해 주세요. 이름·연락처는 보내지 않습니다.',
                    action: ('동의', agree),
                  ),
                ),
              if (messages.isEmpty) ...[
                const DoctorIntro(),
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
                  child: Wrap(spacing: 8, runSpacing: 8, children: [
                    for (final example in examples) ActionChip(label: Text(example), onPressed: busy ? null : () => send(example)),
                  ]),
                ),
              ],
              for (final message in messages) DoctorBubble(message: message),
              if (busy)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                  child: Row(children: [
                    const DoctorAvatar(size: 28),
                    const SizedBox(width: 10),
                    Text('닥터가 기록을 살펴보는 중…', style: TextStyle(color: context.gp.secondaryText)),
                  ]),
                ),
            ]),
          ),
        ]),
      ),
      ContentWidth(
        maxWidth: 880,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 6, 12, 10),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              Expanded(
                child: TextField(
                  controller: input,
                  minLines: 1,
                  maxLines: 4,
                  maxLength: 1000,
                  textInputAction: TextInputAction.send,
                  onSubmitted: (_) => send(),
                  decoration: InputDecoration(
                    hintText: '닥터에게 물어보기',
                    counterText: '',
                    isDense: true,
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(20)),
                  ),
                ),
              ),
              VoiceButton(onText: (words) => input.text = words),
              IconButton.filled(tooltip: '보내기', onPressed: busy ? null : send, icon: const Icon(Icons.send)),
            ]),
            const SizedBox(height: 4),
            Row(children: [
              Expanded(
                child: Text('진단이 아닙니다 · 응급하면 119, 마음이 힘들면 109',
                    style: TextStyle(fontSize: 11.5, color: context.gp.secondaryText)),
              ),
              if (messages.isNotEmpty) QuietButton('대화 지우기', onPressed: busy ? null : clear),
            ]),
          ]),
        ),
      ),
    ]);
  }
}

class DoctorBubble extends StatelessWidget {
  const DoctorBubble({super.key, required this.message, this.actions = true});
  final Map message;
  final bool actions;

  @override
  Widget build(BuildContext context) {
    final mine = message['role'] == 'user';
    final safety = message['source'] == 'safety';
    final text = Text('${message['content']}', style: TextStyle(height: 1.5, color: mine ? Colors.white : null));
    final bubble = Container(
      constraints: const BoxConstraints(maxWidth: 560),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(
        color: mine
            ? context.cs.primary.withValues(alpha: message['pending'] == true ? .6 : 1)
            : safety
                ? context.gp.danger.withValues(alpha: .1)
                : context.cs.primary.withValues(alpha: .07),
        borderRadius: BorderRadius.circular(16),
        border: safety ? Border.all(color: context.gp.danger.withValues(alpha: .5)) : null,
      ),
      child: safety
          ? Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('응급 안내', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: context.gp.danger)),
              const SizedBox(height: 4),
              text,
            ])
          : text,
    );
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
      child: Row(
        mainAxisAlignment: mine ? MainAxisAlignment.end : MainAxisAlignment.start,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (!mine) ...[const DoctorAvatar(size: 28), const SizedBox(width: 8)],
          Flexible(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              bubble,
              if (actions && !mine && doctorActions(message).isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Wrap(spacing: 6, runSpacing: 6, children: [
                    for (final (action, label, icon) in doctorActions(message))
                      ActionChip(
                        visualDensity: VisualDensity.compact,
                        avatar: Icon(icon, size: 16, color: action.startsWith('call') ? context.gp.danger : context.cs.primary),
                        label: Text(label, style: const TextStyle(fontSize: 12.5)),
                        onPressed: () => openConsultantAction(context, action),
                      ),
                  ]),
                ),
            ]),
          ),
        ],
      ),
    );
  }
}

/// 리듬: 측정 기반(수면 · 걸음 · 컨디션 14일)과 재미용 전통 바이오리듬.
class _RhythmTab extends StatelessWidget {
  const _RhythmTab({super.key, required this.onSettings});
  final VoidCallback onSettings;

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    return Loader<Map>(
      load: () async => await api.get('/consultant/rhythm') as Map,
      builder: (context, data, _) {
        final measured = data['measured'] as Map;
        final series = (measured['series'] as List).cast<Map>();
        final biorhythm = data['biorhythm'] as Map?;
        return WorkspaceList(children: [
          Section(title: '측정 기반 생체 리듬 · 14일', children: [
            for (final line in (measured['lines'] as List))
              Padding(padding: const EdgeInsets.only(bottom: 4), child: Text('· $line', style: const TextStyle(height: 1.5))),
            const SizedBox(height: 12),
            _Bars(title: '수면(시간)', values: [for (final day in series) (day['sleepMinutes'] as num?)?.toDouble().let((value) => value / 60)], dates: series, color: const Color(0xFF6A5ACD)),
            const SizedBox(height: 16),
            _Bars(title: '걸음 수', values: [for (final day in series) (day['steps'] as num?)?.toDouble()], dates: series, color: context.cs.primary),
            const SizedBox(height: 16),
            _Bars(title: '컨디션(1~5, 건강 일지)', values: [for (final day in series) (day['condition'] as num?)?.toDouble()], dates: series, color: const Color(0xFF2BA57A), max: 5),
            const SizedBox(height: 8),
            Text('수면·걸음은 헬스케어 › 활동(휴대폰 건강 데이터 또는 직접 입력), 컨디션은 건강 일지에서 옵니다.',
                style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
          ]),
          Section(title: '전통 바이오리듬', trailing: const CountChip('재미용'), children: [
            if (data['funBiorhythm'] != true)
              _Notice(icon: Icons.auto_awesome_outlined, text: '생년월일로 계산하는 신체·감성·지성 주기 곡선입니다. 의학적 근거가 없어 기본으로 꺼 두었습니다.', action: ('켜기', onSettings))
            else if (biorhythm == null)
              const _Notice(icon: Icons.cake_outlined, text: '헬스케어 › 건강정보에 생년월일을 입력하면 볼 수 있습니다.')
            else ...[
              SizedBox(height: 180, child: CustomPaint(painter: _BiorhythmPainter(days: (biorhythm['days'] as List).cast<Map>(), grid: context.gp.secondaryText), size: Size.infinite)),
              const SizedBox(height: 8),
              Wrap(spacing: 14, children: [
                for (final (key, label, color) in _biorhythmLines)
                  Row(mainAxisSize: MainAxisSize.min, children: [
                    Container(width: 12, height: 3, color: color),
                    const SizedBox(width: 6),
                    Text('$label ${(biorhythm['today'] as Map)[key]}', style: const TextStyle(fontSize: 13)),
                  ]),
              ]),
              const SizedBox(height: 8),
              Text('${biorhythm['note']}', style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
            ],
          ]),
        ]);
      },
    );
  }
}

extension _Let<T> on T {
  R let<R>(R Function(T value) block) => block(this);
}

const _biorhythmLines = [('physical', '신체', Color(0xFFE8604C)), ('emotional', '감성', Color(0xFF2BA57A)), ('intellectual', '지성', Color(0xFF4C7FE8))];

class _Bars extends StatelessWidget {
  const _Bars({required this.title, required this.values, required this.dates, required this.color, this.max});
  final String title;
  final List<double?> values;
  final List<Map> dates;
  final Color color;
  final double? max;

  @override
  Widget build(BuildContext context) {
    final top = max ?? values.whereType<double>().fold<double>(0, math.max);
    final last = values.lastWhere((value) => value != null, orElse: () => null);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Row(children: [
        Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
        const Spacer(),
        Text(last == null ? '기록 없음' : '최근 ${last >= 100 ? last.round() : last.toStringAsFixed(1)}',
            style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
      ]),
      const SizedBox(height: 6),
      SizedBox(
        height: 64,
        child: Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
          for (final value in values)
            Expanded(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 2),
                child: value == null || top <= 0
                    ? Container(height: 3, decoration: BoxDecoration(color: context.gp.secondaryText.withValues(alpha: .2), borderRadius: BorderRadius.circular(2)))
                    : Container(height: math.max(3, 64 * value / top), decoration: BoxDecoration(color: color.withValues(alpha: .85), borderRadius: BorderRadius.circular(3))),
              ),
            ),
        ]),
      ),
      const SizedBox(height: 4),
      Row(children: [
        for (final (index, day) in dates.indexed)
          Expanded(
            child: Text(index % 2 == 1 ? '' : '${day['date']}'.substring(8),
                textAlign: TextAlign.center, style: TextStyle(fontSize: 10, color: context.gp.secondaryText)),
          ),
      ]),
    ]);
  }
}

class _BiorhythmPainter extends CustomPainter {
  _BiorhythmPainter({required this.days, required this.grid});
  final List<Map> days;
  final Color grid;

  @override
  void paint(Canvas canvas, Size size) {
    final axis = Paint()
      ..color = grid.withValues(alpha: .35)
      ..strokeWidth = 1;
    final middle = size.height / 2;
    canvas.drawLine(Offset(0, middle), Offset(size.width, middle), axis);
    final step = size.width / (days.length - 1);
    final today = days.length ~/ 2;
    canvas.drawLine(Offset(step * today, 0), Offset(step * today, size.height), axis..strokeWidth = 1.5);
    for (final (key, _, color) in _biorhythmLines) {
      final path = Path();
      for (final (index, day) in days.indexed) {
        final point = Offset(step * index, middle - (day[key] as num) / 100 * (middle - 6));
        index == 0 ? path.moveTo(point.dx, point.dy) : path.lineTo(point.dx, point.dy);
      }
      canvas.drawPath(path, Paint()
        ..color = color
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2.2);
    }
  }

  @override
  bool shouldRepaint(covariant _BiorhythmPainter oldDelegate) => oldDelegate.days != days;
}

/// 설정: 바꾸는 즉시 서버에 저장한다.
class _SettingsTab extends StatefulWidget {
  const _SettingsTab({super.key});

  @override
  State<_SettingsTab> createState() => _SettingsTabState();
}

class _SettingsTabState extends State<_SettingsTab> {
  Map? settings;

  @override
  void initState() {
    super.initState();
    guard(context, () => context.read<AppSession>().api.get('/consultant/settings')).then((data) {
      if (mounted && data != null) setState(() => settings = (data as Map)['settings'] as Map);
    });
  }

  Future<void> update(Map<String, Object?> patch) async {
    final data = await guard(context, () => context.read<AppSession>().api.put('/consultant/settings', patch)) as Map?;
    if (mounted && data != null) setState(() => settings = data['settings'] as Map);
  }

  Future<void> pickTime() async {
    final [hour, minute] = '${settings!['briefingTime']}'.split(':').map(int.parse).toList();
    final picked = await showTimePicker(context: context, initialTime: TimeOfDay(hour: hour, minute: minute), helpText: '브리핑 받을 시각');
    if (picked != null) await update({'briefingTime': '${picked.hour.toString().padLeft(2, '0')}:${picked.minute.toString().padLeft(2, '0')}'});
  }

  @override
  Widget build(BuildContext context) {
    final current = settings;
    if (current == null) return const Center(child: CircularProgressIndicator());
    final ai = current['ai'] as Map;
    final muted = TextStyle(fontSize: 12.5, height: 1.45, color: context.gp.secondaryText);
    return WorkspaceList(children: [
      Section(title: '아침 브리핑', children: [
        SwitchListTile(
          contentPadding: EdgeInsets.zero,
          title: const Text('매일 브리핑 받기'),
          subtitle: Text('날씨 · 움직임 · 생체 리듬 · 가족력 · 오늘 할 일을 닥터 메시지로 보내 드립니다.', style: muted),
          value: current['briefingEnabled'] == true,
          onChanged: (value) => update({'briefingEnabled': value}),
        ),
        ListTile(
          contentPadding: EdgeInsets.zero,
          title: const Text('받을 시각'),
          subtitle: Text('한국 시각 기준 · 오늘 이미 지난 시각이면 내일부터', style: muted),
          trailing: OutlinedButton(onPressed: pickTime, child: Text('${current['briefingTime']}')),
        ),
        const SizedBox(height: 8),
        LabeledSelect<String>(
          label: '날씨 지역',
          value: '${current['region'] ?? ''}',
          items: [('', '선택 안 함'), for (final region in (current['regions'] as List).cast<Map>()) ('${region['code']}', '${region['label']}')],
          onChanged: (value) => update({'region': value.isEmpty ? null : value}),
        ),
        Text('날씨·미세먼지는 Open-Meteo에서 받습니다. 내 위치가 아니라 고른 시·도의 대표 지점 좌표만 보냅니다.', style: muted),
      ]),
      Section(title: 'AI 상담', trailing: CountChip(ai['configured'] == true ? '연결됨' : '준비 중'), children: [
        SwitchListTile(
          contentPadding: EdgeInsets.zero,
          title: const Text('내 건강 기록을 AI 상담·브리핑에 쓰기'),
          subtitle: Text(
              '보내는 것: 나이 · 성별 · 키 · 몸무게 · 혈액형 · 알레르기 · 복용약 · 기저질환, 최근 바이탈, 가족 병력, 움직임 · 수면 · 컨디션, 오늘 날씨, 상담 내용\n'
              '보내지 않는 것: 이름 · 연락처 · 비상 연락처 · 생년월일 원문\n'
              '받는 곳: Anthropic(Claude, ${ai['model']}) · 끄면 그때부터 보내지 않습니다.',
              style: muted),
          value: current['aiConsent'] == true,
          onChanged: (value) => update({'aiConsent': value}),
        ),
        if (ai['configured'] != true) Text('서버에 AI 키가 아직 없어 상담은 준비 중입니다. 브리핑은 규칙 기반 문장으로 보내 드립니다.', style: muted),
      ]),
      Section(title: '재미 요소', children: [
        SwitchListTile(
          contentPadding: EdgeInsets.zero,
          title: const Text('전통 바이오리듬 보기'),
          subtitle: Text('생년월일로 계산한 신체 23일 · 감성 28일 · 지성 33일 주기. 의학적 근거가 없어 재미용으로만 보여 줍니다.', style: muted),
          value: current['funBiorhythm'] == true,
          onChanged: (value) => update({'funBiorhythm': value}),
        ),
      ]),
    ]);
  }
}

/// 팸플릿의 분석(유전체 연동 후 제공). 지금은 수치 없이 무엇을 알려 줄지만 보여 준다.
class _Upcoming extends StatelessWidget {
  const _Upcoming();

  @override
  Widget build(BuildContext context) {
    Widget row(String code, String title, String text) => Padding(
          padding: const EdgeInsets.symmetric(vertical: 6),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Container(
              width: 56,
              padding: const EdgeInsets.symmetric(vertical: 4),
              alignment: Alignment.center,
              decoration: BoxDecoration(color: context.cs.primary.withValues(alpha: .1), borderRadius: BorderRadius.circular(8)),
              child: Text(code, style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: context.cs.primary)),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
                Text(text, style: TextStyle(fontSize: 12.5, height: 1.45, color: context.gp.secondaryText)),
              ]),
            ),
          ]),
        );
    return Section(title: '유전체 연동 후 알려 드릴 것', trailing: const CountChip('연동 예정'), children: [
      row('KDGSR', '촌수 기반 유전자 공유율', '가족과 유전자를 얼마나 나누는지 촌수와 공통 조상(IBD)으로 계산합니다.'),
      row('FDRM', '가족 질환 위험도', '3대(조부모·부모·형제) 가족력을 질환별로 정리해 위험을 나눕니다.'),
      row('PGDR', '개인 유전질환 위험도', '가족 위험도와 유전자 공유율을 이어 나의 위험도와 권장 검진을 안내합니다.'),
    ]);
  }
}
