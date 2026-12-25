import 'package:flutter/material.dart';

import '../../../core/theme.dart';
import 'family_layout.dart';
import 'family_tree.dart';
import 'kinship.dart';
import 'member_node.dart';
import 'portrait.dart';

const double _unit = 92, _rowHeight = 150, _cellHeight = 122, _cellTop = 6, _rail = 52;

/// 서버에서 상대가 수락한 관계에만 쓰는 색(관계 목록의 '인증됨'과 같음).
const familyConfirmed = Color(0xFF2BA57A);
const _muted = Color(0xFF5F656B);

Color _lineOf(BuildContext context) => context.gp.secondaryText.withValues(alpha: .7);

/// 격자가 [rows]세대를 자르지 않고 보여 주는 높이.
double familyGridHeight(int rows) => rows * _rowHeight;

/// 가로줄 = 세대, 세로칸 = 한 부모의 가족. 끌어서 옮기고 벌려서 확대한다.
class FamilyGrid extends StatefulWidget {
  const FamilyGrid({
    super.key,
    required this.tree,
    required this.centerId,
    required this.selectedId,
    required this.folded,
    required this.onOpenTree,
    required this.onSelect,
    required this.onToggleFold,
    required this.onRename,
    required this.onPhoto,
  });

  final FamilyTree tree;
  final String centerId;
  final String selectedId;
  final ValueChanged<String> onOpenTree;
  final Set<String> folded;
  final ValueChanged<String> onSelect;
  final ValueChanged<String> onToggleFold;
  final void Function(String id, String name) onRename;
  final ValueChanged<String> onPhoto;

  @override
  State<FamilyGrid> createState() => FamilyGridState();
}

class FamilyGridState extends State<FamilyGrid> with SingleTickerProviderStateMixin {
  final _view = TransformationController();
  late final AnimationController _motion = AnimationController(vsync: this, duration: const Duration(milliseconds: 260))
    ..addListener(() => _view.value = _path!.transform(Curves.easeOutCubic.transform(_motion.value)));
  Matrix4Tween? _path;
  late FamilyLayout _layout = _compute();
  Size _size = Size.zero;

  /// 노드 위에서 이름을 쓰고 있는 사람.
  String? _editing;

  void editName(String id) => _edit(id);

  void _edit(String id) {
    setState(() => _editing = id);
    if (id != widget.selectedId) widget.onSelect(id);
    WidgetsBinding.instance.addPostFrameCallback((_) => mounted ? _reveal() : null);
  }

  /// [next]면 아직 이름이 없는 다음 가족으로 이어 간다.
  void _finishName(String id, String name, {required bool next}) {
    final before = widget.tree.person(id).name, text = name.trim();
    String? following;
    if (next && before.isEmpty && text.isNotEmpty) {
      final parents = widget.tree.parentsOf(widget.centerId);
      following = [
        widget.centerId,
        ?parents?.husbandId,
        ?parents?.wifeId,
        for (final c in _layout.cells) ...[c.personId, ?c.spouseId],
      ].where((p) => p != id && widget.tree.person(p).userId == null && widget.tree.person(p).name.isEmpty).firstOrNull;
    }
    setState(() => _editing = null);
    if (text != before) widget.onRename(id, text);
    if (following != null) _edit(following);
  }

  FamilyLayout _compute() => FamilyLayout.of(widget.tree, centerId: widget.centerId, folded: widget.folded);

  @override
  void didUpdateWidget(FamilyGrid oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (_editing != null && _editing != widget.selectedId && oldWidget.selectedId != widget.selectedId) _editing = null;
    final changed =
        oldWidget.tree != widget.tree || oldWidget.centerId != widget.centerId || oldWidget.folded != widget.folded;
    if (changed) _layout = _compute();
    if (changed || oldWidget.selectedId != widget.selectedId) {
      WidgetsBinding.instance.addPostFrameCallback((_) => mounted ? _reveal() : null);
    }
  }

