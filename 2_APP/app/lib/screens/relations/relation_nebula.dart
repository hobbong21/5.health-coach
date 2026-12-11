import 'dart:async';
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../core/session.dart';
import 'nebula_model.dart';

// 관계 성운: 관계 › 네트워크 탭의 그림(웹 js/pass/relation-nebula.js를 옮김, 소유자 디자인 관계그래프UI.html 기준).
// 원본과 다른 점(사실만 표시): 나이·주소·소개·접속 중 표시는 없는 데이터라 그리지 않고, 채팅은 실제 헬스케어커넥트 대화로 넘긴다.

/// 테마 색(웹 CSS 변수 --nb-*).
class _NbTheme {
  const _NbTheme.light()
      : ink = const Color(0xFF1D2230),
        ink2 = const Color(0xFF4A5263),
        muted = const Color(0xFF8A92A3),
        hair = const Color(0x141D2230),
        glass = const Color(0xC7FFFFFF),
        glassStrong = const Color(0xEBFFFFFF),
        field = const Color(0xE6FFFFFF),
        halo = const Color(0xE6FFFFFF),
        meFill = const Color(0xFF1D2230),
        meText = const Color(0xFFFFFFFF),
        base = const Color(0xFF1D2230),
        hover = const Color(0x0D1D2230),
        accent = const Color(0xFF5B5BD6),
        bg = const Color(0xFFF7F8FA),
        shadow = const Color(0x1A1D2230);
  const _NbTheme.dark()
      : ink = const Color(0xFFE6E9F0),
        ink2 = const Color(0xFFB7BDCA),
        muted = const Color(0xFF8A92A3),
        hair = const Color(0x1AE6E9F0),
        glass = const Color(0xC7212530),
        glassStrong = const Color(0xF0212530),
        field = const Color(0xE614171F),
        halo = const Color(0xE6181B24),
        meFill = const Color(0xFFE6E9F0),
        meText = const Color(0xFF1D2230),
        base = const Color(0xFFE6E9F0),
        hover = const Color(0x12E6E9F0),
        accent = const Color(0xFF8774E1),
        bg = const Color(0xFF181B24),
        shadow = const Color(0x59000000);
  final Color ink, ink2, muted, hair, glass, glassStrong, field, halo, meFill, meText, base, hover, accent, bg, shadow;
}

Color _a(Color color, double alpha) => color.withValues(alpha: alpha.clamp(0, 1));

class RelationNebula extends StatefulWidget {
  const RelationNebula({
    super.key,
    required this.data,
    required this.meId,
    this.viaGroups,
    this.truncated = false,
    this.onToggleGroups,
    this.onChat,
    this.onOpenGroup,
    this.fullscreen = false,
  });

  final Map data;
  final String meId;
  final bool? viaGroups;
  final bool truncated;
  final VoidCallback? onToggleGroups;
  final void Function(String userId)? onChat;
  final void Function(String groupId)? onOpenGroup;
  final bool fullscreen;

  @override
  State<RelationNebula> createState() => _RelationNebulaState();
}

class _LabelHit {
  _LabelHit(this.box, this.x, this.y, this.r, [this.move]);
  final Rect box;
  final double x, y, r;
  final void Function(double dx, double dy)? move;
}

class _RelationNebulaState extends State<RelationNebula> with TickerProviderStateMixin {
  static const kMin = 0.08;
  static const kMax = 12.0;
  static const miniW = 184.0;
  static const miniH = 128.0;

  late NebulaModel model;
  late NebulaSimulation sim;
  late Ticker ticker;
  final frame = ValueNotifier<int>(0);
  final focusNode = FocusNode();
  final search = TextEditingController();
  final searchFocus = FocusNode();
  late final AnimationController zoomAnim = AnimationController(vsync: this);
  late final AnimationController fadeIn = AnimationController(vsync: this, duration: const Duration(milliseconds: 900));

  double tx = 0, ty = 0, k = 1;
  double width = 0, height = 0;
  NebulaPerson? hovered, selected, dragNode;
  _LabelHit? dragLabel;
  Offset? hoverAt;
  Set<int>? pathNodes;
  List<(int, int)>? pathPairs;
  String? pathNote;
  final enabled = {for (final key in catKeys) key: true};
  final showV = {true: true, false: true};
  List<_LabelHit> labelHits = [];
  double density = 1;
  double meScreenR = 8;
  bool animating = false;
  final anim = <NebulaPerson>{};
  bool hint = true;
  Timer? hintTimer;
  List<NebulaPerson> hits = [];
  int activeHit = 0;
  bool showHits = false;
  bool profileOpen = false;
  final expanded = <String>{};

  // 끌기·확대 시작 상태
  Offset? startFocal;
  double startTx = 0, startTy = 0, startK = 1;
  Offset? lastWorld;
  bool fitted = false;

  bool get mid => width <= 820;
  bool get narrow => width <= 560;
  double get panelOffset => mid ? 0 : (profileOpen ? 356 : 0);
  _NbTheme get theme => Theme.of(context).brightness == Brightness.dark ? const _NbTheme.dark() : const _NbTheme.light();

  @override
  void initState() {
    super.initState();
    _build();
    ticker = createTicker(_onTick)..start();
    hintTimer = Timer(const Duration(seconds: 6), () {
      if (mounted) setState(() => hint = false);
    });
  }

  void _build() {
    model = NebulaModel(widget.data, widget.meId);
    sim = NebulaSimulation(model)..tick(220); // 첫 화면부터 정돈된 모습
    sim.restart(0.06);
  }

  @override
  void dispose() {
    ticker.dispose();
    zoomAnim.dispose();
    fadeIn.dispose();
    hintTimer?.cancel();
    focusNode.dispose();
    search.dispose();
    searchFocus.dispose();
    frame.dispose();
    super.dispose();
  }

  void requestDraw() => frame.value++;

  void _onTick(Duration _) {
    if (sim.running) {
      sim.tick();
      requestDraw();
    } else if (animating) {
      requestDraw();
    }
  }

  // ---------- 좌표 ----------
  Offset toWorld(Offset screen) => Offset((screen.dx - tx) / k, (screen.dy - ty) / k);

  bool isActive(NebulaPerson p) => p.isMe || catKeys.any((key) => enabled[key]! && (p.deg[key]! > 0 || p.home?.type == key));

  NebulaPerson? nodeAt(Offset screen) {
    final w = toWorld(screen);
    final p = sim.find(w.dx, w.dy, math.max(8, 12 / k));
    return p != null && isActive(p) ? p : null;
  }

  _LabelHit? labelAt(Offset screen) => labelHits.where((h) => h.box.contains(screen)).firstOrNull;

  // ---------- 줌 ----------
  void setTransform(double x, double y, double scale) {
    tx = x;
    ty = y;
    k = scale.clamp(kMin, kMax);
    hoverAt = null;
    requestDraw();
    if (mounted) setState(() {});
  }

  void animateTransform(double x, double y, double scale, int ms) {
    zoomAnim.stop();
    if (ms <= 0) return setTransform(x, y, scale);
    final (fx, fy, fk) = (tx, ty, k);
    final curve = CurvedAnimation(parent: zoomAnim, curve: Curves.easeInOutCubic);
    void listener() {
      final t = curve.value;
      // 배율은 곱으로, 화면 가운데의 세계 좌표는 직선으로 옮긴다(멀리 날아가도 튀지 않게).
      final nk = fk * math.pow(scale / fk, t);
      final cx = width / 2;
      final cy = height / 2;
      final w0 = Offset((cx - fx) / fk, (cy - fy) / fk);
      final w1 = Offset((cx - x) / scale, (cy - y) / scale);
      final w = Offset.lerp(w0, w1, t)!;
      setTransform(cx - w.dx * nk, cy - w.dy * nk, nk.toDouble());
    }

    zoomAnim
      ..duration = Duration(milliseconds: ms)
      ..reset();
    zoomAnim.addListener(listener);
    zoomAnim.forward().whenCompleteOrCancel(() => zoomAnim.removeListener(listener));
  }

  void scaleBy(double factor, {Offset? around, int ms = 0}) {
    final c = around ?? Offset((width - panelOffset) / 2, height / 2);
    final nk = (k * factor).clamp(kMin, kMax);
    final w = toWorld(c);
    animateTransform(c.dx - w.dx * nk, c.dy - w.dy * nk, nk, ms);
  }

  void translateBy(double dx, double dy, int ms) => animateTransform(tx + dx * k, ty + dy * k, k, ms);

