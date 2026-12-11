import 'med_photo.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/charts.dart';
import '../../widgets/common.dart';
import '../../widgets/kit.dart';
import 'care_cards.dart';
import 'checkups_view.dart';

// 헬스케어의 건강 관리 기록 탭(서버 /api/care/*): 바이탈 · 건강 일지 · 복약 · 진료·검사 · 예약 · 가족력 · 권장 검진.
// 참고 프로젝트: khub personal-healthdata. 판정은 서버가 공개 기준으로 낸 '참고'이며, 화면은 서버 값만 그린다.

Color levelColor(BuildContext context, String? level) => switch (level) {
      'high' => context.gp.danger,
      'low' => const Color(0xFF4C7FE8),
      'caution' => const Color(0xFFE89A2E),
      _ => const Color(0xFF2BA57A),
    };

class _LevelChip extends StatelessWidget {
  const _LevelChip(this.label, this.level);
  final String label;
  final String? level;

  @override
  Widget build(BuildContext context) {
    final color = levelColor(context, level);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
      decoration: BoxDecoration(color: color.withValues(alpha: .12), borderRadius: BorderRadius.circular(10)),
      child: Text(label, style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: color)),
    );
  }
}

String _day(DateTime date) => '${date.year}-${two(date.month)}-${two(date.day)}';
String _hm(TimeOfDay time) => '${two(time.hour)}:${two(time.minute)}';
double? _num(String text) => double.tryParse(text.trim());

/// 입력 창 공통 틀: 제목 + 내용(스크롤) + 취소/저장.
Future<void> _formDialog(BuildContext context, {required String title, required Widget Function(StateSetter setState) body, required Future<bool> Function() onSave}) {
  return showDialog(
    context: context,
    builder: (dialogContext) {
      var busy = false;
      return StatefulBuilder(builder: (context, setState) {
        return AlertDialog(
          title: Text(title),
          content: SizedBox(width: 440, child: SingleChildScrollView(child: body(setState))),
          actions: [
            TextButton(onPressed: () => Navigator.pop(dialogContext), child: const Text('취소')),
            FilledButton(
              onPressed: busy
                  ? null
                  : () async {
                      setState(() => busy = true);
                      final ok = await onSave();
                      if (!dialogContext.mounted) return;
                      if (ok) {
                        Navigator.pop(dialogContext);
                      } else {
                        setState(() => busy = false);
                      }
                    },
              child: const Text('저장'),
            ),
          ],
        );
      });
    },
  );
}

// ======================= 바이탈 =======================
const _vitalOrder = ['bp', 'pulse', 'temp', 'glucose', 'weight'];
const _vitalLabels = {'bp': '혈압', 'pulse': '맥박', 'temp': '체온', 'glucose': '혈당', 'weight': '체중'};
const _glucoseContexts = {'fasting': '공복', 'after_meal': '식후 2시간', 'random': '무작위'};

String vitalValue(Map vital) => vital['type'] == 'bp' ? '${_trim(vital['systolic'])}/${_trim(vital['diastolic'])}' : _trim(vital['value']);
String _trim(dynamic value) {
  final number = value is num ? value : num.tryParse('$value');
  if (number == null) return '$value';
  return number == number.roundToDouble() ? '${number.toInt()}' : number.toStringAsFixed(1);
}

class VitalsTab extends StatefulWidget {
  const VitalsTab({super.key});

  @override
  State<VitalsTab> createState() => _VitalsTabState();
}

class _VitalsTabState extends State<VitalsTab> {
  final loader = GlobalKey<LoaderState>();
  String type = 'bp';
  int days = 90;

  /// 종류별 그래프: 서버 판정과 같은 기준선(대한고혈압학회 · 대한당뇨병학회 · 일반 범위).
  Widget chart(BuildContext context, List<Map> rows) {
    final since = DateTime.now().subtract(Duration(days: days - 1));
    final recent = rows.where((row) => DateTime.parse('${row['measuredAt']}').toLocal().isAfter(DateTime(since.year, since.month, since.day))).toList();
    if (recent.length < 2) return const EmptyHint('이 기간에 그래프를 그릴 만큼 기록이 없습니다.', icon: Icons.show_chart);
    DateTime at(Map row) => DateTime.parse('${row['measuredAt']}').toLocal();
    ChartPoint point(Map row, double value) => ChartPoint(at(row), value, note: '${(row['assessment'] as Map)['label']}');
    final range = (from: DateTime(since.year, since.month, since.day), to: DateTime.now());
    return switch (type) {
      'bp' => TimeChart(
          from: range.from,
          to: range.to,
          unit: 'mmHg',
          series: [
            ChartSeries('수축기', [for (final row in recent) point(row, (row['systolic'] as num).toDouble())]),
            ChartSeries('이완기', [for (final row in recent) point(row, (row['diastolic'] as num).toDouble())], slot: 1),
          ],
          rules: const [ChartRule(140, '수축기 140'), ChartRule(90, '이완기 90')],
          caption: '선: 고혈압 기준(140/90). 정상은 120/80 미만 · 대한고혈압학회',
        ),
      'glucose' => TimeChart(
          from: range.from,
          to: range.to,
          unit: 'mg/dL',
          series: [
            for (final (slot, context, label) in [(0, 'fasting', '공복'), (1, 'after_meal', '식후'), (2, 'random', '무작위')])
              if (recent.any((row) => (row['context'] ?? 'random') == context))
                ChartSeries(label, [for (final row in recent.where((row) => (row['context'] ?? 'random') == context)) point(row, (row['value'] as num).toDouble())],
                    kind: ChartKind.dots, slot: slot),
          ],
          rules: const [ChartRule(100, '공복 100'), ChartRule(126, '공복 126'), ChartRule(200, '식후 200')],
          caption: '공복 100 미만 정상 · 126 이상 당뇨병 의심, 식후 2시간 140 미만 정상 · 200 이상 의심 · 대한당뇨병학회',
        ),
      'pulse' => TimeChart(
          from: range.from,
          to: range.to,
          unit: '회/분',
          series: [ChartSeries('맥박', [for (final row in recent) point(row, (row['value'] as num).toDouble())], area: true)],
          bands: const [ChartBand(60, 100, '정상 60~100')],
        ),
      'temp' => TimeChart(
          from: range.from,
          to: range.to,
          unit: '℃',
          series: [ChartSeries('체온', [for (final row in recent) point(row, (row['value'] as num).toDouble())], kind: ChartKind.dots)],
          rules: const [ChartRule(37.5, '미열 37.5'), ChartRule(38, '발열 38')],
          minY: 35.5,
        ),
      _ => TimeChart(
          from: range.from,
          to: range.to,
          unit: 'kg',
          series: [ChartSeries('체중', [for (final row in recent) point(row, (row['value'] as num).toDouble())], area: true)],
          caption: '체중 판정(BMI)은 건강정보의 키로 계산합니다 · 대한비만학회(아시아인) 기준',
        ),
    };
  }