  @override
  void dispose() {
    _motion.dispose();
    _view.dispose();
    super.dispose();
  }

  double get _scale => _view.value.getMaxScaleOnAxis();

  void _moveTo(double scale, Offset topLeft, {bool animate = true}) {
    double hold(double v, double content, double view) =>
        content <= view ? (view - content) / 2 : v.clamp(view - content, 0.0);
    final dx = hold(topLeft.dx, _layout.width * _unit * scale, _size.width);
    final dy = hold(topLeft.dy, _layout.rowCount * _rowHeight * scale, _size.height);
    // getMaxScaleOnAxis는 z축도 보므로 세 축의 배율을 같게 둔다.
    final to = Matrix4.diagonal3Values(scale, scale, scale)..setTranslationRaw(dx, dy, 0);
    _motion.stop();
    if (!animate || MediaQuery.disableAnimationsOf(context)) {
      _view.value = to;
      return;
    }
    _path = Matrix4Tween(begin: _view.value.clone(), end: to);
    _motion.forward(from: 0);
  }

  /// 선택한 사람의 칸이 가운데 오게 한다.
  void _reveal({bool animate = true}) {
    if (_size.isEmpty) return;
    final cell = _layout.cells
        .where((c) => !c.isReference && (c.personId == widget.selectedId || c.spouseId == widget.selectedId))
        .firstOrNull;
    if (cell == null) return;
    // 이름을 쓸 때는 글자가 읽히는 크기까지 확대한다.
    final s = _editing != null && _scale < 1 ? 1.0 : _scale;
    _moveTo(
      s,
      Offset(_size.width / 2 - cell.center * _unit * s, _size.height / 2 - (cell.row + .5) * _rowHeight * s),
      animate: animate,
    );
  }

  /// 온 가족이 한 화면에 들어오게 줄인다.
  void fitAll() {
    final s = ((_size.width - 16) / (_layout.width * _unit)).clamp(.2, 1.0);
    final t = (_size.height / (_layout.rowCount * _rowHeight)).clamp(.2, 1.0);
    _moveTo(s < t ? s : t, Offset.zero);
  }

  String _generationName(int g) => switch (g) {
    0 => widget.centerId == widget.tree.meId ? '나' : '기준',
    1 => '자녀',
    2 => '손주',
    3 => '증손주',
    -1 => '부모',
    -2 => '조부모',
    -3 => '증조부모',
    > 0 => '$g대손',
    _ => '${-g}대조',
  };

