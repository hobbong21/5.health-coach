import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/kit.dart';
import '../shell/messenger_controller.dart';
import 'care_views.dart';
import 'guardian_view.dart';
import 'home_chat.dart';
import 'relations_view.dart';
import 'services_view.dart';

/// 건강 홈(2026-12-10 소유자 결정): 개인 건강정보와 가족 건강 관리를 한눈에.
/// 서버에 있는 사실만 보여 준다. 유전체 분석·생활 데이터는 아직 서버에 없어 '연동 예정'으로만 표시하고 수치를 만들지 않는다.
class HomeView extends StatelessWidget {
  const HomeView({super.key});

  @override
  Widget build(BuildContext context) {
    final session = context.read<AppSession>();
    // 닥터 메시지가 실시간으로 오면 다시 불러온다.
    final version = context.select<MessengerController, int>((chats) => chats.doctorVersion);
    return Loader<(Map?, List<Map>, List<Map>, Set<String>, Map, Map)>(
      key: ValueKey('home$version'),
      load: () async {
        final results = await Future.wait([
          session.api.get('/health'),
          session.api.get('/relations/me?kind=family'),
          session.api.get('/health/family'),
          session.api.get('/health/shares'),
          session.api.get('/consultant'),
          session.api.get('/care/today'),
        ]);
        final relations = results[1];
        final list = (relations is List ? relations : (relations as Map)['relations'] as List? ?? const []).cast<Map>();
        return (
          (results[0] as Map)['health'] as Map?,
          list.where((relation) => !['revoked', 'rejected'].contains(relation['status'])).toList(),
          ((results[2] as Map)['members'] as List).cast<Map>(),
          {for (final share in ((results[3] as Map)['shares'] as List).cast<Map>()) '${share['userId']}'},
          results[4] as Map,
          results[5] as Map,
        );
      },
      builder: (context, data, _) {
        final (health, family, shared, sharing, consultant, today) = data;
        return WorkspaceList(children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 20, 20, 4),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('${session.displayName.isEmpty ? '' : '${session.displayName}님, '}안녕하세요',
                  style: TextStyle(fontSize: 14, color: context.gp.secondaryText)),
              const SizedBox(height: 4),
              const Text('오늘의 가족 건강', style: TextStyle(fontSize: 24, fontWeight: FontWeight.w600)),
            ]),
          ),
          // CTA 순서(2026-12-11): 위험 알림 → 닥터 → 오늘 할 일 → 가족 지키기 → 가족 건강 → 내 정보.
          const _AlertBanner(),
          const _TodayNotice(),
          HomeDoctorChat(consultant: consultant, family: family, shared: shared),
          _Today(today: today),
          const GuardianSummaryCard(),
          _FamilyHealth(members: shared, family: family),
          _Family(family: family),
          _Sharing(family: family, sharing: sharing),
          _MyHealth(health: health),
          _Emergency(health: health),
          const _Upcoming(),
        ]);
      },
    );
  }
}

String _v(Map? health, String key) => '${health?[key] ?? ''}'.trim();

void _openHealthcare(BuildContext context, String tab) {
  HealthcareView.tab = tab;
  context.read<MessengerController>().setView('healthcare');
}

class _Stat extends StatelessWidget {
  const _Stat(this.label, this.value);
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) => Expanded(
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(color: context.gp.secondaryBg, borderRadius: BorderRadius.circular(12)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(label, style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
            const SizedBox(height: 2),
            Text(value.isEmpty ? '—' : value, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w600), maxLines: 1, overflow: TextOverflow.ellipsis),
          ]),
        ),
      );
}

class _MyHealth extends StatelessWidget {
  const _MyHealth({required this.health});
  final Map? health;