  Future<void> add(BuildContext context, [String? initial]) async {
    final saved = await showVitalEntry(context, initial: initial ?? type);
    if (saved != null && mounted) {
      setState(() => type = saved);
      loader.currentState?.reload();
    }
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    return Loader<Map>(
      key: loader,
      load: () async => await api.get('/care/vitals?days=365') as Map,
      builder: (context, data, reload) {
        final latest = {for (final vital in (data['latest'] as List).cast<Map>()) '${vital['type']}': vital};
        final series = (data['vitals'] as List).cast<Map>().where((vital) => vital['type'] == type).toList();
        return WorkspaceList(children: [
          Section(
            title: '최근 측정',
            trailing: QuietButton('+ 기록하기', onPressed: () => add(context)),
            children: [
              LayoutBuilder(builder: (context, constraints) {
                final columns = constraints.maxWidth > 560 ? 3 : 2;
                final width = (constraints.maxWidth - (columns - 1) * 8) / columns;
                return Wrap(spacing: 8, runSpacing: 8, children: [
                  for (final key in _vitalOrder)
                    SizedBox(
                      width: width,
                      child: InkWell(
                        borderRadius: BorderRadius.circular(12),
                        // 결과 카드를 누르면 그 항목 기록 입력(아래 그래프도 그 항목으로).
                        onTap: () {
                          setState(() => type = key);
                          add(context, key);
                        },
                        child: Container(
                          padding: const EdgeInsets.all(12),
                          decoration: BoxDecoration(
                            color: context.gp.secondaryBg,
                            borderRadius: BorderRadius.circular(12),
                            border: Border.all(color: type == key ? context.cs.primary : Colors.transparent),
                          ),
                          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                            Text(_vitalLabels[key]!, style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText)),
                            const SizedBox(height: 2),
                            if (latest[key] == null)
                              Text('기록 없음 · 눌러서 입력', style: TextStyle(fontSize: 13, color: context.cs.primary))
                            else ...[
                              Text.rich(TextSpan(children: [
                                TextSpan(text: vitalValue(latest[key]!), style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700)),
                                TextSpan(text: ' ${latest[key]!['unit']}', style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
                              ])),
                              const SizedBox(height: 4),
                              _LevelChip('${(latest[key]!['assessment'] as Map)['label']}', (latest[key]!['assessment'] as Map)['level'] as String?),
                              const SizedBox(height: 4),
                              Text(dateTimeShort(latest[key]!['measuredAt']), style: TextStyle(fontSize: 11.5, color: context.gp.secondaryText)),
                            ],
                          ]),
                        ),
                      ),
                    ),
                ]);
              }),
            ],
          ),
          Section(
            title: '${_vitalLabels[type]} 변화',
            trailing: CountChip('${series.length}건 · 1년'),
            children: [
              PillTabs(
                padding: EdgeInsets.zero,
                items: [for (final key in _vitalOrder) (key, _vitalLabels[key]!)],
                selected: type,
                onSelect: (value) => setState(() => type = value),
              ),
              const SizedBox(height: 8),
              Align(
                alignment: Alignment.centerLeft,
                child: SegmentedButton<int>(
                  showSelectedIcon: false,
                  style: const ButtonStyle(visualDensity: VisualDensity.compact),
                  segments: const [ButtonSegment(value: 30, label: Text('30일')), ButtonSegment(value: 90, label: Text('90일')), ButtonSegment(value: 365, label: Text('1년'))],
                  selected: {days},
                  onSelectionChanged: (value) => setState(() => days = value.first),
                ),
              ),
              const SizedBox(height: 12),
              if (series.length >= 2) chart(context, series),
              const SizedBox(height: 8),
              if (series.isEmpty) const EmptyHint('아직 기록이 없습니다.', icon: Icons.monitor_heart_outlined),
              for (final vital in series.take(30))
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 6),
                  child: Row(children: [
                    SizedBox(width: 92, child: Text(dateTimeShort(vital['measuredAt']), style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText))),
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text.rich(TextSpan(children: [
                          TextSpan(text: '${vitalValue(vital)} ${vital['unit']}', style: const TextStyle(fontWeight: FontWeight.w600)),
                          if (vital['context'] != null)
                            TextSpan(text: ' · ${_glucoseContexts[vital['context']] ?? vital['context']}', style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText)),
                        ])),
                        const SizedBox(height: 3),
                        _LevelChip('${(vital['assessment'] as Map)['label']}', (vital['assessment'] as Map)['level'] as String?),
                      ]),
                    ),
                    IconButton(
                      tooltip: '삭제',
                      visualDensity: VisualDensity.compact,
                      icon: Icon(Icons.delete_outline, size: 20, color: context.gp.secondaryText),
                      onPressed: () async {
                        if (await attempt(context, () => api.delete('/care/vitals/${vital['id']}'))) reload();
                      },
                    ),
                  ]),
                ),
            ],
          ),
          const Footnote('판정은 참고용입니다. 혈압: 대한고혈압학회, 혈당: 대한당뇨병학회, BMI: 대한비만학회(아시아인) 기준. 혈압·혈당·체온·맥박이 범위를 크게 벗어나면 닥터가 상태 확인 메시지를 보냅니다(종류마다 하루 한 번).'),
        ]);
      },
    );
  }
}

// ======================= 건강 일지 =======================
const _scales = [('condition', '컨디션', '나쁨', '좋음'), ('sleep', '수면', '못 잠', '잘 잠'), ('pain', '통증', '없음', '심함'), ('fatigue', '피로', '없음', '심함')];
const _intensities = {'low': '가볍게', 'moderate': '보통', 'high': '격하게'};

class JournalTab extends StatefulWidget {
  const JournalTab({super.key, this.entry = false});

  /// false: 결과 카드(오늘 일지 · 30일 요약), true: 오늘 일지 입력 양식.
  final bool entry;

  @override
  State<JournalTab> createState() => _JournalTabState();
}

class _JournalTabState extends State<JournalTab> {
  Future<void> openEntry() async {
    await openEntryPage(context, '오늘 일지', const JournalTab(entry: true));
    if (mounted) loader.currentState?.reload();
  }

