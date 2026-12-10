import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/kit.dart';

/// 헬스케어 › 건강 점수(서버 /api/insights). 공개 · 검증된 기준만 쓴다.
/// 1) Life's Essential 8(미국심장협회) 0~100 — 8개 항목이 다 있어야 종합 점수를 보여 준다.
///    식사 항목은 한국 성인 영양지수(NQ-2021, 한국영양학회 18문항)로 매긴다.
/// 2) 10년 심혈관 위험 참고(2013 ACC/AHA Pooled Cohort Equations, 40~79세)
/// 3) 약물유전체 참고(CPIC) — 검사 결과지를 보고 넣은 표현형과 복용약 대조
/// 모두 '참고 · 진단 아님'.
class InsightsTab extends StatelessWidget {
  const InsightsTab({super.key, this.onOpenTab});
  final void Function(String tab)? onOpenTab;

  @override
  Widget build(BuildContext context) {
    final loader = GlobalKey<LoaderState<Map>>();
    return Loader<Map>(
      key: loader,
      load: () async => await context.read<AppSession>().api.get('/insights') as Map,
      builder: (context, data, reload) => ListView(padding: const EdgeInsets.only(bottom: 32), children: [
        ContentWidth(
          maxWidth: 880,
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            _ScoreSection(le8: data['le8'] as Map, onOpenTab: onOpenTab, onSurvey: () => _openSurvey(context, data, reload)),
            _NutritionSection(nq: data['nq'] as Map, onSurvey: () => _openSurvey(context, data, reload)),
            _RiskSection(risk: data['cvdRisk'] as Map, onSurvey: () => _openSurvey(context, data, reload)),
            _PgxSection(pgx: data['pgx'] as Map, onEdit: () => _openPgx(context, data['pgx'] as Map, reload)),
            const Footnote('건강 점수와 위험도는 공개된 계산식으로 낸 참고값입니다. 진단이 아니며, 치료나 약은 반드시 의료진과 상의하세요.'),
          ]),
        ),
      ]),
    );
  }

  Future<void> _openSurvey(BuildContext context, Map data, Future<void> Function() reload) async {
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _SurveySheet(profile: data['profile'] as Map, items: (data['nqItems'] as List).cast<Map>()),
    );
    if (saved == true) await reload();
  }

  Future<void> _openPgx(BuildContext context, Map pgx, Future<void> Function() reload) async {
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _PgxSheet(pgx: pgx),
    );
    if (saved == true) await reload();
  }
}

Color _scoreColor(BuildContext context, num? score) {
  if (score == null) return context.gp.secondaryText;
  if (score >= 80) return const Color(0xFF2BA57A);
  if (score >= 50) return const Color(0xFFE89A2E);
  return context.gp.danger;
}

class _ScoreSection extends StatelessWidget {
  const _ScoreSection({required this.le8, required this.onSurvey, this.onOpenTab});
  final Map le8;
  final VoidCallback onSurvey;
  final void Function(String tab)? onOpenTab;

  /// 빠진 항목을 채울 곳.
  String? _target(String key) => switch (key) {
        'activity' || 'sleep' => 'activity',
        'bmi' => 'health',
        'lipids' || 'glucose' => 'screening',
        'bp' => 'vitals',
        _ => null,
      };

  @override
  Widget build(BuildContext context) {
    final total = le8['total'] as num?;
    final available = le8['available'] as int;
    final components = (le8['components'] as List).cast<Map>();
    final color = _scoreColor(context, total);
    return Section(
      title: '건강 점수 · Life\'s Essential 8',
      trailing: TextButton(onPressed: onSurvey, child: const Text('설문')),
      children: [
        Row(children: [
          SizedBox(
            width: 92,
            height: 92,
            child: Stack(alignment: Alignment.center, children: [
              SizedBox.expand(
                child: CircularProgressIndicator(
                  value: total == null ? available / 8 : total / 100,
                  strokeWidth: 8,
                  backgroundColor: context.gp.border,
                  color: total == null ? context.cs.primary.withValues(alpha: .35) : color,
                ),
              ),
              total == null
                  ? Text('$available/8', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w600, color: context.gp.secondaryText))
                  : Text('$total', style: TextStyle(fontSize: 30, fontWeight: FontWeight.w700, color: color)),
            ]),
          ),
          const SizedBox(width: 16),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(
                total == null ? '항목 ${8 - available}개를 더 채우면 점수가 나와요' : '심혈관 건강 ${le8['levelLabel']}',
                style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
              ),
              const SizedBox(height: 4),
              Text(
                '미국심장협회 지표: 식사 · 활동 · 니코틴 · 수면 · BMI · 지질 · 혈당 · 혈압 8개 항목 0~100점의 평균. 80 이상 높음, 50~79 보통, 50 미만 낮음.',
                style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText, height: 1.45),
              ),
            ]),
          ),
        ]),
        const SizedBox(height: 14),
        for (final item in components) _ComponentRow(item: item, onFill: () {
          final key = item['key'] as String;
          final target = _target(key);
          if (target != null && onOpenTab != null) {
            onOpenTab!(target);
          } else {
            onSurvey();
          }
        }),
      ],
    );
  }
}

