import 'today_move_card.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import 'care_views.dart';

/// 헬스케어 항목(카드 순서 = 서버 /care/overview 순서).
const careItems = <(String, String, IconData)>[
  ('health', '건강정보', Icons.badge_outlined),
  ('insights', '건강 점수', Icons.favorite_outline),
  ('vitals', '바이탈', Icons.monitor_heart_outlined),
  ('journal', '건강 일지', Icons.edit_note),
  ('activity', '활동 · 수면', Icons.directions_walk),
  ('meds', '복약', Icons.medication_outlined),
  ('visits', '진료 · 검사', Icons.local_hospital_outlined),
  ('appointments', '예약', Icons.event_outlined),
  ('family', '가족력', Icons.family_restroom),
  ('screening', '검진', Icons.fact_check_outlined),
  ('genetics', '유전 상담', Icons.biotech_outlined),
  ('genome', '유전체 결과', Icons.science_outlined),
];

/// 카드의 행동 문구(동사). (기록이 있을 때, 비어 있을 때)
const careActions = <String, (String, String)>{
  'health': ('확인하기', '정보 입력하기'),
  'insights': ('점수 보기', '점수 받기'),
  'vitals': ('기록하기', '첫 혈압 기록'),
  'journal': ('일지 쓰기', '일지 쓰기'),
  'activity': ('기록하기', '걸음 기록하기'),
  'meds': ('체크하기', '약 등록하기'),
  'visits': ('기록 보기', '진료 추가하기'),
  'appointments': ('예약 보기', '예약 추가하기'),
  'family': ('가족력 보기', '병력 추가하기'),
  'screening': ('검진 보기', '결과지 올리기'),
  'genetics': ('상담하기', '상담 시작하기'),
  'genome': ('결과 보기', '결과 보관하기'),
};

String careTitle(String key) => careItems.firstWhere((item) => item.$1 == key, orElse: () => (key, key, Icons.circle)).$2;

/// 입력 화면을 전체 화면으로 연다. 저장 후 돌아오면 true(호출한 쪽에서 새로 읽기).
Future<bool> openEntryPage(BuildContext context, String title, Widget child) async {
  final result = await Navigator.of(context).push<bool>(MaterialPageRoute(
    builder: (_) => Scaffold(appBar: AppBar(title: Text(title)), body: SafeArea(child: child)),
  ));
  return result ?? true;
}

/// 결과형 카드: 대표 값 · 설명 · 상태. 누르면 onTap(입력/자세히).
class ResultCard extends StatelessWidget {
  const ResultCard({
    super.key,
    required this.title,
    this.icon,
    this.value,
    this.detail,
    this.status,
    this.level,
    this.action = '입력하기',
    this.empty = false,
    this.lead = true,
    this.onTap,
    this.children = const [],
  });
  final String title;
  final IconData? icon;
  final String? value;
  final String? detail;
  final String? status;
  final String? level;
  final String action;
  final bool empty;

