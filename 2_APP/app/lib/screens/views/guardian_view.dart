// 안심 케어(월 5,500원 정액): 관계 네트워크의 부모님 · 자녀 · 위험 질환이 있는 사람을 서로 동의해 모니터링한다.
// 보호자(구독자)는 대상자의 최근 위치 · 움직임 · 건강 수치를 보고, 위험 신호를 실시간으로 받는다.
// 대상자는 요청을 수락해야만 연결되고, 위치 · 건강 · 알림 공유를 따로 켜고 끄며 언제든 끊을 수 있다.
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/format.dart';
import '../../core/location_report.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/kit.dart';
import '../shell/messenger_controller.dart';
import 'care_cards.dart';
import 'care_views.dart' show levelColor;
import 'guardian_family.dart';

const _reasons = {'parent': '부모님', 'child': '자녀', 'condition': '위험 질환', 'other': '기타'};
String _won(dynamic value) => won(value);
const _alertLevel = {'critical': 'high', 'warning': 'caution', 'info': 'normal'};

String _ago(String? iso) {
  if (iso == null) return '기록 없음';
  final diff = DateTime.now().difference(DateTime.parse(iso).toLocal());
  if (diff.inMinutes < 1) return '방금';
  if (diff.inMinutes < 60) return '${diff.inMinutes}분 전';
  if (diff.inHours < 24) return '${diff.inHours}시간 전';
  return '${diff.inDays}일 전';
}

class GuardianView extends StatefulWidget {
  const GuardianView({super.key});

  /// 다른 화면(알림 배너 등)이 열 탭을 정해 두는 값.
  static String tab = 'watch';

  @override
  State<GuardianView> createState() => _GuardianViewState();
}

class _GuardianViewState extends State<GuardianView> {
  late String tab;
  int version = 0;

  @override
  void initState() {
    super.initState();
    // late 초기값으로 두면 아래에서 지운 뒤에 읽혀 늘 기본 탭이 열린다. 먼저 읽고 지운다.
    tab = GuardianView.tab;
    GuardianView.tab = 'watch';
  }

  @override
  Widget build(BuildContext context) {
    final alerts = context.select<MessengerController, int>((chats) => chats.monitorUnread);
    // 실시간 알림 · 위치가 오면 다시 불러온다.
    final live = context.select<MessengerController, int>((chats) => chats.monitorVersion);
    return Column(children: [
      PillTabs(
        items: const [('watch', '내가 지켜보는 가족'), ('alerts', '위험 알림'), ('me', '나를 지켜보는 사람')],
        selected: tab,
        badges: {'alerts': alerts},
        onSelect: (value) => setState(() => tab = value),
      ),
      Expanded(
        child: switch (tab) {
          'alerts' => _Alerts(key: ValueKey('alerts$live')),
          'me' => const _Watchers(key: ValueKey('me')),
          _ => _Watch(key: ValueKey('watch$live$version'), onChanged: () => setState(() => version += 1)),
        },
      ),
    ]);
  }
}

// ---------- 보호자: 구독 · 대상자 ----------
class _Watch extends StatefulWidget {
  const _Watch({super.key, required this.onChanged});
  final VoidCallback onChanged;

  @override
  State<_Watch> createState() => _WatchState();
}

class _WatchState extends State<_Watch> {
  final loader = GlobalKey<LoaderState>();
  bool paying = false;

  Future<void> subscribe([String itemType = 'monitor_monthly']) async {
    final api = context.read<AppSession>().api;
    setState(() => paying = true);
    await guard(context, () async {
      final prepared = await api.post('/payments/prepare', {'itemType': itemType}) as Map;
      if (prepared['configured'] == true) {
        if (mounted) toast(context, '포트원 결제창 연동은 운영 설정 후 열립니다. 결제 대기 건이 만들어졌습니다.');
      } else {
        final verified = await api.post('/payments/verify', {'paymentId': prepared['paymentId']}) as Map;
        if (mounted) toast(context, verified['status'] == 'paid' ? '안심 케어 기간을 늘렸습니다(개발 서버 시험 승인).' : '결제를 확인하지 못했습니다.');
      }
    });
    if (mounted) setState(() => paying = false);
    widget.onChanged();
  }

  Future<void> trial() async {
    final api = context.read<AppSession>().api;
    setState(() => paying = true);
    final ok = await attempt(context, () => api.post('/monitor/trial', {}));
    if (mounted) {
      setState(() => paying = false);
      if (ok) toast(context, '14일 무료 체험을 시작했습니다. 부모님께 모니터링 요청을 보내 보세요.');
    }
    widget.onChanged();
  }

  Future<void> cancel() async {
    if (!await confirm(context, '구독 해지', '남은 기간이 끝나면 모니터링과 알림이 멈춥니다. 해지할까요?', action: '해지', danger: true)) return;
    if (!mounted) return;
    if (await attempt(context, () => context.read<AppSession>().api.post('/monitor/cancel', {}))) widget.onChanged();
  }

