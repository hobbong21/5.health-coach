import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../core/theme.dart';

/// 건강 기록 그래프(공용). 날짜를 가로축으로 하는 선 · 점 · 막대 · 쌓은 막대 · 범위 막대.
/// 규칙(데이터 시각화 지침):
/// - 축은 하나. 단위가 다른 값은 그래프를 나눈다.
/// - 계열 색은 고정 순서(파랑 · 주황 · 청록 · 노랑), 밝은/어두운 화면 색을 따로 둔다(색약 구분 검사 통과).
/// - 선 2px, 점 지름 8px + 바탕색 테두리 2px, 막대 최대 24px · 위쪽만 4px 둥글게, 격자는 1px 실선.
/// - 기준 범위(정상 범위 등)는 회색 띠, 기준선은 1px 선 + 오른쪽 글자. 글자는 계열 색을 쓰지 않는다.
/// - 2개 이상이면 범례. 누르거나 마우스를 올리면 세로 안내선과 그날 값.
enum ChartKind { line, dots, bars, stacked, range }

class ChartPoint {
  const ChartPoint(this.x, this.y, {this.low, this.color, this.note});
  final DateTime x;
  final double y;

  /// 범위 막대의 아래 끝(range).
  final double? low;

  /// 점마다 다른 색(상태 표시 등). 없으면 계열 색.
  final Color? color;
  final String? note;
}

class ChartSeries {
  const ChartSeries(this.label, this.points, {this.kind = ChartKind.line, this.slot = 0, this.area = false, this.emphasis = false});
  final String label;
  final List<ChartPoint> points;
  final ChartKind kind;

  /// 계열 색 순서(0 파랑, 1 주황, 2 청록, 3 노랑). -1이면 강조용 진한 파랑.
  final int slot;

  /// 선 아래 옅은 면(한 계열일 때만 권장).
  final bool area;

  /// 이동평균처럼 막대 위에 겹치는 강조선.
  final bool emphasis;
}

class ChartBand {
  const ChartBand(this.from, this.to, this.label);
  final double from;
  final double to;
  final String label;
}

class ChartRule {
  const ChartRule(this.y, this.label);
  final double y;
  final String label;
}

/// 계열 색(밝은 · 어두운 화면).
Color chartColor(BuildContext context, int slot) {
  final dark = Theme.of(context).brightness == Brightness.dark;
  const light = [Color(0xFF257DE0), Color(0xFFF47230), Color(0xFF00B894), Color(0xFFF2A600)];
  const night = [Color(0xFF338CED), Color(0xFFE76624), Color(0xFF00A888), Color(0xFFD28E05)];
  if (slot < 0) return dark ? const Color(0xFF84B9F3) : const Color(0xFF1757AC);
  return (dark ? night : light)[slot % 4];
}

/// 상태 색(정상 · 주의 · 경고 · 위험). 늘 글자와 함께 쓴다.
Color statusColor(String? level) => switch (level) {
      'good' || 'normal' || 'normalA' => const Color(0xFF0AAC23),
      'warning' || 'caution' || 'normalB' => const Color(0xFFFBB315),
      'serious' || 'low' => const Color(0xFFF18A59),
      'critical' || 'high' || 'suspect' => const Color(0xFFDC3C3D),
      _ => const Color(0xFF9C9C9C),
    };

class TimeChart extends StatefulWidget {
  const TimeChart({
    super.key,
    required this.series,
    this.bands = const [],
    this.rules = const [],
    this.height = 200,
    this.unit = '',
    this.format,
    this.from,
    this.to,
    this.minY,
    this.maxY,
    this.zeroBased = false,
    this.caption,
  });
  final List<ChartSeries> series;
  final List<ChartBand> bands;
  final List<ChartRule> rules;
  final double height;
  final String unit;
  final String Function(double value)? format;
  final DateTime? from;
  final DateTime? to;
  final double? minY;
  final double? maxY;

  /// 막대처럼 0에서 시작해야 하는 값.
  final bool zeroBased;

  /// 그래프 아래 한 줄(출처 · 주의).
  final String? caption;