  Widget _journalResult(BuildContext context, String today, Map? todayJournal, Map summary, List<Map> journals) {
    final scores = [
      for (final (key, label, _, _) in _scales)
        if (todayJournal?[key] != null) '$label ${todayJournal![key]}',
    ];
    final exercise = ((todayJournal?['exercise'] as List?) ?? const []).cast<Map>();
    return WorkspaceList(children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(12, 12, 12, 0),
        child: CardGrid(children: [
          ResultCard(
            title: '오늘($today) 일지',
            icon: Icons.edit_note,
            empty: todayJournal == null,
            detail: todayJournal == null
                ? '오늘 컨디션 · 수면 · 통증 · 피로와 운동을 적어 보세요'
                : [
                    if (exercise.isNotEmpty) '운동 ${exercise.map((item) => '${item['type']} ${item['minutes']}분').join(', ')}',
                    if (((todayJournal['supplements'] as List?) ?? const []).isNotEmpty) '영양제 ${(todayJournal['supplements'] as List).join(', ')}',
                    if ('${todayJournal['note'] ?? ''}'.isNotEmpty) '${todayJournal['note']}',
                  ].join('\n'),
            value: scores.isEmpty ? (todayJournal == null ? null : '점수 없음') : scores.join(' · '),
            status: todayJournal == null ? '미작성' : '${dateTimeShort(todayJournal['updatedAt'])} 저장',
            level: todayJournal == null ? 'caution' : 'normal',
            action: '수정하기',
            onTap: openEntry,
          ),
          ResultCard(
            title: '최근 30일',
            icon: Icons.insights_outlined,
            empty: (summary['entries'] as num? ?? 0) == 0,
            detail: (summary['entries'] as num? ?? 0) == 0 ? '일지를 쓰면 평균 컨디션 · 수면 · 운동 합계를 보여 드립니다' : '${summary['entries']}일 기록',
            value: (summary['entries'] as num? ?? 0) == 0
                ? null
                : [
                    if (summary['condition'] != null) '컨디션 ${summary['condition']}',
                    if (summary['sleep'] != null) '수면 ${summary['sleep']}',
                    if (summary['exerciseMinutes'] != null) '운동 ${summary['exerciseMinutes']}분',
                  ].join(' · '),
          ),
        ]),
      ),
      if (journals.isNotEmpty)
        Section(title: '지난 기록', trailing: CountChip('${journals.length}일'), children: [
          for (final journal in journals.take(14))
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 5),
              child: Row(children: [
                SizedBox(width: 52, child: Text('${journal['date']}'.substring(5).replaceFirst('-', '/'), style: const TextStyle(fontWeight: FontWeight.w600))),
                Expanded(
                  child: Text(
                    [for (final (key, label, _, _) in _scales) if (journal[key] != null) '$label ${journal[key]}'].join(' · '),
                    style: TextStyle(fontSize: 13, color: context.gp.secondaryText),
                  ),
                ),
              ]),
            ),
        ]),
    ]);
  }

  final loader = GlobalKey<LoaderState>();
  final values = <String, int?>{};
  final exercise = <Map<String, dynamic>>[];
  final supplements = <String>[];
  final note = TextEditingController();
  final supplement = TextEditingController();
  String? loadedDate;

  @override
  void dispose() {
    note.dispose();
    supplement.dispose();
    super.dispose();
  }

  void fill(Map? journal) {
    values
      ..clear()
      ..addAll({for (final (key, _, _, _) in _scales) key: (journal?[key] as num?)?.toInt()});
    exercise
      ..clear()
      ..addAll(((journal?['exercise'] as List?) ?? const []).cast<Map>().map((item) => Map<String, dynamic>.from(item)));
    supplements
      ..clear()
      ..addAll(((journal?['supplements'] as List?) ?? const []).cast<String>());
    note.text = '${journal?['note'] ?? ''}';
  }

  Future<void> save(String date) async {
    final body = {
      for (final entry in values.entries) entry.key: entry.value,
      'exercise': exercise,
      'supplements': supplements,
      'note': note.text.trim(),
    };
    if (await attempt(context, () => context.read<AppSession>().api.put('/care/journals/$date', body)) && mounted) {
      toast(context, '오늘 일지를 저장했습니다.');
      if (widget.entry) {
        Navigator.of(context).pop(true);
      } else {
        loader.currentState?.reload();
      }
    }
  }

  Future<void> addExercise() async {
    final kind = TextEditingController();
    final minutes = TextEditingController();
    var intensity = 'moderate';
    await _formDialog(
      context,
      title: '운동 추가',
      body: (setState) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        LabeledField(label: '종류', controller: kind, maxLength: 40, hint: '예: 걷기, 수영'),
        LabeledField(label: '시간(분)', controller: minutes, keyboardType: TextInputType.number),
        Wrap(spacing: 6, children: [
          for (final entry in _intensities.entries)
            ChoiceChip(label: Text(entry.value), selected: intensity == entry.key, onSelected: (_) => setState(() => intensity = entry.key)),
        ]),
      ]),
      onSave: () async {
        final value = int.tryParse(minutes.text.trim());
        if (kind.text.trim().isEmpty || value == null || value < 1 || value > 1440) {
          toast(context, '종류와 1~1440분 사이 시간을 적어 주세요.');
          return false;
        }
        setState(() => exercise.add({'type': kind.text.trim(), 'minutes': value, 'intensity': intensity}));
        return true;
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    return Loader<Map>(
      key: loader,
      load: () async => await api.get('/care/journals?days=30') as Map,
      builder: (context, data, _) {
        final today = '${data['today']}';
        final journals = (data['journals'] as List).cast<Map>();
        final todayJournal = journals.where((journal) => journal['date'] == today).firstOrNull;
        if (loadedDate != '$today${todayJournal?['updatedAt']}') {
          loadedDate = '$today${todayJournal?['updatedAt']}';
          fill(todayJournal);
        }
        final summary = data['summary'] as Map;
        if (!widget.entry) return _journalResult(context, today, todayJournal, summary, journals);
        return WorkspaceList(children: [
          Section(
            title: '오늘($today) 일지',
            trailing: CountChip(todayJournal == null ? '아직 안 씀' : '${dateTimeShort(todayJournal['updatedAt'])} 저장'),
            children: [
              for (final (key, label, low, high) in _scales) ...[
                Row(children: [
                  SizedBox(width: 56, child: Text(label, style: const TextStyle(fontWeight: FontWeight.w600))),
                  Text(low, style: TextStyle(fontSize: 11.5, color: context.gp.secondaryText)),
                  const SizedBox(width: 4),
                  Expanded(
                    child: Wrap(alignment: WrapAlignment.center, spacing: 4, children: [
                      for (var score = 1; score <= 5; score++)
                        ChoiceChip(
                          label: Text('$score'),
                          visualDensity: VisualDensity.compact,
                          selected: values[key] == score,
                          onSelected: (on) => setState(() => values[key] = on ? score : null),
                        ),
                    ]),
                  ),
                  const SizedBox(width: 4),
                  Text(high, style: TextStyle(fontSize: 11.5, color: context.gp.secondaryText)),
                ]),
                const SizedBox(height: 6),
              ],
              const Divider(height: 20),
              Row(children: [
                const Expanded(child: Text('운동', style: TextStyle(fontWeight: FontWeight.w600))),
                QuietButton('+ 운동', onPressed: exercise.length >= 10 ? null : addExercise),
              ]),
              if (exercise.isEmpty) Text('기록한 운동이 없습니다.', style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
              Wrap(spacing: 6, runSpacing: 6, children: [
                for (final (index, item) in exercise.indexed)
                  InputChip(
                    label: Text('${item['type']} ${item['minutes']}분 · ${_intensities[item['intensity']] ?? ''}'),
                    onDeleted: () => setState(() => exercise.removeAt(index)),
                  ),
              ]),
              const SizedBox(height: 12),
              const Text('영양제', style: TextStyle(fontWeight: FontWeight.w600)),
              const SizedBox(height: 6),
              Row(children: [
                Expanded(
                  child: TextField(
                    controller: supplement,
                    maxLength: 40,
                    decoration: const InputDecoration(hintText: '예: 비타민D', counterText: '', isDense: true),
                    onSubmitted: (_) => setState(() {
                      if (supplement.text.trim().isNotEmpty && supplements.length < 20) supplements.add(supplement.text.trim());
                      supplement.clear();
                    }),
                  ),
                ),
                QuietButton('추가', onPressed: () => setState(() {
                  if (supplement.text.trim().isNotEmpty && supplements.length < 20) supplements.add(supplement.text.trim());
                  supplement.clear();
                })),
              ]),
              Wrap(spacing: 6, runSpacing: 6, children: [
                for (final (index, item) in supplements.indexed) InputChip(label: Text(item), onDeleted: () => setState(() => supplements.removeAt(index))),
              ]),
              const SizedBox(height: 12),
              LabeledField(label: '메모', controller: note, maxLength: 500, maxLines: 3),
              Align(alignment: Alignment.centerRight, child: SaveButton('일지 저장', onPressed: () => save(today))),
            ],
          ),
        ]);
      },
    );
  }
}