  Future<void> invite(List<Map> candidates, Set<String> already) async {
    final choices = candidates.where((person) => !already.contains('${person['id']}')).toList();
    if (choices.isEmpty) {
      toast(context, '관계 네트워크에서 서로 수락한 사람이 더 없습니다.');
      return;
    }
    String? memberId;
    var reason = 'parent';
    final condition = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, setState) => AlertDialog(
          title: const Text('모니터링 요청'),
          content: SizedBox(
            width: 380,
            child: SingleChildScrollView(
              child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                const Text('대상자가 수락해야 연결됩니다. 대상자는 위치 · 건강 · 알림 공유를 직접 정합니다.', style: TextStyle(fontSize: 13)),
                const SizedBox(height: 12),
                DropdownButtonFormField<String>(
                  initialValue: memberId,
                  decoration: const InputDecoration(labelText: '대상자(관계 네트워크)'),
                  items: [for (final person in choices) DropdownMenuItem(value: '${person['id']}', child: Text('${person['name']}'))],
                  onChanged: (value) => setState(() => memberId = value),
                ),
                const SizedBox(height: 12),
                Wrap(spacing: 6, runSpacing: 6, children: [
                  for (final entry in _reasons.entries)
                    ChoiceChip(label: Text(entry.value), selected: reason == entry.key, onSelected: (_) => setState(() => reason = entry.key)),
                ]),
                if (reason == 'condition')
                  LabeledField(label: '질환(선택)', controller: condition, maxLength: 60, hint: '예: 심부전, 뇌전증, 당뇨'),
              ]),
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('취소')),
            FilledButton(onPressed: memberId == null ? null : () => Navigator.pop(context, true), child: const Text('요청 보내기')),
          ],
        ),
      ),
    );
    if (ok != true || memberId == null || !mounted) return;
    final body = {'memberId': memberId, 'reason': reason, if (condition.text.trim().isNotEmpty) 'condition': condition.text.trim()};
    if (await attempt(context, () => context.read<AppSession>().api.post('/monitor/invites', body)) && mounted) {
      toast(context, '요청을 보냈습니다. 대상자가 수락하면 모니터링이 시작됩니다.');
      widget.onChanged();
    }
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    return Loader<(Map, Map)>(
      key: loader,
      load: () async {
        final results = await Future.wait([api.get('/monitor/plan'), api.get('/monitor/members')]);
        return (results[0] as Map, results[1] as Map);
      },
      builder: (context, data, reload) {
        final (planData, membersData) = data;
        final plan = planData['plan'] as Map;
        final sub = planData['subscription'] as Map;
        final active = sub['active'] == true;
        final members = (membersData['members'] as List).cast<Map>();
        final candidates = (membersData['candidates'] as List).cast<Map>();
        final invites = ((planData['familyInvites'] as List?) ?? const []).cast<Map>();
        final owner = sub['role'] == 'owner';
        return WorkspaceList(children: [
          if (invites.isNotEmpty) FamilyInvites(invites: invites, onChanged: widget.onChanged),
          if (active) const DigestCard(),
          if (!active) _PlanCard(plan: plan, sub: sub, paying: paying, onSubscribe: subscribe, onTrial: trial),
          if (active)
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 12, 12, 0),
              child: ResultCard(
                title: sub['trial'] == true ? '안심 케어 무료 체험 중' : owner ? '안심 케어 구독 중' : '${sub['ownerName']}님과 함께 지키는 중',
                icon: Icons.verified_user_outlined,
                value: '${members.where((member) => member['status'] == 'active').length}명 모니터링',
                detail: '${dateText(sub['currentPeriodEnd'])}까지${sub['trial'] == true ? '' : ' · 월 ${_won(plan['price'])}원'}${sub['cancelAtPeriodEnd'] == true ? ' · 기간 끝나면 해지' : ''}',
                status: '최대 ${plan['maxMembers']}명',
                level: 'normal',
                action: '대상자 추가',
                onTap: () => invite(candidates, {for (final member in members) '${member['memberId']}'}),
              ),
            ),
          if (members.isNotEmpty)
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 12, 12, 0),
              child: CardGrid(minWidth: 300, children: [for (final member in members) _MemberCard(member: member, subscribed: active, onChanged: reload)]),
            ),
          if (active && members.isEmpty) const EmptyHint('아직 모니터링 중인 사람이 없습니다. 위 카드를 눌러 부모님 · 자녀에게 요청을 보내세요.', icon: Icons.family_restroom),
          if (active) FamilyPlanCard(planData: planData, candidates: candidates, onPay: subscribe, onChanged: widget.onChanged),
          if (active && owner && sub['trial'] != true)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
              child: Align(alignment: Alignment.centerLeft, child: QuietButton(sub['cancelAtPeriodEnd'] == true ? '해지 예약됨' : '구독 해지', danger: true, onPressed: sub['cancelAtPeriodEnd'] == true ? null : cancel)),
            ),
          Footnote('${plan['promise']} 위험 알림은 진단이 아닙니다. 기준: 혈압 180/120 이상, 혈당 70 미만 · 300 이상, 산소포화도 90% 미만, 심박 40 미만 · 130 이상, 체온 39℃ 이상, 긴급 도움 요청 · 안부 체크 \'도움이 필요해요\', 정한 시간 동안 신호 · 안부 답 없음, 배터리 15% 이하. 응급 상황은 119에 먼저 신고하세요.'),
        ]);
      },
    );
  }
}