  /// 비어 있을 때 채움 버튼을 쓸지. 한 화면에 빈 카드가 여럿이면 맨 앞 하나만 true로 둔다.
  final bool lead;
  final VoidCallback? onTap;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (context, constraints) => _card(context, constraints.maxWidth < 240));

  Widget _card(BuildContext context, bool compact) {
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              if (icon != null) ...[
                Container(
                  width: 32,
                  height: 32,
                  decoration: BoxDecoration(color: context.gp.secondaryBg, borderRadius: BorderRadius.circular(8)),
                  child: Icon(icon, size: 18, color: context.gp.secondaryText),
                ),
                const SizedBox(width: 10),
              ],
              Expanded(child: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14))),
              if (status != null && !compact) _StatusChip(status!, level),
            ]),
            if (status != null && compact) ...[const SizedBox(height: 8), _StatusChip(status!, level)],
            const SizedBox(height: 10),
            if (empty)
              Text(detail ?? '아직 기록이 없습니다', style: TextStyle(color: context.gp.secondaryText, height: 1.4))
            else ...[
              if (value != null) Text(value!, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w600), maxLines: 2, overflow: TextOverflow.ellipsis),
              if (detail != null) ...[
                const SizedBox(height: 3),
                Text(detail!, style: TextStyle(fontSize: 14, color: context.gp.secondaryText, height: 1.4), maxLines: 2, overflow: TextOverflow.ellipsis),
              ],
            ],
            ...children,
            // 버튼 규칙: 화면에서 가장 먼저 할 빈 카드 하나만 채움 버튼, 나머지는 글자 버튼(동사)으로.
            if (onTap != null && action.isNotEmpty) ...[
              const SizedBox(height: 10),
              if (empty && lead)
                SizedBox(
                  width: double.infinity,
                  child: FilledButton(
                    onPressed: onTap,
                    style: FilledButton.styleFrom(visualDensity: VisualDensity.compact, padding: const EdgeInsets.symmetric(horizontal: 10)),
                    child: Text(action == '수정하기' ? '입력하기' : action, maxLines: 1, overflow: TextOverflow.ellipsis),
                  ),
                )
              else
                Row(mainAxisAlignment: MainAxisAlignment.end, children: [
                  Flexible(child: Text(empty && action == '수정하기' ? '입력하기' : action, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: context.cs.primary))),
                  Icon(Icons.chevron_right, size: 18, color: context.cs.primary),
                ]),
            ],
          ]),
        ),
      ),
    );
  }
}

class _StatusChip extends StatelessWidget {
  const _StatusChip(this.label, this.level);
  final String label;
  final String? level;

  @override
  Widget build(BuildContext context) {
    final color = levelColor(context, level);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(color: color.withValues(alpha: .12), borderRadius: BorderRadius.circular(999)),
      child: Text(label, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: color)),
    );
  }
}

/// 결과 카드를 화면 폭에 맞춰 1~3열로 놓는다.
class CardGrid extends StatelessWidget {
  const CardGrid({super.key, required this.children, this.minWidth = 300});
  final List<Widget> children;
  final double minWidth;

  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (context, constraints) {
        final columns = (constraints.maxWidth / minWidth).floor().clamp(1, 3);
        final width = (constraints.maxWidth - (columns - 1) * 10) / columns;
        return Wrap(spacing: 10, runSpacing: 10, children: [for (final child in children) SizedBox(width: width, child: child)]);
      });
}

/// 헬스케어 첫 화면: 항목마다 결과 카드. 누르면 그 항목 화면으로.
class CareHub extends StatelessWidget {
  const CareHub({super.key, required this.onOpen});
  final ValueChanged<String> onOpen;

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    return Loader<List<Map>>(
      load: () async => ((await api.get('/care/overview') as Map)['cards'] as List).cast<Map>(),
      builder: (context, cards, _) {
        final byKey = {for (final card in cards) '${card['key']}': card};
        final first = careItems.where((item) => byKey[item.$1]?['empty'] == true).firstOrNull?.$1;
        return ListView(padding: const EdgeInsets.fromLTRB(12, 12, 12, 32), children: [
          ContentWidth(
            maxWidth: 980,
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              const TodayMoveCard(),
              Padding(
                padding: const EdgeInsets.fromLTRB(4, 0, 4, 10),
                child: Text('카드를 누르면 결과를 보고 새로 기록할 수 있습니다.', style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
              ),
              CardGrid(minWidth: 165, children: [
                for (final (key, title, icon) in careItems)
                  ResultCard(
                    title: title,
                    icon: icon,
                    empty: byKey[key]?['empty'] == true,
                    lead: key == first,
                    value: byKey[key]?['value'] as String?,
                    detail: byKey[key]?['detail'] as String?,
                    status: (byKey[key]?['status'] as Map?)?['label'] as String?,
                    level: (byKey[key]?['status'] as Map?)?['level'] as String?,
                    action: byKey[key]?['empty'] == true ? (careActions[key]?.$2 ?? '입력하기') : (careActions[key]?.$1 ?? '보기'),
                    onTap: () => onOpen(key),
                  ),
              ]),
            ]),
          ),
        ]);
      },
    );
  }
}
