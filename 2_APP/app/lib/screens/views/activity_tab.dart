import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/health_sync.dart';
import '../../core/session.dart';
import '../../core/format.dart';
import '../../core/theme.dart';
import '../../widgets/charts.dart';
import '../../widgets/common.dart';
import '../../widgets/kit.dart';
import 'care_cards.dart';

/// 헬스케어 › 활동: 걸음 수 · 활동 시간 · 수면(서버 /api/care/activity).
/// 휴대폰 앱에서는 건강 데이터(Health Connect · 건강 앱)를 읽어 오고, 웹에서는 직접 적는다.
/// AI 컨설턴트 닥터의 아침 브리핑(움직임 · 생체 리듬)이 이 기록을 쓴다.
class ActivityTab extends StatefulWidget {
  const ActivityTab({super.key, this.entry = false});

  /// false: 결과 카드 · 그래프, true: 직접 입력 · 휴대폰에서 가져오기.
  final bool entry;

  @override
  State<ActivityTab> createState() => _ActivityTabState();
}

String _day(DateTime time) =>
    '${time.year.toString().padLeft(4, '0')}-${time.month.toString().padLeft(2, '0')}-${time.day.toString().padLeft(2, '0')}';

String sleepText(num? minutes) => minutes == null ? '-' : '${minutes ~/ 60}시간 ${(minutes % 60).round()}분';

class _ActivityTabState extends State<ActivityTab> {
  Future<void> openEntry() async {
    await openEntryPage(context, '활동 · 수면 입력', const ActivityTab(entry: true));
    if (mounted) loader.currentState?.reload();
  }

  Widget _todayCard(BuildContext context, List<Map> days) {
    final todayKey = _day(DateTime.now());
    final yesterdayKey = _day(DateTime.now().subtract(const Duration(days: 1)));
    final today = days.where((day) => day['date'] == todayKey).firstOrNull;
    final yesterday = days.where((day) => day['date'] == yesterdayKey).firstOrNull;
    final shown = today ?? yesterday;
    return ResultCard(
      title: shown == today && today != null ? '오늘 기록' : '어제 기록',
      icon: Icons.directions_walk,
      empty: shown == null,
      detail: shown == null
          ? '걸음 수 · 활동 시간 · 수면을 직접 적거나 휴대폰 건강 데이터에서 가져오세요'
          : '활동 ${shown['activeMinutes'] ?? '-'}분 · 수면 ${sleepText(shown['sleepMinutes'] as num?)}',
      value: shown?['steps'] == null ? (shown == null ? null : '걸음 -') : '${comma(shown!['steps'] as num)}보',
      status: shown == null ? null : ((shown['sources'] as List).any((source) => source != 'manual') ? '휴대폰' : '직접 입력'),
      level: 'normal',
      action: '입력 · 가져오기',
      onTap: openEntry,
    );
  }

  final loader = GlobalKey<LoaderState>();
  final steps = TextEditingController();
  final active = TextEditingController();
  final sleepHours = TextEditingController();
  final sleepMinutes = TextEditingController();
  int dayOffset = 0; // 0 오늘, 1 어제
  bool syncing = false;

  @override
  void dispose() {
    for (final controller in [steps, active, sleepHours, sleepMinutes]) {
      controller.dispose();
    }
    super.dispose();
  }

  Future<void> sync() async {
    final api = context.read<AppSession>().api;
    setState(() => syncing = true);
    final saved = await guard(context, () async {
      final days = await DeviceHealth.readDays(14);
      if (days == null) return -1;
      await api.post('/care/activity/sync', {'source': DeviceHealth.source, 'entries': days});
      // 스마트워치 원자료(심박 · 수면 단계 등)는 30일치를 1000건씩 나눠 보낸다. 서버가 중복을 거른다.
      final samples = await DeviceHealth.readSamples(30) ?? const [];
      for (var index = 0; index < samples.length; index += 1000) {
        await api.post('/care/wearable/sync', {'source': DeviceHealth.source, 'samples': samples.sublist(index, (index + 1000).clamp(0, samples.length))});
      }
      return days.length;
    });
    if (!mounted) return;
    setState(() => syncing = false);
    if (saved == null) return;
    toast(context, saved < 0 ? '${DeviceHealth.label} 권한을 받지 못했습니다. 설정에서 걸음 수·수면 읽기를 허용해 주세요.' : '$saved일치 기록을 가져왔습니다.');
    loader.currentState?.reload();
  }