class _PlanCard extends StatelessWidget {
  const _PlanCard({required this.plan, required this.sub, required this.paying, required this.onSubscribe, required this.onTrial});
  final Map plan;
  final Map sub;
  final bool paying;
  final void Function([String itemType]) onSubscribe;
  final VoidCallback onTrial;

  @override
  Widget build(BuildContext context) {
    final features = (plan['features'] as List).cast<String>();
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 12, 12, 0),
      child: Container(
        padding: const EdgeInsets.all(20),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(16),
          color: context.gp.fill,
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Row(children: [
            Icon(Icons.shield_outlined, color: Colors.white),
            SizedBox(width: 8),
            Text('안심 케어', style: TextStyle(color: Colors.white, fontSize: 18, fontWeight: FontWeight.w600)),
          ]),
          const SizedBox(height: 6),
          Text('${plan['tagline']}', style: const TextStyle(color: Colors.white, fontSize: 14, fontWeight: FontWeight.w600)),
          const SizedBox(height: 14),
          Text.rich(TextSpan(children: [
            TextSpan(text: '월 ${_won(plan['price'])}원', style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w600)),
            TextSpan(text: '  · 최대 ${plan['maxMembers']}명', style: const TextStyle(fontSize: 13)),
          ]), style: const TextStyle(color: Colors.white)),
          const SizedBox(height: 12),
          for (final feature in features)
            Padding(
              padding: const EdgeInsets.only(bottom: 4),
              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                const Icon(Icons.check_circle, color: Colors.white, size: 16),
                const SizedBox(width: 6),
                Expanded(child: Text(feature, style: const TextStyle(color: Colors.white, fontSize: 13))),
              ]),
            ),
          const SizedBox(height: 14),
          if (sub['trialUsed'] != true)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: SizedBox(
                width: double.infinity,
                child: FilledButton(
                  style: FilledButton.styleFrom(backgroundColor: Colors.white, foregroundColor: context.gp.fill, padding: const EdgeInsets.symmetric(vertical: 14)),
                  onPressed: paying ? null : onTrial,
                  child: Text('${plan['trialDays']}일 무료로 시작하기', style: const TextStyle(fontWeight: FontWeight.w600)),
                ),
              ),
            ),
          Row(children: [
            Expanded(
              child: OutlinedButton(
                style: OutlinedButton.styleFrom(foregroundColor: Colors.white, side: const BorderSide(color: Colors.white70), padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 12)),
                onPressed: paying ? null : () => onSubscribe('monitor_monthly'),
                child: Text('월 ${_won(plan['price'])}원'),
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: OutlinedButton(
                style: OutlinedButton.styleFrom(foregroundColor: Colors.white, side: const BorderSide(color: Colors.white70), padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 12)),
                onPressed: paying ? null : () => onSubscribe('${(plan['yearly'] as Map)['id']}'),
                child: FittedBox(fit: BoxFit.scaleDown, child: Text('1년 ${_won((plan['yearly'] as Map)['price'])}원 (2개월 할인)')),
              ),
            ),
          ]),
          const SizedBox(height: 8),
          Text('형제자매가 함께 쓰면 ${plan['maxCoGuardians']}명까지 추가 결제 없이 알림을 받고, 돌아가며 결제할 수 있습니다.', style: const TextStyle(color: Colors.white, fontSize: 12)),
          const SizedBox(height: 4),
          Text('${plan['promise']}', style: const TextStyle(color: Color(0xE6FFFFFF), fontSize: 12)),
        ]),
      ),
    );
  }
}

class _MemberCard extends StatelessWidget {
  const _MemberCard({required this.member, required this.subscribed, required this.onChanged});
  final Map member;
  final bool subscribed;
  final VoidCallback onChanged;