  @override
  Widget build(BuildContext context) {
    final empty = health == null || ['blood', 'height', 'weight', 'allergy', 'meds', 'cond'].every((key) => _v(health, key).isEmpty);
    final height = _v(health, 'height');
    final weight = _v(health, 'weight');
    return Section(
      title: '내 건강정보',
      trailing: health?['updatedAt'] != null ? CountChip('${dateTimeShort(health!['updatedAt'])} 저장') : null,
      children: [
        if (empty) ...[
          Text('아직 입력한 건강정보가 없습니다. 혈액형·알레르기·복용약을 적어 두면 응급 상황에 보여 줄 수 있습니다.',
              style: TextStyle(color: context.gp.secondaryText, height: 1.5)),
          const SizedBox(height: 12),
          Align(alignment: Alignment.centerLeft, child: SaveButton('건강정보 입력', onPressed: () => _openHealthcare(context, 'health'))),
        ] else ...[
          Row(children: [
            _Stat('혈액형', _v(health, 'blood')),
            const SizedBox(width: 8),
            _Stat('키', height.isEmpty ? '' : '$height cm'),
            const SizedBox(width: 8),
            _Stat('몸무게', weight.isEmpty ? '' : '$weight kg'),
          ]),
          const SizedBox(height: 12),
          for (final (key, label) in const [('allergy', '알레르기'), ('meds', '복용 중인 약'), ('cond', '기저질환')])
            FactRow(label, _v(health, key).isEmpty ? '없음(입력 안 함)' : _v(health, key)),
          Align(alignment: Alignment.centerRight, child: QuietButton('수정', onPressed: () => _openHealthcare(context, 'health'))),
        ],
      ],
    );
  }
}

class _Family extends StatelessWidget {
  const _Family({required this.family});
  final List<Map> family;

  @override
  Widget build(BuildContext context) {
    final chats = context.read<MessengerController>();
    final confirmed = family.where((relation) => relation['status'] == 'confirmed').length;
    return Section(
      title: '우리 가족',
      trailing: CountChip('인증 $confirmed명'),
      children: [
        if (family.isEmpty)
          Text('아직 연결된 가족이 없습니다. 관계 네트워크에서 가족을 연결하면 가족력 상담에 쓸 수 있습니다.', style: TextStyle(color: context.gp.secondaryText, height: 1.5))
        else
          SizedBox(
            height: 92,
            child: ListView(scrollDirection: Axis.horizontal, children: [
              for (final relation in family)
                InkWell(
                  borderRadius: BorderRadius.circular(12),
                  onTap: () {
                    RelationsView.tab = 'family';
                    chats.setView('relations');
                  },
                  child: SizedBox(
                    width: 72,
                    child: Column(children: [
                      Stack(clipBehavior: Clip.none, children: [
                        Avatar(name: '${(relation['to'] as Map?)?['name'] ?? '?'}', url: (relation['to'] as Map?)?['avatarUrl'] as String?, size: 48),
                        if (relation['status'] == 'confirmed')
                          Positioned(right: -3, bottom: -3, child: Container(width: 18, height: 18, decoration: BoxDecoration(color: const Color(0xFF17734F), shape: BoxShape.circle, border: Border.all(color: context.cs.surface, width: 2)), child: const Icon(Icons.check, size: 11, color: Colors.white))),
                      ]),
                      const SizedBox(height: 6),
                      Text('${(relation['to'] as Map?)?['name'] ?? '?'}', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
                      Text(relation['status'] == 'confirmed' ? relationLabel(relation) : '수락 대기',
                          maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
                    ]),
                  ),
                ),
            ]),
          ),
        const Divider(height: 24),
        Row(children: [
          Container(
            width: 40,
            height: 40,
            decoration: BoxDecoration(color: context.gp.secondaryBg, borderRadius: BorderRadius.circular(12)),
            child: Icon(Icons.diversity_3, color: context.gp.secondaryText),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              const Text('가족력 유전 위험 상담', style: TextStyle(fontWeight: FontWeight.w600)),
              Text('가족의 병력으로 살펴볼 질환과 검진 방향을 안내받습니다.', style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
            ]),
          ),
          QuietButton('상담', onPressed: () => _openHealthcare(context, 'genetics')),
        ]),
      ],
    );
  }
}

class _Emergency extends StatelessWidget {
  const _Emergency({required this.health});
  final Map? health;