// ======================= 복약 =======================
class MedicationsTab extends StatefulWidget {
  const MedicationsTab({super.key});

  @override
  State<MedicationsTab> createState() => _MedicationsTabState();
}

class _MedicationsTabState extends State<MedicationsTab> {
  final loader = GlobalKey<LoaderState>();

  Future<void> edit([Map? med]) async {
    final api = context.read<AppSession>().api;
    final name = TextEditingController(text: '${med?['name'] ?? ''}');
    final dosage = TextEditingController(text: '${med?['dosage'] ?? ''}');
    final purpose = TextEditingController(text: '${med?['purpose'] ?? ''}');
    final times = <String>{...((med?['times'] as List?) ?? const ['08:00']).cast<String>()};
    String? start = med?['startDate'] as String?;
    String? end = med?['endDate'] as String?;
    await _formDialog(
      context,
      title: med == null ? '약 추가' : '약 수정',
      body: (setState) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        LabeledField(label: '약 이름', controller: name, maxLength: 60),
        LabeledField(label: '용량 (선택)', controller: dosage, maxLength: 60, hint: '예: 1정, 5mg'),
        LabeledField(label: '먹는 이유 (선택)', controller: purpose, maxLength: 100, hint: '예: 혈압'),
        Text('복용 시각', style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
        Wrap(spacing: 6, runSpacing: 6, children: [
          for (final time in (times.toList()..sort())) InputChip(label: Text(time), onDeleted: times.length <= 1 ? null : () => setState(() => times.remove(time))),
          ActionChip(
            avatar: const Icon(Icons.add, size: 16),
            label: const Text('시각 추가'),
            onPressed: times.length >= 8
                ? null
                : () async {
                    final picked = await showTimePicker(context: context, initialTime: const TimeOfDay(hour: 12, minute: 0));
                    if (picked != null) setState(() => times.add(_hm(picked)));
                  },
          ),
        ]),
        const SizedBox(height: 12),
        Row(children: [
          for (final (label, isStart) in const [('시작일', true), ('종료일', false)])
            Expanded(
              child: TextButton.icon(
                icon: const Icon(Icons.event, size: 18),
                label: Text('$label ${(isStart ? start : end) ?? '없음'}'),
                onPressed: () async {
                  final picked = await showDatePicker(context: context, firstDate: DateTime(2000), lastDate: DateTime(2100), initialDate: DateTime.now());
                  setState(() => isStart ? start = picked == null ? null : _day(picked) : end = picked == null ? null : _day(picked));
                },
              ),
            ),
        ]),
      ]),
      onSave: () async {
        Map? result;
        final body = {
          'name': name.text.trim(),
          'dosage': dosage.text.trim(),
          'purpose': purpose.text.trim(),
          'times': times.toList()..sort(),
          'startDate': start,
          'endDate': end,
        };
        final ok = await attempt(context, () async => result = await (med == null ? api.post('/care/medications', body) : api.patch('/care/medications/${med['id']}', body)) as Map);
        if (ok && mounted) {
          toast(context, '${result?['warning'] ?? '저장했습니다.'}');
          loader.currentState?.reload();
        }
        return ok;
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    return Loader<Map>(
      key: loader,
      load: () async => await api.get('/care/medications') as Map,
      builder: (context, data, reload) {
        final today = data['today'] as Map;
        final doses = (today['doses'] as List).cast<Map>();
        final meds = (data['medications'] as List).cast<Map>();
        return WorkspaceList(children: [
          Section(
            title: '오늘 복약',
            trailing: CountChip('${today['taken']}/${today['total']} · 지금 ${today['now']}'),
            padding: doses.isNotEmpty,
            children: [
              if (doses.isEmpty) const EmptyHint('오늘 먹을 약이 없습니다. 아래에서 약을 추가하세요.', icon: Icons.medication_outlined),
              for (final dose in doses)
                CheckboxListTile(
                  value: dose['takenAt'] != null,
                  onChanged: (on) async {
                    if (await attempt(context, () => api.put('/care/medications/${dose['medicationId']}/doses', {'slot': dose['slot'], 'taken': on == true}))) reload();
                  },
                  title: Text('${dose['slot']}  ${dose['name']}${'${dose['dosage'] ?? ''}'.isEmpty ? '' : ' · ${dose['dosage']}'}'),
                  subtitle: dose['takenAt'] != null
                      ? Text('${clockTime(dose['takenAt'])} 체크')
                      : dose['due'] == true
                          ? Text('복용 시각이 지났습니다', style: TextStyle(color: levelColor(context, 'caution')))
                          : null,
                ),
            ],
          ),
          MedPhotoSection(doses: doses, onSaved: reload),
          Section(
            title: '내 약',
            trailing: QuietButton('+ 약 추가', onPressed: () => edit()),
            children: [
              if (meds.isEmpty) Text('등록한 약이 없습니다.', style: TextStyle(color: context.gp.secondaryText)),
              for (final (index, med) in meds.indexed) ...[
                if (index > 0) const Divider(height: 20),
                Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Icon(Icons.medication_outlined, color: med['active'] == true ? context.cs.primary : context.gp.secondaryText),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text('${med['name']}${'${med['dosage'] ?? ''}'.isEmpty ? '' : ' · ${med['dosage']}'}${med['active'] == true ? '' : ' (중단)'}',
                          style: const TextStyle(fontWeight: FontWeight.w600)),
                      Text(
                        [
                          (med['times'] as List).join(', '),
                          if ('${med['purpose'] ?? ''}'.isNotEmpty) '${med['purpose']}',
                          if (med['startDate'] != null || med['endDate'] != null) '${med['startDate'] ?? ''} ~ ${med['endDate'] ?? ''}',
                        ].join(' · '),
                        style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText),
                      ),
                      if (med['adherence'] != null)
                        Padding(
                          padding: const EdgeInsets.only(top: 6),
                          child: Row(children: [
                            Expanded(
                              child: ClipRRect(
                                borderRadius: BorderRadius.circular(4),
                                child: LinearProgressIndicator(value: ((med['adherence'] as Map)['rate'] as num) / 100, minHeight: 6),
                              ),
                            ),
                            const SizedBox(width: 8),
                            Text('7일 복용 ${(med['adherence'] as Map)['taken']}/${(med['adherence'] as Map)['planned']} (${(med['adherence'] as Map)['rate']}%)',
                                style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
                          ]),
                        ),
                    ]),
                  ),
                  PopupMenuButton<String>(
                    onSelected: (action) async {
                      if (action == 'edit') return edit(med);
                      if (action == 'toggle') {
                        if (await attempt(context, () => api.patch('/care/medications/${med['id']}', {'active': med['active'] != true}))) reload();
                        return;
                      }
                      if (!await confirm(context, '약 삭제', '${med['name']}과(와) 복용 기록을 지울까요?', action: '삭제', danger: true) || !context.mounted) return;
                      if (await attempt(context, () => api.delete('/care/medications/${med['id']}'))) reload();
                    },
                    itemBuilder: (_) => [
                      const PopupMenuItem(value: 'edit', child: Text('수정')),
                      PopupMenuItem(value: 'toggle', child: Text(med['active'] == true ? '복용 중단' : '다시 복용')),
                      const PopupMenuItem(value: 'delete', child: Text('삭제')),
                    ],
                  ),
                ]),
              ],
            ],
          ),
          const Footnote('복용률은 최근 7일 동안 먹어야 했던 횟수(오늘은 지금 시각까지) 중 체크한 횟수입니다. 지난 7일 안의 기록만 고칠 수 있습니다. 같은 이름의 약을 두 번 등록하면 중복 복용을 확인하도록 알려 드립니다.'),
        ]);
      },
    );
  }
}