  Future<void> settings(BuildContext context) async {
    final api = context.read<AppSession>().api;
    var hours = (member['inactivityHours'] as num?)?.toInt() ?? 12;
    final checkin = member['checkin'] as Map? ?? const {};
    final times = <String>{...((checkin['times'] as List?) ?? const []).cast<String>()};
    var timeout = (checkin['timeoutMinutes'] as num?)?.toInt() ?? 60;
    final result = await showDialog<String>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, setState) => AlertDialog(
          title: Text('${member['name']}님 모니터링'),
          content: SingleChildScrollView(
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('신호 없음 알림: $hours시간 동안 위치 · 움직임 · 기기 신호가 없으면 알려 드립니다.', style: const TextStyle(fontSize: 13)),
              Slider(value: hours.toDouble(), min: 2, max: 72, divisions: 35, label: '$hours시간', onChanged: (value) => setState(() => hours = value.round())),
              const SizedBox(height: 8),
              const Text('안부 체크', style: TextStyle(fontWeight: FontWeight.w600)),
              Text('정한 시각에 ${member['name']}님께 "괜찮으세요?"를 보냅니다(하루 4번까지). 답이 없거나 "도움이 필요해요"면 알려 드립니다.${(member['share'] as Map?)?['checkin'] == false ? ' 지금은 대상자가 안부 체크를 꺼 두었습니다.' : ''}',
                  style: const TextStyle(fontSize: 13)),
              const SizedBox(height: 6),
              Wrap(spacing: 6, runSpacing: 6, children: [
                for (final time in {...const ['08:00', '12:00', '18:00', '21:00'], ...times}.toList()..sort())
                  FilterChip(
                    label: Text(time),
                    selected: times.contains(time),
                    onSelected: (on) => setState(() => on ? (times.length < 4 ? times.add(time) : null) : times.remove(time)),
                  ),
                ActionChip(
                  avatar: const Icon(Icons.add, size: 16),
                  label: const Text('다른 시각'),
                  onPressed: times.length >= 4
                      ? null
                      : () async {
                          final picked = await showTimePicker(context: context, initialTime: const TimeOfDay(hour: 10, minute: 0));
                          if (picked != null) setState(() => times.add('${two(picked.hour)}:${two(picked.minute)}'));
                        },
                ),
              ]),
              const SizedBox(height: 6),
              Text('답을 기다리는 시간: $timeout분', style: const TextStyle(fontSize: 13)),
              Slider(value: timeout.toDouble(), min: 15, max: 240, divisions: 15, label: '$timeout분', onChanged: (value) => setState(() => timeout = value.round())),
            ]),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(context, 'revoke'), child: Text('연결 끊기', style: TextStyle(color: context.gp.danger))),
            TextButton(onPressed: () => Navigator.pop(context), child: const Text('취소')),
            FilledButton(onPressed: () => Navigator.pop(context, 'save'), child: const Text('저장')),
          ],
        ),
      ),
    );
    if (!context.mounted || result == null) return;
    if (result == 'revoke' && !await confirm(context, '연결 끊기', '${member['name']}님 모니터링을 끝낼까요? 다시 하려면 새로 요청해야 합니다.', action: '끊기', danger: true)) return;
    if (!context.mounted) return;
    final body = result == 'revoke'
        ? {'revoke': true}
        : {'inactivityHours': hours, 'checkin': {'times': (times.toList()..sort()), 'timeoutMinutes': timeout}};
    if (await attempt(context, () => api.put('/monitor/links/${member['id']}', body))) onChanged();
  }

  @override
  Widget build(BuildContext context) {
    final status = '${member['status']}';
    final location = member['location'] as Map?;
    final health = ((member['health'] as List?) ?? const []).cast<Map>();
    final unread = (member['unreadAlerts'] as num?)?.toInt() ?? 0;
    final share = member['share'] as Map? ?? const {};
    final reason = '${_reasons[member['reason']] ?? ''}${member['condition'] == null ? '' : ' · ${member['condition']}'}';
    if (status != 'active' || !subscribed) {
      return ResultCard(
        title: '${member['name']}',
        icon: Icons.person_outline,
        value: status == 'pending' ? '수락 대기 중' : status == 'declined' ? '거절됨' : '구독이 끝나 멈춤',
        detail: reason,
        status: status == 'pending' ? '대기' : status == 'declined' ? '거절' : '멈춤',
        level: 'caution',
        action: '설정',
        onTap: () => settings(context),
      );
    }
    return ResultCard(
      title: '${member['name']}',
      icon: Icons.person_pin_circle_outlined,
      value: location == null ? (share['location'] == true ? '위치 기록 없음' : '위치 공유 꺼짐') : '${location['moving'] == true ? '이동 중' : '머무는 중'} · ${_ago(location['recordedAt'])}',
      detail: '$reason · 마지막 신호 ${_ago(member['lastSeenAt'])}${location?['battery'] == null ? '' : ' · 배터리 ${location!['battery']}%'}',
      status: unread > 0 ? '알림 $unread' : '정상',
      level: unread > 0 ? 'high' : 'normal',
      action: '모니터링 설정',
      onTap: () => settings(context),
      children: [
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child: Wrap(spacing: 8, runSpacing: 6, children: [
            if (member['phone'] != null)
              FilledButton.tonalIcon(
                onPressed: () => launchUrl(Uri(scheme: 'tel', path: '${member['phone']}')),
                icon: const Icon(Icons.call, size: 18),
                label: const Text('전화하기'),
              ),
            for (final checkin in ((member['checkinsToday'] as List?) ?? const []).cast<Map>())
              Chip(
                visualDensity: VisualDensity.compact,
                label: Text('${checkin['slot']} ${switch (checkin['status']) { 'ok' => '괜찮아요', 'help' => '도움 요청', 'missed' => '답 없음', _ => '답 기다림' }}'),
                side: checkin['status'] == 'help' || checkin['status'] == 'missed' ? BorderSide(color: context.gp.danger) : null,
              ),
          ]),
        ),
        if (location != null)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: OutlinedButton.icon(
              onPressed: () => launchUrl(Uri.parse('https://map.kakao.com/link/map/${Uri.encodeComponent('${member['name']}')},${location['lat']},${location['lng']}'), mode: LaunchMode.externalApplication),
              icon: const Icon(Icons.map_outlined, size: 18),
              label: Text('지도에서 보기${location['accuracy'] == null ? '' : ' (오차 ${(location['accuracy'] as num).round()}m)'}'),
            ),
          ),
        if (share['health'] == true && health.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Wrap(spacing: 6, runSpacing: 6, children: [
              for (final item in health)
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                  decoration: BoxDecoration(
                    color: context.gp.secondaryBg,
                    borderRadius: BorderRadius.circular(12),
                    border: item['level'] == 'high' || item['level'] == 'low' ? Border.all(color: levelColor(context, '${item['level']}')) : null,
                  ),
                  child: Text('${item['label']} ${item['value']}${item['unit'] == null ? '' : ' ${item['unit']}'} · ${_ago(item['measuredAt'])}', style: const TextStyle(fontSize: 13)),
                ),
            ]),
          ),
        if (share['health'] != true) Padding(padding: const EdgeInsets.only(top: 8), child: Text('건강 공유 꺼짐', style: TextStyle(fontSize: 13, color: context.gp.secondaryText))),
      ],
    );
  }
}