  Future<void> save() async {
    int? read(TextEditingController controller) => controller.text.trim().isEmpty ? null : int.tryParse(controller.text.trim());
    final hours = read(sleepHours);
    final minutes = read(sleepMinutes);
    final body = {
      'steps': read(steps),
      'activeMinutes': read(active),
      'sleepMinutes': hours == null && minutes == null ? null : (hours ?? 0) * 60 + (minutes ?? 0),
    };
    if (body.values.every((value) => value == null)) {
      toast(context, '걸음 수 · 활동 시간 · 수면 중 하나는 적어 주세요.');
      return;
    }
    final date = _day(DateTime.now().subtract(Duration(days: dayOffset)));
    if (await attempt(context, () => context.read<AppSession>().api.put('/care/activity/$date', body)) && mounted) {
      toast(context, '${dayOffset == 0 ? '오늘' : '어제'} 기록을 저장했습니다.');
      for (final controller in [steps, active, sleepHours, sleepMinutes]) {
        controller.clear();
      }
      if (widget.entry) {
        Navigator.of(context).pop(true);
      } else {
        loader.currentState?.reload();
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    return Loader<(Map, Map)>(
      key: loader,
      load: () async {
        final results = await Future.wait([api.get('/care/activity?days=56'), api.get('/care/wearable?days=30')]);
        return (results[0] as Map, results[1] as Map);
      },
      builder: (context, both, _) {
        final (data, wearable) = both;
        final all = (data['days'] as List).cast<Map>();
        final cutoff = _day(DateTime.now().subtract(const Duration(days: 13)));
        final days = all.where((day) => '${day['date']}'.compareTo(cutoff) >= 0).toList();
        final maxSteps = days.fold<num>(0, (max, day) => (day['steps'] as num? ?? 0) > max ? day['steps'] as num : max);
        return WorkspaceList(children: [
          if (widget.entry) ...[
          Section(title: '휴대폰 건강 데이터', children: [
              if (DeviceHealth.supported) ...[
                Text('${DeviceHealth.label}에서 최근 14일의 걸음 수 · 수면 · 운동 시간과, 스마트워치가 남긴 최근 30일의 심박 · 심박변이도 · 산소포화도 · 수면 단계 · 혈압 · 혈당 · 체중을 읽어 옵니다(읽기만, 쓰지 않음). '
                    '갤럭시워치는 삼성 헬스, 그 밖의 워치는 각 앱에서 ${DeviceHealth.label}에 기록을 보내도록 켜 두세요.',
                    style: TextStyle(height: 1.5, color: context.gp.secondaryText)),
                FormFooter(actions: [SaveButton(syncing ? '가져오는 중…' : '${DeviceHealth.label}에서 가져오기', onPressed: syncing ? null : sync)]),
              ] else
                Text('웹에서는 휴대폰 건강 데이터를 읽을 수 없습니다. 헬스케어커넥트 앱에서 연결하거나 아래에 직접 적어 주세요.',
                    style: TextStyle(height: 1.5, color: context.gp.secondaryText)),
            ]),
            Section(title: '직접 입력', children: [
              Wrap(spacing: 6, children: [
                for (final (offset, label) in const [(0, '오늘'), (1, '어제')])
                  ChoiceChip(label: Text(label), selected: dayOffset == offset, onSelected: (_) => setState(() => dayOffset = offset)),
              ]),
              const SizedBox(height: 12),
              Row(children: [
                Expanded(child: LabeledField(label: '걸음 수', controller: steps, keyboardType: TextInputType.number, hint: '예: 6500')),
                const SizedBox(width: 12),
                Expanded(child: LabeledField(label: '활동 시간(분)', controller: active, keyboardType: TextInputType.number, hint: '숨이 찰 정도 운동')),
              ]),
              Row(children: [
                Expanded(child: LabeledField(label: '잔 시간(시간)', controller: sleepHours, keyboardType: TextInputType.number, hint: '예: 7')),
                const SizedBox(width: 12),
                Expanded(child: LabeledField(label: '분', controller: sleepMinutes, keyboardType: TextInputType.number, hint: '예: 30')),
              ]),
              FormFooter(note: '수면은 깬 날짜에 적습니다(어젯밤 잠 → 오늘).', actions: [SaveButton('저장', onPressed: save)]),
            ]),
          ] else
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 12, 12, 0),
              child: CardGrid(children: [_todayCard(context, all)]),
            ),
          if (!widget.entry) ...[
          _ActivityCharts(days: all),
          Section(
            title: '최근 14일',
            trailing: CountChip('${days.length}일'),
            children: [
              if (days.isEmpty)
                const EmptyHint('아직 기록이 없습니다. 휴대폰 건강 데이터를 가져오거나 직접 적어 주세요.', icon: Icons.directions_walk)
              else
                for (final (index, day) in days.indexed) ...[
                  if (index > 0) const Divider(height: 18),
                  _DayRow(
                    day: day,
                    ratio: maxSteps > 0 ? ((day['steps'] as num? ?? 0) / maxSteps).toDouble() : 0,
                    onDelete: (day['sources'] as List).contains('manual')
                        ? () async {
                            if (await attempt(context, () => api.delete('/care/activity/${day['date']}')) && mounted) loader.currentState?.reload();
                          }
                        : null,
                  ),
                ],
            ],
          ),
          _WearableSection(data: wearable, onCleared: () => loader.currentState?.reload()),
          const Footnote('활동 시간은 WHO 권고(중강도 신체활동 주 150분 이상)와 견주어 브리핑에 씁니다.'),
          ],
        ]);
      },
    );
  }
}