// ======================= 진료 · 검사 =======================
class VisitsTab extends StatefulWidget {
  const VisitsTab({super.key});

  @override
  State<VisitsTab> createState() => _VisitsTabState();
}

class _TestRow {
  _TestRow([Map? item])
      : name = TextEditingController(text: '${item?['name'] ?? ''}'),
        value = TextEditingController(text: '${item?['value'] ?? ''}'),
        unit = TextEditingController(text: '${item?['unit'] ?? ''}'),
        low = TextEditingController(text: '${item?['low'] ?? ''}'),
        high = TextEditingController(text: '${item?['high'] ?? ''}');
  final TextEditingController name, value, unit, low, high;
  Map<String, dynamic> toJson() => {
        'name': name.text.trim(),
        'value': _num(value.text) ?? value.text.trim(),
        'unit': unit.text.trim(),
        'low': _num(low.text),
        'high': _num(high.text),
      };
}

class _VisitsTabState extends State<VisitsTab> {
  final loader = GlobalKey<LoaderState>();

  Future<void> edit([Map? visit]) async {
    final api = context.read<AppSession>().api;
    var date = '${visit?['visitDate'] ?? _day(DateTime.now())}';
    final hospital = TextEditingController(text: '${visit?['hospital'] ?? ''}');
    final department = TextEditingController(text: '${visit?['department'] ?? ''}');
    final doctor = TextEditingController(text: '${visit?['doctor'] ?? ''}');
    final diagnosis = TextEditingController(text: '${visit?['diagnosis'] ?? ''}');
    final note = TextEditingController(text: '${visit?['note'] ?? ''}');
    final tests = [for (final item in ((visit?['tests'] as List?) ?? const []).cast<Map>()) _TestRow(item)];
    Widget small(TextEditingController controller, String hint, {bool number = false}) => Expanded(
          child: Padding(
            padding: const EdgeInsets.only(right: 4),
            child: TextField(
              controller: controller,
              keyboardType: number ? const TextInputType.numberWithOptions(decimal: true) : null,
              decoration: InputDecoration(hintText: hint, isDense: true),
            ),
          ),
        );
    await _formDialog(
      context,
      title: visit == null ? '진료 기록 추가' : '진료 기록 수정',
      body: (setState) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        TextButton.icon(
          icon: const Icon(Icons.event),
          label: Text('진료일 $date'),
          onPressed: () async {
            final picked = await showDatePicker(context: context, firstDate: DateTime(1950), lastDate: DateTime.now(), initialDate: DateTime.tryParse(date) ?? DateTime.now());
            if (picked != null) setState(() => date = _day(picked));
          },
        ),
        LabeledField(label: '병원', controller: hospital, maxLength: 80),
        Row(children: [
          Expanded(child: LabeledField(label: '진료과', controller: department, maxLength: 40)),
          const SizedBox(width: 10),
          Expanded(child: LabeledField(label: '의사', controller: doctor, maxLength: 40)),
        ]),
        LabeledField(label: '진단', controller: diagnosis, maxLength: 200),
        LabeledField(label: '메모', controller: note, maxLength: 1000, maxLines: 3),
        Row(children: [
          Text('검사 결과', style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
          const Spacer(),
          QuietButton('+ 항목', onPressed: tests.length >= 40 ? null : () => setState(() => tests.add(_TestRow()))),
        ]),
        for (final (index, row) in tests.indexed)
          Padding(
            padding: const EdgeInsets.only(bottom: 6),
            child: Row(children: [
              small(row.name, '항목'),
              small(row.value, '값'),
              small(row.unit, '단위'),
              small(row.low, '하한', number: true),
              small(row.high, '상한', number: true),
              IconButton(visualDensity: VisualDensity.compact, icon: const Icon(Icons.close, size: 18), onPressed: () => setState(() => tests.removeAt(index))),
            ]),
          ),
        if (tests.isNotEmpty) Text('하한·상한(검사지의 참고치)을 적으면 낮음·정상·높음을 표시합니다.', style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
      ]),
      onSave: () async {
        final body = {
          'visitDate': date,
          'hospital': hospital.text.trim(),
          'department': department.text.trim(),
          'doctor': doctor.text.trim(),
          'diagnosis': diagnosis.text.trim(),
          'note': note.text.trim(),
          'tests': [for (final row in tests) if (row.name.text.trim().isNotEmpty) row.toJson()],
        };
        final ok = await attempt(context, () => visit == null ? api.post('/care/visits', body) : api.patch('/care/visits/${visit['id']}', body));
        if (ok) loader.currentState?.reload();
        return ok;
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    const statusText = {'high': '높음', 'low': '낮음', 'normal': '정상'};
    return Loader<List<Map>>(
      key: loader,
      load: () async => ((await api.get('/care/visits') as Map)['visits'] as List).cast<Map>(),
      builder: (context, visits, reload) => WorkspaceList(children: [
        Section(
          title: '진료 기록',
          trailing: QuietButton('+ 기록 추가', onPressed: () => edit()),
          children: [
            if (visits.isEmpty) Text('아직 진료 기록이 없습니다. 병원 방문과 검사 결과를 적어 두면 한곳에서 볼 수 있습니다.', style: TextStyle(color: context.gp.secondaryText, height: 1.5)),
            for (final (index, visit) in visits.indexed) ...[
              if (index > 0) const Divider(height: 24),
              Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('${visit['visitDate']} · ${visit['hospital']}${'${visit['department'] ?? ''}'.isEmpty ? '' : ' ${visit['department']}'}',
                        style: const TextStyle(fontWeight: FontWeight.w600)),
                    if ('${visit['diagnosis'] ?? ''}'.isNotEmpty) Text('진단: ${visit['diagnosis']}'),
                    if ('${visit['doctor'] ?? ''}'.isNotEmpty) Text('의사: ${visit['doctor']}', style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText)),
                    if ('${visit['note'] ?? ''}'.isNotEmpty) Text('${visit['note']}', style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
                  ]),
                ),
                IconButton(tooltip: '수정', icon: const Icon(Icons.edit_outlined, size: 20), onPressed: () => edit(visit)),
                IconButton(
                  tooltip: '삭제',
                  icon: Icon(Icons.delete_outline, size: 20, color: context.gp.secondaryText),
                  onPressed: () async {
                    if (await confirm(context, '진료 기록 삭제', '${visit['visitDate']} ${visit['hospital']} 기록을 지울까요?', action: '삭제', danger: true) &&
                        context.mounted &&
                        await attempt(context, () => api.delete('/care/visits/${visit['id']}'))) {
                      reload();
                    }
                  },
                ),
              ]),
              for (final test in (visit['tests'] as List).cast<Map>())
                Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Row(children: [
                    Expanded(child: Text('${test['name']}', style: const TextStyle(fontSize: 13))),
                    Text('${test['value']} ${test['unit'] ?? ''}', style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
                    const SizedBox(width: 6),
                    if (test['low'] != null || test['high'] != null)
                      Text('(${test['low'] ?? ''}~${test['high'] ?? ''})', style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
                    const SizedBox(width: 6),
                    if (test['status'] != null) _LevelChip(statusText[test['status']] ?? '', test['status'] == 'normal' ? 'normal' : test['status'] == 'high' ? 'high' : 'low'),
                  ]),
                ),
            ],
          ],
        ),
      ]),
    );
  }
}