class _ComponentRow extends StatelessWidget {
  const _ComponentRow({required this.item, required this.onFill});
  final Map item;
  final VoidCallback onFill;

  @override
  Widget build(BuildContext context) {
    final score = item['score'] as num?;
    final color = _scoreColor(context, score);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          SizedBox(width: 74, child: Text('${item['label']}', style: const TextStyle(fontWeight: FontWeight.w500))),
          Expanded(
            child: ClipRRect(
              borderRadius: BorderRadius.circular(6),
              child: LinearProgressIndicator(minHeight: 8, value: score == null ? 0 : score / 100, backgroundColor: context.gp.border, color: color),
            ),
          ),
          SizedBox(
            width: 44,
            child: Text(score == null ? '—' : '$score', textAlign: TextAlign.right, style: TextStyle(fontWeight: FontWeight.w600, color: color)),
          ),
        ]),
        Padding(
          padding: const EdgeInsets.only(left: 74, top: 2),
          child: score == null
              ? InkWell(
                  onTap: onFill,
                  child: Text('${item['missing'] ?? '기록이 필요합니다'} ›', style: TextStyle(fontSize: 12, color: context.cs.primary)),
                )
              : Text('${item['basis'] ?? ''}', style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
        ),
      ]),
    );
  }
}

class _NutritionSection extends StatelessWidget {
  const _NutritionSection({required this.nq, required this.onSurvey});
  final Map nq;
  final VoidCallback onSurvey;

  Color _gradeColor(BuildContext context, String? grade) => switch (grade) {
        '상' => const Color(0xFF2BA57A),
        '중' => const Color(0xFFE89A2E),
        '하' => context.gp.danger,
        _ => context.gp.secondaryText,
      };

  @override
  Widget build(BuildContext context) {
    final result = nq['result'] as Map?;
    return Section(
      title: '한국 성인 영양지수 (NQ-2021)',
      trailing: TextButton(onPressed: onSurvey, child: Text(result == null ? '설문하기' : '다시 하기')),
      children: [
        if (result == null)
          Text('한국영양학회가 한국 성인용으로 만든 18문항 식사 평가입니다. 답하면 식사 점수와 균형 · 절제 · 실천 등급을 보여 드립니다.',
              style: TextStyle(color: context.gp.secondaryText, height: 1.5))
        else ...[
          Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
            Text('${result['total']}', style: TextStyle(fontSize: 30, fontWeight: FontWeight.w700, color: _gradeColor(context, '${result['grade']}'))),
            const SizedBox(width: 6),
            Padding(padding: const EdgeInsets.only(bottom: 6), child: Text('/ 100 · 등급 ${result['grade']}', style: const TextStyle(fontWeight: FontWeight.w600))),
          ]),
          const SizedBox(height: 10),
          Row(children: [
            for (final domain in (result['domains'] as Map).values.cast<Map>())
              Expanded(
                child: Container(
                  margin: const EdgeInsets.only(right: 8),
                  padding: const EdgeInsets.symmetric(vertical: 10),
                  decoration: BoxDecoration(color: _gradeColor(context, '${domain['grade']}').withValues(alpha: .1), borderRadius: BorderRadius.circular(12)),
                  child: Column(children: [
                    Text('${domain['label']}', style: const TextStyle(fontWeight: FontWeight.w600)),
                    Text('${domain['score']}', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: _gradeColor(context, '${domain['grade']}'))),
                    Text('등급 ${domain['grade']}', style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
                  ]),
                ),
              ),
          ]),
        ],
        if (nq['ageNote'] != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text('${nq['ageNote']}', style: TextStyle(fontSize: 12.5, color: context.gp.danger))),
        const SizedBox(height: 8),
        Text('${nq['basis']}', style: TextStyle(fontSize: 12, color: context.gp.secondaryText, height: 1.4)),
      ],
    );
  }
}