  void fitBox(Rect box, int ms, [double maxK = 4]) {
    final vw = width - panelOffset;
    const pad = 70.0;
    final nk = math.max(kMin, math.min(math.min((vw - pad * 2) / box.width, (height - pad * 2) / box.height), maxK));
    animateTransform(vw / 2 - nk * box.center.dx, height / 2 - nk * box.center.dy, nk, ms);
  }

  void fit(int ms) => fitBox(model.world, ms);
  void zoomToCircle(double x, double y, double r) => fitBox(Rect.fromCircle(center: Offset(x, y), radius: r), 700, 6);
  void zoomTo(NebulaPerson p, [double? scale]) {
    final nk = scale ?? math.max(k, 2.6);
    animateTransform((width - panelOffset) / 2 - p.x * nk, height / 2 - p.y * nk, nk, 750);
  }

  void resetLayout() {
    for (final type in model.presentCats) {
      final rg = model.regions[type]!;
      rg
        ..x = rg.x0
        ..y = rg.y0;
      for (final g in rg.groups) {
        g
          ..cx = g.cx0
          ..cy = g.cy0;
      }
    }
    for (final p in model.people) {
      if (!p.isMe) p.fx = p.fy = null;
    }
    sim.restart(0.6);
  }

  void shiftGroup(NebulaGroup g, double dx, double dy) {
    g.cx += dx;
    g.cy += dy;
    for (final p in model.people) {
      if (p.home != g) continue;
      p.x += dx;
      p.y += dy;
      if (p.fx != null) {
        p.fx = p.fx! + dx;
        p.fy = p.fy! + dy;
      }
    }
  }

  // ---------- 고르기 ----------
  void selectPerson(NebulaPerson p, {bool fly = false, double? scale}) {
    clearPath();
    setState(() {
      selected = p;
      profileOpen = true;
      expanded.clear();
    });
    if (fly) zoomTo(p, scale);
    requestDraw();
  }

  void closeProfile() {
    clearPath();
    setState(() {
      selected = null;
      profileOpen = false;
    });
    requestDraw();
  }

  void clearPath() {
    if (pathNodes == null && pathNote == null) return;
    pathNodes = null;
    pathPairs = null;
    pathNote = null;
  }

  /// 경로 강조: 사람 id 목록. 일부가 보이는 범위 밖이면 false.
  bool highlightPath(List<String> ids) {
    final byId = {for (final p in model.people) p.id: p};
    final chain = ids.map((id) => byId[id]).whereType<NebulaPerson>().toList();
    pathNodes = chain.map((p) => p.idx).toSet();
    pathPairs = [for (var i = 1; i < chain.length; i++) (chain[i - 1].idx, chain[i].idx)];
    requestDraw();
    return chain.length == ids.length;
  }

  Future<void> showPath(NebulaPerson p) async {
    final api = context.read<AppSession>().api;
    try {
      final path = await api.get('/graph/path?to=${Uri.encodeQueryComponent(p.id)}');
      if (!mounted) return;
      if (path is! List) return setState(() => pathNote = '연결 경로가 없습니다.');
      final steps = path.cast<Map>();
      final shown = highlightPath([widget.meId, ...steps.map((step) => '${step['to']}')]);
      setState(() => pathNote = '${['나', ...steps.map((step) => '${(step['toUser'] as Map?)?['name'] ?? '?'}(${step['label']})')].join(' → ')} · ${steps.length}단계'
          '${shown ? '' : ' · 일부는 지금 깊이 밖이라 그림에 없습니다'}');
    } catch (cause) {
      if (mounted) setState(() => pathNote = '$cause');
    }
  }

  Future<void> showKinship(NebulaPerson p) async {
    final api = context.read<AppSession>().api;
    try {
      final result = await api.get('/graph/kinship?to=${Uri.encodeQueryComponent(p.id)}') as Map;
      if (!mounted) return;
      if (result['degree'] == null) return setState(() => pathNote = '가족 관계로 이어져 있지 않아 촌수를 셀 수 없습니다.');
      final steps = (result['path'] as List).cast<Map>();
      highlightPath([widget.meId, ...steps.map((step) => '${step['to']}')]);
      final degree = (result['degree'] as num).toInt();
      setState(() => pathNote = '${degree == 0 ? '무촌(배우자)' : '$degree촌'} · '
          '${['나', ...steps.map((step) => '${(step['toUser'] as Map?)?['name'] ?? '?'}(${step['label']})')].join(' → ')}');
    } catch (cause) {
      if (mounted) setState(() => pathNote = '$cause');
    }
  }

  // ---------- 입력 ----------
  void onTapUp(TapUpDetails details) {
    focusNode.requestFocus();
    final p = nodeAt(details.localPosition);
    final lab = p == null ? labelAt(details.localPosition) : null;
    if (p != null) {
      selectPerson(p);
    } else if (lab != null) {
      zoomToCircle(lab.x, lab.y, lab.r);
    } else {
      clearPath();
      if (selected != null) {
        closeProfile();
      } else {
        setState(() {});
      }
      requestDraw();
    }
  }

  void onScaleStart(ScaleStartDetails details) {
    zoomAnim.stop();
    startFocal = details.localFocalPoint;
    startTx = tx;
    startTy = ty;
    startK = k;
    lastWorld = toWorld(details.localFocalPoint);
    dragNode = null;
    dragLabel = null;
    if (details.pointerCount == 1) {
      final p = nodeAt(details.localFocalPoint);
      if (p != null) {
        dragNode = p
          ..fx = p.x
          ..fy = p.y;
      } else {
        final lab = labelAt(details.localFocalPoint);
        if (lab?.move != null) dragLabel = lab;
      }
      if (dragNode != null || dragLabel != null) {
        sim.alphaTarget = 0.3;
        sim.restart(math.max(sim.alpha, 0.3));
      }
    }
    hoverAt = null;
  }

  void onScaleUpdate(ScaleUpdateDetails details) {
    final world = toWorld(details.localFocalPoint);
    if (dragNode != null) {
      dragNode!
        ..fx = world.dx
        ..fy = world.dy;
      requestDraw();
      return;
    }
    if (dragLabel != null) {
      dragLabel!.move!(world.dx - lastWorld!.dx, world.dy - lastWorld!.dy);
      lastWorld = world;
      requestDraw();
      return;
    }
    final nk = (startK * details.scale).clamp(kMin, kMax);
    final anchor = Offset((startFocal!.dx - startTx) / startK, (startFocal!.dy - startTy) / startK);
    setTransform(details.localFocalPoint.dx - anchor.dx * nk, details.localFocalPoint.dy - anchor.dy * nk, nk);
  }

  void onScaleEnd(ScaleEndDetails details) {
    sim.alphaTarget = 0;
    if (dragNode != null) {
      if (dragNode!.isMe) dragNode!.fx = dragNode!.fy = 0; // 나는 가운데로 돌아감
      if (dragNode == selected) setState(() {});
    }
    dragNode = null;
    dragLabel = null;
  }

  void onPointerSignal(PointerSignalEvent event) {
    if (event is PointerScrollEvent) {
      final ctrl = HardwareKeyboard.instance.isControlPressed;
      final delta = -event.scrollDelta.dy * 0.0025 * (ctrl ? 8 : 1);
      scaleBy(math.pow(2, delta).toDouble(), around: event.localPosition);
    } else if (event is PointerScaleEvent) {
      scaleBy(event.scale, around: event.localPosition);
    }
  }

  void onHover(PointerHoverEvent event) {
    final p = nodeAt(event.localPosition);
    if (p != hovered) {
      hovered = p;
      requestDraw();
    }
    setState(() => hoverAt = p == null ? null : event.localPosition);
  }

  KeyEventResult onKey(FocusNode node, KeyEvent event) {
    if (event is! KeyDownEvent && event is! KeyRepeatEvent) return KeyEventResult.ignored;
    final pan = 90 / k;
    final key = event.logicalKey;
    final char = event.character;
    if (char == '+' || char == '=') {
      scaleBy(1.5, ms: 250);
    } else if (char == '-' || char == '_') {
      scaleBy(1 / 1.5, ms: 250);
    } else if (char == '0') {
      fit(600);
    } else if (char == 'r' || char == 'R') {
      resetLayout();
    } else if (key == LogicalKeyboardKey.arrowLeft) {
      translateBy(pan, 0, 200);
    } else if (key == LogicalKeyboardKey.arrowRight) {
      translateBy(-pan, 0, 200);
    } else if (key == LogicalKeyboardKey.arrowUp) {
      translateBy(0, pan, 200);
    } else if (key == LogicalKeyboardKey.arrowDown) {
      translateBy(0, -pan, 200);
    } else if (key == LogicalKeyboardKey.escape) {
      clearPath();
      if (selected != null) closeProfile();
      requestDraw();
    } else {
      return KeyEventResult.ignored;
    }
    return KeyEventResult.handled;
  }

