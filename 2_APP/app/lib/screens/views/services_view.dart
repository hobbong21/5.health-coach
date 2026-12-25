import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/kit.dart';
import 'activity_tab.dart';
import 'care_cards.dart';
import 'genome_view.dart';
import 'care_views.dart';
import 'insights_view.dart';

const _healthFields = <(String, String, int, String)>[
  ('blood', '혈액형', 20, '예: A+, O-'), ('sex', '성별', 10, ''), ('height', '키 (cm)', 10, ''), ('weight', '몸무게 (kg)', 10, ''),
  ('birth', '생년월일', 10, '예: 900315'), ('allergy', '알레르기', 500, ''), ('meds', '복용 중인 약', 500, ''), ('cond', '기저질환', 500, ''),
  ('emgName', '비상 연락처 이름', 60, ''), ('emgRel', '관계', 30, ''), ('emgPhone', '비상 연락처 번호', 30, ''),
];
const _paymentStatus = {'pending': '결제 대기', 'paid': '결제 완료', 'failed': '검증 실패', 'cancelled': '취소'};

/// 헬스케어(웹 services.js healthcare): 건강정보 · 유전 상담 탭.
class HealthcareView extends StatefulWidget {
  const HealthcareView({super.key});

  /// 열 탭: home(카드 목록, 기본) · health · vitals · … · genetics · genome. 건강 홈·닥터에서 정해 연다.
  static String tab = 'home';

  @override
  State<HealthcareView> createState() => _HealthcareViewState();
}

class _HealthcareViewState extends State<HealthcareView> {
  // 건강 홈 · 닥터가 HealthcareView.tab을 정하고 열면 그 항목으로, 하단 메뉴로 열면 카드 목록(home)으로.
  late String tab;

  @override
  void initState() {
    super.initState();
    tab = HealthcareView.tab; // 먼저 읽고(late 지연 평가로 'home'이 되던 문제), 다음 열기는 카드 목록으로.
    HealthcareView.tab = 'home';
  }

  void open(String value) => setState(() => tab = value);

  @override
  Widget build(BuildContext context) {
    if (tab == 'home') return CareHub(onOpen: open);
    return Column(children: [
      ContentWidth(
        maxWidth: 880,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(4, 4, 12, 0),
          child: Row(children: [
            TextButton.icon(
              onPressed: () => open('home'),
              icon: const Icon(Icons.arrow_back, size: 18),
              label: const Text('헬스케어'),
            ),
            Text('›', style: TextStyle(color: context.gp.secondaryText)),
            const SizedBox(width: 6),
            Text(careTitle(tab), style: const TextStyle(fontWeight: FontWeight.w600)),
          ]),
        ),
      ),
      Expanded(
        child: switch (tab) {
          'insights' => InsightsTab(key: const ValueKey('insights'), onOpenTab: open),
          'vitals' => const VitalsTab(key: ValueKey('vitals')),
          'journal' => const JournalTab(key: ValueKey('journal')),
          'activity' => const ActivityTab(key: ValueKey('activity')),
          'meds' => const MedicationsTab(key: ValueKey('meds')),
          'visits' => const VisitsTab(key: ValueKey('visits')),
          'appointments' => const AppointmentsTab(key: ValueKey('appointments')),
          'family' => FamilyHistoryTab(key: const ValueKey('family'), onCounsel: () => open('genetics')),
          'screening' => ScreeningsTab(key: const ValueKey('screening'), onEditHealth: () => open('health')),
          'genetics' => const _Genetics(key: ValueKey('genetics')),
          'genome' => const GenomeTab(key: ValueKey('genome')),
          _ => const _HealthForm(key: ValueKey('health')),
        },
      ),
    ]);
  }
}

class _HealthForm extends StatefulWidget {
  const _HealthForm({super.key, this.entry = false});

  /// false: 결과 카드(누르면 입력 화면), true: 입력 양식.
  final bool entry;

  @override
  State<_HealthForm> createState() => _HealthFormState();
}

class _HealthFormState extends State<_HealthForm> {
  Future<void> edit() async {
    await openEntryPage(context, '건강정보 입력', const _HealthForm(entry: true));
    if (mounted) loader.currentState?.reload();
  }