class _RiskSection extends StatelessWidget {
  const _RiskSection({required this.risk, required this.onSurvey});
  final Map risk;
  final VoidCallback onSurvey;

  @override
  Widget build(BuildContext context) {
    final value = risk['risk'] as num?;
    final missing = (risk['missing'] as List? ?? const []).cast<String>();
    final caveats = (risk['caveats'] as List? ?? const []).cast<String>();
    final inputs = risk['inputs'] as Map?;
    final high = value != null && value >= 7.5;
    return Section(
      title: '10년 심혈관질환 위험 (참고)',
      children: [
        if (value != null) ...[
          Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
            Text('$value%', style: TextStyle(fontSize: 30, fontWeight: FontWeight.w700, color: high ? context.gp.danger : context.cs.primary)),
            const SizedBox(width: 10),
            Padding(padding: const EdgeInsets.only(bottom: 6), child: StatusChip('${risk['category']}', color: high ? context.gp.danger : null)),
          ]),
          const SizedBox(height: 6),
          if (inputs != null)
            Text(
              '${inputs['age']}세 · 총콜레스테롤 ${inputs['tc']} · HDL ${inputs['hdl']} · 수축기 ${inputs['systolic']}'
              '${inputs['bpTreated'] == true ? '(혈압약)' : ''}${inputs['smoker'] == true ? ' · 흡연' : ''}${inputs['diabetes'] == true ? ' · 당뇨' : ''}',
              style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText),
            ),
        ] else if (missing.isNotEmpty) ...[
          Text('계산에 필요한 값: ${missing.join(' · ')}', style: const TextStyle(fontWeight: FontWeight.w500)),
          Align(alignment: Alignment.centerLeft, child: TextButton(onPressed: onSurvey, child: const Text('설문 채우기'))),
        ] else
          Text('${risk['note'] ?? '계산할 수 없습니다.'}'),
        const SizedBox(height: 8),
        Text('${risk['model']}', style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
        for (final line in caveats)
          Padding(
            padding: const EdgeInsets.only(top: 4),
            child: Text('· $line', style: TextStyle(fontSize: 12, color: context.gp.secondaryText, height: 1.4)),
          ),
      ],
    );
  }
}

class _PgxSection extends StatelessWidget {
  const _PgxSection({required this.pgx, required this.onEdit});
  final Map pgx;
  final VoidCallback onEdit;

  @override
  Widget build(BuildContext context) {
    final entered = (pgx['entered'] as Map?) ?? const {};
    final results = (pgx['results'] as List).cast<Map>();
    return Section(
      title: '약물유전체 (참고)',
      trailing: TextButton(onPressed: onEdit, child: Text(entered.isEmpty ? '결과 넣기' : '고치기')),
      children: [
        if (entered.isEmpty)
          Text(
            '약물유전체 검사 결과지가 있다면 유전자별 결과를 넣어 주세요. 복용 중인 약과 국제 CPIC 지침을 대조해 주의할 약을 알려 드립니다.',
            style: TextStyle(color: context.gp.secondaryText, height: 1.5),
          )
        else ...[
          Wrap(spacing: 6, runSpacing: 6, children: [
            for (final entry in entered.entries) StatusChip('${entry.key} ${_phenotypeLabel(pgx, '${entry.key}', '${entry.value}')}'),
          ]),
          const SizedBox(height: 10),
          if (results.isEmpty) const Text('넣은 결과로는 CPIC 지침상 주의할 약이 없습니다.'),
          for (final item in results)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 6),
              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Icon((item['taking'] as List).isNotEmpty ? Icons.warning_amber_rounded : Icons.medication_outlined,
                    size: 20, color: (item['taking'] as List).isNotEmpty ? context.gp.danger : context.gp.secondaryText),
                const SizedBox(width: 8),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('${item['drug']} · ${item['gene']} ${item['phenotypeLabel']}', style: const TextStyle(fontWeight: FontWeight.w600)),
                    if ((item['taking'] as List).isNotEmpty)
                      Text('복용 중: ${(item['taking'] as List).join(', ')}', style: TextStyle(fontSize: 12.5, color: context.gp.danger)),
                    Text('${item['advice']}', style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText, height: 1.4)),
                  ]),
                ),
              ]),
            ),
        ],
        const SizedBox(height: 6),
        Text('${pgx['basis']}', style: TextStyle(fontSize: 12, color: context.gp.secondaryText, height: 1.4)),
      ],
    );
  }
}