  // ---------- 검색 ----------
  String whereOf(NebulaPerson p) => p.groups.firstOrNull?.name ?? nebulaCats[p.primary]!.label;

  void onSearch(String value) {
    final s = value.trim();
    setState(() {
      showHits = s.isNotEmpty;
      hits = s.isEmpty ? [] : model.people.where((p) => !p.isMe && (p.name.contains(s) || p.groups.any((g) => g.name.contains(s)))).take(8).toList();
      activeHit = 0;
    });
  }

  void choose(NebulaPerson p) {
    search.clear();
    searchFocus.unfocus();
    setState(() => showHits = false);
    selectPerson(p, fly: true);
  }

  @override
  Widget build(BuildContext context) {
    final nb = theme;
    final fontFamily = Theme.of(context).textTheme.bodyMedium?.fontFamily;
    return LayoutBuilder(builder: (context, constraints) {
      final changed = width != constraints.maxWidth || height != constraints.maxHeight;
      width = constraints.maxWidth;
      height = constraints.maxHeight;
      if (!fitted && width > 0 && height > 0) {
        fitted = true;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (!mounted) return;
          fit(0);
          scaleBy(0.55);
          fadeIn.forward();
          fit(1300);
        });
      } else if (changed) {
        requestDraw();
      }
      return DefaultTextStyle.merge(
        style: TextStyle(color: nb.ink, fontFamily: fontFamily),
        child: ColoredBox(
          color: nb.bg,
          child: Stack(clipBehavior: Clip.hardEdge, children: [
            Positioned.fill(child: _canvas(nb, fontFamily)),
            Positioned(top: 16, left: 16, right: narrow ? 16 : null, child: _topbar(nb)),
            Positioned(left: 16, bottom: 16, right: narrow ? 16 : 284, child: Align(alignment: Alignment.bottomLeft, child: _legend(nb))),
            AnimatedPositioned(
              duration: const Duration(milliseconds: 350),
              curve: const Cubic(.2, .8, .2, 1),
              right: 16 + (!mid && profileOpen ? 356 : 0),
              bottom: narrow ? 72 : 16,
              child: _dock(nb),
            ),
            if (hoverAt != null && hovered != null) _tip(nb),
            if (!mid)
              Positioned(
                left: 0,
                right: 0,
                bottom: 76,
                child: IgnorePointer(
                  child: Center(
                    child: AnimatedOpacity(
                      opacity: hint ? 1 : 0,
                      duration: const Duration(milliseconds: 600),
                      child: _glass(
                        nb,
                        radius: 99,
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                        child: Text('가운데가 나 · 실선은 상호 인증, 점선은 수락 대기 · 점이나 그룹 이름을 끌어 옮기기 · R 배치 초기화 · + − 0',
                            style: TextStyle(fontSize: 12, color: nb.muted)),
                      ),
                    ),
                  ),
                ),
              ),
            if (model.people.length <= 1 || widget.truncated)
              Positioned.fill(
                child: IgnorePointer(
                  child: Center(
                    child: _glass(
                      nb,
                      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                      child: Text(
                        widget.truncated ? "표시 상한에 닿아 일부만 그렸습니다. '내 그룹'을 꺼 보세요." : "아직 연결된 사람이 없습니다. '친구·관계' 탭에서 관계를 요청하거나 그룹을 만들어 보세요.",
                        style: TextStyle(fontSize: 13, color: widget.truncated ? const Color(0xFFC4651D) : nb.ink2),
                      ),
                    ),
                  ),
                ),
              ),
            if (showHits) Positioned(top: 62, left: narrow ? 16 : 150, width: narrow ? width - 32 : 260, child: _results(nb)),
            _profile(nb),
          ]),
        ),
      );
    });
  }

  Widget _canvas(_NbTheme nb, String? fontFamily) {
    final cursor = dragNode != null || dragLabel != null
        ? SystemMouseCursors.grabbing
        : hovered != null
            ? SystemMouseCursors.click
            : SystemMouseCursors.grab;
    return Focus(
      focusNode: focusNode,
      onKeyEvent: onKey,
      child: Semantics(
        label: '관계 성운: 끌어서 옮기고 휠·두 손가락으로 확대·축소, 점을 누르면 프로필',
        child: MouseRegion(
          cursor: cursor,
          onHover: onHover,
          onExit: (_) {
            hovered = null;
            setState(() => hoverAt = null);
            requestDraw();
          },
          child: Listener(
            onPointerSignal: onPointerSignal,
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTapUp: onTapUp,
              onDoubleTapDown: (details) {
                final p = nodeAt(details.localPosition);
                if (p != null) {
                  selectPerson(p, fly: true, scale: 4);
                } else {
                  scaleBy(2, around: details.localPosition, ms: 300);
                }
              },
              onDoubleTap: () {},
              onScaleStart: onScaleStart,
              onScaleUpdate: onScaleUpdate,
              onScaleEnd: onScaleEnd,
              child: FadeTransition(
                opacity: fadeIn,
                child: CustomPaint(painter: _NebulaPainter(this, nb, fontFamily), size: Size.infinite),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _glass(_NbTheme nb, {required Widget child, double radius = 14, EdgeInsetsGeometry padding = EdgeInsets.zero, bool strong = false}) {
    return DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(radius),
        boxShadow: [BoxShadow(color: nb.shadow, blurRadius: 40, offset: const Offset(0, 10))],
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(radius),
        child: BackdropFilter(
          filter: ui.ImageFilter.blur(sigmaX: 18, sigmaY: 18),
          child: Container(
            padding: padding,
            decoration: BoxDecoration(
              color: strong ? nb.glassStrong : nb.glass,
              borderRadius: BorderRadius.circular(radius),
              border: Border.all(color: nb.hair),
            ),
            child: child,
          ),
        ),
      ),
    );
  }

  Widget _iconButton(_NbTheme nb, IconData icon, String tooltip, VoidCallback onTap, {double size = 34}) => Tooltip(
        message: tooltip,
        child: InkWell(
          borderRadius: BorderRadius.circular(10),
          onTap: onTap,
          child: SizedBox(width: size, height: size, child: Icon(icon, size: 17, color: nb.ink2)),
        ),
      );

  Widget _topbar(_NbTheme nb) {
    return Align(
      alignment: Alignment.topLeft,
      child: _glass(
        nb,
        radius: 999,
        padding: EdgeInsets.fromLTRB(narrow ? 10 : 14, 8, 8, 8),
        child: Row(mainAxisSize: narrow ? MainAxisSize.max : MainAxisSize.min, children: [
          const _BrandMark(),
          if (!mid) ...[
            const SizedBox(width: 8),
            const Text('관계 성운', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 14)),
            const SizedBox(width: 10),
            Text('${model.people.length - 1}명 · ${model.links.length}개 관계', style: TextStyle(fontSize: 12, color: nb.muted)),
          ],
          SizedBox(width: narrow ? 6 : 10),
          Flexible(
            child: SizedBox(
              width: narrow ? double.infinity : (mid ? 150 : 200),
              height: 34,
              child: Focus(
                onKeyEvent: (node, event) {
                  if (event is! KeyDownEvent || hits.isEmpty) return KeyEventResult.ignored;
                  if (event.logicalKey == LogicalKeyboardKey.arrowDown) {
                    setState(() => activeHit = (activeHit + 1) % hits.length);
                    return KeyEventResult.handled;
                  }
                  if (event.logicalKey == LogicalKeyboardKey.arrowUp) {
                    setState(() => activeHit = (activeHit - 1 + hits.length) % hits.length);
                    return KeyEventResult.handled;
                  }
                  return KeyEventResult.ignored;
                },
                child: TextField(
                  controller: search,
                  focusNode: searchFocus,
                  onChanged: onSearch,
                  onSubmitted: (_) {
                    if (hits.isNotEmpty) choose(hits[activeHit]);
                  },
                  onTapOutside: (_) => Future.delayed(const Duration(milliseconds: 150), () {
                    if (mounted && showHits) setState(() => showHits = false);
                  }),
                  style: TextStyle(fontSize: 13, color: nb.ink),
                  decoration: InputDecoration(
                    isDense: true,
                    hintText: '이름, 그룹 검색',
                    hintStyle: TextStyle(color: nb.muted, fontSize: 13),
                    prefixIcon: Icon(Icons.search, size: 16, color: nb.muted),
                    prefixIconConstraints: const BoxConstraints(minWidth: 34),
                    filled: true,
                    fillColor: nb.field,
                    contentPadding: const EdgeInsets.symmetric(vertical: 8),
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(999), borderSide: BorderSide(color: nb.hair)),
                    enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(999), borderSide: BorderSide(color: nb.hair)),
                    focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(999), borderSide: BorderSide(color: nb.accent)),
                  ),
                ),
              ),
            ),
          ),
          const SizedBox(width: 8),
          Tooltip(
            message: '나에게서 2단계(친구의 친구)까지 표시',
            child: Container(
              height: 34,
              padding: const EdgeInsets.symmetric(horizontal: 12),
              alignment: Alignment.center,
              decoration: BoxDecoration(color: nb.field, borderRadius: BorderRadius.circular(999), border: Border.all(color: nb.hair)),
              child: Text('2단계까지', style: TextStyle(fontSize: 12.5, color: nb.ink2)),
            ),
          ),
          const SizedBox(width: 4),
          _iconButton(nb, widget.fullscreen ? Icons.fullscreen_exit : Icons.fullscreen, widget.fullscreen ? '전체 화면 닫기' : '전체 화면', _toggleFullscreen),
        ]),
      ),
    );
  }

  void _toggleFullscreen() {
    if (widget.fullscreen) {
      Navigator.of(context).pop();
      return;
    }
    Navigator.of(context).push(MaterialPageRoute(
      fullscreenDialog: true,
      builder: (_) => Scaffold(
        body: SafeArea(
          child: RelationNebula(
            data: widget.data,
            meId: widget.meId,
            truncated: widget.truncated,
            onChat: widget.onChat == null
                ? null
                : (id) {
                    Navigator.of(context).pop();
                    widget.onChat!(id);
                  },
            onOpenGroup: widget.onOpenGroup == null
                ? null
                : (id) {
                    Navigator.of(context).pop();
                    widget.onOpenGroup!(id);
                  },
            fullscreen: true,
          ),
        ),
      ),
    ));
  }

  Widget _results(_NbTheme nb) {
    return _glass(
      nb,
      strong: true,
      padding: const EdgeInsets.all(6),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxHeight: 320),
        child: hits.isEmpty
            ? Padding(padding: const EdgeInsets.all(10), child: Text('검색 결과가 없어요', style: TextStyle(color: nb.muted, fontSize: 13)))
            : ListView(shrinkWrap: true, padding: EdgeInsets.zero, children: [
                for (var i = 0; i < hits.length; i++)
                  InkWell(
                    borderRadius: BorderRadius.circular(10),
                    onTap: () => choose(hits[i]),
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                      decoration: BoxDecoration(color: i == activeHit ? nb.hover : null, borderRadius: BorderRadius.circular(10)),
                      child: Row(children: [
                        _avatar(nb, hits[i], 30),
                        const SizedBox(width: 10),
                        Expanded(child: Text(hits[i].name, style: const TextStyle(fontSize: 13), overflow: TextOverflow.ellipsis)),
                        Text(whereOf(hits[i]), style: TextStyle(fontSize: 11, color: nb.muted)),
                      ]),
                    ),
                  ),
              ]),
      ),
    );
  }

  Widget _chip(_NbTheme nb, {required Widget lead, required String label, String? count, required bool on, required VoidCallback onTap, String? tooltip}) {
    return Tooltip(
      message: tooltip ?? '',
      child: InkWell(
        borderRadius: BorderRadius.circular(999),
        onTap: onTap,
        child: Opacity(
          opacity: on ? 1 : .38,
          child: Container(
            height: 30,
            padding: EdgeInsets.symmetric(horizontal: narrow ? 9 : 12),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              lead,
              const SizedBox(width: 7),
              Text(label, style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: nb.ink)),
              if (count != null && !narrow) ...[const SizedBox(width: 7), Text(count, style: TextStyle(fontSize: 12.5, color: nb.muted))],
            ]),
          ),
        ),
      ),
    );
  }

  Widget _dot(Color color, bool on, _NbTheme nb) => Container(
        width: 8,
        height: 8,
        decoration: BoxDecoration(
          color: on ? color : Colors.transparent,
          shape: BoxShape.circle,
          border: on ? null : Border.all(color: nb.muted, width: 1.5),
        ),
      );

  Widget _legend(_NbTheme nb) {
    final chips = <Widget>[];
    for (final type in catKeys) {
      final n = model.links.where((l) => l.type == type).length;
      final members = model.people.where((p) => !p.isMe && p.primary == type).length;
      if (n == 0 && members == 0) continue;
      final cat = nebulaCats[type]!;
      chips.add(_chip(
        nb,
        lead: _dot(cat.color, enabled[type]!, nb),
        label: cat.label,
        count: '$n',
        on: enabled[type]!,
        tooltip: '${cat.label} 관계 보이기/숨기기',
        onTap: () {
          setState(() => enabled[type] = !enabled[type]!);
          requestDraw();
        },
      ));
    }
    chips.add(Container(width: 1, height: 18, margin: const EdgeInsets.symmetric(horizontal: 4), color: nb.hair));
    for (final v in [true, false]) {
      chips.add(_chip(
        nb,
        lead: CustomPaint(size: const Size(20, 6), painter: _LineSample(nb.ink2, dashed: !v)),
        label: v ? '상호 인증' : '수락 대기',
        count: '${model.links.where((l) => l.verified == v).length}',
        on: showV[v]!,
        tooltip: v ? '양쪽 모두 수락한 관계 (실선)' : '내가 보냈거나 받은, 아직 수락되지 않은 관계 (점선)',
        onTap: () {
          setState(() => showV[v] = !showV[v]!);
          requestDraw();
        },
      ));
    }
    if (widget.viaGroups != null) {
      chips.add(_chip(
        nb,
        lead: Container(width: 8, height: 8, decoration: BoxDecoration(shape: BoxShape.circle, border: Border.all(color: nb.ink2, width: 1.5))),
        label: '내 그룹',
        count: '${model.groups.where((g) => !g.synthetic).length}',
        on: widget.viaGroups!,
        tooltip: '내가 속한 그룹을 거친 사람도 보기',
        onTap: widget.onToggleGroups ?? () {},
      ));
    }
    return _glass(
      nb,
      radius: 999,
      padding: const EdgeInsets.all(6),
      child: SingleChildScrollView(scrollDirection: Axis.horizontal, child: Row(mainAxisSize: MainAxisSize.min, children: chips)),
    );
  }

  Widget _dock(_NbTheme nb) {
    double toK(double v) => kMin * math.pow(kMax / kMin, v / 1000);
    double fromK(double value) => (math.log(value / kMin) / math.log(kMax / kMin) * 1000).clamp(0, 1000);
    final zoombar = _glass(
      nb,
      padding: const EdgeInsets.all(4),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        _iconButton(nb, Icons.add, '확대 (+)', () => scaleBy(1.6, ms: 300)),
        if (!narrow) ...[
          SizedBox(
            width: 22,
            height: 96,
            child: RotatedBox(
              quarterTurns: 3,
              child: SliderTheme(
                data: SliderThemeData(
                  trackHeight: 3,
                  activeTrackColor: nb.ink,
                  inactiveTrackColor: nb.hair,
                  thumbColor: nb.ink,
                  overlayShape: SliderComponentShape.noOverlay,
                  thumbShape: const RoundSliderThumbShape(enabledThumbRadius: 6),
                ),
                child: Slider(
                  value: fromK(k),
                  max: 1000,
                  onChanged: (value) {
                    final c = Offset((width - panelOffset) / 2, height / 2);
                    final w = toWorld(c);
                    final nk = toK(value);
                    setTransform(c.dx - w.dx * nk, c.dy - w.dy * nk, nk);
                  },
                ),
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.only(top: 2, bottom: 4),
            child: Text('${(k * 100).round()}%', style: TextStyle(fontSize: 10.5, color: nb.muted)),
          ),
        ],
        _iconButton(nb, Icons.remove, '축소 (−)', () => scaleBy(1 / 1.6, ms: 300)),
        _iconButton(nb, Icons.restart_alt, '배치 초기화 (R)', resetLayout),
        _iconButton(nb, Icons.fit_screen_outlined, '전체 보기 (0)', () => fit(600)),
      ]),
    );
    if (narrow) return zoombar;
    final minimap = _glass(
      nb,
      padding: const EdgeInsets.all(6),
      child: Stack(children: [
        GestureDetector(
          onPanDown: (details) => _miniJump(details.localPosition),
          onPanUpdate: (details) => _miniJump(details.localPosition),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(9),
            child: MouseRegion(
              cursor: SystemMouseCursors.precise,
              child: CustomPaint(size: const Size(miniW, miniH), painter: _MiniPainter(this, nb)),
            ),
          ),
        ),
        Positioned(left: 6, top: 3, child: IgnorePointer(child: Text('전체 지도', style: TextStyle(fontSize: 10, color: nb.muted)))),
      ]),
    );
    return Row(crossAxisAlignment: CrossAxisAlignment.end, children: [minimap, const SizedBox(width: 8), zoombar]);
  }

  ({double m, double ox, double oy}) miniScale() {
    final world = model.world;
    final m = math.min((miniW - 14) / world.width, (miniH - 14) / world.height);
    return (m: m, ox: miniW / 2 - world.center.dx * m, oy: miniH / 2 - world.center.dy * m);
  }

  void _miniJump(Offset local) {
    final s = miniScale();
    final wx = (local.dx - s.ox) / s.m;
    final wy = (local.dy - s.oy) / s.m;
    setTransform((width - panelOffset) / 2 - wx * k, height / 2 - wy * k, k);
  }

  Widget _tip(_NbTheme nb) {
    final p = hovered!;
    final rel = p.isMe ? null : model.meRel(p);
    final hop = p.hop == null ? '인증 대기' : '${p.hop}단계';
    final sub = p.isMe
        ? '직접 연결 ${model.adj[model.me.idx].length}명'
        : '${nebulaCats[p.primary]!.label} · $hop${rel == null ? '' : rel.verified ? ' · ✓ 상호 인증' : ' · 수락 대기'}';
    return Positioned(
      left: math.min(hoverAt!.dx + 14, width - 220),
      top: hoverAt!.dy + 16,
      child: IgnorePointer(
        child: _glass(
          nb,
          strong: true,
          radius: 10,
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
          child: Text.rich(TextSpan(children: [
            TextSpan(text: p.isMe ? '나' : p.name, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 12)),
            TextSpan(text: '  $sub', style: TextStyle(color: nb.muted, fontSize: 12)),
          ])),
        ),
      ),
    );
  }

  Widget _avatar(_NbTheme nb, NebulaPerson p, double size) {
    final chars = p.name.characters.toList();
    final text = p.isMe ? '나' : (chars.length > 2 ? chars.sublist(1, 3).join() : p.name);
    final colors = p.isMe ? const [Color(0xFF4A5263), Color(0xFF1D2230)] : [_a(nebulaCats[p.primary]!.color, .75), nebulaCats[p.primary]!.color];
    return Container(
      width: size,
      height: size,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: colors),
        boxShadow: size > 40 ? [BoxShadow(color: nb.glassStrong, spreadRadius: 4), const BoxShadow(color: Color(0x261D2230), blurRadius: 20, offset: Offset(0, 6))] : null,
      ),
      child: Text(text, style: TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: size > 40 ? 22 : 11)),
    );
  }

  Widget _badge(_NbTheme nb, String text, {bool ok = false}) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
        decoration: BoxDecoration(color: ok ? const Color(0x1F2BA57A) : nb.hover, borderRadius: BorderRadius.circular(99)),
        child: Text(text, style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w600, color: ok ? const Color(0xFF1F8A5C) : nb.muted)),
      );

  Widget _button(_NbTheme nb, String label, VoidCallback onTap, {IconData? icon, bool primary = false}) => Expanded(
        child: SizedBox(
          height: 40,
          child: TextButton.icon(
            style: TextButton.styleFrom(
              backgroundColor: primary ? nb.ink : nb.field,
              foregroundColor: primary ? nb.meText : nb.ink,
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12), side: primary ? BorderSide.none : BorderSide(color: nb.hair)),
              textStyle: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600),
              padding: const EdgeInsets.symmetric(horizontal: 8),
            ),
            onPressed: onTap,
            icon: icon == null ? const SizedBox.shrink() : Icon(icon, size: 15),
            label: Text(label, overflow: TextOverflow.ellipsis),
          ),
        ),
      );

  Widget _profile(_NbTheme nb) {
    final p = selected;
    final open = profileOpen && p != null;
    final panel = p == null ? const SizedBox.shrink() : _profileBody(nb, p);
    if (narrow) {
      return AnimatedPositioned(
        duration: const Duration(milliseconds: 350),
        curve: const Cubic(.2, .8, .2, 1),
        left: 16,
        right: 16,
        height: height * .72,
        bottom: open ? 16 : -(height * .72 + 32),
        child: IgnorePointer(ignoring: !open, child: _glass(nb, strong: true, radius: 20, child: panel)),
      );
    }
    return AnimatedPositioned(
      duration: const Duration(milliseconds: 350),
      curve: const Cubic(.2, .8, .2, 1),
      top: 16,
      bottom: 16,
      width: 340,
      right: open ? 16 : -372,
      child: AnimatedOpacity(
        opacity: open ? 1 : 0,
        duration: const Duration(milliseconds: 250),
        child: IgnorePointer(ignoring: !open, child: _glass(nb, strong: true, radius: 20, child: panel)),
      ),
    );
  }

  Widget _profileBody(_NbTheme nb, NebulaPerson p) {
    final color = p.isMe ? nb.meFill : nebulaCats[p.primary]!.color;
    final mr = p.isMe ? null : model.meRel(p);
    String relState(NebulaNeighbor n) => n.verified ? '✓ 상호 인증' : n.outgoing == false ? '받은 요청' : '수락 대기';
    final grouped = <String, List<NebulaNeighbor>>{};
    for (final n in model.adj[p.idx]) {
      grouped.putIfAbsent(n.type, () => []).add(n);
    }
    final present = catKeys.where((key) => p.deg[key]! > 0).toList();
    final sub = p.isMe
        ? '내 프로필 · 직접 연결 ${model.adj[model.me.idx].length}명'
        : [p.hop == null ? '수락 대기 중인 사람' : '${p.hop}단계 연결', ?p.email].join(' · ');
    Widget section(String title, List<Widget> children) => Container(
          decoration: BoxDecoration(border: Border(top: BorderSide(color: nb.hair))),
          padding: const EdgeInsets.fromLTRB(0, 16, 0, 6),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text(title, style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: nb.muted)),
            const SizedBox(height: 10),
            ...children,
          ]),
        );
    Widget row({required Widget lead, required String who, required String what, Widget? badge, required VoidCallback onTap, NebulaPerson? hover}) => MouseRegion(
          onEnter: hover == null
              ? null
              : (_) {
                  hovered = hover;
                  requestDraw();
                },
          onExit: hover == null
              ? null
              : (_) {
                  hovered = null;
                  requestDraw();
                },
          child: InkWell(
            borderRadius: BorderRadius.circular(10),
            onTap: onTap,
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 6),
              child: Row(children: [
                lead,
                const SizedBox(width: 10),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(who, style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600), overflow: TextOverflow.ellipsis),
                    Text(what, style: TextStyle(fontSize: 11.5, color: nb.muted), overflow: TextOverflow.ellipsis),
                  ]),
                ),
                ?badge,
                const SizedBox(width: 4),
                Icon(Icons.chevron_right, size: 16, color: nb.muted),
              ]),
            ),
          ),
        );
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Stack(children: [
        Positioned(
          left: 0,
          right: 0,
          top: 0,
          height: 92,
          child: Opacity(
            opacity: .16,
            child: DecoratedBox(decoration: BoxDecoration(gradient: LinearGradient(colors: [color, color.withValues(alpha: 0)]))),
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(20, 22, 20, 18),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            _avatar(nb, p, 72),
            const SizedBox(height: 14),
            Text(p.isMe ? '나' : p.name, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700)),
            const SizedBox(height: 3),
            Text(sub, style: TextStyle(fontSize: 13, color: nb.ink2)),
            if (present.isNotEmpty) ...[
              const SizedBox(height: 12),
              Wrap(spacing: 6, runSpacing: 6, children: [
                for (final key in present)
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
                    decoration: BoxDecoration(color: _a(nebulaCats[key]!.color, .12), borderRadius: BorderRadius.circular(999)),
                    child: Text('${nebulaCats[key]!.label} ${p.deg[key]}',
                        style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: nebulaCats[key]!.color)),
                  ),
              ]),
            ],
          ]),
        ),
        Positioned(top: 12, right: 12, child: _iconButton(nb, Icons.close, '닫기', closeProfile, size: 32)),
      ]),
      if (!p.isMe)
        Container(
          margin: const EdgeInsets.fromLTRB(20, 0, 20, 16),
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(color: nb.hover, borderRadius: BorderRadius.circular(12)),
          child: Row(children: [
            Expanded(
              child: Text.rich(
                TextSpan(style: TextStyle(fontSize: 12.5, color: nb.ink2), children: mr != null
                    ? [
                        const TextSpan(text: '나와 '),
                        TextSpan(text: mr.label, style: TextStyle(color: nb.ink, fontWeight: FontWeight.w600)),
                        TextSpan(text: ' · ${nebulaCats[mr.type]!.label}'),
                      ]
                    : [
                        const TextSpan(text: '나와 '),
                        TextSpan(text: p.hop == null ? '연결 없음' : '${p.hop}단계', style: TextStyle(color: nb.ink, fontWeight: FontWeight.w600)),
                        TextSpan(text: ' · 함께 아는 사람 ${model.mutualCount(p)}명'),
                      ]),
              ),
            ),
            mr != null ? _badge(nb, relState(mr), ok: mr.verified) : _badge(nb, '직접 연결 아님'),
          ]),
        ),
      Padding(
        padding: const EdgeInsets.fromLTRB(20, 0, 20, 12),
        child: Row(children: [
          if (!p.isMe) ...[_button(nb, '채팅하기', () => widget.onChat?.call(p.id), icon: Icons.chat_bubble_outline, primary: true), const SizedBox(width: 8)],
          _button(nb, '관계 보기', () => zoomTo(p, 3.2), icon: Icons.center_focus_strong_outlined),
          if (p.fx != null && !p.isMe) ...[
            const SizedBox(width: 8),
            _button(nb, '고정 해제', () {
              p.fx = p.fy = null;
              sim.restart(0.3);
              setState(() {});
            }),
          ],
        ]),
      ),
      if (!p.isMe && !p.pendingOnly)
        Padding(
          padding: const EdgeInsets.fromLTRB(20, 0, 20, 12),
          child: Row(children: [
            _button(nb, '경로 보기', () => showPath(p), icon: Icons.timeline),
            const SizedBox(width: 8),
            _button(nb, '촌수', () => showKinship(p)),
          ]),
        ),
      if (pathNote != null)
        Container(
          margin: const EdgeInsets.fromLTRB(20, 0, 20, 12),
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(color: nb.hover, borderRadius: BorderRadius.circular(12)),
          child: Text(pathNote!, style: TextStyle(fontSize: 12.5, height: 1.5, color: nb.ink2)),
        ),
      Expanded(
        child: ListView(padding: const EdgeInsets.fromLTRB(20, 0, 20, 20), children: [
          if (p.groups.isNotEmpty)
            section('소속 그룹', [
              for (final g in p.groups)
                row(
                  lead: Container(
                    width: 30,
                    height: 30,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(color: nebulaCats[g.type]!.color, shape: BoxShape.circle),
                    child: Text(g.name.characters.firstOrNull ?? '그', style: const TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.w700)),
                  ),
                  who: g.name,
                  what: '${g.kind.isNotEmpty ? g.kind : nebulaCats[g.type]!.label}${g.size != null ? ' · ${g.size}명' : ''}',
                  onTap: () => widget.onOpenGroup?.call(g.id),
                ),
            ]),
          section('관계 ${p.total}', [
            if (p.total == 0)
              Text('보이는 범위 안의 관계가 없습니다.', style: TextStyle(fontSize: 12.5, color: nb.muted))
            else ...[
              ClipRRect(
                borderRadius: BorderRadius.circular(99),
                child: SizedBox(
                  height: 6,
                  child: Row(children: [
                    for (final key in present) Expanded(flex: p.deg[key]!, child: ColoredBox(color: nebulaCats[key]!.color)),
                  ]),
                ),
              ),
              const SizedBox(height: 8),
              for (final key in catKeys.where(grouped.containsKey)) ...[
                Padding(
                  padding: const EdgeInsets.only(top: 6, bottom: 4),
                  child: Row(children: [
                    Container(width: 8, height: 8, decoration: BoxDecoration(color: nebulaCats[key]!.color, shape: BoxShape.circle)),
                    const SizedBox(width: 6),
                    Text(nebulaCats[key]!.label, style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
                    const SizedBox(width: 6),
                    Text('${grouped[key]!.length}명', style: TextStyle(fontSize: 12, color: nb.muted)),
                  ]),
                ),
                for (final (i, n) in grouped[key]!.indexed)
                  if (i < 5 || expanded.contains(key))
                    row(
                      lead: _avatar(nb, model.people[n.idx], 30),
                      who: model.people[n.idx].name,
                      what: n.label,
                      badge: _badge(nb, n.verified ? '✓ 인증' : relState(n), ok: n.verified),
                      hover: model.people[n.idx],
                      onTap: () => selectPerson(model.people[n.idx], fly: true),
                    ),
                if (grouped[key]!.length > 5 && !expanded.contains(key))
                  Align(
                    alignment: Alignment.centerLeft,
                    child: TextButton(
                      style: TextButton.styleFrom(foregroundColor: nb.accent, padding: EdgeInsets.zero, textStyle: const TextStyle(fontSize: 12)),
                      onPressed: () => setState(() => expanded.add(key)),
                      child: Text('${grouped[key]!.length - 5}명 더 보기'),
                    ),
                  ),
              ],
            ],
          ]),
        ]),
      ),
    ]);
  }
}