  @override
  State<TimeChart> createState() => _TimeChartState();
}

DateTime _day(DateTime time) => DateTime(time.year, time.month, time.day);

class _TimeChartState extends State<TimeChart> {
  DateTime? hover;

  String _fmt(double value) => widget.format?.call(value) ?? (value.abs() >= 1000 ? _thousands(value) : _trim(value));

  @override
  Widget build(BuildContext context) {
    final points = widget.series.expand((series) => series.points).toList();
    if (points.isEmpty) return const SizedBox.shrink();
    final dark = Theme.of(context).brightness == Brightness.dark;
    final ink = dark ? const Color(0xFF9C9C9C) : const Color(0xFF666666);
    final grid = dark ? const Color(0xFF2E2E2E) : const Color(0xFFEDEDED);
    final axis = dark ? const Color(0xFF474747) : const Color(0xFFC2C2C2);
    final band = dark ? const Color(0xFF262626) : const Color(0xFFF3F4F6);
    // 그래프는 Section(Card) 안에 놓이므로 카드 바탕색에 맞춘다(점 테두리 · 기준선 글자 바탕).
    final surface = Theme.of(context).cardTheme.color ?? Theme.of(context).colorScheme.surfaceContainerLow;
    final from = _day(widget.from ?? points.map((p) => p.x).reduce((a, b) => a.isBefore(b) ? a : b));
    final to = _day(widget.to ?? points.map((p) => p.x).reduce((a, b) => a.isAfter(b) ? a : b));
    final model = _ChartModel(widget, from, to.isAfter(from) ? to : from.add(const Duration(days: 1)));
    final legend = widget.series.where((series) => !series.emphasis || widget.series.length > 1).toList();

    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (legend.length >= 2)
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Wrap(spacing: 14, runSpacing: 4, children: [
            for (final series in legend)
              Row(mainAxisSize: MainAxisSize.min, children: [
                _LegendKey(kind: series.kind, color: chartColor(context, series.slot)),
                const SizedBox(width: 6),
                Text(series.label, style: TextStyle(fontSize: 12, color: ink)),
              ]),
          ]),
        ),
      SizedBox(
        height: widget.height,
        child: LayoutBuilder(builder: (context, constraints) {
          final size = Size(constraints.maxWidth, widget.height);
          void pick(Offset position) => setState(() => hover = model.dayAt(position.dx, size));
          return MouseRegion(
            onHover: (event) => pick(event.localPosition),
            onExit: (_) => setState(() => hover = null),
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTapDown: (details) => pick(details.localPosition),
              onHorizontalDragUpdate: (details) => pick(details.localPosition),
              onHorizontalDragEnd: (_) {},
              child: Stack(clipBehavior: Clip.none, children: [
                CustomPaint(
                  size: size,
                  painter: _ChartPainter(
                    model: model,
                    colors: [for (final series in widget.series) chartColor(context, series.slot)],
                    ink: ink,
                    grid: grid,
                    axis: axis,
                    band: band,
                    surface: surface,
                    hover: hover,
                    format: _fmt,
                  ),
                ),
                if (hover != null) _tooltip(context, size, model, ink, surface),
              ]),
            ),
          );
        }),
      ),
      if (widget.caption != null)
        Padding(
          padding: const EdgeInsets.only(top: 6),
          child: Text(widget.caption!, style: TextStyle(fontSize: 11.5, color: ink, height: 1.4)),
        ),
    ]);
  }

  Widget _tooltip(BuildContext context, Size size, _ChartModel model, Color ink, Color surface) {
    final day = hover!;
    final rows = <(Color, String, String)>[];
    for (final series in widget.series) {
      for (final point in series.points.where((p) => _day(p.x) == day)) {
        final value = series.kind == ChartKind.range && point.low != null ? '${_fmt(point.low!)}–${_fmt(point.y)}' : _fmt(point.y);
        rows.add((point.color ?? chartColor(context, series.slot), series.label, '$value${widget.unit.isEmpty ? '' : ' ${widget.unit}'}${point.note == null ? '' : ' · ${point.note}'}'));
      }
    }
    final x = model.xOf(day, size);
    const width = 176.0;
    final left = (x + 10 + width > size.width) ? x - 10 - width : x + 10;
    return Positioned(
      left: left.clamp(0, math.max(0, size.width - width)),
      top: 0,
      width: width,
      child: IgnorePointer(
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
          decoration: BoxDecoration(
            color: surface,
            borderRadius: BorderRadius.circular(8),
            border: Border.all(color: Theme.of(context).dividerColor),
            boxShadow: const [BoxShadow(color: Color(0x22000000), blurRadius: 8, offset: Offset(0, 2))],
          ),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            Text(model.days > 400 ? '${day.year}년 ${day.month}월 ${day.day}일' : '${day.month}월 ${day.day}일', style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
            if (rows.isEmpty) Text('기록 없음', style: TextStyle(fontSize: 12, color: ink)),
            for (final (color, label, value) in rows.take(6))
              Padding(
                padding: const EdgeInsets.only(top: 3),
                child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Padding(padding: const EdgeInsets.only(top: 4), child: Container(width: 8, height: 8, decoration: BoxDecoration(color: color, shape: BoxShape.circle))),
                  const SizedBox(width: 6),
                  Expanded(child: Text('$label $value', style: const TextStyle(fontSize: 12, height: 1.3))),
                ]),
              ),
          ]),
        ),
      ),
    );
  }
}