String _phenotypeLabel(Map pgx, String gene, String value) {
  final options = ((pgx['genes'] as Map)[gene] as List?)?.cast<Map>() ?? const [];
  return '${options.firstWhere((option) => option['value'] == value, orElse: () => {'label': value})['label']}';
}

/// Life's Essential 8 설문: 흡연 · 약 복용 · 당뇨 · 식사(한국 성인 영양지수 NQ-2021 18문항).
class _SurveySheet extends StatefulWidget {
  const _SurveySheet({required this.profile, required this.items});

  /// 영양지수 문항(no · text · options · domainLabel).
  final Map profile;
  final List<Map> items;

  @override
  State<_SurveySheet> createState() => _SurveySheetState();
}

class _SurveySheetState extends State<_SurveySheet> {
  late String? smoking = widget.profile['smoking'] as String?;
  late final quitYear = TextEditingController(text: '${widget.profile['quitYear'] ?? ''}');
  late bool nds = widget.profile['ndsCurrent'] == true;
  late bool homeSmoker = widget.profile['homeSmoker'] == true;
  late bool? diabetes = widget.profile['diabetes'] as bool?;
  late final hba1c = TextEditingController(text: '${widget.profile['hba1c'] ?? ''}');
  late bool? bpTreated = widget.profile['bpTreated'] as bool?;
  late bool? lipidTreated = widget.profile['lipidTreated'] as bool?;
  late final List<int?> nq = (widget.profile['nq'] as List?)?.cast<int?>().toList() ?? List<int?>.filled(widget.items.length, null);
  bool saving = false;

  @override
  void dispose() {
    quitYear.dispose();
    hba1c.dispose();
    super.dispose();
  }

  Future<void> save() async {
    final year = int.tryParse(quitYear.text.trim());
    final a1c = double.tryParse(hba1c.text.trim());
    setState(() => saving = true);
    final ok = await attempt(context, () => context.read<AppSession>().api.put('/insights/profile', {
          'smoking': smoking,
          'quitYear': smoking == 'former' ? year : null,
          'ndsCurrent': nds,
          'homeSmoker': homeSmoker,
          'diabetes': diabetes,
          'hba1c': a1c,
          'bpTreated': bpTreated,
          'lipidTreated': lipidTreated,
          if (nq.every((value) => value != null)) 'nq': nq,
        }));
    if (!mounted) return;
    setState(() => saving = false);
    if (ok) Navigator.pop(context, true);
  }