class _DayRow extends StatelessWidget {
  const _DayRow({required this.day, required this.ratio, this.onDelete});
  final Map day;
  final double ratio;
  final VoidCallback? onDelete;

  @override
  Widget build(BuildContext context) {
    final sources = (day['sources'] as List).cast<String>();
    final from = sources.any((source) => source != 'manual') ? '휴대폰' : '직접 입력';
    final steps = day['steps'] as num?;
    return Row(children: [
      SizedBox(width: 52, child: Text('${day['date']}'.substring(5).replaceFirst('-', '/'), style: const TextStyle(fontWeight: FontWeight.w600))),
      Expanded(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Text(steps == null ? '걸음 -' : '${comma(steps)}보', style: const TextStyle(fontWeight: FontWeight.w600)),
            const SizedBox(width: 10),
            Expanded(
              child: Text('활동 ${day['activeMinutes'] ?? '-'}분 · 수면 ${sleepText(day['sleepMinutes'] as num?)}',
                  overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
            ),
          ]),
          const SizedBox(height: 6),
          ClipRRect(
            borderRadius: BorderRadius.circular(4),
            child: LinearProgressIndicator(value: ratio, minHeight: 6, backgroundColor: context.cs.primary.withValues(alpha: .08)),
          ),
        ]),
      ),
      const SizedBox(width: 8),
      Text(from, style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
      if (onDelete != null) IconButton(tooltip: '직접 입력 지우기', icon: const Icon(Icons.close, size: 18), onPressed: onDelete),
    ]);
  }
}

DateTime _date(Object? text) => DateTime.parse('$text');

/// 걸음 수(30일 막대 + 7일 평균선) · 주간 활동 시간(주 150분 기준) · 수면 시간(권장 7~9시간 띠).
class _ActivityCharts extends StatelessWidget {
  const _ActivityCharts({required this.days});
  final List<Map> days;

  @override
  Widget build(BuildContext context) {
    if (days.length < 2) return const SizedBox.shrink();
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final from = today.subtract(const Duration(days: 29));
    final recent = days.where((day) => !_date(day['date']).isBefore(from)).toList();
    final steps = [for (final day in recent) if (day['steps'] != null) ChartPoint(_date(day['date']), (day['steps'] as num).toDouble())];
    final sleep = [for (final day in recent) if (day['sleepMinutes'] != null) ChartPoint(_date(day['date']), (day['sleepMinutes'] as num) / 60)];
    // 주(월~일)별 활동 시간 합, 최근 8주
    final monday = today.subtract(Duration(days: today.weekday - 1));
    final weeks = [
      for (var i = 7; i >= 0; i--)
        () {
          final start = monday.subtract(Duration(days: 7 * i));
          final end = start.add(const Duration(days: 6));
          final inWeek = days.where((day) => !_date(day['date']).isBefore(start) && !_date(day['date']).isAfter(end) && day['activeMinutes'] != null);
          return (start, inWeek.isEmpty ? null : inWeek.fold<num>(0, (sum, day) => sum + (day['activeMinutes'] as num)).toDouble(), i == 0);
        }(),
    ].where((week) => week.$2 != null).toList();
    final weekMax = weeks.fold<double>(300, (max, week) => week.$2! > max ? week.$2! : max);
    String hours(double value) => '${value.floor()}시간${((value % 1) * 60).round() == 0 ? '' : ' ${((value % 1) * 60).round()}분'}';
    return Column(children: [
      if (steps.length >= 2)
        Section(title: '걸음 수 · 최근 30일', children: [
          TimeChart(
            from: from,
            to: today,
            zeroBased: true,
            unit: '보',
            series: [
              ChartSeries('하루 걸음', steps, kind: ChartKind.bars),
              ChartSeries('7일 평균', movingAverage(steps), slot: -1, emphasis: true),
            ],
          ),
        ]),
      if (weeks.isNotEmpty)
        Section(title: '주간 활동 시간 · WHO 권고 주 150분', children: [
          for (final (start, minutes, current) in weeks)
            BulletBar(
              label: current ? '이번 주' : '${start.month}/${start.day}~',
              value: minutes,
              max: weekMax,
              cuts: const [150],
              color: chartColor(context, 0),
              trailing: '${minutes!.round()}분',
            ),
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text('세로 눈금: 150분. 숨이 찰 정도의 운동 시간 합(이번 주는 오늘까지).', style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
          ),
        ]),
      if (sleep.length >= 2)
        Section(title: '수면 시간 · 최근 30일', children: [
          TimeChart(
            from: from,
            to: today,
            zeroBased: true,
            series: [ChartSeries('수면', sleep, kind: ChartKind.bars, slot: 0)],
            bands: const [ChartBand(7, 9, '권장 7~9시간')],
            caption: '세로축: 시간. 수면은 깬 날짜 기준 · 권장 범위는 미국심장협회 Life\'s Essential 8',
          ),
          Builder(builder: (context) {
            final average = sleep.fold<double>(0, (sum, p) => sum + p.y) / sleep.length;
            return Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text('평균 ${hours(average)} · 권장 범위 안 ${sleep.where((p) => p.y >= 7 && p.y < 9).length}/${sleep.length}일',
                  style: const TextStyle(fontWeight: FontWeight.w600)),
            );
          }),
        ]),
    ]);
  }
}