class _LegendKey extends StatelessWidget {
  const _LegendKey({required this.kind, required this.color});
  final ChartKind kind;
  final Color color;

  @override
  Widget build(BuildContext context) => switch (kind) {
        ChartKind.line => Container(width: 14, height: 2, color: color),
        ChartKind.dots => Container(width: 8, height: 8, decoration: BoxDecoration(color: color, shape: BoxShape.circle)),
        _ => Container(width: 10, height: 10, decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(2))),
      };
}

class _ChartModel {
  _ChartModel(this.chart, this.from, this.to) {
    final values = <double>[
      for (final series in chart.series)
        for (final point in series.points) ...[point.y, ?point.low],
      for (final band in chart.bands) ...[band.from, band.to],
      for (final rule in chart.rules) rule.y,
    ];
    if (chart.series.any((series) => series.kind == ChartKind.stacked)) {
      final totals = <DateTime, double>{};
      for (final series in chart.series.where((series) => series.kind == ChartKind.stacked)) {
        for (final point in series.points) {
          totals[_day(point.x)] = (totals[_day(point.x)] ?? 0) + point.y;
        }
      }
      values.addAll(totals.values);
    }
    var low = chart.minY ?? (chart.zeroBased ? 0 : values.reduce(math.min));
    var high = chart.maxY ?? values.reduce(math.max);
    if (high - low < 1e-6) {
      high += 1;
      low -= chart.zeroBased ? 0 : 1;
    }
    final step = _niceStep((high - low) / 4);
    yLow = chart.minY ?? (chart.zeroBased ? 0 : (low / step).floor() * step);
    yHigh = chart.maxY ?? (high / step).ceil() * step;
    if (yHigh <= yLow) yHigh = yLow + step;
    ticks = [for (var value = yLow; value <= yHigh + step * 1e-6; value += step) value];
    days = to.difference(from).inDays + 1;
    hasBars = chart.series.any((series) => series.kind == ChartKind.bars || series.kind == ChartKind.stacked || series.kind == ChartKind.range);
  }

  final TimeChart chart;
  final DateTime from;
  final DateTime to;
  late final double yLow;
  late double yHigh;
  late final List<double> ticks;
  late final int days;
  late final bool hasBars;

  static const left = 40.0;
  static const right = 8.0;
  static const top = 8.0;
  static const bottom = 22.0;

  double plotWidth(Size size) => size.width - left - right;
  double slot(Size size) => plotWidth(size) / days;
  double xOf(DateTime time, Size size) {
    final dayIndex = _day(time).difference(from).inHours / 24;
    return hasBars ? left + (dayIndex + .5) * slot(size) : left + (days == 1 ? .5 : dayIndex / (days - 1)) * plotWidth(size);
  }