  @override
  Widget build(BuildContext context) {
    final name = _v(health, 'emgName');
    final phone = _v(health, 'emgPhone');
    return Section(title: '비상 연락처', children: [
      if (name.isEmpty && phone.isEmpty)
        Row(children: [
          Expanded(child: Text('비상 연락처가 없습니다.', style: TextStyle(color: context.gp.secondaryText))),
          QuietButton('입력', onPressed: () => _openHealthcare(context, 'health')),
        ])
      else
        Row(children: [
          Avatar(name: name.isEmpty ? '?' : name, size: 44),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text([name, if (_v(health, 'emgRel').isNotEmpty) '(${_v(health, 'emgRel')})'].join(' '), style: const TextStyle(fontWeight: FontWeight.w600)),
              Text(phone.isEmpty ? '번호 없음' : phone, style: TextStyle(color: context.gp.secondaryText)),
            ]),
          ),
          if (phone.isNotEmpty)
            IconButton.filledTonal(
              tooltip: '전화 걸기',
              onPressed: () => launchUrl(Uri(scheme: 'tel', path: phone.replaceAll(RegExp(r'[^0-9+]'), ''))),
              icon: const Icon(Icons.call),
            ),
        ]),
    ]);
  }
}

/// 아직 서버에 없는 데이터: 가짜 수치 없이 '연동 예정'만 표시한다.
/// 오늘의 건강(서버 /care/today): 복약 체크 · 최근 바이탈 · 다음 예약 · 오늘 일지.
class _Today extends StatelessWidget {
  const _Today({required this.today});
  final Map today;

  void open(BuildContext context, String tab) {
    HealthcareView.tab = tab;
    context.read<MessengerController>().setView('healthcare');
  }

