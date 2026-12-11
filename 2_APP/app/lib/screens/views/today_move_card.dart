// 헬스케어 맨 위: 오늘 걸음 수 · 스마트 디바이스 사용 시간.
// 휴대폰 앱에서는 열 때마다 자동으로 읽어 저장(걸음: Health Connect · 건강 앱, 사용 시간: 안드로이드 사용 기록),
// 단계별 문구(걸음 2천 · 5천 · 1만 보 격려, 사용 시간 1 · 2 · 4 · 6시간 경고)는 서버 /care/today-move가 정한다.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../core/health_sync.dart';
import '../../core/screen_time.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import 'care_views.dart';

class TodayMoveCard extends StatefulWidget {
  const TodayMoveCard({super.key});

  @override
  State<TodayMoveCard> createState() => _TodayMoveCardState();
}

class _TodayMoveCardState extends State<TodayMoveCard> {
  Map? data;
  bool syncing = false;
  bool usageBlocked = false;

  @override
  void initState() {
    super.initState();
    _load(sync: true);
  }

  String _today() {
    final now = DateTime.now();
    return '${now.year}-${'${now.month}'.padLeft(2, '0')}-${'${now.day}'.padLeft(2, '0')}';
  }

  Future<void> _load({bool sync = false}) async {
    final api = context.read<AppSession>().api;
    if (sync) {
      setState(() => syncing = true);
      try {
        if (DeviceHealth.supported) {
          final days = await DeviceHealth.readDays(1);
          if (days != null && days.isNotEmpty) await api.post('/care/activity/sync', {'source': DeviceHealth.source, 'entries': days});
        }
        final minutes = await ScreenTime.todayMinutes();
        usageBlocked = minutes == -1;
        if (minutes != null && minutes >= 0) await api.put('/care/screen-time/${_today()}', {'minutes': minutes, 'source': 'device'});
      } catch (_) {
        // 자동 읽기가 안 되면 저장된 값만 보여 준다.
      }
    }
    try {
      final result = await api.get('/care/today-move') as Map;
      if (mounted) setState(() => data = result);
    } catch (_) {}
    if (mounted) setState(() => syncing = false);
  }

  Future<void> _enterSteps() async {
    final value = await _askNumber('오늘 걸음 수', '보', ((data?['steps'] as Map?)?['value'] as num?)?.toInt());
    if (value == null || !mounted) return;
    final api = context.read<AppSession>().api;
    if (await attempt(context, () => api.put('/care/activity/${_today()}', {'steps': value}))) _load();
  }

  Future<void> _enterScreen() async {
    final value = await _askNumber('오늘 화면 사용 시간', '분', ((data?['screen'] as Map?)?['minutes'] as num?)?.toInt());
    if (value == null || !mounted) return;
    final api = context.read<AppSession>().api;
    if (await attempt(context, () => api.put('/care/screen-time/${_today()}', {'minutes': value, 'source': 'manual'}))) _load();
  }

  Future<int?> _askNumber(String title, String unit, int? initial) async {
    final controller = TextEditingController(text: initial?.toString() ?? '');
    final value = await showDialog<int>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(title),
        content: TextField(
          controller: controller,
          autofocus: true,
          keyboardType: TextInputType.number,
          inputFormatters: [FilteringTextInputFormatter.digitsOnly],
          decoration: InputDecoration(suffixText: unit, border: const OutlineInputBorder()),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: const Text('취소')),
          FilledButton(onPressed: () => Navigator.pop(context, int.tryParse(controller.text)), child: const Text('저장하기')),
        ],
      ),
    );
    controller.dispose();
    return value;
  }

  @override
  Widget build(BuildContext context) {
    final steps = (data?['steps'] as Map?) ?? const {};
    final screen = (data?['screen'] as Map?) ?? const {};
    return LayoutBuilder(builder: (context, box) {
      final wide = box.maxWidth >= 640;
      final children = [
        _StepsPanel(steps: steps, auto: DeviceHealth.supported, onEnter: _enterSteps),
        _ScreenPanel(
          screen: screen,
          auto: ScreenTime.supported && !usageBlocked,
          blocked: usageBlocked,
          onEnter: _enterScreen,
          onAllow: () async {
            await ScreenTime.openSettings();
          },
        ),
      ];
      return Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 0, 4, 8),
            child: Row(children: [
              const Text('오늘의 움직임', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
              const Spacer(),
              if (syncing)
                const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2))
              else
                TextButton.icon(
                  onPressed: () => _load(sync: true),
                  icon: const Icon(Icons.sync, size: 16),
                  label: Text(DeviceHealth.supported || ScreenTime.supported ? '다시 읽기' : '새로 고침'),
                ),
            ]),
          ),
          if (wide)
            IntrinsicHeight(child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [Expanded(child: children[0]), const SizedBox(width: 12), Expanded(child: children[1])]))
          else ...[children[0], const SizedBox(height: 12), children[1]],
        ]),
      );
    });
  }
}