  double yOf(double value, Size size) => top + (1 - (value - yLow) / (yHigh - yLow)) * (size.height - top - bottom);

  DateTime dayAt(double x, Size size) {
    final ratio = ((x - left) / plotWidth(size)).clamp(0.0, 1.0);
    final index = hasBars ? (ratio * days).floor().clamp(0, days - 1) : (ratio * (days - 1)).round();
    return from.add(Duration(days: index));
  }
}

double _niceStep(double raw) {
  if (raw <= 0) return 1;
  final power = math.pow(10, (math.log(raw) / math.ln10).floor()).toDouble();
  final fraction = raw / power;
  final nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10;
  return nice * power;
}

String _trim(double value) => value == value.roundToDouble() ? value.toStringAsFixed(0) : value.toStringAsFixed(1);
String _thousands(double value) {
  final text = value.round().toString();
  return text.replaceAllMapped(RegExp(r'\B(?=(\d{3})+(?!\d))'), (_) => ',');
}

class _ChartPainter extends CustomPainter {
  _ChartPainter({
    required this.model,
    required this.colors,
    required this.ink,
    required this.grid,
    required this.axis,
    required this.band,
    required this.surface,
    required this.hover,
    required this.format,
  });
  final _ChartModel model;
  final List<Color> colors;
  final Color ink;
  final Color grid;
  final Color axis;
  final Color band;
  final Color surface;
  final DateTime? hover;
  final String Function(double) format;

  void _text(Canvas canvas, String text, Offset at, {TextAlign align = TextAlign.left, double size = 10.5, double? maxWidth}) {
    final painter = TextPainter(
      text: TextSpan(text: text, style: TextStyle(fontFamily: 'NotoSansKR', fontSize: size, color: ink)),
      textDirection: TextDirection.ltr,
      textAlign: align,
    )..layout(maxWidth: maxWidth ?? 200);
    final dx = switch (align) { TextAlign.right => at.dx - painter.width, TextAlign.center => at.dx - painter.width / 2, _ => at.dx };
    // 가장자리 글자가 잘리지 않게 그림 안으로 당긴다.
    painter.paint(canvas, Offset(dx.clamp(0, math.max(0, _width - painter.width)).toDouble(), at.dy - painter.height / 2));
  }

  double _width = 0;