/// 스마트워치 기록(서버 /api/care/wearable): 날마다 심박 · 수면 단계 · 산소포화도 등.
class _WearableSection extends StatelessWidget {
  const _WearableSection({required this.data, required this.onCleared});
  final Map data;
  final VoidCallback onCleared;

  @override
  Widget build(BuildContext context) {
    final days = (data['days'] as List).cast<Map>();
    final devices = (data['devices'] as List).cast<String>();
    String fmt(Object? value, String unit) => value == null ? '' : '${value is num && value == value.roundToDouble() ? value.toInt() : value}$unit';
    List<(IconData, String)> facts(Map day) => [
          if (day['resting_heart_rate'] != null) (Icons.favorite_border, '안정 심박 ${fmt(day['resting_heart_rate'], 'bpm')}'),
          if (day['heart_rate'] != null) (Icons.monitor_heart_outlined, '심박 ${fmt(day['heart_rate'], '')} (${fmt(day['heart_rate_min'], '')}~${fmt(day['heart_rate_max'], '')})'),
          if (day['hrv'] != null) (Icons.timeline, '심박변이도 ${fmt(day['hrv'], 'ms')}'),
          if (day['spo2'] != null) (Icons.air, '산소포화도 ${fmt(day['spo2'], '%')}'),
          if (day['sleep_deep'] != null || day['sleep_rem'] != null || day['sleep_light'] != null)
            (Icons.bedtime_outlined, '수면 깊은 ${sleepText(day['sleep_deep'] as num?)} · 렘 ${sleepText(day['sleep_rem'] as num?)} · 얕은 ${sleepText(day['sleep_light'] as num?)}'),
          if (day['blood_pressure'] != null) (Icons.speed, '혈압 ${day['blood_pressure']}'),
          if (day['blood_glucose'] != null) (Icons.water_drop_outlined, '혈당 ${fmt(day['blood_glucose'], 'mg/dL')}'),
          if (day['weight'] != null) (Icons.monitor_weight_outlined, '체중 ${fmt(day['weight'], 'kg')}'),
          if (day['workout'] != null) (Icons.fitness_center, '운동 ${fmt(day['workout'], '분')}'),
          if (day['distance'] != null) (Icons.route_outlined, '거리 ${((day['distance'] as num) / 1000).toStringAsFixed(1)}km'),
          if (day['active_energy'] != null) (Icons.local_fire_department_outlined, '활동 ${fmt(day['active_energy'], 'kcal')}'),
        ];
    return Section(
      title: '스마트워치 기록',
      trailing: CountChip(devices.isEmpty ? '${data['samples']}건' : devices.join(', ')),
      children: [
        if (days.isEmpty)
          const EmptyHint('아직 스마트워치 기록이 없습니다. 헬스케어커넥트 앱에서 휴대폰 건강 데이터를 가져오면 심박 · 수면 단계 등이 여기에 쌓입니다.', icon: Icons.watch_outlined)
        else ...[
          _WearableCharts(days: days),
          const SizedBox(height: 12),
          Text('최근 7일', style: TextStyle(fontWeight: FontWeight.w600, color: context.gp.secondaryText)),
          const SizedBox(height: 8),
          for (final (index, day) in days.take(7).indexed) ...[
            if (index > 0) const Divider(height: 18),
            Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              SizedBox(width: 52, child: Text('${day['date']}'.substring(5).replaceFirst('-', '/'), style: const TextStyle(fontWeight: FontWeight.w600))),
              Expanded(
                child: Wrap(spacing: 10, runSpacing: 4, children: [
                  for (final (icon, label) in facts(day))
                    Text.rich(TextSpan(children: [
                      WidgetSpan(alignment: PlaceholderAlignment.middle, child: Padding(padding: const EdgeInsets.only(right: 3), child: Icon(icon, size: 14, color: context.cs.primary))),
                      TextSpan(text: label, style: const TextStyle(fontSize: 13)),
                    ])),
                ]),
              ),
            ]),
          ],
          FormFooter(
            note: data['lastSyncAt'] == null ? null : '마지막으로 받은 때: ${'${data['lastSyncAt']}'.substring(0, 16).replaceFirst('T', ' ')} (UTC)',
            actions: [
              QuietButton('기록 모두 지우기', onPressed: () async {
                if (await confirm(context, '스마트워치 기록 지우기', '헬스케어커넥트에 받아 둔 스마트워치 기록을 모두 지울까요? 휴대폰의 원래 기록은 그대로 남습니다.', action: '지우기', danger: true) &&
                    context.mounted &&
                    await attempt(context, () => context.read<AppSession>().api.delete('/care/wearable'))) {
                  onCleared();
                }
              }),
            ],
          ),
        ],
      ],
    );
  }
}