// ---------- 보호자: 위험 알림 + 알림 뒤 조치 ----------
// 알림마다: 바로 전화 · '확인했어요'(함께 지키는 가족 모두에게 표시) · 다른 가족에게 넘기기 · 119 · 위치 보기.
class _Alerts extends StatelessWidget {
  const _Alerts({super.key});

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    return Loader<(Map, Map)>(
      load: () async {
        final results = await Future.wait([api.get('/monitor/alerts'), api.get('/monitor/members')]);
        final data = results[0] as Map;
        if ((data['unread'] as num? ?? 0) > 0) {
          await api.put('/monitor/alerts/read', {});
          if (context.mounted) context.read<MessengerController>().refreshMonitor();
        }
        return (data, results[1] as Map);
      },
      builder: (context, loaded, reload) {
        final (data, membersData) = loaded;
        final alerts = (data['alerts'] as List).cast<Map>();
        final members = {for (final member in (membersData['members'] as List).cast<Map>()) '${member['memberId']}': member};
        return WorkspaceList(children: [
          if (alerts.isEmpty) const EmptyHint('받은 위험 알림이 없습니다.', icon: Icons.notifications_none),
          for (final alert in alerts)
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 10, 12, 0),
              child: _AlertCard(alert: alert, member: members['${alert['memberId']}'], onChanged: reload),
            ),
          const Footnote('응급(의식 저하 · 호흡곤란 · 가슴 통증)이면 119에 먼저 신고하세요. \'확인했어요\'를 누르면 함께 지키는 가족에게 누가 확인했는지 보입니다.'),
        ]);
      },
    );
  }
}

class _AlertCard extends StatelessWidget {
  const _AlertCard({required this.alert, required this.member, required this.onChanged});
  final Map alert;
  final Map? member;
  final Future<void> Function() onChanged;

