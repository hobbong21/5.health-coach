import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/kit.dart';

/// 신뢰 정원 1~7단계(씨앗 → 숲).
const _stageIcons = [
  Icons.egg_outlined, Icons.eco_outlined, Icons.grass, Icons.local_florist_outlined,
  Icons.park_outlined, Icons.nature_outlined, Icons.forest_outlined,
];
const _badgeIcons = {
  'heart': Icons.favorite_border,
  'first-cert': Icons.description_outlined,
  'five-members': Icons.groups_outlined,
  'self-id': Icons.badge_outlined,
  'reporter': Icons.shield_outlined,
  'master': Icons.emoji_events_outlined,
};

/// 포인트 · 신뢰 정원(웹 mountPoints).
class PointsView extends StatelessWidget {
  const PointsView({super.key});

  @override
  Widget build(BuildContext context) {
    return Loader<Map>(
      load: () async {
        final summary = await context.read<AppSession>().api.get('/points') as Map;
        final granted = ((summary['granted'] as List?) ?? const []).cast<Map>().fold<num>(0, (sum, entry) => sum + (entry['points'] as num? ?? 0));
        if (granted > 0 && context.mounted) toast(context, '새 활동 포인트 +$granted점');
        return summary;
      },
      builder: (context, summary, _) {
        final stage = summary['stage'] as Map;
        final level = summary['level'] as Map;
        final next = summary['nextLevel'] as Map?;
        final earned = (summary['earned'] as num).toInt();
        final badges = (summary['badges'] as List).cast<Map>();
        final ledger = (summary['ledger'] as List).cast<Map>();
        final rules = (summary['rules'] as Map).values.cast<Map>();
        final index = (stage['index'] as num).toInt();
        Widget metric(String label, String value, String note, {bool primary = false}) => Expanded(
              child: Card(
                color: primary ? context.cs.primary : null,
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: DefaultTextStyle.merge(
                    style: TextStyle(color: primary ? Colors.white : null),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(label, style: TextStyle(fontSize: 13, color: primary ? Colors.white70 : context.gp.secondaryText)),
                      const SizedBox(height: 4),
                      Text(value, style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w600)),
                      Text(note, style: TextStyle(fontSize: 12, color: primary ? Colors.white70 : context.gp.secondaryText)),
                    ]),
                  ),
                ),
              ),
            );
        return WorkspaceList(children: [
          Section(title: '신뢰 정원', children: [
            Row(children: [
              Container(
                width: 52,
                height: 52,
                decoration: BoxDecoration(color: context.gp.badge.withValues(alpha: .14), borderRadius: BorderRadius.circular(14)),
                child: Icon(_stageIcons[index.clamp(0, _stageIcons.length - 1)], color: context.gp.badge, size: 28),
              ),
              const SizedBox(width: 12),
              Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('${stage['name']}', style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w600)),
                Text('${stage['total']}단계 중 ${index + 1}단계', style: TextStyle(color: context.gp.secondaryText)),
              ]),
            ]),
            const SizedBox(height: 14),
            Row(children: [
              Text('$earned점', style: const TextStyle(fontWeight: FontWeight.w600)),
              const Spacer(),
              Text(stage['max'] == null ? '최고 단계' : '다음 단계까지 ${(stage['max'] as num) - earned}점'),
            ]),
            const SizedBox(height: 6),
            ClipRRect(
              borderRadius: BorderRadius.circular(6),
              child: LinearProgressIndicator(value: (stage['progress'] as num).toDouble(), minHeight: 8),
            ),
            const SizedBox(height: 6),
            Text(
              '레벨 ${level['lv']} ${level['name']} — ${level['desc']}${next != null ? ' (레벨 ${next['lv']}까지 ${(next['threshold'] as num) - earned}점)' : ''}',
              style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText),
            ),
          ]),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
            child: LayoutBuilder(builder: (context, constraints) {
              final cards = [
                metric('잔액', '${summary['balance']}', '사용 가능 포인트', primary: true),
                metric('누적 적립', '$earned', '서버 활동 기록 기준'),
                metric('사용', '${summary['spent']}', '상점은 준비 중'),
                metric('뱃지', '${badges.where((badge) => badge['earned'] == true).length} / ${badges.length}', '획득한 뱃지'),
              ];
              return constraints.maxWidth > 640
                  ? Row(children: cards)
                  : Column(children: [Row(children: cards.sublist(0, 2)), Row(children: cards.sublist(2))]);
            }),
          ),
          Section(title: '뱃지', children: [
            Wrap(spacing: 10, runSpacing: 10, children: [
              for (final badge in badges)
                Container(
                  width: 150,
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    border: Border.all(color: badge['gold'] == true && badge['earned'] == true ? const Color(0xFFE8B931) : context.gp.border),
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: Opacity(
                    opacity: badge['earned'] == true ? 1 : .45,
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Icon(_badgeIcons[badge['id']] ?? Icons.description_outlined, color: context.cs.primary),
                      const SizedBox(height: 6),
                      Text('${badge['name']}', style: const TextStyle(fontWeight: FontWeight.w600)),
                      Text('${badge['desc']}', style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
                    ]),
                  ),
                ),
            ]),
          ]),
          Section(title: '적립 내역', padding: false, children: [
            if (ledger.isEmpty) const EmptyHint('아직 적립 내역이 없습니다.'),
            for (final entry in ledger)
              ListTile(
                dense: true,
                title: Text('${entry['label']}', style: const TextStyle(fontWeight: FontWeight.w500)),
                subtitle: Text('+${entry['points']}점'),
                trailing: Text(dateTimeShort(entry['at']), style: TextStyle(color: context.gp.secondaryText)),
              ),
          ]),
          Section(title: '포인트 받는 방법', children: [
            for (final rule in rules) FactRow('${rule['label']}', '+${rule['points']}점'),
            const SizedBox(height: 6),
            Text('포인트는 서버에 기록된 실제 활동(증명서 발급, 수락된 관계, 신고 등)에서 자동으로 계산되며 같은 활동은 한 번만 적립됩니다.',
                style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText)),
          ]),
        ]);
      },
    );
  }
}