  Widget _yesNo(String label, bool? value, ValueChanged<bool?> onChanged) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Row(children: [
          Expanded(child: Text(label)),
          SegmentedButton<bool>(
            showSelectedIcon: false,
            emptySelectionAllowed: true,
            segments: const [ButtonSegment(value: true, label: Text('예')), ButtonSegment(value: false, label: Text('아니오'))],
            selected: value == null ? <bool>{} : {value},
            onSelectionChanged: (set) => onChanged(set.firstOrNull),
          ),
        ]),
      );

  @override
  Widget build(BuildContext context) {
    final answered = nq.whereType<int>().length;
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: ListView(padding: const EdgeInsets.fromLTRB(20, 16, 20, 24), shrinkWrap: true, children: [
        const Text('건강 점수 설문', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
        const SizedBox(height: 4),
        Text('기록으로 알 수 없는 항목만 묻습니다. 답은 점수 계산에만 씁니다.', style: TextStyle(color: context.gp.secondaryText)),
        const SubHeading('흡연'),
        SegmentedButton<String>(
          showSelectedIcon: false,
          emptySelectionAllowed: true,
          segments: const [
            ButtonSegment(value: 'never', label: Text('피운 적 없음')),
            ButtonSegment(value: 'former', label: Text('끊었음')),
            ButtonSegment(value: 'current', label: Text('피움')),
          ],
          selected: smoking == null ? <String>{} : {smoking!},
          onSelectionChanged: (set) => setState(() => smoking = set.firstOrNull),
        ),
        if (smoking == 'former')
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: TextField(controller: quitYear, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: '끊은 해 (예: 2020)')),
          ),
        CheckboxListTile(contentPadding: EdgeInsets.zero, value: nds, onChanged: (value) => setState(() => nds = value ?? false), title: const Text('전자담배 · 가열담배를 쓰고 있어요')),
        CheckboxListTile(contentPadding: EdgeInsets.zero, value: homeSmoker, onChanged: (value) => setState(() => homeSmoker = value ?? false), title: const Text('집 안에서 다른 사람이 담배를 피워요')),
        const SubHeading('진단 · 약'),
        _yesNo('당뇨 진단을 받았어요', diabetes, (value) => setState(() => diabetes = value)),
        TextField(controller: hba1c, keyboardType: const TextInputType.numberWithOptions(decimal: true), decoration: const InputDecoration(labelText: '당화혈색소 HbA1c % (알면)')),
        _yesNo('혈압약을 먹고 있어요', bpTreated, (value) => setState(() => bpTreated = value)),
        _yesNo('콜레스테롤약을 먹고 있어요', lipidTreated, (value) => setState(() => lipidTreated = value)),
        SubHeading('식사 습관 · 한국 성인 영양지수 ($answered/${widget.items.length})'),
        Text('평소 식사에 가장 가까운 답을 고르세요. 18문항 모두 답해야 식사 점수가 나옵니다.', style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText)),
        for (var i = 0; i < widget.items.length; i++) ...[
          Padding(
            padding: const EdgeInsets.only(top: 14),
            child: Text('${widget.items[i]['no']}. ${widget.items[i]['text']}  · ${widget.items[i]['domainLabel']}',
                style: const TextStyle(fontSize: 14, height: 1.4)),
          ),
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: DropdownButtonFormField<int>(
              initialValue: nq[i],
              isExpanded: true,
              decoration: const InputDecoration(isDense: true),
              hint: const Text('선택'),
              items: [
                for (final (index, option) in (widget.items[i]['options'] as List).indexed)
                  DropdownMenuItem<int>(value: index, child: Text('$option')),
              ],
              onChanged: (value) => setState(() => nq[i] = value),
            ),
          ),
        ],
        const SizedBox(height: 12),
        SaveButton('저장', onPressed: saving ? null : save),
      ]),
    );
  }
}

/// 약물유전체 결과 넣기(검사 결과지 보고 유전자별 표현형 선택).
class _PgxSheet extends StatefulWidget {
  const _PgxSheet({required this.pgx});
  final Map pgx;

  @override
  State<_PgxSheet> createState() => _PgxSheetState();
}

class _PgxSheetState extends State<_PgxSheet> {
  late final Map<String, String?> values = {
    for (final gene in (widget.pgx['genes'] as Map).keys) '$gene': (widget.pgx['entered'] as Map?)?[gene] as String?,
  };
  bool saving = false;

  Future<void> save() async {
    setState(() => saving = true);
    final ok = await attempt(context, () => context.read<AppSession>().api.put('/insights/profile', {'pgx': values}));
    if (!mounted) return;
    setState(() => saving = false);
    if (ok) Navigator.pop(context, true);
  }

  @override
  Widget build(BuildContext context) {
    final genes = widget.pgx['genes'] as Map;
    return ListView(padding: const EdgeInsets.fromLTRB(20, 16, 20, 24), shrinkWrap: true, children: [
      const Text('약물유전체 검사 결과', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
      const SizedBox(height: 4),
      Text('검사 결과지에 적힌 대로만 고르세요. 모르는 유전자는 비워 두면 됩니다.', style: TextStyle(color: context.gp.secondaryText)),
      const SizedBox(height: 8),
      for (final entry in genes.entries)
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: DropdownButtonFormField<String?>(
            initialValue: values['${entry.key}'],
            decoration: InputDecoration(labelText: '${entry.key}'),
            items: [
              const DropdownMenuItem<String?>(value: null, child: Text('모름 · 검사 안 함')),
              for (final option in (entry.value as List).cast<Map>())
                DropdownMenuItem<String?>(value: '${option['value']}', child: Text('${option['label']}')),
            ],
            onChanged: (value) => setState(() => values['${entry.key}'] = value),
          ),
        ),
      const SizedBox(height: 12),
      SaveButton('저장', onPressed: saving ? null : save),
    ]);
  }
}