  @override
  void paint(Canvas canvas, Size size) {
    _width = size.width;
    final chart = model.chart;
    final plotLeft = _ChartModel.left;
    final plotRight = size.width - _ChartModel.right;
    final baseY = size.height - _ChartModel.bottom;

    // 기준 범위 띠
    for (final item in chart.bands) {
      final top = model.yOf(math.min(item.to, model.yHigh), size);
      final bottom = model.yOf(math.max(item.from, model.yLow), size);
      canvas.drawRect(Rect.fromLTRB(plotLeft, top, plotRight, bottom), Paint()..color = band);
      _text(canvas, item.label, Offset(plotLeft + 4, top + 7), size: 10);
    }
    // 격자 · 세로축 눈금
    final gridPaint = Paint()
      ..color = grid
      ..strokeWidth = 1;
    for (final tick in model.ticks) {
      final y = model.yOf(tick, size);
      canvas.drawLine(Offset(plotLeft, y), Offset(plotRight, y), gridPaint);
      _text(canvas, format(tick), Offset(plotLeft - 6, y), align: TextAlign.right);
    }
    canvas.drawLine(Offset(plotLeft, baseY), Offset(plotRight, baseY), Paint()
      ..color = axis
      ..strokeWidth = 1);
    // 가로축 날짜(최대 5개)
    final labels = math.min(5, model.days);
    for (var i = 0; i < labels; i++) {
      final index = labels == 1 ? 0 : (i * (model.days - 1) / (labels - 1)).round();
      final day = model.from.add(Duration(days: index));
      _text(canvas, model.days > 400 ? "'${day.year % 100}.${day.month}" : '${day.month}/${day.day}', Offset(model.xOf(day, size), baseY + 11), align: TextAlign.center);
    }
    // 기준선
    for (final rule in chart.rules) {
      if (rule.y < model.yLow || rule.y > model.yHigh) continue;
      final y = model.yOf(rule.y, size);
      canvas.drawLine(Offset(plotLeft, y), Offset(plotRight, y), Paint()
        ..color = axis
        ..strokeWidth = 1);
      final painter = TextPainter(text: TextSpan(text: rule.label, style: TextStyle(fontFamily: 'NotoSansKR', fontSize: 10, color: ink)), textDirection: TextDirection.ltr)..layout();
      canvas.drawRect(Rect.fromLTWH(plotRight - painter.width - 6, y - painter.height - 1, painter.width + 4, painter.height), Paint()..color = surface);
      painter.paint(canvas, Offset(plotRight - painter.width - 4, y - painter.height - 1));
    }
    // 안내선
    if (hover != null) {
      final x = model.xOf(hover!, size);
      canvas.drawLine(Offset(x, _ChartModel.top), Offset(x, baseY), Paint()
        ..color = axis
        ..strokeWidth = 1);
    }

    final slot = model.slot(size);
    final barWidth = math.min(24.0, math.max(2.0, slot - 2));
    final stackedTops = <DateTime, double>{};
    for (final (index, series) in chart.series.indexed) {
      final color = colors[index];
      final points = [...series.points]..sort((a, b) => a.x.compareTo(b.x));
      switch (series.kind) {
        case ChartKind.bars:
          for (final point in points) {
            final x = model.xOf(point.x, size);
            final top = model.yOf(point.y, size);
            _bar(canvas, Rect.fromLTRB(x - barWidth / 2, top, x + barWidth / 2, model.yOf(math.max(model.yLow, 0), size)), point.color ?? color, roundTop: true);
          }
        case ChartKind.stacked:
          for (final point in points) {
            final key = _day(point.x);
            final base = stackedTops[key] ?? 0;
            final x = model.xOf(point.x, size);
            final bottom = model.yOf(base, size);
            final top = model.yOf(base + point.y, size);
            // 맨 위 칸만 둥글게: 다음 계열이 이 날짜에 값이 없을 때
            final isTop = !chart.series.skip(index + 1).any((other) => other.kind == ChartKind.stacked && other.points.any((p) => _day(p.x) == key && p.y > 0));
            _bar(canvas, Rect.fromLTRB(x - barWidth / 2, top + (base > 0 ? 0 : 0), x + barWidth / 2, bottom - (base > 0 ? 2 : 0)), color, roundTop: isTop);
            stackedTops[key] = base + point.y;
          }
        case ChartKind.range:
          for (final point in points) {
            final x = model.xOf(point.x, size);
            final width = math.min(8.0, barWidth);
            canvas.drawRRect(
              RRect.fromRectAndRadius(Rect.fromLTRB(x - width / 2, model.yOf(point.y, size), x + width / 2, model.yOf(point.low ?? point.y, size)), Radius.circular(width / 2)),
              Paint()..color = color.withValues(alpha: .45),
            );
          }
        case ChartKind.line:
          if (points.isEmpty) break;
          final path = Path();
          for (final (i, point) in points.indexed) {
            final offset = Offset(model.xOf(point.x, size), model.yOf(point.y, size));
            i == 0 ? path.moveTo(offset.dx, offset.dy) : path.lineTo(offset.dx, offset.dy);
          }
          if (series.area && points.length > 1) {
            final fill = Path.from(path)
              ..lineTo(model.xOf(points.last.x, size), baseY)
              ..lineTo(model.xOf(points.first.x, size), baseY)
              ..close();
            canvas.drawPath(fill, Paint()..color = color.withValues(alpha: .10));
          }
          canvas.drawPath(path, Paint()
            ..color = color
            ..strokeWidth = 2
            ..style = PaintingStyle.stroke
            ..strokeJoin = StrokeJoin.round
            ..strokeCap = StrokeCap.round);
          // 끝점(또는 기록이 적으면 모든 점)
          final marks = points.length <= 12 ? points : [points.last];
          for (final point in marks) {
            _dot(canvas, Offset(model.xOf(point.x, size), model.yOf(point.y, size)), point.color ?? color);
          }
          if (hover != null) {
            for (final point in points.where((p) => _day(p.x) == hover)) {
              _dot(canvas, Offset(model.xOf(point.x, size), model.yOf(point.y, size)), point.color ?? color, radius: 5);
            }
          }
        case ChartKind.dots:
          for (final point in points) {
            _dot(canvas, Offset(model.xOf(point.x, size), model.yOf(point.y, size)), point.color ?? color, radius: _day(point.x) == hover ? 5 : 4);
          }
      }
    }
  }