  Widget _healthResult(BuildContext context, Map health) {
    String v(String key, [String suffix = '']) => '${health[key] ?? ''}'.trim().isEmpty ? '' : '${health[key]}$suffix';
    List<String> parts(List<(String, String)> keys) => [for (final (key, label) in keys) if (v(key).isNotEmpty) '$label ${v(key)}'];
    final basic = [v('blood', '형'), v('sex'), v('height', 'cm'), v('weight', 'kg')].where((x) => x.isNotEmpty).join(' · ');
    final basicEmpty = basic.isEmpty && v('birth').isEmpty;
    final medical = parts([('allergy', '알레르기'), ('meds', '복용약'), ('cond', '질환')]);
    final emergency = [v('emgName'), v('emgRel'), v('emgPhone')].where((x) => x.isNotEmpty).join(' · ');
    return WorkspaceList(children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(12, 12, 12, 0),
        child: CardGrid(children: [
          ResultCard(
            title: '기본 정보',
            icon: Icons.badge_outlined,
            empty: basicEmpty,
            detail: basicEmpty ? '혈액형 · 성별 · 키 · 몸무게 · 생년월일을 입력하세요' : (v('birth').isEmpty ? '생년월일 미입력' : '생년월일 ${birthText(v('birth'))}'),
            value: basic.isEmpty ? null : basic,
            action: '수정하기',
            onTap: edit,
          ),
          ResultCard(
            title: '알레르기 · 약 · 질환',
            icon: Icons.medical_information_outlined,
            empty: medical.isEmpty,
            lead: !basicEmpty,
            detail: medical.isEmpty ? '응급 시 필요한 알레르기 · 복용약 · 기저질환을 적어 두세요' : medical.skip(1).join('\n'),
            value: medical.isEmpty ? null : medical.first,
            action: '수정하기',
            onTap: edit,
          ),
          ResultCard(
            title: '비상 연락처',
            icon: Icons.contact_phone_outlined,
            empty: emergency.isEmpty,
            lead: !basicEmpty && medical.isNotEmpty,
            detail: emergency.isEmpty ? '응급 시 연락할 사람을 정해 두세요' : null,
            value: emergency.isEmpty ? null : emergency,
            status: emergency.isEmpty ? '없음' : null,
            level: 'caution',
            action: '수정하기',
            onTap: edit,
          ),
        ]),
      ),
      if (health['updatedAt'] != null) Padding(
        padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
        child: Text('${dateTimeShort(health['updatedAt'])} 저장', style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
      ),
      const Footnote('응급 상황에 보여 줄 내 건강정보입니다. 건강 홈에서 공유를 켠 가족에게만 혈액형·성별·키·몸무게·알레르기·복용약·기저질환이 보입니다.'),
    ]);
  }

  final controllers = {for (final field in _healthFields) field.$1: TextEditingController()};
  final loader = GlobalKey<LoaderState>();

  @override
  void dispose() {
    for (final controller in controllers.values) {
      controller.dispose();
    }
    super.dispose();
  }

  Future<void> save() async {
    final body = {for (final entry in controllers.entries) entry.key: entry.value.text.trim()};
    if (await attempt(context, () => context.read<AppSession>().api.put('/health', body)) && mounted) {
      toast(context, '건강정보를 저장했습니다.');
      if (widget.entry) {
        Navigator.of(context).pop(true);
      } else {
        loader.currentState?.reload();
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Loader<Map?>(
      key: loader,
      load: () async {
        final health = (await context.read<AppSession>().api.get('/health') as Map)['health'] as Map?;
        for (final entry in controllers.entries) {
          entry.value.text = '${health?[entry.key] ?? ''}';
        }
        return health ?? {};
      },
      builder: (context, health, _) {
        if (!widget.entry) return _healthResult(context, health ?? const {});
        // 휴대폰에 맞게 묶음별 카드로 나눈다. 짧은 값(혈액형·성별·키·몸무게·생년월일)은 두 칸씩.
        Widget field(String key) {
          final (_, label, max, hint) = _healthFields.firstWhere((field) => field.$1 == key);
          return LabeledField(label: label, controller: controllers[key]!, maxLength: max, hint: hint.isEmpty ? null : hint, maxLines: max >= 500 ? 3 : 1);
        }

        Widget pair(String a, String b) => Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Expanded(child: field(a)),
              const SizedBox(width: 12),
              Expanded(child: field(b)),
            ]);
        return WorkspaceList(children: [
          Section(
            title: '기본 정보',
            trailing: CountChip(health?['updatedAt'] != null ? '${dateTimeShort(health!['updatedAt'])} 저장' : '저장 전'),
            children: [pair('blood', 'sex'), pair('height', 'weight'), field('birth')],
          ),
          Section(title: '알레르기 · 약 · 질환', children: [field('allergy'), field('meds'), field('cond')]),
          Section(title: '비상 연락처', children: [pair('emgName', 'emgRel'), field('emgPhone')]),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
            child: SizedBox(height: 48, child: FilledButton(onPressed: save, child: const Text('건강정보 저장'))),
          ),
          const Footnote('응급 상황에 보여 줄 내 건강정보입니다. 내 계정에 저장되며, 건강 홈에서 공유를 켠 가족에게만 혈액형·성별·키·몸무게·알레르기·복용약·기저질환이 보입니다.'),
        ]);
      },
    );
  }
}