// ======================= 예약 =======================
class AppointmentsTab extends StatefulWidget {
  const AppointmentsTab({super.key});

  @override
  State<AppointmentsTab> createState() => _AppointmentsTabState();
}

class _AppointmentsTabState extends State<AppointmentsTab> {
  final loader = GlobalKey<LoaderState>();

  Future<void> add() async {
    final api = context.read<AppSession>().api;
    var at = DateTime.now().add(const Duration(days: 1)).copyWith(hour: 10, minute: 0, second: 0, millisecond: 0, microsecond: 0);
    final hospital = TextEditingController();
    final department = TextEditingController();
    final purpose = TextEditingController();
    final note = TextEditingController();
    await _formDialog(
      context,
      title: '진료 예약 추가',
      body: (setState) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Expanded(
            child: TextButton.icon(
              icon: const Icon(Icons.event),
              label: Text(_day(at)),
              onPressed: () async {
                final picked = await showDatePicker(context: context, firstDate: DateTime.now().subtract(const Duration(days: 1)), lastDate: DateTime(2100), initialDate: at);
                if (picked != null) setState(() => at = picked.copyWith(hour: at.hour, minute: at.minute));
              },
            ),
          ),
          Expanded(
            child: TextButton.icon(
              icon: const Icon(Icons.schedule),
              label: Text(_hm(TimeOfDay.fromDateTime(at))),
              onPressed: () async {
                final picked = await showTimePicker(context: context, initialTime: TimeOfDay.fromDateTime(at));
                if (picked != null) setState(() => at = at.copyWith(hour: picked.hour, minute: picked.minute));
              },
            ),
          ),
        ]),
        LabeledField(label: '병원', controller: hospital, maxLength: 80),
        LabeledField(label: '진료과 (선택)', controller: department, maxLength: 40),
        LabeledField(label: '목적 (선택)', controller: purpose, maxLength: 100, hint: '예: 검사 결과 상담'),
        LabeledField(label: '메모 (선택)', controller: note, maxLength: 300),
      ]),
      onSave: () async {
        final ok = await attempt(
          context,
          () => api.post('/care/appointments', {
            'at': at.toUtc().toIso8601String(),
            'hospital': hospital.text.trim(),
            'department': department.text.trim(),
            'purpose': purpose.text.trim(),
            'note': note.text.trim(),
          }),
        );
        if (ok) loader.currentState?.reload();
        return ok;
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    const statusText = {'scheduled': '예정', 'completed': '다녀옴', 'cancelled': '취소'};
    return Loader<Map>(
      key: loader,
      load: () async => await api.get('/care/appointments') as Map,
      builder: (context, data, reload) {
        final upcoming = (data['upcoming'] as List).cast<Map>();
        final past = (data['appointments'] as List).cast<Map>().where((item) => !upcoming.any((next) => next['id'] == item['id'])).toList();
        Widget tile(Map item, {bool next = false}) => Padding(
              padding: const EdgeInsets.symmetric(vertical: 6),
              child: Row(children: [
                Icon(next ? Icons.event_available : Icons.event_note, color: next ? context.cs.primary : context.gp.secondaryText),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('${dateTimeShort(item['at'])} · ${item['hospital']}${'${item['department'] ?? ''}'.isEmpty ? '' : ' ${item['department']}'}',
                        style: const TextStyle(fontWeight: FontWeight.w600)),
                    if ('${item['purpose'] ?? ''}'.isNotEmpty) Text('${item['purpose']}', style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText)),
                  ]),
                ),
                if (!next) CountChip(statusText[item['status']] ?? '${item['status']}'),
                PopupMenuButton<String>(
                  onSelected: (action) async {
                    final ok = action == 'delete'
                        ? await attempt(context, () => api.delete('/care/appointments/${item['id']}'))
                        : await attempt(context, () => api.patch('/care/appointments/${item['id']}', {'status': action}));
                    if (ok) reload();
                  },
                  itemBuilder: (_) => const [
                    PopupMenuItem(value: 'completed', child: Text('다녀옴')),
                    PopupMenuItem(value: 'cancelled', child: Text('취소')),
                    PopupMenuItem(value: 'scheduled', child: Text('다시 예정으로')),
                    PopupMenuItem(value: 'delete', child: Text('삭제')),
                  ],
                ),
              ]),
            );
        return WorkspaceList(children: [
          Section(
            title: '다가오는 예약',
            trailing: QuietButton('+ 예약 추가', onPressed: add),
            children: [
              if (upcoming.isEmpty) Text('예정된 진료 예약이 없습니다.', style: TextStyle(color: context.gp.secondaryText)),
              for (final item in upcoming) tile(item, next: true),
            ],
          ),
          if (past.isNotEmpty) Section(title: '지난 예약', trailing: CountChip('${past.length}'), children: [for (final item in past) tile(item)]),
          const Footnote('3일 안의 예약은 AI 컨설턴트 닥터의 상태 확인에 표시됩니다.'),
        ]);
      },
    );
  }
}