String _comma(num value) => value.toInt().toString().replaceAllMapped(RegExp(r'\B(?=(\d{3})+(?!\d))'), (_) => ',');

String _hm(int minutes) => minutes < 60 ? '$minutes분' : '${minutes ~/ 60}시간${minutes % 60 == 0 ? '' : ' ${minutes % 60}분'}';

class _Panel extends StatelessWidget {
  const _Panel({required this.color, required this.child});
  final Color color;
  final Widget child;

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(
          color: color.withValues(alpha: .08),
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: color.withValues(alpha: .35)),
        ),
        child: child,
      );
}

class _StepsPanel extends StatelessWidget {
  const _StepsPanel({required this.steps, required this.auto, required this.onEnter});
  final Map steps;
  final bool auto;
  final VoidCallback onEnter;

  @override
  Widget build(BuildContext context) {
    final value = (steps['value'] as num?)?.toInt();
    final tier = (steps['tier'] as Map?) ?? const {};
    final level = '${tier['level'] ?? 'start'}';
    final color = switch (level) { 'best' => const Color(0xFF2BA57A), 'great' => const Color(0xFF2BA57A), 'good' => context.cs.primary, _ => context.cs.primary };
    final toNext = (tier['toNext'] as num?)?.toInt() ?? 0;
    final source = switch ('${steps['source']}') { 'health_connect' => 'Health Connect', 'healthkit' => '건강 앱', 'manual' => '직접 입력', _ => null };
    return _Panel(
      color: color,
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Icon(Icons.directions_walk, color: color),
          const SizedBox(width: 6),
          const Text('오늘 걸음 수', style: TextStyle(fontWeight: FontWeight.w700)),
          const Spacer(),
          if (source != null) Text(source, style: TextStyle(fontSize: 11.5, color: context.gp.secondaryText)),
        ]),
        const SizedBox(height: 8),
        Text(value == null ? '-' : '${_comma(value)}보', style: const TextStyle(fontSize: 30, fontWeight: FontWeight.w800, height: 1.1)),
        const SizedBox(height: 10),
        _Milestones(value: value ?? 0, color: color),
        const SizedBox(height: 10),
        Text('${tier['title'] ?? ''}', style: TextStyle(fontWeight: FontWeight.w800, color: color)),
        const SizedBox(height: 2),
        Text('${tier['body'] ?? ''}', style: TextStyle(fontSize: 13, color: context.gp.secondaryText, height: 1.35)),
        if (toNext > 0)
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text('다음 목표 ${_comma((tier['next'] as num?) ?? 0)}보까지 ${_comma(toNext)}보', style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600)),
          ),
        if (!auto)
          Align(alignment: Alignment.centerRight, child: TextButton(onPressed: onEnter, child: const Text('걸음 입력하기'))),
      ]),
    );
  }
}

/// 0~1만 보 막대에 2천 · 5천 · 1만 눈금. 넘은 눈금은 채운 점.
class _Milestones extends StatelessWidget {
  const _Milestones({required this.value, required this.color});
  final int value;
  final Color color;