  Future<void> handoff(BuildContext context, List<Map> coWatchers) async {
    final to = await showDialog<String>(
      context: context,
      builder: (context) => SimpleDialog(
        title: const Text('누구에게 넘길까요?'),
        children: [
          for (final person in coWatchers)
            SimpleDialogOption(onPressed: () => Navigator.pop(context, '${person['id']}'), child: Text('${person['name']}님에게 확인 부탁하기')),
        ],
      ),
    );
    if (to == null || !context.mounted) return;
    if (await attempt(context, () => context.read<AppSession>().api.post('/monitor/alerts/${alert['id']}/handoff', {'toUserId': to})) && context.mounted) {
      toast(context, '넘겼습니다. 상대에게 바로 알림이 갑니다.');
    }
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    final data = alert['data'] is Map ? alert['data'] as Map : const {};
    final hasPlace = data['lat'] != null;
    final kind = '${alert['kind']}';
    final actionable = kind != 'renewal' && kind != 'checkin_late' && kind != 'battery';
    final coWatchers = ((member?['coWatchers'] as List?) ?? const []).cast<Map>();
    final phone = member?['phone'];
    return ResultCard(
      title: '${alert['title']}',
      icon: kind == 'sos' || kind == 'fall' || kind == 'checkin_help' ? Icons.sos
          : kind == 'inactivity' || kind == 'checkin_missed' ? Icons.hourglass_bottom
          : kind == 'battery' ? Icons.battery_alert
          : kind == 'renewal' ? Icons.event_repeat
          : Icons.monitor_heart_outlined,
      value: null,
      detail: '${dateTimeShort(alert['createdAt'])} · ${alert['body']}',
      status: alert['ackAt'] != null ? '확인됨' : alert['level'] == 'critical' ? '긴급' : alert['level'] == 'warning' ? '주의' : '안내',
      level: alert['ackAt'] != null ? 'normal' : _alertLevel[alert['level']] ?? 'normal',
      action: '',
      children: [
        if (alert['ackAt'] != null)
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text('${alert['ackByName']}님이 ${dateTimeShort(alert['ackAt'])}에 확인했습니다.', style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
          ),
        if (actionable || hasPlace)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Wrap(spacing: 8, runSpacing: 6, children: [
              if (actionable && phone != null)
                FilledButton.tonalIcon(onPressed: () => launchUrl(Uri(scheme: 'tel', path: '$phone')), icon: const Icon(Icons.call, size: 18), label: Text('${alert['memberName']}님께 전화')),
              if (actionable && alert['ackAt'] == null)
                FilledButton.icon(
                  onPressed: () async {
                    if (await attempt(context, () => api.post('/monitor/alerts/${alert['id']}/ack', {}))) await onChanged();
                  },
                  icon: const Icon(Icons.check, size: 18),
                  label: const Text('확인했어요'),
                ),
              if (actionable && coWatchers.isNotEmpty)
                OutlinedButton.icon(onPressed: () => handoff(context, coWatchers), icon: const Icon(Icons.forward, size: 18), label: const Text('다른 가족에게 넘기기')),
              if (hasPlace)
                OutlinedButton.icon(
                  onPressed: () => launchUrl(Uri.parse('https://map.kakao.com/link/map/${Uri.encodeComponent('${alert['memberName']}')},${data['lat']},${data['lng']}'), mode: LaunchMode.externalApplication),
                  icon: const Icon(Icons.map_outlined, size: 18),
                  label: const Text('위치 보기'),
                ),
              if (actionable && alert['level'] == 'critical')
                OutlinedButton.icon(
                  style: OutlinedButton.styleFrom(foregroundColor: context.gp.danger),
                  onPressed: () => launchUrl(Uri(scheme: 'tel', path: '119')),
                  icon: const Icon(Icons.local_hospital_outlined, size: 18),
                  label: const Text('119'),
                ),
            ]),
          ),
      ],
    );
  }
}

// ---------- 대상자: 나를 지켜보는 사람 · 긴급 도움 요청 ----------
class _Watchers extends StatefulWidget {
  const _Watchers({super.key});

  @override
  State<_Watchers> createState() => _WatchersState();
}

class _WatchersState extends State<_Watchers> {
  final loader = GlobalKey<LoaderState>();