class _BrandMark extends StatelessWidget {
  const _BrandMark();

  @override
  Widget build(BuildContext context) {
    Widget dot(Color color) => Container(width: 6, height: 6, decoration: BoxDecoration(color: color, shape: BoxShape.circle));
    return SizedBox(
      width: 18,
      height: 18,
      child: Stack(children: [
        Positioned(left: 0, top: 0, child: dot(const Color(0xFFE26D85))),
        Positioned(right: 0, top: 2, child: dot(const Color(0xFF4C7FE8))),
        Positioned(left: 3, bottom: 0, child: dot(const Color(0xFF2BA57A))),
        Positioned(right: 2, bottom: 1, child: dot(const Color(0xFFE89A2E))),
      ]),
    );
  }
}

class _LineSample extends CustomPainter {
  _LineSample(this.color, {required this.dashed});
  final Color color;
  final bool dashed;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color
      ..strokeWidth = 1.8;
    if (!dashed) {
      canvas.drawLine(Offset(0, size.height / 2), Offset(size.width, size.height / 2), paint);
      return;
    }
    for (var x = 0.0; x < size.width; x += 6.5) {
      canvas.drawLine(Offset(x, size.height / 2), Offset(math.min(x + 3.5, size.width), size.height / 2), paint);
    }
  }

  @override
  bool shouldRepaint(_LineSample old) => old.color != color || old.dashed != dashed;
}