  /// 세대 띠와 이름. 화면을 옮기고 확대해도 칸과 같은 줄을 유지한다.
  Widget _bands(bool labels) => ClipRect(
    child: AnimatedBuilder(
      animation: _view,
      builder: (_, _) {
        final s = _scale, dy = _view.value.getTranslation().y;
        return Stack(
          children: [
            for (var r = 0; r < _layout.rowCount; r++)
              Positioned(
                top: dy + r * _rowHeight * s,
                left: 0,
                right: 0,
                height: _rowHeight * s,
                child: ColoredBox(
                  color: r == _layout.meRow
                      ? Color.alphaBlend(context.cs.primary.withValues(alpha: .12), context.gp.secondaryBg)
                      : (r - _layout.meRow).isEven
                      ? Color.alphaBlend(context.gp.border.withValues(alpha: .45), context.gp.secondaryBg)
                      : context.gp.secondaryBg,
                  child: !labels
                      ? null
                      : Align(
                          alignment: const Alignment(0, -.1),
                          child: Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 4),
                            child: FittedBox(
                              fit: BoxFit.scaleDown,
                              child: Text(
                                _generationName(r - _layout.meRow),
                                style: TextStyle(
                                  fontSize: 13,
                                  fontWeight: FontWeight.w600,
                                  color: r == _layout.meRow ? context.cs.primary : context.gp.secondaryText,
                                ),
                              ),
                            ),
                          ),
                        ),
                ),
              ),
          ],
        );
      },
    ),
  );

  @override
  Widget build(BuildContext context) => MediaQuery.withClampedTextScaling(
    maxScaleFactor: 1.2,
    child: ColoredBox(
      color: context.gp.secondaryBg,
      child: Row(
        children: [
          SizedBox(width: _rail, child: _bands(true)),
          Expanded(
            child: Stack(
              children: [
                Positioned.fill(child: _bands(false)),
                LayoutBuilder(
                  builder: (_, box) {
                    if (box.biggest != _size) {
                      final first = _size.isEmpty;
                      _size = box.biggest;
                      WidgetsBinding.instance.addPostFrameCallback((_) => mounted ? _reveal(animate: !first) : null);
                    }
                    return InteractiveViewer(
                      transformationController: _view,
                      onInteractionStart: (_) => _motion.stop(),
                      constrained: false,
                      minScale: .2,
                      maxScale: 2,
                      boundaryMargin: const EdgeInsets.all(400),
                      child: SizedBox(
                        width: _layout.width * _unit,
                        height: _layout.rowCount * _rowHeight,
                        child: Stack(
                          clipBehavior: Clip.none,
                          children: [
                            Positioned.fill(child: CustomPaint(painter: _BracketPainter(widget.tree, _layout, _lineOf(context)))),
                            for (final c in _layout.cells)
                              Positioned(
                                key: ValueKey('${c.personId}${c.isReference}'),
                                left: c.left * _unit,
                                top: c.row * _rowHeight + _cellTop,
                                width: c.width * _unit,
                                height: _rowHeight - _cellTop,
                                child: _Cell(cell: c, layout: _layout, grid: widget, state: this),
                              ),
                          ],
                        ),
                      ),
                    );
                  },
                ),
              ],
            ),
          ),
        ],
      ),
    ),
  );
}

/// 부모 칸에서 내려와 자녀를 한 묶음으로 잇는 선.
class _BracketPainter extends CustomPainter {
  const _BracketPainter(this.tree, this.layout, this.color);
  final Color color;
  final FamilyTree tree;
  final FamilyLayout layout;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2
      ..strokeCap = StrokeCap.round;
    // 부부 칸에서는 가운데가 아니라 태어난 자녀 쪽으로 선을 내린다.
    double anchor(FamilyCell c) =>
        (c.center + (c.spouseId == null ? 0 : (tree.person(c.personId).sex == Sex.male ? -.5 : .5))) * _unit;
    for (final parent in layout.cells) {
      final m = parent.isReference ? null : tree.marriageOf(parent.personId);
      if (m == null) continue;
      final kids = [
        for (final c in layout.cells)
          if (c.row == parent.row + 1 &&
              m.childIds.contains(c.personId) &&
              c.left >= parent.left - .001 &&
              c.right <= parent.right + .001)
            c,
      ];
      if (kids.isEmpty) continue;
      final top = parent.row * _rowHeight + _cellTop + _cellHeight, bottom = (parent.row + 1) * _rowHeight + _cellTop;
      final bus = bottom - 9, x = parent.center * _unit;
      canvas.drawLine(Offset(x, top), Offset(x, bus), paint);
      final xs = [x, for (final k in kids) anchor(k)]..sort();
      canvas.drawLine(Offset(xs.first, bus), Offset(xs.last, bus), paint);
      for (final k in kids) {
        canvas.drawLine(Offset(anchor(k), bus), Offset(anchor(k), bottom), paint);
      }
    }
  }

  @override
  bool shouldRepaint(_BracketPainter old) => old.tree != tree || old.layout != layout || old.color != color;
}

class _Cell extends StatelessWidget {
  const _Cell({required this.cell, required this.layout, required this.grid, required this.state});
  final FamilyCell cell;
  final FamilyLayout layout;
  final FamilyGrid grid;
  final FamilyGridState state;

