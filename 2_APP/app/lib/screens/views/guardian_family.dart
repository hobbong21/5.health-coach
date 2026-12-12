// 안심 케어 확장 화면 조각(2026-12-12, 경쟁력 향상 제안 07 반영)
// - 오늘의 가족: 보호자가 매일 받는 대상자별 하루 요약(복약 · 혈압 · 걸음 · 안부 · 알림)
// - 형제자매 함께 지키기: 공동 보호자 초대 · 돌아가며 결제 · 1인당 분담 안내 · 연장 안내
// - 안부 체크 답하기(대상자)
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/kit.dart';

String won(dynamic value) => '$value'.replaceAllMapped(RegExp(r'(\d)(?=(\d{3})+$)'), (match) => '${match[1]},');

/// 보호자: 오늘의 가족 요약 + 요약 받을 시각.
class DigestCard extends StatelessWidget {
  const DigestCard({super.key});

  Future<void> settings(BuildContext context, Map current) async {
    var enabled = current['digestEnabled'] == true;
    var time = '${current['digestTime'] ?? '20:00'}';
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, setState) => AlertDialog(
          title: const Text('오늘의 가족 요약'),
          content: Column(mainAxisSize: MainAxisSize.min, children: [
            SwitchListTile(contentPadding: EdgeInsets.zero, title: const Text('매일 요약 받기'), value: enabled, onChanged: (value) => setState(() => enabled = value)),
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text('받을 시각'),
              trailing: Text(time, style: const TextStyle(fontWeight: FontWeight.w600)),
              onTap: () async {
                final picked = await showTimePicker(
                  context: context,
                  initialTime: TimeOfDay(hour: int.parse(time.substring(0, 2)), minute: int.parse(time.substring(3, 5))),
                );
                if (picked != null) setState(() => time = '${two(picked.hour)}:${two(picked.minute)}');
              },
            ),
          ]),
          actions: [
            TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('취소')),
            FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('저장')),
          ],
        ),
      ),
    );
    if (ok != true || !context.mounted) return;
    await attempt(context, () => context.read<AppSession>().api.put('/monitor/settings', {'digestEnabled': enabled, 'digestTime': time}));
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    return Loader<Map>(
      shrink: true,
      load: () async => await api.get('/monitor/digest') as Map,
      builder: (context, data, reload) {
        final digest = data['digest'] as Map;
        final members = (digest['members'] as List).cast<Map>();
        final setting = data['settings'] as Map;
        if (members.isEmpty) return const SizedBox.shrink();
        return Section(
          title: '${digest['title']}',
          trailing: QuietButton(setting['digestEnabled'] == true ? '매일 ${setting['digestTime']}에 받기' : '요약 꺼짐', icon: Icons.schedule, onPressed: () async {
            await settings(context, setting);
            reload();
          }),
          children: [
            for (final member in members) _DigestRow(member: member),
            const SizedBox(height: 4),
            Text('공유를 켠 항목만, 저장된 기록 그대로 보여 줍니다. 진단이 아닙니다.', style: TextStyle(fontSize: 11.5, color: context.gp.secondaryText)),
          ],
        );
      },
    );
  }
}

class _DigestRow extends StatelessWidget {
  const _DigestRow({required this.member});
  final Map member;

  @override
  Widget build(BuildContext context) {
    final health = member['health'] as Map?;
    final meds = health?['meds'] as Map?;
    final vitals = ((health?['vitals'] as List?) ?? const []).cast<Map>();
    final checkins = (member['checkins'] as List?)?.cast<Map>();
    final alerts = (member['alertsToday'] as num?)?.toInt() ?? 0;
    final chips = <(String, bool)>[
      if (health != null) (meds == null ? '약 기록 없음' : '약 ${meds['taken']}/${meds['total']}', (meds?['missed'] as num? ?? 0) > 0),
      for (final vital in vitals) ('${vital['label']} ${vital['value']}', vital['level'] == 'high' || vital['level'] == 'low'),
      if (health != null) (health['steps'] == null ? '걸음 기록 없음' : '${won(health['steps'])}보', false),
      if (checkins != null && checkins.isNotEmpty)
        ('안부 ${checkins.where((c) => c['status'] == 'ok').length}/${checkins.length}', checkins.any((c) => c['status'] == 'help' || c['status'] == 'missed')),
      (alerts > 0 ? '알림 $alerts건' : '알림 없음', alerts > 0),
      if (health == null) ('건강 공유 꺼짐', false),
    ];
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('${member['name']}님 · 마지막 신호 ${member['lastSeenAt'] == null ? '기록 없음' : relativeTime(member['lastSeenAt'])}',
            style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13.5)),
        const SizedBox(height: 6),
        Wrap(spacing: 6, runSpacing: 6, children: [
          for (final (label, warn) in chips)
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
              decoration: BoxDecoration(
                color: context.gp.secondaryBg,
                borderRadius: BorderRadius.circular(10),
                border: warn ? Border.all(color: context.gp.danger) : null,
              ),
              child: Text(label, style: const TextStyle(fontSize: 12.5)),
            ),
        ]),
      ]),
    );
  }
}