/// 점선을 경로에 더한다(선 하나씩 끊어 그린다).
void _addDashed(Path path, Offset a, Offset b, double on, double off) {
  final delta = b - a;
  final length = delta.distance;
  if (length == 0) return;
  final step = delta / length;
  for (var t = 0.0; t < length; t += on + off) {
    final end = math.min(t + on, length);
    path
      ..moveTo(a.dx + step.dx * t, a.dy + step.dy * t)
      ..lineTo(a.dx + step.dx * end, a.dy + step.dy * end);
  }
}

class _NebulaPainter extends CustomPainter {
  _NebulaPainter(this.s, this.nb, this.fontFamily) : super(repaint: s.frame);
  final _RelationNebulaState s;
  final _NbTheme nb;
  final String? fontFamily;
  static final _textCache = <String, TextPainter>{};

  TextPainter _text(String text, double size, FontWeight weight, Color color, {bool halo = false, Color? haloColor}) {
    final key = '$text|$size|${weight.value}|${color.toARGB32()}|$halo|${haloColor?.toARGB32()}|$fontFamily';
    final cached = _textCache[key];
    if (cached != null) return cached;
    if (_textCache.length > 4000) _textCache.clear();
    final style = TextStyle(
      fontSize: size,
      fontWeight: weight,
      fontFamily: fontFamily,
      foreground: halo
          ? (Paint()
            ..style = PaintingStyle.stroke
            ..strokeWidth = 3.5
            ..strokeJoin = StrokeJoin.round
            ..color = haloColor!)
          : (Paint()..color = color),
    );
    return _textCache[key] = TextPainter(text: TextSpan(text: text, style: style), textDirection: TextDirection.ltr)..layout();
  }