  Future<void> respond(Map link, {required bool accept}) async {
    final api = context.read<AppSession>().api;
    var location = true;
    var health = true;
    var alerts = true;
    var consent = false;
    if (accept) {
      final ok = await showDialog<bool>(
        context: context,
        builder: (context) => StatefulBuilder(
          builder: (context, setState) => AlertDialog(
            title: Text('${link['watcherName']}님의 모니터링 요청'),
            content: SingleChildScrollView(
              child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('관계: ${_reasons[link['reason']]}${link['condition'] == null ? '' : ' · ${link['condition']}'}', style: const TextStyle(fontSize: 13)),
                const SizedBox(height: 8),
                SwitchListTile(contentPadding: EdgeInsets.zero, title: const Text('위치 · 움직임 공유'), subtitle: const Text('앱을 켜 둔 동안 최근 위치 1곳만 보냅니다'), value: location, onChanged: (value) => setState(() => location = value)),
                SwitchListTile(contentPadding: EdgeInsets.zero, title: const Text('건강 수치 공유'), subtitle: const Text('바이탈 · 워치 최신 값'), value: health, onChanged: (value) => setState(() => health = value)),
                SwitchListTile(contentPadding: EdgeInsets.zero, title: const Text('위험 알림 보내기'), subtitle: const Text('위험 수치 · 긴급 요청 · 신호 없음'), value: alerts, onChanged: (value) => setState(() => alerts = value)),
                Text('수락하면 ${link['watcherName']}님이 알림을 받았을 때 \'전화하기\'로 내 휴대폰 번호에 바로 전화할 수 있습니다. 안부 체크는 보호자가 시각을 정하면 오며, 수락한 뒤 언제든 끌 수 있습니다.',
                    style: const TextStyle(fontSize: 12)),
                if (location)
                  CheckboxListTile(
                    contentPadding: EdgeInsets.zero,
                    controlAffinity: ListTileControlAffinity.leading,
                    value: consent,
                    onChanged: (value) => setState(() => consent = value ?? false),
                    title: Text('(필수) ${link['watcherName']}님에게 내 위치정보를 제공하는 데 동의합니다. 언제든 끌 수 있습니다.', style: const TextStyle(fontSize: 13)),
                  ),
              ]),
            ),
            actions: [
              TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('취소')),
              FilledButton(onPressed: location && !consent ? null : () => Navigator.pop(context, true), child: const Text('수락')),
            ],
          ),
        ),
      );
      if (ok != true) return;
    }
    if (!mounted) return;
    final body = accept
        ? {'accept': true, 'locationConsent': consent, 'share': {'location': location, 'health': health, 'alerts': alerts}}
        : {'accept': false};
    if (await attempt(context, () => api.put('/monitor/links/${link['id']}', body)) && mounted) {
      toast(context, accept ? '수락했습니다. 위험 신호가 생기면 ${link['watcherName']}님에게 알림이 갑니다.' : '거절했습니다.');
      LocationReporter.instance.refresh(api);
      loader.currentState?.reload();
    }
  }

  Future<void> toggle(Map link, String key, bool value) async {
    final api = context.read<AppSession>().api;
    if (key == 'location' && value && !await confirm(context, '위치 공유', '${link['watcherName']}님에게 내 위치정보를 제공하는 데 동의합니다.', action: '동의')) return;
    if (!mounted) return;
    final share = {...(link['share'] as Map), key: value};
    if (await attempt(context, () => api.put('/monitor/links/${link['id']}', {'accept': true, 'locationConsent': true, 'share': share})) && mounted) {
      LocationReporter.instance.refresh(api);
      loader.currentState?.reload();
    }
  }

  Future<void> disconnect(Map link) async {
    if (!await confirm(context, '연결 끊기', '${link['watcherName']}님이 더는 내 위치 · 건강을 볼 수 없게 됩니다.', action: '끊기', danger: true)) return;
    if (!mounted) return;
    final api = context.read<AppSession>().api;
    if (await attempt(context, () => api.put('/monitor/links/${link['id']}', {'revoke': true})) && mounted) {
      LocationReporter.instance.refresh(api);
      loader.currentState?.reload();
    }
  }

  Future<void> sos() async {
    if (!await confirm(context, '긴급 도움 요청', '나를 지켜보는 가족에게 지금 바로 긴급 알림을 보냅니다. 생명이 위급하면 119에 먼저 전화하세요.', action: '보내기', danger: true)) return;
    if (!mounted) return;
    final api = context.read<AppSession>().api;
    final position = await LocationReporter.instance.current();
    if (!mounted) return;
    final result = await guard(context, () => api.post('/monitor/sos', {if (position != null) 'lat': position.$1, if (position != null) 'lng': position.$2}));
    if (result is Map && mounted) toast(context, '${result['notified']}명에게 긴급 알림을 보냈습니다.');
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    return Loader<Map>(
      key: loader,
      load: () async => await api.get('/monitor/watchers') as Map,
      builder: (context, data, _) {
        final watchers = (data['watchers'] as List).cast<Map>();
        final active = watchers.where((link) => link['status'] == 'active').toList();
        return WorkspaceList(children: [
          if (active.isNotEmpty) CheckinPrompt(onAnswered: () => loader.currentState?.reload()),
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 12, 12, 0),
            child: FilledButton.icon(
              style: FilledButton.styleFrom(backgroundColor: context.gp.danger, padding: const EdgeInsets.symmetric(vertical: 18), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16))),
              onPressed: active.isEmpty ? null : sos,
              icon: const Icon(Icons.sos, size: 26),
              label: Text(active.isEmpty ? '긴급 도움 요청 (연결된 보호자 없음)' : '긴급 도움 요청 · ${active.length}명에게', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600)),
            ),
          ),
          if (active.any((link) => (link['share'] as Map)['location'] == true))
            ValueListenableBuilder<String?>(
              valueListenable: LocationReporter.instance.status,
              builder: (context, status, _) => Padding(
                padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
                child: Row(children: [
                  Icon(Icons.my_location, size: 16, color: context.gp.secondaryText),
                  const SizedBox(width: 6),
                  Expanded(child: Text(status ?? '위치 보내기 준비 중', style: TextStyle(fontSize: 13, color: context.gp.secondaryText))),
                  TextButton(onPressed: () => LocationReporter.instance.reportNow(api), child: const Text('지금 보내기')),
                ]),
              ),
            ),
          if (watchers.isEmpty) const EmptyHint('나를 모니터링하는 사람이 없습니다. 가족이 안심 케어로 요청하면 여기에 보입니다.', icon: Icons.shield_outlined),
          for (final link in watchers)
            Section(
              title: '${link['watcherName']}님',
              trailing: CountChip(link['status'] == 'pending' ? '요청' : '연결됨'),
              children: [
                Text('${_reasons[link['reason']]}${link['condition'] == null ? '' : ' · ${link['condition']}'}${link['watcherSubscribed'] == true ? '' : ' · 보호자 구독이 끝나 멈춤'}',
                    style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
                if (link['status'] == 'pending')
                  Padding(
                    padding: const EdgeInsets.only(top: 10),
                    child: Row(children: [
                      Expanded(child: OutlinedButton(onPressed: () => respond(link, accept: false), child: const Text('거절'))),
                      const SizedBox(width: 8),
                      Expanded(child: FilledButton(onPressed: () => respond(link, accept: true), child: const Text('수락'))),
                    ]),
                  )
                else ...[
                  for (final (key, label) in const [('location', '위치 · 움직임 공유'), ('health', '건강 수치 공유'), ('alerts', '위험 알림 보내기'), ('checkin', '안부 체크 받기')])
                    SwitchListTile(
                      contentPadding: EdgeInsets.zero,
                      dense: true,
                      title: Text(label),
                      subtitle: key == 'checkin'
                          ? Text(((link['checkin'] as Map?)?['times'] as List? ?? const []).isEmpty
                              ? '보호자가 아직 시각을 정하지 않았습니다'
                              : '매일 ${((link['checkin'] as Map)['times'] as List).join(' · ')}에 "괜찮으세요?"')
                          : null,
                      value: (link['share'] as Map)[key] == true,
                      onChanged: (value) => toggle(link, key, value),
                    ),
                  Align(alignment: Alignment.centerLeft, child: QuietButton('연결 끊기', danger: true, onPressed: () => disconnect(link))),
                ],
              ],
            ),
          const Footnote('감시가 아니라 안심입니다. 무엇을 나눌지는 내가 정하고, 언제든 끄거나 연결을 끊을 수 있습니다. 위치는 최근 1곳만 보관하고 이동 경로는 쌓지 않습니다. 지금은 앱을 켜 둔 동안 5분마다 보냅니다(앱이 꺼져 있을 때 보내는 기능 · 카카오 알림톡 안부 체크는 출시 전 추가 예정).'),
        ]);
      },
    );
  }
}