  @override
  Widget build(BuildContext context) {
    final meds = today['medications'] as Map;
    final vitals = {for (final vital in (today['vitals'] as List).cast<Map>()) '${vital['type']}': vital};
    final next = today['nextAppointment'] as Map?;
    final journal = today['journal'] as Map?;
    Widget tile(IconData icon, String label, String value, String tab, {String? level, String? sub}) => InkWell(
          borderRadius: BorderRadius.circular(12),
          onTap: () => open(context, tab),
          child: Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: context.gp.secondaryBg, borderRadius: BorderRadius.circular(12)),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Icon(icon, size: 18, color: context.gp.secondaryText),
                const SizedBox(width: 6),
                Expanded(child: Text(label, style: TextStyle(fontSize: 13, color: context.gp.secondaryText))),
              ]),
              const SizedBox(height: 4),
              Text(value, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600)),
              if (sub != null) Text(sub, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12, color: level == null ? context.gp.secondaryText : levelColor(context, level))),
            ]),
          ),
        );
    Map? assessment(String type) => vitals[type]?['assessment'] as Map?;
    return Section(title: '오늘의 건강', trailing: CountChip('${today['date']}'), children: [
      LayoutBuilder(builder: (context, constraints) {
        final columns = constraints.maxWidth > 560 ? 4 : 2;
        final width = (constraints.maxWidth - (columns - 1) * 8) / columns;
        return Wrap(spacing: 8, runSpacing: 8, children: [
          SizedBox(
            width: width,
            child: tile(Icons.medication_outlined, '복약', meds['total'] == 0 ? '약 없음' : '${meds['taken']}/${meds['total']} 체크', 'meds',
                level: (meds['missed'] as num) > 0 ? 'caution' : null, sub: (meds['missed'] as num) > 0 ? '시각 지난 약 ${meds['missed']}회' : null),
          ),
          SizedBox(
            width: width,
            child: tile(Icons.favorite_border, '혈압', vitals['bp'] == null ? '기록 없음' : vitalValue(vitals['bp']!), 'vitals',
                level: assessment('bp')?['level'] as String?, sub: assessment('bp')?['label'] as String?),
          ),
          SizedBox(
            width: width,
            child: tile(Icons.bloodtype_outlined, '혈당', vitals['glucose'] == null ? '기록 없음' : '${vitalValue(vitals['glucose']!)} mg/dL', 'vitals',
                level: assessment('glucose')?['level'] as String?, sub: assessment('glucose')?['label'] as String?),
          ),
          SizedBox(
            width: width,
            child: next != null
                ? tile(Icons.event_available, '다음 예약', dateTimeShort(next['at']), 'appointments', sub: '${next['hospital']}')
                : tile(Icons.edit_note, '건강 일지', journal == null ? '오늘 아직 안 씀' : '오늘 기록함', 'journal',
                    sub: journal?['condition'] == null ? null : '컨디션 ${journal!['condition']}/5'),
          ),
        ]);
      }),
      // 오늘 할 일: 주 행동 1개(파란 채움) + 보조 1개(글자 버튼). 시각 지난 약이 있으면 복약 체크가 주 행동.
      Padding(
        padding: const EdgeInsets.only(top: 12),
        child: Builder(builder: (context) {
          final medsFirst = (meds['missed'] as num) > 0;
          final medsButton = medsFirst
              ? FilledButton.icon(onPressed: () => open(context, 'meds'), icon: const Icon(Icons.check_circle_outline, size: 18), label: const Text('복약 체크하기'))
              : TextButton.icon(onPressed: () => open(context, 'meds'), icon: const Icon(Icons.check_circle_outline, size: 18), label: const Text('복약 체크하기'));
          final bpButton = !medsFirst
              ? FilledButton.icon(onPressed: () => _recordBp(context), icon: const Icon(Icons.favorite_border, size: 18), label: const Text('혈압 기록하기'))
              : TextButton.icon(onPressed: () => _recordBp(context), icon: const Icon(Icons.favorite_border, size: 18), label: const Text('혈압 기록하기'));
          return Row(children: medsFirst ? [Expanded(child: medsButton), const SizedBox(width: 8), Expanded(child: bpButton)] : [Expanded(child: bpButton), const SizedBox(width: 8), Expanded(child: medsButton)]);
        }),
      ),
    ]);
  }

  Future<void> _recordBp(BuildContext context) async {
    final chats = context.read<MessengerController>();
    if (await showVitalEntry(context, initial: 'bp') != null) chats.refreshDoctor();
  }
}

/// 오늘의 공지: 오늘 올라온 공지(없으면 가장 최근 공지)를 홈 맨 위에. 공지가 하나도 없으면 숨김.
class _TodayNotice extends StatefulWidget {
  const _TodayNotice();

  @override
  State<_TodayNotice> createState() => _TodayNoticeState();
}

class _TodayNoticeState extends State<_TodayNotice> {
  late final Future<List> notices = context.read<AppSession>().api.get('/notices').then((value) => (value as Map)['notices'] as List).catchError((_) => <dynamic>[]);

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<List>(
      future: notices,
      builder: (context, snapshot) {
        final notices = (snapshot.data ?? const []).cast<Map>();
        if (notices.isEmpty) return const SizedBox.shrink();
        final now = DateTime.now();
        bool isToday(Map notice) {
          final at = DateTime.tryParse('${notice['createdAt']}')?.toLocal();
          return at != null && at.year == now.year && at.month == now.month && at.day == now.day;
        }
        final today = notices.where(isToday).toList();
        final shown = today.isNotEmpty ? today.first : notices.first;
        return Padding(
          padding: const EdgeInsets.fromLTRB(12, 12, 12, 0),
          child: Material(
            color: context.cs.surface,
            borderRadius: BorderRadius.circular(12),
            child: InkWell(
              borderRadius: BorderRadius.circular(12),
              onTap: () => context.read<MessengerController>().setView('notices'),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Icon(Icons.campaign_outlined, color: context.gp.secondaryText),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Row(children: [
                        Text(today.isNotEmpty ? '오늘의 공지' : '최근 공지', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: context.gp.secondaryText)),
                        if (today.length > 1) Text('  외 ${today.length - 1}건', style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
                        if (today.isEmpty) Text('  ${dateText(shown['createdAt'])}', style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
                      ]),
                      const SizedBox(height: 2),
                      if ('${shown['title'] ?? ''}'.isNotEmpty) Text('${shown['title']}', style: const TextStyle(fontWeight: FontWeight.w600)),
                      Text('${shown['body']}', maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
                    ]),
                  ),
                  Icon(Icons.chevron_right, color: context.gp.secondaryText),
                ]),
              ),
            ),
          ),
        );
      },
    );
  }
}