  /// 글자 한 줄(가운데 맞춤, 위쪽 기준) + 바깥 테두리.
  void _haloText(Canvas canvas, String text, double sx, double sy, double size, FontWeight weight, Color color) {
    final halo = _text(text, size, weight, color, halo: true, haloColor: nb.halo);
    final fill = _text(text, size, weight, color);
    halo.paint(canvas, Offset(sx - halo.width / 2, sy));
    fill.paint(canvas, Offset(sx - fill.width / 2, sy));
  }

  @override
  void paint(Canvas canvas, Size size) {
    final model = s.model;
    final people = model.people;
    final me = model.me;
    final k = s.k;
    final tx = s.tx;
    final ty = s.ty;
    final w = size.width;
    final h = size.height;
    final focus = s.hovered ?? s.selected;
    final near = s.pathNodes ?? (focus == null ? null : {focus.idx, ...model.adj[focus.idx].map((n) => n.idx)});
    final vx0 = -tx / k - 20;
    final vy0 = -ty / k - 20;
    final vx1 = (w - tx) / k + 20;
    final vy1 = (h - ty) / k + 20;
    bool inView(NebulaPerson p) => p.x > vx0 && p.x < vx1 && p.y > vy0 && p.y < vy1;

    canvas.save();
    canvas.translate(tx, ty);
    canvas.scale(k, k);
    // 0) 배경 영역: 테두리 없이 가장자리로 갈수록 옅어지는 색
    void soft(double x, double y, double r, Color color, double a) {
      canvas.drawCircle(
        Offset(x, y),
        r,
        Paint()..shader = ui.Gradient.radial(Offset(x, y), r, [_a(color, a), _a(color, a), _a(color, 0)], [0, .35, 1]),
      );
    }

    soft(0, 0, model.bigR, nb.base, .025);
    for (final type in model.presentCats) {
      final rg = model.regions[type]!;
      soft(rg.x, rg.y, rg.r * 1.08, nebulaCats[type]!.color, s.enabled[type]! ? .07 : .02);
    }

    // 1) 관계선: 같은 그룹 안은 또렷하게, 그룹을 넘는 선은 옅게
    final dimmed = focus != null || s.pathNodes != null;
    final baseA = dimmed ? .05 : math.min(.42, .22 + k * .06);
    final crossA = dimmed ? .012 : math.min(.06, .018 + k * .01);
    for (final v in [true, false]) {
      if (!s.showV[v]!) continue;
      for (final intra in [false, true]) {
        for (final type in catKeys) {
          if (!s.enabled[type]!) continue;
          final path = Path();
          for (final l in model.links) {
            if (l.mine || l.verified != v || l.intra != intra || l.type != type) continue;
            if (!inView(l.source) && !inView(l.target)) continue;
            final a = Offset(l.source.x, l.source.y);
            final b = Offset(l.target.x, l.target.y);
            if (v) {
              path
                ..moveTo(a.dx, a.dy)
                ..lineTo(b.dx, b.dy);
            } else {
              _addDashed(path, a, b, 3.2 / k, 3 / k);
            }
          }
          canvas.drawPath(
            path,
            Paint()
              ..style = PaintingStyle.stroke
              ..strokeWidth = .75 / k
              ..color = _a(nebulaCats[type]!.color, (intra ? baseA : crossA) * (v ? 1 : .85)),
          );
        }
      }
    }
    // 2) 나의 관계선(항상) + 포커스한 사람의 관계선(진하게)
    void strokeFrom(NebulaPerson p, double alpha, double width) {
      for (final v in [true, false]) {
        if (!s.showV[v]!) continue;
        for (final type in catKeys) {
          if (!s.enabled[type]!) continue;
          final path = Path();
          for (final n in model.adj[p.idx]) {
            if (n.type != type || n.verified != v) continue;
            final a = Offset(p.x, p.y);
            final b = Offset(people[n.idx].x, people[n.idx].y);
            if (v) {
              path
                ..moveTo(a.dx, a.dy)
                ..lineTo(b.dx, b.dy);
            } else {
              _addDashed(path, a, b, 4.5 / k, 3.5 / k);
            }
          }
          canvas.drawPath(
            path,
            Paint()
              ..style = PaintingStyle.stroke
              ..strokeWidth = width / k
              ..color = _a(nebulaCats[type]!.color, alpha),
          );
        }
      }
    }

    if (focus != me) strokeFrom(me, dimmed ? .14 : .5, 1.1);
    if (focus != null && s.pathNodes == null) strokeFrom(focus, .9, 1.5);
    // 2-1) 경로·촌수 강조
    if (s.pathPairs != null) {
      final path = Path();
      for (final (a, b) in s.pathPairs!) {
        path
          ..moveTo(people[a].x, people[a].y)
          ..lineTo(people[b].x, people[b].y);
      }
      canvas.drawPath(
        path,
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 3 / k
          ..color = nb.ink,
      );
    }

    // 3) 점: 화면 속 인원에 따라 크기 조절, 확대해도 과하게 커지지 않게
    final zr = math.pow(k, -.45).toDouble();
    var nView = 0;
    for (final p in people) {
      if (inView(p) && s.isActive(p)) nView += 1;
    }
    final dTarget = math.min(1.9, math.max(.75, math.pow(900 / math.max(1, nView), .22).toDouble()));
    s.density += (dTarget - s.density) * .18;
    var animating = (dTarget - s.density).abs() > .004;
    for (final p in [s.hovered, s.selected]) {
      if (p != null) s.anim.add(p);
    }
    for (final p in [...s.anim]) {
      final goal = p == s.hovered ? 1.8 : p == s.selected ? 1.5 : 1.0;
      p.hs += (goal - p.hs) * .25;
      if ((goal - p.hs).abs() < .01) {
        p.hs = goal;
        if (goal == 1) s.anim.remove(p);
      } else {
        animating = true;
      }
    }
    double radius(NebulaPerson p) => math.max(1.3, math.min(p.r * math.pow(k, .55) * s.density, (p.r + 1.2) * k * 1.15)) * p.hs / k;
    for (final type in catKeys) {
      final bright = Path();
      final dim = Path();
      final hollow = <(Offset, double)>[]; // 대기 관계로만 이어진 사람: 속이 빈 점
      for (final p in people) {
        if (p.isMe || p.primary != type || !inView(p)) continue;
        final r = radius(p);
        final rect = Rect.fromCircle(center: Offset(p.x, p.y), radius: r);
        if (!s.isActive(p) || (near != null && !near.contains(p.idx))) {
          dim.addOval(rect);
        } else if (p.pendingOnly) {
          hollow.add((Offset(p.x, p.y), r));
        } else {
          bright.addOval(rect);
        }
      }
      final color = nebulaCats[type]!.color;
      canvas.drawPath(dim, Paint()..color = _a(color, .14));
      canvas.drawPath(bright, Paint()..color = color);
      for (final (c, r) in hollow) {
        canvas.drawCircle(c, r, Paint()..color = _a(color, .18));
        final ring = Path();
        // 점선 테두리(선 2 · 빈칸 1.6)
        final steps = math.max(6, (2 * math.pi * r / (3.6 / k)).floor());
        for (var i = 0; i < steps; i++) {
          ring.addArc(Rect.fromCircle(center: c, radius: r), i * 2 * math.pi / steps, 2 * math.pi / steps * (2 / 3.6));
        }
        canvas.drawPath(
          ring,
          Paint()
            ..style = PaintingStyle.stroke
            ..strokeWidth = 1.4 / k
            ..color = color,
        );
      }
    }
    for (final p in people) {
      if (p.fx != null && !p.isMe && inView(p)) canvas.drawCircle(Offset(p.x, p.y), radius(p) * .38, Paint()..color = nb.halo);
    }
    {
      final r = math.max(8.5 * zr, 5 / k) * me.hs;
      final c = Offset(me.x, me.y);
      canvas.drawCircle(c, r + 30 / k, Paint()..shader = ui.Gradient.radial(c, r + 30 / k, [_a(nb.base, .16), _a(nb.base, .16), _a(nb.base, 0)], [0, r / (r + 30 / k), 1]));
      canvas.drawCircle(c, r, Paint()..color = nb.meFill);
      canvas.drawCircle(
        c,
        r,
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2.2 / k
          ..color = nb.halo,
      );
      s.meScreenR = r * k;
    }
    for (final p in [s.selected, s.hovered]) {
      if (p == null || p.isMe) continue;
      final r = radius(p);
      final color = nebulaCats[p.primary]!.color;
      final c = Offset(p.x, p.y);
      canvas.drawCircle(c, r + 26 / k, Paint()..shader = ui.Gradient.radial(c, r + 26 / k, [_a(color, .28), _a(color, .28), _a(color, 0)], [0, r / (r + 26 / k), 1]));
      final ring = Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2 / k;
      canvas.drawCircle(c, r + 1 / k, ring..color = nb.halo);
      canvas.drawCircle(c, r + 3.2 / k, ring..color = color);
    }
    canvas.restore();

    // 4) 글자(시맨틱 줌): 큰 원 제목 → 분류 제목 → 그룹 이름 → 사람 이름
    final placed = <Rect>[];
    bool overlaps(Rect box) => placed.any((b) => box.left < b.right && box.right > b.left && box.top < b.bottom && box.bottom > b.top);
    final hitsOut = <_LabelHit>[];
    {
      // '나' 점과 글자 자리를 먼저 잡아 분류 제목이 덮지 않게
      final sx = me.x * k + tx;
      final sy = me.y * k + ty;
      placed.add(Rect.fromLTRB(sx - math.max(12, s.meScreenR), sy - s.meScreenR - 2, sx + math.max(12, s.meScreenR), sy + s.meScreenR + 18));
    }
    double titlePair(double sx, double baseline, String text, String sub, Color color, double size1, double size2, {double alpha = 1}) {
      final t1 = _text(text, size1, FontWeight.w700, _a(color, alpha));
      final t2 = sub.isEmpty ? null : _text(sub, size2, FontWeight.w500, _a(nb.muted, alpha));
      final width = t1.width + (t2 == null ? 0 : 8 + t2.width);
      final left = sx - width / 2;
      t1.paint(canvas, Offset(left, baseline - t1.computeDistanceToActualBaseline(TextBaseline.alphabetic)));
      t2?.paint(canvas, Offset(left + t1.width + 8, baseline - t2.computeDistanceToActualBaseline(TextBaseline.alphabetic)));
      return width;
    }

    {
      final sx = tx;
      final sy = -model.bigR * k + ty - 12;
      final width = titlePair(sx, sy, '나의 관계망', '${people.length - 1}명 · 상호 인증 ${(model.verifiedRatio * 100).round()}%', nb.ink, 15, 11.5);
      final box = Rect.fromLTRB(sx - width / 2 - 6, sy - 17, sx + width / 2 + 6, sy + 6);
      placed.add(box);
      hitsOut.add(_LabelHit(box, 0, 0, model.bigR));
    }
    for (final type in model.presentCats) {
      final rg = model.regions[type]!;
      final alpha = k < 1.2 ? 1.0 : math.max(0.0, 1 - (k - 1.2) / 1.3);
      if (alpha <= 0) continue;
      final sx = rg.x * k + tx;
      final sy = (rg.y - rg.r) * k + ty - 10;
      final realGroups = rg.groups.where((g) => !g.synthetic).length;
      // 좁은 화면에서 제목끼리 겹치면 인원 수를 빼고, 그래도 겹치면 생략한다.
      var sub = '${rg.count}명${realGroups > 0 ? ' · $realGroups개 그룹' : ''}';
      final label = nebulaCats[type]!.label;
      double widthOf(String text) {
        final w1 = _text(label, 16, FontWeight.w700, nb.ink).width;
        return text.isEmpty ? w1 : w1 + 8 + _text(text, 11.5, FontWeight.w500, nb.muted).width;
      }

      var width = widthOf(sub);
      var box = Rect.fromLTRB(sx - width / 2 - 6, sy - 18, sx + width / 2 + 6, sy + 6);
      if (overlaps(box)) {
        sub = '';
        width = widthOf(sub);
        box = Rect.fromLTRB(sx - width / 2 - 6, sy - 18, sx + width / 2 + 6, sy + 6);
      }
      if (overlaps(box)) continue;
      titlePair(sx, sy, label, sub, s.enabled[type]! ? nebulaCats[type]!.color : nb.muted, 16, 11.5, alpha: alpha);
      placed.add(box);
      hitsOut.add(_LabelHit(box, rg.x, rg.y, rg.r, (dx, dy) {
        rg.x += dx;
        rg.y += dy;
        for (final g in rg.groups) {
          s.shiftGroup(g, dx, dy);
        }
      }));
    }
    if (k > .55) {
      final gs = model.groups.where((g) => g.count > 0 && !g.synthetic && g.rad * k > 30 && s.enabled[g.type]!).toList()..sort((a, b) => b.count - a.count);
      for (final g in gs) {
        final sx = g.cx * k + tx;
        final sy = (g.cy - g.rad) * k + ty - 2;
        if (sx < -80 || sx > w + 80 || sy < -20 || sy > h + 20) continue;
        final color = _a(nebulaCats[g.type]!.color, math.min(1, (k - .55) * 2.5));
        final t = _text(g.name, 11, FontWeight.w600, color);
        final box = Rect.fromLTRB(sx - (t.width + 8) / 2, sy - 14, sx + (t.width + 8) / 2, sy);
        if (overlaps(box)) continue;
        _haloText(canvas, g.name, sx, sy - t.height, 11, FontWeight.w600, color);
        placed.add(box);
        hitsOut.add(_LabelHit(box, g.cx, g.cy, g.rad, (dx, dy) => s.shiftGroup(g, dx, dy)));
      }
    }
    {
      final sx = me.x * k + tx;
      final sy = me.y * k + ty;
      final inside = s.meScreenR >= 8;
      if (inside) {
        final t = _text('나', math.min(16, s.meScreenR * .95), FontWeight.w700, nb.meText);
        t.paint(canvas, Offset(sx - t.width / 2, sy + .5 - t.height / 2));
        placed.add(Rect.fromLTRB(sx - s.meScreenR, sy - s.meScreenR, sx + s.meScreenR, sy + s.meScreenR));
      } else {
        _haloText(canvas, '나', sx, sy + s.meScreenR + 3, 12, FontWeight.w700, nb.ink);
        placed.add(Rect.fromLTRB(sx - 10, sy + s.meScreenR + 3, sx + 10, sy + s.meScreenR + 18));
      }
    }
    var count = 0;
    final byDegree = [...people]..sort((a, b) => b.total - a.total);
    final order = focus != null ? [focus, ...model.adj[focus.idx].map((n) => people[n.idx]), ...byDegree] : byDegree;
    final done = <int>{me.idx};
    for (final p in order) {
      if (!done.add(p.idx)) continue;
      final isNear = near != null && near.contains(p.idx);
      final sr = radius(p) * k;
      if (!(isNear || sr > 4.2 || k > 2.2)) continue;
      if (!inView(p) || (!s.isActive(p) && !isNear)) continue;
      if (near != null && !isNear && k < 3) continue;
      if (count > 450) break;
      final sx = p.x * k + tx;
      final sy = p.y * k + ty + sr + 3;
      final strong = p == focus;
      final size = strong ? 12.5 : 11.0;
      final weight = strong ? FontWeight.w700 : FontWeight.w500;
      final color = strong ? nb.ink : (near != null && !isNear ? _a(nb.ink2, .35) : nb.ink2);
      final t = _text(p.name, size, weight, color);
      final box = Rect.fromLTRB(sx - (t.width + 6) / 2, sy, sx + (t.width + 6) / 2, sy + (strong ? 16 : 14));
      if (!strong && overlaps(box)) continue;
      placed.add(box);
      count += 1;
      _haloText(canvas, p.name, sx, sy, size, weight, color);
    }
    s.labelHits = hitsOut;
    s.animating = animating;
  }