class _Member {
  _Member({String? relation, String? conditions})
      : relation = TextEditingController(text: relation ?? ''),
        conditions = TextEditingController(text: conditions ?? '');
  final TextEditingController relation;
  String gender = '';
  final TextEditingController conditions;
}

class _Genetics extends StatefulWidget {
  const _Genetics({super.key});

  @override
  State<_Genetics> createState() => _GeneticsState();
}

class _GeneticsState extends State<_Genetics> {
  String mode = 'family';
  // 가족력 탭에서 넘어오면 그 병력을 미리 채운다.
  final members = geneticsPrefill.isEmpty ? [_Member()] : [for (final item in geneticsPrefill.take(20)) _Member(relation: item['relation'], conditions: item['conditions'])];
  final self = TextEditingController();
  final concern = TextEditingController();
  Map? advice;
  bool busy = false;
  int consentVersion = 0;

  Future<void> submit() async {
    final body = mode == 'self'
        ? {'mode': 'self', 'self': self.text.trim(), if (concern.text.trim().isNotEmpty) 'concern': concern.text.trim()}
        : {
            'mode': 'family',
            'members': [
              for (final member in members)
                if (member.relation.text.trim().isNotEmpty || member.conditions.text.trim().isNotEmpty)
                  {
                    if (member.relation.text.trim().isNotEmpty) 'relation': member.relation.text.trim(),
                    if (member.gender.isNotEmpty) 'gender': member.gender,
                    if (member.conditions.text.trim().isNotEmpty) 'conditions': member.conditions.text.trim(),
                  },
            ],
            if (concern.text.trim().isNotEmpty) 'concern': concern.text.trim(),
          };
    setState(() {
      busy = true;
      advice = null;
    });
    final result = await guard(context, () => context.read<AppSession>().api.post('/genetics/advise', body));
    if (mounted) {
      setState(() {
        busy = false;
        advice = result as Map?;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    return Loader<(Map, Map?, bool)>(
      key: ValueKey('genetics$consentVersion'),
      load: () async {
        final results = await Future.wait([api.get('/genetics/status'), api.get('/health'), api.get('/consultant/settings')]);
        final health = (results[1] as Map)['health'] as Map?;
        if (health != null && self.text.isEmpty) {
          self.text = [
            if ('${health['blood'] ?? ''}'.isNotEmpty) '혈액형 ${health['blood']}',
            if ('${health['allergy'] ?? ''}'.isNotEmpty) '알레르기 ${health['allergy']}',
            if ('${health['meds'] ?? ''}'.isNotEmpty) '복용약 ${health['meds']}',
            if ('${health['cond'] ?? ''}'.isNotEmpty) '기저질환 ${health['cond']}',
          ].join(', ');
        }
        return (results[0] as Map, health, ((results[2] as Map)['settings'] as Map)['aiConsent'] == true);
      },
      builder: (context, data, _) {
        final (status, _, consent) = data;
        if (status['configured'] != true) {
          return WorkspaceList(children: const [
            Section(title: '혈연 기반 유전 상담', children: [EmptyHint('유전 상담은 아직 준비 중입니다(클로즈 베타).')]),
          ]);
        }
        if (!consent) {
          // AI 컨설턴트 닥터와 같은 동의(같은 Anthropic 연결)를 쓴다.
          return WorkspaceList(children: [
            Section(title: '혈연 기반 유전 상담', children: [
              Text('유전 상담은 적어 주신 가족력과 건강정보를 AI(Anthropic Claude)에 보내 답을 받습니다. '
                  'AI 컨설턴트 닥터와 같은 동의를 씁니다. 이름·연락처는 보내지 않으며, 닥터 › 알림 설정에서 언제든 끌 수 있습니다.',
                  style: TextStyle(height: 1.55, color: context.gp.secondaryText)),
              FormFooter(actions: [
                SaveButton('동의하고 시작', onPressed: () async {
                  if (await attempt(context, () => api.put('/consultant/settings', {'aiConsent': true})) && mounted) setState(() => consentVersion++);
                }),
              ]),
            ]),
          ]);
        }
        return WorkspaceList(children: [
          Section(title: '혈연 기반 유전 상담', children: [
            PillTabs(
              padding: EdgeInsets.zero,
              items: const [('family', '가족력으로'), ('self', '내 건강정보로')],
              selected: mode,
              onSelect: (value) => setState(() => mode = value),
            ),
            const SizedBox(height: 12),
            if (mode == 'self')
              LabeledField(label: '내 건강정보 요약', controller: self, maxLength: 500, maxLines: 4)
            else ...[
              for (final member in members) ...[
                Row(children: [
                  Expanded(
                    child: TextField(controller: member.relation, maxLength: 40, decoration: const InputDecoration(hintText: '관계 (예: 아버지)', counterText: '', isDense: true)),
                  ),
                  const SizedBox(width: 8),
                  DropdownButton<String>(
                    value: member.gender,
                    items: const [
                      DropdownMenuItem(value: '', child: Text('성별')),
                      DropdownMenuItem(value: '남성', child: Text('남성')),
                      DropdownMenuItem(value: '여성', child: Text('여성')),
                    ],
                    onChanged: (value) => setState(() => member.gender = value ?? ''),
                  ),
                ]),
                const SizedBox(height: 6),
                TextField(
                  controller: member.conditions,
                  maxLength: 300,
                  decoration: const InputDecoration(hintText: '병력·질환 (예: 고혈압, 당뇨)', counterText: '', isDense: true),
                ),
                const SizedBox(height: 12),
              ],
              Align(
                alignment: Alignment.centerRight,
                child: QuietButton('가족 추가', onPressed: members.length >= 20 ? null : () => setState(() => members.add(_Member()))),
              ),
            ],
            LabeledField(label: '궁금한 점 (선택)', controller: concern, maxLength: 300),
            FormFooter(note: '입력한 내용은 상담 응답을 만드는 데만 쓰고 저장하지 않습니다.', actions: [SaveButton('상담 받기', onPressed: busy ? null : submit)]),
            if (busy) const Padding(padding: EdgeInsets.only(top: 12), child: Text('상담 내용을 만드는 중…')),
            if (advice != null) ...[
              const Divider(height: 24),
              Text('${advice!['advice'] ?? ''}', style: const TextStyle(height: 1.55)),
              const SizedBox(height: 8),
              Text('${advice!['disclaimer'] ?? ''}', style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
            ],
          ]),
        ]);
      },
    );
  }
}

/// 공지(웹 services.js notices): 공지사항 · 관리자 공지 작성(관리자 키 입력 시 삭제 버튼).
class NoticesView extends StatefulWidget {
  const NoticesView({super.key});

  @override
  State<NoticesView> createState() => _NoticesViewState();
}

class _NoticesViewState extends State<NoticesView> {
  final key = TextEditingController();
  final title = TextEditingController();
  final body = TextEditingController();
  final loader = GlobalKey<LoaderState>();

  @override
  void dispose() {
    key.dispose();
    title.dispose();
    body.dispose();
    super.dispose();
  }

  Future<void> post() async {
    if (key.text.isEmpty || body.text.trim().isEmpty) return;
    final ok = await attempt(
      context,
      () => context.read<AppSession>().api.post('/notices', {
        if (title.text.trim().isNotEmpty) 'title': title.text.trim(),
        'body': body.text.trim(),
      }, {'x-admin-key': key.text}),
    );
    if (!ok || !mounted) return;
    toast(context, '공지를 올렸습니다.');
    title.clear();
    body.clear();
    loader.currentState?.reload();
  }

  Future<void> remove(Map notice) async {
    final ok = await attempt(context, () => context.read<AppSession>().api.delete('/notices/${notice['id']}', headers: {'x-admin-key': key.text}));
    if (!ok || !mounted) return;
    toast(context, '공지를 삭제했습니다.');
    loader.currentState?.reload();
  }

  @override
  Widget build(BuildContext context) {
    return Loader<List<Map>>(
      key: loader,
      load: () async => ((await context.read<AppSession>().api.get('/notices') as Map)['notices'] as List).cast<Map>(),
      builder: (context, notices, _) => WorkspaceList(children: [
        Section(title: '공지사항', trailing: CountChip('${notices.length}'), padding: false, children: [
          if (notices.isEmpty) const EmptyHint('공지가 없습니다.'),
          for (final notice in notices)
            ListTile(
              title: Text('${notice['title'] ?? '공지'}', style: const TextStyle(fontWeight: FontWeight.w600)),
              subtitle: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(longDate(notice['createdAt']), style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
                const SizedBox(height: 2),
                Text('${notice['body'] ?? ''}'),
              ]),
              trailing: key.text.isEmpty ? null : QuietButton('삭제', danger: true, onPressed: () => remove(notice)),
            ),
        ]),
        Section(title: '관리자 공지 작성', children: [
          LabeledField(label: '관리자 키', controller: key, obscure: true, onChanged: (_) => setState(() {})),
          LabeledField(label: '제목 (선택)', controller: title, maxLength: 60),
          LabeledField(label: '내용', controller: body, maxLength: 1000, maxLines: 5),
          FormFooter(
            note: '관리자 키는 저장하지 않고 이 요청에만 씁니다. 키를 입력하면 목록에서 삭제도 할 수 있습니다.',
            actions: [SaveButton('공지 올리기', onPressed: post)],
          ),
        ]),
      ]),
    );
  }
}

/// 결제(웹 services.js payments): 결제 시험 · 결제 내역.
class PaymentsView extends StatefulWidget {
  const PaymentsView({super.key});

  @override
  State<PaymentsView> createState() => _PaymentsViewState();
}

class _PaymentsViewState extends State<PaymentsView> {
  final loader = GlobalKey<LoaderState>();
  bool paying = false;

  /// 포트원 결제창은 연동 키가 있을 때만(운영 설정 필요). 키가 없는 개발 서버는 시험 승인.
  Future<void> payTest() async {
    final api = context.read<AppSession>().api;
    setState(() => paying = true);
    await guard(context, () async {
      final prepared = await api.post('/payments/prepare', {'itemType': 'test_charge'}) as Map;
      if (prepared['configured'] == true) {
        if (mounted) toast(context, '포트원 결제창 연동은 운영 설정 후 열립니다. 결제 대기 건이 만들어졌습니다.');
      } else {
        final verified = await api.post('/payments/verify', {'paymentId': prepared['paymentId']}) as Map;
        if (mounted) toast(context, '시험 결제: ${_paymentStatus[verified['status']] ?? verified['status']}');
      }
    });
    if (mounted) setState(() => paying = false);
    loader.currentState?.reload();
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    return Loader<(Map, List<Map>)>(
      key: loader,
      load: () async {
        final results = await Future.wait([api.get('/payments/config'), api.get('/payments')]);
        return (results[0] as Map, (results[1] as List).cast<Map>());
      },
      builder: (context, data, _) {
        final (config, payments) = data;
        return WorkspaceList(children: [
          Section(title: '결제 시험', children: [
            FactRow('결제 연동', config['configured'] == true ? '포트원 연결됨' : '미설정(개발 서버는 시험 승인)'),
            const FactRow('시험 품목', '결제 테스트 (1,000원)'),
            const SizedBox(height: 8),
            FormFooter(
              note: '금액은 서버가 정합니다. 결제창은 포트원 연동이 설정된 서버에서만 열립니다.',
              actions: [SaveButton('1,000원 결제 시험', onPressed: paying ? null : payTest)],
            ),
          ]),
          Section(title: '결제 내역', trailing: CountChip('${payments.length}'), padding: false, children: [
            if (payments.isEmpty) const EmptyHint('결제 내역이 없습니다.'),
            for (final payment in payments)
              ListTile(
                title: Text('${payment['orderName']}', style: const TextStyle(fontWeight: FontWeight.w500)),
                subtitle: Text(
                  '${dateTimeShort(payment['createdAt'])} · ${_won(payment['amount'])}원 · ${_paymentStatus[payment['status']] ?? payment['status']}',
                ),
              ),
          ]),
        ]);
      },
    );
  }

  static String _won(dynamic amount) {
    final text = '${(amount as num?)?.toInt() ?? 0}';
    return text.replaceAllMapped(RegExp(r'\B(?=(\d{3})+(?!\d))'), (_) => ',');
  }
}