/// 안 읽은 안심 케어 위험 알림이 있으면 홈 맨 위에 빨간 띠(누르면 위험 알림).
class _AlertBanner extends StatelessWidget {
  const _AlertBanner();

  @override
  Widget build(BuildContext context) {
    final unread = context.select<MessengerController, int>((chats) => chats.monitorUnread);
    if (unread == 0) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 12, 12, 0),
      child: Material(
        color: alertRed,
        borderRadius: BorderRadius.circular(12),
        child: InkWell(
          borderRadius: BorderRadius.circular(12),
          onTap: () {
            GuardianView.tab = 'alerts';
            context.read<MessengerController>().setView('guardian');
          },
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
            child: Row(children: [
              const Icon(Icons.warning_amber_rounded, color: Colors.white),
              const SizedBox(width: 10),
              Expanded(child: Text('가족 위험 알림 $unread건 · 지금 확인하세요', style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w600))),
              const Icon(Icons.chevron_right, color: Colors.white),
            ]),
          ),
        ),
      ),
    );
  }
}

class _Upcoming extends StatelessWidget {
  const _Upcoming();

  @override
  Widget build(BuildContext context) {
    Widget row(IconData icon, String title, String text) => Padding(
          padding: const EdgeInsets.symmetric(vertical: 6),
          child: Row(children: [
            Icon(icon, color: context.gp.secondaryText),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
                Text(text, style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
              ]),
            ),
            const CountChip('연동 예정'),
          ]),
        );
    return Section(title: '준비 중인 건강 데이터', children: [
      row(Icons.biotech_outlined, '유전체 분석', '분석 결과를 연결하면 가족 간 유전 위험을 함께 볼 수 있습니다.'),
      row(Icons.watch_outlined, '웨어러블 자동 연동', '걸음 수·수면·심박을 기기에서 자동으로 가져오는 기능을 준비하고 있습니다. 지금은 바이탈·건강 일지에 직접 기록할 수 있습니다.'),
    ]);
  }
}

String _nameOf(Map relation) => '${(relation['to'] as Map?)?['name'] ?? '?'}';
String _idOf(Map relation) => '${(relation['to'] as Map?)?['id'] ?? ''}';

/// 나에게 건강정보를 공유한 가족(서버 /health/family). 공유한 사람이 고른 항목만 온다.
class _FamilyHealth extends StatelessWidget {
  const _FamilyHealth({required this.members, required this.family});
  final List<Map> members;
  final List<Map> family;

  @override
  Widget build(BuildContext context) {
    return Section(
      title: '가족 건강정보',
      trailing: CountChip('공유받음 ${members.length}명'),
      children: [
        if (members.isEmpty)
          Text('아직 나에게 건강정보를 공유한 가족이 없습니다. 가족이 공유를 켜면 여기에 보입니다.', style: TextStyle(color: context.gp.secondaryText, height: 1.5)),
        for (final (index, member) in members.indexed) ...[
          if (index > 0) const Divider(height: 24),
          _MemberHealth(member: member, label: family.where((relation) => _idOf(relation) == '${(member['user'] as Map)['id']}').map(relationLabel).firstOrNull),
        ],
      ],
    );
  }
}