/// 건강 홈 · 헬스케어에서 쓰는 요약 카드.
class GuardianSummaryCard extends StatelessWidget {
  const GuardianSummaryCard({super.key});

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    final live = context.select<MessengerController, int>((chats) => chats.monitorVersion);
    return Loader<Map>(
      key: ValueKey('guardian-summary-$live'),
      load: () async => await api.get('/monitor/members') as Map,
      builder: (context, data, _) {
        final sub = data['subscription'] as Map;
        final members = (data['members'] as List).cast<Map>().where((member) => member['status'] == 'active').toList();
        final unread = members.fold<int>(0, (sum, member) => sum + ((member['unreadAlerts'] as num?)?.toInt() ?? 0));
        void open() => context.read<MessengerController>().setView('guardian');
        return Padding(
          padding: const EdgeInsets.fromLTRB(12, 12, 12, 0),
          child: ResultCard(
            title: '안심 케어',
            icon: Icons.shield_outlined,
            empty: sub['active'] != true || members.isEmpty,
            value: '${members.length}명 모니터링 중',
            detail: sub['active'] == true
                ? (members.isEmpty ? '부모님 · 자녀에게 모니터링 요청을 보내 보세요' : members.map((member) => '${member['name']} ${_ago(member['lastSeenAt'])}').join(' · '))
                : '어떤 폰이든, 워치가 없어도. 위험하면 형제자매가 함께 알고 바로 조치합니다',
            status: sub['active'] == true ? (unread > 0 ? '알림 $unread' : '정상') : '구독 전',
            level: sub['active'] == true ? (unread > 0 ? 'high' : 'normal') : 'caution',
            action: sub['active'] != true ? (sub['trialUsed'] == true ? '월 5,500원으로 부모님 지키기' : '14일 무료로 부모님 지키기') : members.isEmpty ? '모니터링 요청 보내기' : '가족 상태 확인하기',
            onTap: open,
          ),
        );
      },
    );
  }
}