  void _bar(Canvas canvas, Rect rect, Color color, {required bool roundTop}) {
    if (rect.height <= 0) return;
    final radius = Radius.circular(math.min(4, rect.height / 2));
    canvas.drawRRect(
      RRect.fromRectAndCorners(rect, topLeft: roundTop ? radius : Radius.zero, topRight: roundTop ? radius : Radius.zero),
      Paint()..color = color,
    );
  }

  void _dot(Canvas canvas, Offset at, Color color, {double radius = 4}) {
    canvas.drawCircle(at, radius + 2, Paint()..color = surface);
    canvas.drawCircle(at, radius, Paint()..color = color);
  }

  @override
  bool shouldRepaint(_ChartPainter old) => old.model != model || old.hover != hover || old.colors != colors || old.ink != ink;
}

/// 값 하나를 기준 구간 위에 놓는 막대(영양지수 영역 · 건강 점수 항목 등).
/// cuts: 등급 경계(예: [30.9, 55.8]) — 눈금으로 표시.
class BulletBar extends StatelessWidget {
  const BulletBar({super.key, required this.label, required this.value, required this.color, this.cuts = const [], this.trailing, this.max = 100});
  final String label;
  final double? value;
  final Color color;
  final List<double> cuts;
  final String? trailing;
  final double max;

  @override
  Widget build(BuildContext context) {
    final dark = Theme.of(context).brightness == Brightness.dark;
    final track = dark ? const Color(0xFF2E2E2E) : const Color(0xFFEDEDED);
    final ink = dark ? const Color(0xFF9C9C9C) : const Color(0xFF666666);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Row(children: [
        SizedBox(width: 74, child: Text(label, style: const TextStyle(fontWeight: FontWeight.w500))),
        Expanded(
          child: LayoutBuilder(builder: (context, constraints) {
            final width = constraints.maxWidth;
            return SizedBox(
              height: 14,
              child: Stack(clipBehavior: Clip.none, children: [
                Positioned.fill(top: 3, bottom: 3, child: DecoratedBox(decoration: BoxDecoration(color: track, borderRadius: BorderRadius.circular(4)))),
                if (value != null)
                  Positioned(
                    left: 0,
                    top: 3,
                    bottom: 3,
                    width: width * (value! / max).clamp(0, 1),
                    child: DecoratedBox(decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(4))),
                  ),
                for (final cut in cuts)
                  Positioned(left: width * (cut / max).clamp(0, 1) - 1, top: 0, bottom: 0, width: 2, child: ColoredBox(color: ink)),
              ]),
            );
          }),
        ),
        SizedBox(
          width: 60,
          child: Text(trailing ?? (value == null ? '—' : _trim(value!)), textAlign: TextAlign.right, style: const TextStyle(fontWeight: FontWeight.w600)),
        ),
      ]),
    );
  }
}

/// 이동평균(최근 n일, 기록 있는 날만).
List<ChartPoint> movingAverage(List<ChartPoint> points, {int days = 7}) {
  final sorted = [...points]..sort((a, b) => a.x.compareTo(b.x));
  return [
    for (final point in sorted)
      () {
        final window = sorted.where((p) => !p.x.isAfter(point.x) && point.x.difference(p.x).inDays < days).map((p) => p.y).toList();
        return ChartPoint(point.x, window.reduce((a, b) => a + b) / window.length);
      }(),
  ];
}

/// 화면 색 도우미(카드 바탕 위 보조 글자).
Color chartInk(BuildContext context) => context.gp.secondaryText;