  @override
  Widget build(BuildContext context) {
    final tree = grid.tree, marriage = cell.isReference ? null : tree.marriageOf(cell.personId);
    final selected = cell.personId == grid.selectedId || cell.spouseId == grid.selectedId;
    // 부부는 남편을 왼쪽, 아내를 오른쪽에 둔다.
    final ids = marriage == null ? [cell.personId] : [marriage.husbandId, marriage.wifeId];
    final canFold = marriage != null && marriage.childIds.isNotEmpty && !layout.trunkIds.contains(marriage.id);
    final folded = canFold && grid.folded.contains(marriage.id);
    return Stack(
      alignment: Alignment.topCenter,
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 3),
          child: CustomPaint(
            painter: _CellPainter(
              fill: selected
                  ? Color.alphaBlend(context.cs.primary.withValues(alpha: .14), context.cs.surface)
                  : context.cs.surface.withValues(alpha: cell.isReference ? .6 : 1),
              line: selected ? context.cs.primary : _lineOf(context),
              selected: selected,
              reference: cell.isReference,
            ),
            child: SizedBox(
              height: _cellHeight,
              child: Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  for (final id in ids)
                    Flexible(
                      child: SizedBox(
                        width: _unit,
                        child: PersonNode(
                          tree: tree,
                          person: tree.person(id),
                          stage: LifeStage.of(cell.row - layout.meRow),
                          centerId: grid.centerId,
                          // 결혼으로 들어온 사람에게만 자기 가계도로 가는 표시를 붙인다.
                          onOpenTree: id == cell.spouseId && tree.hasTree(id) ? () => grid.onOpenTree(id) : null,
                          reference: cell.isReference,
                          selected: id == grid.selectedId,
                          editing: !cell.isReference && id == state._editing,
                          onTap: () => grid.onSelect(id),
                          onPhoto: () => grid.onPhoto(id),
                          onEditName: () => state._edit(id),
                          onName: (name, next) => state._finishName(id, name, next: next),
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ),
        ),
        if (marriage != null)
          Positioned(
            top: 31,
            child: ExcludeSemantics(
              child: IgnorePointer(
                child: CustomPaint(size: const Size(24, 16), painter: _RingPainter(context.cs.primary)),
              ),
            ),
          ),
        if (canFold)
          Positioned(
            bottom: 0,
            child: _FoldButton(
              hidden: folded ? _descendants(tree, marriage) : 0,
              onTap: () => grid.onToggleFold(marriage.id),
            ),
          ),
      ],
    );
  }

  static int _descendants(FamilyTree tree, Marriage m) => m.childIds.fold(0, (sum, c) {
    final own = tree.marriageOf(c);
    return sum + 1 + (own == null ? 0 : 1 + _descendants(tree, own));
  });
}

class _CellPainter extends CustomPainter {
  const _CellPainter({required this.fill, required this.line, required this.selected, required this.reference});
  final Color fill;
  final Color line;
  final bool selected;
  final bool reference;

  @override
  void paint(Canvas canvas, Size size) {
    final frame = RRect.fromRectAndRadius(Offset.zero & size, const Radius.circular(16));
    canvas.drawRRect(
      frame,
      Paint()
        ..color = fill,
    );
    if (selected || reference) {
      drawRoundedLine(
        canvas,
        frame.deflate(1),
        line,
        selected ? 2 : 1.5,
        dashed: reference,
      );
    }
  }

  @override
  bool shouldRepaint(_CellPainter old) => old.fill != fill || old.line != line || old.selected != selected || old.reference != reference;
}

class _FoldButton extends StatelessWidget {
  const _FoldButton({required this.hidden, required this.onTap});

  /// 접혀서 보이지 않는 가족 수. 펼친 상태면 0.
  final int hidden;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Semantics(
    button: true,
    label: hidden > 0 ? '가족 $hidden명 펼치기' : '자녀 접기',
    excludeSemantics: true,
    child: GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: SizedBox(
        width: 48,
        height: 44,
        child: Center(
          child: Container(
            height: 24,
            constraints: const BoxConstraints(minWidth: 24),
            padding: EdgeInsets.symmetric(horizontal: hidden > 0 ? 8 : 0),
            decoration: BoxDecoration(
              color: hidden > 0 ? context.cs.primary : context.cs.surface,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: hidden > 0 ? context.cs.primary : _lineOf(context), width: 1.5),
            ),
            child: hidden > 0
                ? Text('+$hidden', style: const TextStyle(fontSize: 13, height: 1.6, fontWeight: FontWeight.w600, color: Colors.white))
                : Icon(Icons.expand_less, size: 18, color: context.gp.secondaryText),
          ),
        ),
      ),
    ),
  );
}