/// 나를 공동 보호자로 초대한 구독자(수락하면 구독 혜택을 함께 쓴다).
class FamilyInvites extends StatelessWidget {
  const FamilyInvites({super.key, required this.invites, required this.onChanged});
  final List<Map> invites;
  final VoidCallback onChanged;

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    return Section(
      title: '함께 지키기 초대',
      children: [
        for (final invite in invites) ...[
          Text('${invite['ownerName']}님이 안심 케어를 함께 지키자고 초대했습니다. 수락하면 따로 결제하지 않아도 위험 알림 · 안부 체크 · 요약을 함께 받고, 돌아가며 연장 결제할 수 있습니다.',
              style: const TextStyle(fontSize: 13)),
          const SizedBox(height: 8),
          Row(children: [
            Expanded(child: OutlinedButton(onPressed: () async {
              if (await attempt(context, () => api.put('/monitor/family/${invite['ownerId']}', {'accept': false}))) onChanged();
            }, child: const Text('거절'))),
            const SizedBox(width: 8),
            Expanded(child: FilledButton(onPressed: () async {
              if (await attempt(context, () => api.put('/monitor/family/${invite['ownerId']}', {'accept': true}))) onChanged();
            }, child: const Text('함께 지키기'))),
          ]),
        ],
      ],
    );
  }
}

/// 구독 중: 형제자매 함께 지키기 · 결제 내역 · 연장 결제 · 연장 안내.
class FamilyPlanCard extends StatelessWidget {
  const FamilyPlanCard({super.key, required this.planData, required this.candidates, required this.onPay, required this.onChanged});
  final Map planData;
  final List<Map> candidates;
  final Future<void> Function(String itemType) onPay;
  final VoidCallback onChanged;

  Future<void> invite(BuildContext context, Map family) async {
    final taken = {family['ownerId'], for (final member in (family['members'] as List).cast<Map>()) member['userId']};
    final choices = candidates.where((person) => !taken.contains(person['id'])).toList();
    if (choices.isEmpty) {
      toast(context, '관계 네트워크에서 서로 수락한 가족이 더 없습니다.');
      return;
    }
    final picked = await showDialog<String>(
      context: context,
      builder: (context) => SimpleDialog(
        title: const Text('함께 지킬 가족 초대'),
        children: [
          for (final person in choices)
            SimpleDialogOption(onPressed: () => Navigator.pop(context, '${person['id']}'), child: Text('${person['name']}')),
        ],
      ),
    );
    if (picked == null || !context.mounted) return;
    if (await attempt(context, () => context.read<AppSession>().api.post('/monitor/family/invites', {'userId': picked})) && context.mounted) {
      toast(context, '초대를 보냈습니다. 수락하면 함께 알림을 받습니다.');
      onChanged();
    }
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    final plan = planData['plan'] as Map;
    final sub = planData['subscription'] as Map;
    final family = planData['family'] as Map?;
    if (family == null) return const SizedBox.shrink();
    final owner = sub['role'] == 'owner';
    final members = (family['members'] as List).cast<Map>();
    final contributions = (family['contributions'] as List).cast<Map>();
    final split = family['split'] as Map;
    final yearly = plan['yearly'] as Map;
    return Section(
      title: '형제자매 함께 지키기',
      trailing: CountChip('${split['people']}명'),
      children: [
        Text(owner
            ? '가족을 공동 보호자로 초대하면(최대 ${plan['maxCoGuardians']}명) 위험 알림 · 안부 체크 · 요약을 함께 받고, 누구든 연장 결제를 할 수 있습니다.'
            : '${family['ownerName']}님의 안심 케어를 함께 쓰고 있습니다. 연장 결제를 하면 ${family['ownerName']}님 구독 기간이 늘어납니다.',
            style: const TextStyle(fontSize: 13)),
        const SizedBox(height: 8),
        FactRow('구독자', '${family['ownerName']}'),
        for (final member in members)
          Row(children: [
            Expanded(child: FactRow(member['status'] == 'active' ? '함께 지킴' : '초대 중', '${member['name']}')),
            if (owner)
              IconButton(
                tooltip: '빼기',
                icon: const Icon(Icons.close, size: 18),
                onPressed: () async {
                  if (!await confirm(context, '함께 지키기에서 빼기', '${member['name']}님은 더 이상 알림을 함께 받지 않습니다.', action: '빼기', danger: true)) return;
                  if (!context.mounted) return;
                  if (await attempt(context, () => api.delete('/monitor/family/members/${member['userId']}'))) onChanged();
                },
              ),
          ]),
        FactRow('1인당 분담', '${split['people']}명이 나누면 월 약 ${won(split['monthlyEach'])}원'),
        if (contributions.isNotEmpty)
          FactRow('최근 결제', contributions.take(3).map((item) => '${item['name']} ${won(item['amount'])}원(${dateText(item['paidAt'])})').join(' · ')),
        const SizedBox(height: 8),
        Wrap(spacing: 8, runSpacing: 8, children: [
          if (owner && members.length < (plan['maxCoGuardians'] as num))
            OutlinedButton.icon(onPressed: () => invite(context, family), icon: const Icon(Icons.group_add_outlined, size: 18), label: const Text('가족 초대')),
          FilledButton.tonal(onPressed: () => onPay(plan['id'] as String), child: Text('1개월 연장 · ${won(plan['price'])}원')),
          FilledButton.tonal(onPressed: () => onPay(yearly['id'] as String), child: Text('1년 연장 · ${won(yearly['price'])}원')),
        ]),
        if (owner)
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            dense: true,
            title: const Text('끝나기 3일 전 연장 안내 받기'),
            subtitle: const Text('구독자와 함께 지키는 가족 모두에게 알립니다. 카드 자동 결제는 준비 중입니다.'),
            value: sub['autoRenew'] == true,
            onChanged: (value) async {
              if (await attempt(context, () => api.put('/monitor/plan', {'autoRenew': value}))) onChanged();
            },
          ),
        if (!owner)
          Align(
            alignment: Alignment.centerLeft,
            child: QuietButton('함께 지키기에서 나가기', danger: true, onPressed: () async {
              if (!await confirm(context, '나가기', '${family['ownerName']}님의 안심 케어 알림을 더 받지 않습니다.', action: '나가기', danger: true)) return;
              if (!context.mounted) return;
              if (await attempt(context, () => api.put('/monitor/family/${family['ownerId']}', {'leave': true}))) onChanged();
            }),
          ),
      ],
    );
  }
}