// ======================= 가족 병력 =======================
/// 가족 병력 화면에서 '이 가족력으로 유전 상담'을 누르면 유전 상담 탭에 미리 채울 내용.
List<Map<String, String>> geneticsPrefill = [];

class FamilyHistoryTab extends StatefulWidget {
  const FamilyHistoryTab({super.key, required this.onCounsel});
  final VoidCallback onCounsel;

  @override
  State<FamilyHistoryTab> createState() => _FamilyHistoryTabState();
}

class _FamilyHistoryTabState extends State<FamilyHistoryTab> {
  final loader = GlobalKey<LoaderState>();

  Future<void> edit(Map relations, [Map? member]) async {
    final api = context.read<AppSession>().api;
    var relation = '${member?['relation'] ?? 'father'}';
    var deceased = member?['deceased'] == true;
    final name = TextEditingController(text: '${member?['name'] ?? ''}');
    final conditions = TextEditingController(text: ((member?['conditions'] as List?) ?? const []).join(', '));
    final note = TextEditingController(text: '${member?['note'] ?? ''}');
    await _formDialog(
      context,
      title: member == null ? '가족 병력 추가' : '가족 병력 수정',
      body: (setState) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        LabeledSelect<String>(
          label: '관계',
          value: relation,
          items: [for (final entry in relations.entries) (entry.key as String, '${(entry.value as Map)['label']} (${(entry.value as Map)['degree']}차 가족)')],
          onChanged: (value) => setState(() => relation = value),
        ),
        LabeledField(label: '이름 (선택)', controller: name, maxLength: 40),
        LabeledField(label: '질환 (쉼표로 구분)', controller: conditions, maxLength: 600, hint: '예: 고혈압, 대장암'),
        SwitchListTile(contentPadding: EdgeInsets.zero, title: const Text('돌아가셨어요'), value: deceased, onChanged: (value) => setState(() => deceased = value)),
        LabeledField(label: '메모 (선택)', controller: note, maxLength: 300, hint: '예: 50대에 진단'),
      ]),
      onSave: () async {
        final body = {
          'relation': relation,
          'name': name.text.trim(),
          'deceased': deceased,
          'conditions': conditions.text.split(RegExp(r'[,，\n]')).map((item) => item.trim()).where((item) => item.isNotEmpty).toList(),
          'note': note.text.trim(),
        };
        final ok = await attempt(context, () => member == null ? api.post('/care/family-history', body) : api.patch('/care/family-history/${member['id']}', body));
        if (ok) loader.currentState?.reload();
        return ok;
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    const levels = {'consult': ('상담 권장', 'high'), 'watch': ('관심', 'caution'), 'note': ('참고', 'normal')};
    return Loader<Map>(
      key: loader,
      load: () async => await api.get('/care/family-history') as Map,
      builder: (context, data, reload) {
        final relations = data['relations'] as Map;
        final members = (data['members'] as List).cast<Map>();
        final risk = (data['risk'] as List).cast<Map>();
        return WorkspaceList(children: [
          Section(
            title: '질환별 가족력',
            trailing: CountChip('${risk.length}개 질환'),
            children: [
              if (risk.isEmpty) Text('가족 병력을 추가하면 질환별로 어느 가족에게 있었는지 묶어 보여 드립니다.', style: TextStyle(color: context.gp.secondaryText, height: 1.5)),
              for (final (index, entry) in risk.indexed) ...[
                if (index > 0) const Divider(height: 20),
                Row(children: [
                  Expanded(child: Text('${entry['condition']}', style: const TextStyle(fontWeight: FontWeight.w700))),
                  _LevelChip(levels[entry['level']]!.$1, levels[entry['level']]!.$2),
                ]),
                const SizedBox(height: 4),
                Text(
                  '1차 가족 ${(entry['counts'] as Map)['first']}명 · 2차 ${(entry['counts'] as Map)['second']}명 · 3차 ${(entry['counts'] as Map)['third']}명',
                  style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText),
                ),
                const SizedBox(height: 6),
                Wrap(spacing: 6, runSpacing: 6, children: [
                  for (final relative in (entry['relatives'] as List).cast<Map>())
                    Chip(visualDensity: VisualDensity.compact, label: Text('${relative['relationLabel']}${'${relative['name'] ?? ''}'.isEmpty ? '' : ' ${relative['name']}'}')),
                ]),
              ],
              if (risk.isNotEmpty) ...[
                const SizedBox(height: 12),
                Align(
                  alignment: Alignment.centerRight,
                  child: SaveButton('이 가족력으로 유전 상담', onPressed: () {
                    geneticsPrefill = [
                      for (final member in members)
                        if ((member['conditions'] as List).isNotEmpty)
                          {'relation': '${member['relationLabel']}', 'conditions': (member['conditions'] as List).join(', ')},
                    ];
                    widget.onCounsel();
                  }),
                ),
              ],
            ],
          ),
          Section(
            title: '가족 병력',
            trailing: QuietButton('+ 가족 추가', onPressed: () => edit(relations)),
            children: [
              if (members.isEmpty) Text('앱에 가입하지 않은 가족이나 돌아가신 분의 병력도 적을 수 있습니다.', style: TextStyle(color: context.gp.secondaryText)),
              for (final member in members)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text('${member['relationLabel']}${'${member['name'] ?? ''}'.isEmpty ? '' : ' ${member['name']}'}${member['deceased'] == true ? ' (작고)' : ''}'),
                  subtitle: Text([
                    (member['conditions'] as List).isEmpty ? '병력 없음' : (member['conditions'] as List).join(', '),
                    if ('${member['note'] ?? ''}'.isNotEmpty) '${member['note']}',
                  ].join(' · ')),
                  trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                    IconButton(tooltip: '수정', icon: const Icon(Icons.edit_outlined, size: 20), onPressed: () => edit(relations, member)),
                    IconButton(
                      tooltip: '삭제',
                      icon: Icon(Icons.delete_outline, size: 20, color: context.gp.secondaryText),
                      onPressed: () async {
                        if (await attempt(context, () => api.delete('/care/family-history/${member['id']}'))) reload();
                      },
                    ),
                  ]),
                ),
            ],
          ),
          const Footnote('단계: 1차 가족(부모·형제자매·자녀) 2명 이상이면 상담 권장, 1명이면 관심, 그 밖은 참고입니다. 확률이나 점수가 아니며, 유전체 분석이 연결되면 KDGSR·FDRM 기반 분석으로 넓힐 예정입니다.'),
        ]);
      },
    );
  }
}