/// 결혼을 뜻하는 두 고리.
class _RingPainter extends CustomPainter {
  const _RingPainter(this.color);
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final p = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2.2
      ..color = color;
    canvas.drawCircle(Offset(size.width / 2 - 4, size.height / 2), 6, p);
    canvas.drawCircle(Offset(size.width / 2 + 4, size.height / 2), 6, p);
  }

  @override
  bool shouldRepaint(_RingPainter old) => old.color != color;
}

/// 누르면 선택되고, 선택된 뒤에는 얼굴이 사진 버튼, 이름이 입력 칸이 된다.
class PersonNode extends StatelessWidget {
  const PersonNode({
    super.key,
    required this.tree,
    required this.person,
    required this.centerId,
    required this.stage,
    required this.selected,
    required this.editing,
    required this.onTap,
    required this.onPhoto,
    required this.onEditName,
    required this.onName,
    this.onOpenTree,
    this.reference = false,
  });

  final FamilyTree tree;
  final Person person;
  final String centerId;
  final VoidCallback? onOpenTree;
  final LifeStage stage;
  final bool selected;
  final bool editing;
  final bool reference;
  final VoidCallback onTap;
  final VoidCallback onPhoto;
  final VoidCallback onEditName;
  final void Function(String name, bool next) onName;

  @override
  Widget build(BuildContext context) {
    final kin = labelIn(tree, person.id, centerId), unnamed = person.name.isEmpty;
    final status = switch (person.status) {
      LinkStatus.self || LinkStatus.record => null,
      LinkStatus.confirmed => '인증됨',
      LinkStatus.pending => '대기',
    };
    return MemberNode(
      id: person.id,
      name: person.name,
      label: kin,
      face: _face(context, status),
      hasPhoto: person.photo != null,
      selected: selected,
      editable: !reference,
      locked: person.userId != null || person.status == LinkStatus.self,
      editing: editing,
      semantics: [if (!unnamed) person.name, kin, ?status, if (reference) '부모 칸과 같은 분'].join(', '),
      onTap: onTap,
      onPhoto: onPhoto,
      onEditName: onEditName,
      onName: onName,
    );
  }

  Widget _face(BuildContext context, String? status) => SizedBox(
    width: 76,
    height: 62,
    child: Stack(
      alignment: Alignment.topCenter,
      children: [
        Portrait(
          sex: person.sex,
          stage: stage,
          status: person.status,
          selected: selected,
          center: person.id == centerId,
          photo: person.photo,
        ),
        if (onOpenTree != null)
          Positioned(
            left: 0,
            top: 0,
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: onOpenTree,
              child: SizedBox(
                width: 34,
                height: 34,
                child: Align(
                  alignment: Alignment.topLeft,
                  child: RoundIcon(Icons.account_tree, context.cs.primary, 24),
                ),
              ),
            ),
          ),
        if (selected && !reference && person.userId == null && person.status != LinkStatus.self)
          const Positioned(right: 1, top: 0, child: RoundIcon(Icons.photo_camera, Color(0xFF3A3F45), 24)),
        if (reference)
          const Positioned(bottom: 0, child: StatusBadge('같은 분', _muted))
        else if (person.status == LinkStatus.confirmed)
          const Positioned(right: 4, bottom: 1, child: RoundIcon(Icons.check, familyConfirmed, 20))
        else if (status != null)
          Positioned(
            bottom: 0,
            child: StatusBadge(status, _muted),
          ),
      ],
    ),
  );
}