/// 스마트워치 그래프: 하루 심박 범위(최저~최고) + 안정 시 심박, 수면 단계(쌓은 막대), 산소포화도.
class _WearableCharts extends StatelessWidget {
  const _WearableCharts({required this.days});
  final List<Map> days;

  @override
  Widget build(BuildContext context) {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final from = today.subtract(const Duration(days: 29));
    num? n(Map day, String key) => day[key] as num?;
    final range = [
      for (final day in days)
        if (n(day, 'heart_rate_max') != null && n(day, 'heart_rate_min') != null)
          ChartPoint(_date(day['date']), n(day, 'heart_rate_max')!.toDouble(), low: n(day, 'heart_rate_min')!.toDouble()),
    ];
    final resting = [for (final day in days) if (n(day, 'resting_heart_rate') != null) ChartPoint(_date(day['date']), n(day, 'resting_heart_rate')!.toDouble())];
    const stages = [('sleep_deep', '깊은 잠'), ('sleep_rem', '렘수면'), ('sleep_light', '얕은 잠'), ('sleep_awake', '깸')];
    final stageSeries = [
      for (final (index, (key, label)) in stages.indexed)
        ChartSeries(label, [for (final day in days) if (n(day, key) != null) ChartPoint(_date(day['date']), n(day, key)! / 60)], kind: ChartKind.stacked, slot: index),
    ].where((series) => series.points.isNotEmpty).toList();
    final spo2 = [for (final day in days) if (n(day, 'spo2') != null) ChartPoint(_date(day['date']), n(day, 'spo2')!.toDouble())];
    Widget title(String text) => Padding(
          padding: const EdgeInsets.only(top: 4, bottom: 8),
          child: Text(text, style: const TextStyle(fontWeight: FontWeight.w600)),
        );
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (range.length >= 2 || resting.length >= 2) ...[
        title('심박 · 최근 30일'),
        TimeChart(
          from: from,
          to: today,
          unit: 'bpm',
          series: [
            if (range.length >= 2) ChartSeries('하루 최저~최고', range, kind: ChartKind.range),
            if (resting.length >= 2) ChartSeries('안정 시 심박', resting, slot: 1),
          ],
          caption: '막대: 그날 잰 심박의 최저~최고. 선: 안정 시 심박(성인 보통 60~100).',
        ),
        const SizedBox(height: 16),
      ],
      if (stageSeries.isNotEmpty) ...[
        title('수면 단계 · 최근 30일'),
        TimeChart(from: from, to: today, zeroBased: true, series: stageSeries, caption: '세로축: 시간. 깬 날짜 기준'),
        const SizedBox(height: 16),
      ],
      if (spo2.length >= 2) ...[
        title('산소포화도 · 최근 30일'),
        TimeChart(from: from, to: today, unit: '%', series: [ChartSeries('산소포화도', spo2, area: true)], rules: const [ChartRule(95, '95%')], maxY: 100, caption: '보통 95% 이상. 낮게 반복되면 의료진과 상의하세요.'),
      ],
    ]);
  }
}