// ======================= 권장 검진 =======================
class ScreeningsTab extends StatelessWidget {
  const ScreeningsTab({super.key, required this.onEditHealth});
  final VoidCallback onEditHealth;

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    return Loader<Map>(
      load: () async => await api.get('/care/screenings') as Map,
      builder: (context, data, _) {
        final items = (data['items'] as List).cast<Map>();
        return WorkspaceList(children: [
          const CheckupRecords(),
          Section(
            title: '나에게 맞는 국가검진',
            trailing: CountChip(data['age'] == null ? '나이 모름' : '만 ${data['age']}세${data['sex'] == 'female' ? ' · 여성' : data['sex'] == 'male' ? ' · 남성' : ''}'),
            children: [
              if (data['missing'] != null) ...[
                Text('${data['missing']}을(를) 건강정보에 입력하면 나이·성별에 맞는 검진을 보여 드립니다.', style: TextStyle(color: context.gp.secondaryText, height: 1.5)),
                const SizedBox(height: 10),
                Align(alignment: Alignment.centerLeft, child: SaveButton('건강정보 입력', onPressed: onEditHealth)),
              ],
              for (final (index, item) in items.indexed) ...[
                if (index > 0) const Divider(height: 20),
                Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Icon(Icons.fact_check_outlined, color: context.cs.primary),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Row(children: [
                        Text('${item['name']}', style: const TextStyle(fontWeight: FontWeight.w600)),
                        if (item['conditional'] == true) ...[const SizedBox(width: 6), const CountChip('해당 시')],
                      ]),
                      Text('${item['when']} · ${item['who']}', style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText)),
                      if (item['familyNote'] != null)
                        Padding(
                          padding: const EdgeInsets.only(top: 4),
                          child: Text('${item['familyNote']}', style: TextStyle(fontSize: 12.5, color: levelColor(context, 'caution'))),
                        ),
                    ]),
                  ),
                ]),
              ],
            ],
          ),
          Footnote('${data['source']}. 실제 대상 여부와 일정은 국민건강보험공단 안내(검진 대상 조회)로 확인하세요.'),
        ]);
      },
    );
  }
}

/// 바이탈 기록 창(헬스케어 · ＋ 기록 버튼에서 같이 씀). 저장하면 그 종류를, 취소하면 null.
Future<String?> showVitalEntry(BuildContext context, {String initial = 'bp'}) async {
  String? savedKind;
  final api = context.read<AppSession>().api;
  var kind = initial;
  var glucose = 'fasting';
  final first = TextEditingController();
  final second = TextEditingController();
  final note = TextEditingController();
  await _formDialog(
    context,
    title: '바이탈 기록',
    body: (setState) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Wrap(spacing: 6, runSpacing: 6, children: [
        for (final key in _vitalOrder) ChoiceChip(label: Text(_vitalLabels[key]!), selected: kind == key, onSelected: (_) => setState(() => kind = key)),
      ]),
      const SizedBox(height: 14),
      if (kind == 'bp')
        Row(children: [
          Expanded(child: LabeledField(label: '수축기(위)', controller: first, keyboardType: TextInputType.number, hint: '예: 120')),
          const SizedBox(width: 10),
          Expanded(child: LabeledField(label: '이완기(아래)', controller: second, keyboardType: TextInputType.number, hint: '예: 80')),
        ])
      else
        LabeledField(
          label: '${_vitalLabels[kind]} (${const {'pulse': '회/분', 'temp': '℃', 'glucose': 'mg/dL', 'weight': 'kg'}[kind]})',
          controller: first,
          keyboardType: const TextInputType.numberWithOptions(decimal: true),
        ),
      if (kind == 'glucose')
        Wrap(spacing: 6, children: [
          for (final entry in _glucoseContexts.entries)
            ChoiceChip(label: Text(entry.value), selected: glucose == entry.key, onSelected: (_) => setState(() => glucose = entry.key)),
        ]),
      const SizedBox(height: 8),
      LabeledField(label: '메모 (선택)', controller: note, maxLength: 200),
    ]),
    onSave: () async {
      final body = kind == 'bp'
          ? {'type': kind, 'systolic': _num(first.text), 'diastolic': _num(second.text)}
          : {'type': kind, 'value': _num(first.text), if (kind == 'glucose') 'context': glucose};
      Map? saved;
      final ok = await attempt(context, () async => saved = await api.post('/care/vitals', {...body, if (note.text.trim().isNotEmpty) 'note': note.text.trim()}) as Map);
      if (ok && context.mounted) {
        final vital = saved!['vital'] as Map;
        toast(context, '${_vitalLabels[kind]} ${vitalValue(vital)} 저장 · ${(vital['assessment'] as Map)['label']}');
        savedKind = kind;
      }
      return ok;
    },
  );
  return savedKind;
}