class _MemberHealth extends StatelessWidget {
  const _MemberHealth({required this.member, this.label});
  final Map member;
  final String? label;

  @override
  Widget build(BuildContext context) {
    final user = member['user'] as Map;
    final health = member['health'] as Map?;
    String value(String key) => '${health?[key] ?? ''}'.trim();
    final body = [
      [if (value('height').isNotEmpty) '${value('height')} cm', if (value('weight').isNotEmpty) '${value('weight')} kg'].join(' · '),
    ].where((text) => text.isNotEmpty);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Row(children: [
        Avatar(name: '${user['name'] ?? '?'}', url: user['avatar'] as String?, size: 40),
        const SizedBox(width: 12),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text([user['name'] ?? '?', ?label].join(' · '), style: const TextStyle(fontWeight: FontWeight.w600)),
            Text(health == null ? '건강정보를 아직 입력하지 않았습니다.' : '${dateTimeShort(health['updatedAt'])} 저장',
                style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
          ]),
        ),
        if (value('blood').isNotEmpty)
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
            decoration: BoxDecoration(color: context.gp.danger.withValues(alpha: .1), borderRadius: BorderRadius.circular(12)),
            child: Text(value('blood'), style: TextStyle(fontWeight: FontWeight.w600, color: context.gp.danger)),
          ),
      ]),
      if (health != null) ...[
        const SizedBox(height: 8),
        ...body.map((text) => FactRow('신체', text)),
        for (final (key, name) in const [('allergy', '알레르기'), ('meds', '복용 중인 약'), ('cond', '기저질환')])
          if (value(key).isNotEmpty) FactRow(name, value(key)),
      ],
    ]);
  }
}

/// 내 건강정보를 어느 가족에게 보여 줄지(수락된 가족만 고를 수 있다).
class _Sharing extends StatefulWidget {
  const _Sharing({required this.family, required this.sharing});
  final List<Map> family;
  final Set<String> sharing;

  @override
  State<_Sharing> createState() => _SharingState();
}

class _SharingState extends State<_Sharing> {
  late final sharing = {...widget.sharing};
  final busy = <String>{};

  Future<void> toggle(String id, bool on) async {
    setState(() => busy.add(id));
    final ok = await attempt(context, () => context.read<AppSession>().api.put('/health/shares/$id', {'share': on}));
    if (!mounted) return;
    setState(() {
      busy.remove(id);
      if (ok) on ? sharing.add(id) : sharing.remove(id);
    });
  }

  @override
  Widget build(BuildContext context) {
    final confirmed = widget.family.where((relation) => relation['status'] == 'confirmed' && _idOf(relation).isNotEmpty).toList();
    return Section(
      title: '내 건강정보 공유',
      trailing: CountChip('${sharing.length}명에게 공유 중'),
      children: [
        if (confirmed.isEmpty)
          Text('수락된 가족이 없어 공유할 사람이 없습니다.', style: TextStyle(color: context.gp.secondaryText))
        else
          for (final relation in confirmed)
            Row(children: [
              Avatar(name: _nameOf(relation), url: (relation['to'] as Map?)?['avatarUrl'] as String?, size: 36),
              const SizedBox(width: 12),
              Expanded(child: Text('${_nameOf(relation)} · ${relationLabel(relation)}', style: const TextStyle(fontWeight: FontWeight.w500))),
              Switch(
                value: sharing.contains(_idOf(relation)),
                onChanged: busy.contains(_idOf(relation)) ? null : (on) => toggle(_idOf(relation), on),
              ),
            ]),
        const SizedBox(height: 4),
        Text('공유를 켠 가족에게만 혈액형·성별·키·몸무게·알레르기·복용약·기저질환이 보입니다. 생년월일과 비상 연락처는 공유하지 않습니다. 가족 관계를 끊으면 공유도 바로 멈춥니다.',
            style: TextStyle(fontSize: 13, height: 1.5, color: context.gp.secondaryText)),
      ],
    );
  }
}