  @override
  bool shouldRepaint(_NebulaPainter old) => true;
}

class _MiniPainter extends CustomPainter {
  _MiniPainter(this.s, this.nb) : super(repaint: s.frame);
  final _RelationNebulaState s;
  final _NbTheme nb;

  @override
  void paint(Canvas canvas, Size size) {
    final model = s.model;
    final (:m, :ox, :oy) = s.miniScale();
    canvas.drawCircle(Offset(ox, oy), model.bigR * m, Paint()..color = _a(nb.base, .03));
    for (final type in model.presentCats) {
      final rg = model.regions[type]!;
      final color = nebulaCats[type]!.color;
      canvas.drawCircle(Offset(rg.x * m + ox, rg.y * m + oy), rg.r * m, Paint()..color = _a(color, .07));
      final dots = Paint()..color = _a(color, s.enabled[type]! ? .85 : .2);
      for (final p in model.people) {
        if (!p.isMe && p.primary == type) canvas.drawRect(Rect.fromLTWH(p.x * m + ox - .9, p.y * m + oy - .9, 1.8, 1.8), dots);
      }
    }
    canvas.drawCircle(Offset(model.me.x * m + ox, model.me.y * m + oy), 2.4, Paint()..color = nb.meFill);
    final view = Rect.fromLTWH((-s.tx / s.k) * m + ox, (-s.ty / s.k) * m + oy, (s.width / s.k) * m, (s.height / s.k) * m);
    canvas.drawRect(view, Paint()..color = _a(nb.base, .06));
    canvas.drawRect(
      view,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.2
        ..color = _a(nb.base, .7),
    );
  }

  @override
  bool shouldRepaint(_MiniPainter old) => true;
}