  @override
  Widget build(BuildContext context) {
    const marks = [2000, 5000, 10000];
    final track = context.gp.secondaryText.withValues(alpha: .18);
    return LayoutBuilder(builder: (context, box) {
      final width = box.maxWidth;
      final fill = (value / 10000).clamp(0.0, 1.0) * width;
      return SizedBox(
        height: 34,
        child: Stack(clipBehavior: Clip.none, children: [
          Positioned(left: 0, right: 0, top: 6, child: Container(height: 8, decoration: BoxDecoration(color: track, borderRadius: BorderRadius.circular(4)))),
          Positioned(left: 0, top: 6, child: Container(width: fill, height: 8, decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(4)))),
          for (final mark in marks)
            Positioned(
              left: (mark / 10000 * width - 7).clamp(0.0, width - 14),
              top: 3,
              child: Container(
                width: 14,
                height: 14,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: value >= mark ? color : Theme.of(context).colorScheme.surface,
                  border: Border.all(color: value >= mark ? Theme.of(context).colorScheme.surface : track, width: 2),
                ),
              ),
            ),
          for (final mark in marks)
            Positioned(
              left: mark == 10000 ? null : (mark / 10000 * width - 16).clamp(0.0, width - 32),
              right: mark == 10000 ? 0 : null,
              top: 20,
              child: Text(mark == 10000 ? '1만' : '${mark ~/ 1000}천', style: TextStyle(fontSize: 11, color: context.gp.secondaryText)),
            ),
        ]),
      );
    });
  }
}

class _ScreenPanel extends StatelessWidget {
  const _ScreenPanel({required this.screen, required this.auto, required this.blocked, required this.onEnter, required this.onAllow});
  final Map screen;
  final bool auto;
  final bool blocked;
  final VoidCallback onEnter;
  final VoidCallback onAllow;

  @override
  Widget build(BuildContext context) {
    final minutes = (screen['minutes'] as num?)?.toInt();
    final tier = screen['tier'] as Map?;
    final level = '${tier?['level'] ?? 'normal'}';
    final color = minutes == null ? context.gp.secondaryText : levelColor(context, level);
    final source = switch ('${screen['source']}') { 'device' => '휴대폰 사용 기록', 'manual' => '직접 입력', _ => null };
    return _Panel(
      color: color,
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Icon(Icons.smartphone, color: color),
          const SizedBox(width: 6),
          const Text('스마트 디바이스 사용 시간', style: TextStyle(fontWeight: FontWeight.w700)),
          const Spacer(),
          if (source != null) Text(source, style: TextStyle(fontSize: 11.5, color: context.gp.secondaryText)),
        ]),
        const SizedBox(height: 8),
        Text(minutes == null ? '-' : _hm(minutes), style: const TextStyle(fontSize: 30, fontWeight: FontWeight.w800, height: 1.1)),
        const SizedBox(height: 10),
        if (tier != null) ...[
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Icon(level == 'high' ? Icons.warning_amber_rounded : level == 'caution' ? Icons.error_outline : Icons.check_circle_outline, size: 18, color: color),
            const SizedBox(width: 6),
            Expanded(child: Text('${tier['title']}', style: TextStyle(fontWeight: FontWeight.w800, color: color))),
          ]),
          const SizedBox(height: 2),
          Text('${tier['body']}', style: TextStyle(fontSize: 13, color: context.gp.secondaryText, height: 1.35)),
        ] else
          Text(
            blocked
                ? '자동으로 재려면 설정 › 사용 기록 접근에서 헬스케어커넥트를 허용해 주세요.'
                : '오늘 화면을 본 시간을 적으면 눈 · 뇌 건강 안내를 드려요.',
            style: TextStyle(fontSize: 13, color: context.gp.secondaryText, height: 1.35),
          ),
        if (blocked || !auto)
          Align(
            alignment: Alignment.centerRight,
            child: Wrap(spacing: 4, children: [
              TextButton(onPressed: onEnter, child: const Text('사용 시간 입력하기')),
              if (blocked) FilledButton(onPressed: onAllow, child: const Text('자동 측정 허용하기')),
            ]),
          ),
      ]),
    );
  }
}
