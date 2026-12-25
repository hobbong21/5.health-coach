import 'package:flutter/material.dart';

import '../../../core/theme.dart';
import '../../../widgets/common.dart';
import 'family_tree.dart';

enum LifeStage {
  elder,
  adult,
  child;

  /// [generation]은 나를 0으로 둔 세대. 위는 음수, 아래는 양수.
  static LifeStage of(int generation) => switch (generation) {
    <= -2 => elder,
    >= 1 => child,
    _ => adult,
  };
}

/// 성별과 세대에 따라 그리는 인물 그림. 사진이 있으면 사진을 쓴다.
class Portrait extends StatelessWidget {
  const Portrait({
    super.key,
    required this.sex,
    required this.stage,
    this.status = LinkStatus.confirmed,
    this.selected = false,
    this.center = false,
    this.size = 56,
    this.photo,
  });

  final Sex sex;
  final LifeStage stage;
  final LinkStatus status;
  final bool selected;

  /// 가계도의 중심 인물이면 앱 강조색으로 그린다.
  final bool center;
  final double size;
  final String? photo;

  @override
  Widget build(BuildContext context) {
    final image = imageFrom(photo);
    final painter = _PortraitPainter(sex, stage, status, selected, center, image != null, context.cs.primary, context.gp.secondaryText);
    if (image == null) return CustomPaint(size: Size.square(size), painter: painter);
    return CustomPaint(
      foregroundPainter: painter,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(size * 20 / 56),
        child: Image(image: image, width: size, height: size, fit: BoxFit.cover, gaplessPlayback: true),
      ),
    );
  }
}

class _PortraitPainter extends CustomPainter {
  const _PortraitPainter(this.sex, this.stage, this.status, this.selected, this.center, this.borderOnly, this.accent, this.muted);
  final Sex sex;
  final LifeStage stage;
  final LinkStatus status;
  final bool selected;

  final bool center;

  /// 사진이 있으면 테두리만 그린다.
  final bool borderOnly;
  final Color accent;
  final Color muted;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.scale(size.width / 56);
    final frame = RRect.fromRectAndRadius(const Rect.fromLTWH(0, 0, 56, 56), const Radius.circular(20));
    final waiting = status == LinkStatus.pending;
    if (!borderOnly) _face(canvas, frame, waiting);
    if (selected) {
      _border(canvas, frame, accent, 3, false);
    } else if (waiting) {
      _border(canvas, frame, muted, 2, true);
    }
  }

  void _face(Canvas canvas, RRect frame, bool waiting) {
    final ground = switch (status) {
      _ when center => Color.alphaBlend(accent.withValues(alpha: .3), Colors.white),
      LinkStatus.self || LinkStatus.confirmed => const Color(0xFFCFE2F3),
      LinkStatus.record => const Color(0xFFDDE0E4),
      _ => const Color(0xFFF7F8FA),
    };
    final clothes = center
        ? accent
        : switch (stage) {
            LifeStage.elder => const Color(0xFF5F7466),
            LifeStage.adult => const Color(0xFF3B658F),
            LifeStage.child => const Color(0xFFE2A32E),
          };
    final hair = Paint()..color = stage == LifeStage.elder ? const Color(0xFFA9AFB6) : const Color(0xFF3A2E2A);
    const skin = Color(0xFFF6CFAE), shade = Color(0xFFE3AF88);
    final woman = sex == Sex.female;

    canvas.save();
    canvas.clipRRect(frame);
    canvas.drawRect(frame.outerRect, Paint()..color = ground);
    // 뒷머리
    if (woman) {
      if (stage == LifeStage.child) {
        canvas.drawCircle(const Offset(14.5, 28), 5, hair);
        canvas.drawCircle(const Offset(41.5, 28), 5, hair);
      } else {
        final long = stage == LifeStage.adult;
        canvas.drawRRect(
          RRect.fromRectAndRadius(Rect.fromLTWH(14.5, 10, 27, long ? 33 : 23), const Radius.circular(13)),
          hair,
        );
      }
    }
    // 어깨와 목
    canvas.drawOval(Rect.fromCenter(center: const Offset(28, 61), width: 42, height: 36), Paint()..color = clothes);
    canvas.drawRRect(
      RRect.fromRectAndRadius(const Rect.fromLTWH(24, 34, 8, 12), const Radius.circular(4)),
      Paint()..color = shade,
    );
    // 얼굴
    canvas.drawOval(Rect.fromCenter(center: const Offset(28, 26), width: 21, height: 24), Paint()..color = skin);
    // 앞머리
    final front = Path()..moveTo(16.5, 27);
    if (woman) {
      front
        ..cubicTo(14, 5, 42, 5, 39.5, 27)
        ..cubicTo(38, 20, 33, 18, 29, 15)
        ..cubicTo(26, 19, 19, 20, 16.5, 27);
    } else {
      front
        ..cubicTo(14, 6, 42, 6, 39.5, 26)
        ..cubicTo(38.5, 21, 37, 19, 35, 18)
        ..cubicTo(29, 19.5, 24, 18.5, 21, 16.5)
        ..cubicTo(18.5, 19, 17.5, 22, 16.5, 27);
    }
    canvas.drawPath(front..close(), hair);
    // 표정
    final ink = Paint()..color = const Color(0xFF3A2E2A);
    canvas.drawCircle(const Offset(24, 27.5), 1.3, ink);
    canvas.drawCircle(const Offset(32, 27.5), 1.3, ink);
    canvas.drawArc(
      const Rect.fromLTWH(24.5, 28, 7, 5.5),
      .35,
      2.45,
      false,
      ink
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.3
        ..strokeCap = StrokeCap.round,
    );
    // 아직 확정되지 않은 가족은 옅게
    if (waiting) canvas.drawRect(frame.outerRect, Paint()..color = const Color(0x66FFFFFF));
    canvas.restore();
  }

  void _border(Canvas canvas, RRect frame, Color color, double width, bool dashed) =>
      drawRoundedLine(canvas, frame.deflate(width / 2), color, width, dashed: dashed);

  @override
  bool shouldRepaint(_PortraitPainter old) =>
      old.sex != sex ||
      old.stage != stage ||
      old.status != status ||
      old.selected != selected ||
      old.center != center ||
      old.borderOnly != borderOnly ||
      old.accent != accent ||
      old.muted != muted;
}

void drawRoundedLine(Canvas canvas, RRect frame, Color color, double width, {bool dashed = false}) {
  final paint = Paint()
    ..color = color
    ..style = PaintingStyle.stroke
    ..strokeWidth = width
    ..strokeCap = StrokeCap.round;
  if (!dashed) return canvas.drawRRect(frame, paint);
  for (final m in (Path()..addRRect(frame)).computeMetrics()) {
    final step = m.length / (m.length / 8).round();
    for (var d = 0.0; d < m.length - .1; d += step) {
      canvas.drawPath(m.extractPath(d, d + step * .5), paint);
    }
  }
}