/// 대상자: 받은 안부 체크에 답하기.
class CheckinPrompt extends StatelessWidget {
  const CheckinPrompt({super.key, required this.onAnswered});
  final VoidCallback onAnswered;

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    return Loader<Map>(
      shrink: true,
      load: () async => await api.get('/monitor/checkins') as Map,
      builder: (context, data, reload) {
        final open = (data['checkins'] as List).cast<Map>().where((checkin) => checkin['answeredAt'] == null).toList();
        if (open.isEmpty) return const SizedBox.shrink();
        final checkin = open.first;
        final watchers = (checkin['watchers'] as List).cast<String>();
        Future<void> answer(String value) async {
          final result = await guard(context, () => api.post('/monitor/checkins/${checkin['id']}', {'answer': value}));
          if (result is Map && context.mounted) {
            toast(context, value == 'ok' ? '고맙습니다. ${watchers.join(' · ')}님이 안심할 거예요.' : '${result['notified']}명에게 바로 알렸습니다. 위급하면 119에 먼저 전화하세요.');
            reload();
            onAnswered();
          }
        }

        return Padding(
          padding: const EdgeInsets.fromLTRB(12, 12, 12, 0),
          child: Container(
            padding: const EdgeInsets.all(18),
            decoration: BoxDecoration(color: context.cs.primary.withValues(alpha: .08), borderRadius: BorderRadius.circular(18)),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text('${checkin['slot']} 안부 체크', style: TextStyle(color: context.cs.primary, fontWeight: FontWeight.w700)),
              const SizedBox(height: 4),
              const Text('오늘 괜찮으세요?', style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
              if (watchers.isNotEmpty) Text('${watchers.join(' · ')}님이 안부를 궁금해해요.', style: const TextStyle(fontSize: 13)),
              if (checkin['missedAt'] != null) Text('조금 늦었지만 지금 답해도 가족에게 전해집니다.', style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText)),
              const SizedBox(height: 12),
              Row(children: [
                Expanded(
                  child: FilledButton(
                    style: FilledButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 16)),
                    onPressed: () => answer('ok'),
                    child: const Text('네, 괜찮아요', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: FilledButton(
                    style: FilledButton.styleFrom(backgroundColor: context.gp.danger, padding: const EdgeInsets.symmetric(vertical: 16)),
                    onPressed: () => answer('help'),
                    child: const Text('도움이 필요해요', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
                  ),
                ),
              ]),
            ]),
          ),
        );
      },
    );
  }
}
