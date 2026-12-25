import 'dart:math' as math;

import 'family_tree.dart';

/// 화면 격자의 한 칸. 가로줄은 세대, 세로칸은 한 부모의 가족이다.
class FamilyCell {
  const FamilyCell({
    required this.personId,
    required this.spouseId,
    required this.isReference,
    required this.row,
    required this.left,
    required this.width,
  });

  /// 이 칸에 태어난 사람. 부부라면 배우자와 칸을 함께 쓴다.
  final String personId;
  final String? spouseId;

  /// 다른 칸에 이미 있는 사람을 출생 순서 자리에 다시 보여 주는 칸(친정의 어머니).
  final bool isReference;

  /// 0이 가장 윗세대.
  final int row;

  /// 사람 한 명의 너비를 1로 한 값.
  final double left;
  final double width;

  bool holds(String id) => personId == id || spouseId == id;

  double get right => left + width;
  double get center => left + width / 2;
}

class FamilyLayout {
  const FamilyLayout(this.cells, this.rowCount, this.width, this.meRow, this.trunkIds);

  final List<FamilyCell> cells;
  final int rowCount;
  final double width;
  final int meRow;

  /// 나의 직계 조상의 결혼. 접으면 내가 사라지므로 접을 수 없다.
  final Set<String> trunkIds;

  Set<String> get personIds => {
    for (final c in cells) ...[c.personId, ?c.spouseId],
  };

  /// 친가를 왼쪽, 외가를 오른쪽에 놓는다.
  /// 칸의 너비는 자녀 칸을 모두 더한 값이며, 자녀는 성별과 상관없이 출생 순서대로 왼쪽부터 채운다.
  factory FamilyLayout.of(FamilyTree tree, {String? centerId, Set<String> folded = const {}}) {
    final center = centerId ?? tree.meId;
    (String, int) climb(String id) {
      var top = id, up = 0;
      for (var m = tree.parentsOf(top); m != null; m = tree.parentsOf(top)) {
        top = m.husbandId;
        up++;
      }
      return (top, up);
    }

    final parents = tree.parentsOf(center);
    final motherId = parents?.wifeId;
    final (paternalTop, paternalUp) = climb(center);
    final roots = [(paternalTop, paternalUp)];
    if (motherId != null && tree.parentsOf(motherId) != null) {
      final (top, up) = climb(motherId);
      roots.add((top, up + 1));
    }
    final meRow = roots.map((r) => r.$2).reduce(math.max);

    bool reference(String id) => id == motherId;
    // 나의 직계는 접으면 내가 사라지므로 접지 않는다.
    final trunk = <String>{};
    void markTrunk(String id) {
      final m = tree.parentsOf(id);
      if (m == null) return;
      trunk.add(m.id);
      markTrunk(m.husbandId);
      markTrunk(m.wifeId);
    }

    markTrunk(center);
    List<String> childrenOf(String id) {
      final m = reference(id) ? null : tree.marriageOf(id);
      if (m == null || (folded.contains(m.id) && !trunk.contains(m.id))) return const [];
      return m.childIds;
    }

    final widths = <String, double>{};
    double measure(String id) {
      final own = !reference(id) && tree.marriageOf(id) != null ? 2.0 : 1.0;
      final kids = childrenOf(id).fold(0.0, (sum, c) => sum + measure(c));
      return widths[id] = math.max(own, kids);
    }

    final cells = <FamilyCell>[];
    var rows = meRow + 1;
    void place(String id, double left, double width, int row) {
      final isRef = reference(id);
      rows = math.max(rows, row + 1);
      cells.add(
        FamilyCell(
          personId: id,
          spouseId: isRef ? null : tree.marriageOf(id)?.spouseOf(id),
          isReference: isRef,
          row: row,
          left: left,
          width: width,
        ),
      );
      final kids = childrenOf(id);
      if (kids.isEmpty) return;
      // 자녀 칸이 부모 칸보다 좁으면 남는 너비를 고르게 나눠 빈틈을 없앤다.
      final extra = (width - kids.fold(0.0, (sum, c) => sum + widths[c]!)) / kids.length;
      var x = left;
      for (final c in kids) {
        final w = widths[c]! + extra;
        place(c, x, w, row + 1);
        x += w;
      }
    }

    var x = 0.0;
    for (final (id, up) in roots) {
      final w = measure(id);
      place(id, x, w, meRow - up);
      x += w;
    }
    return FamilyLayout(List.unmodifiable(cells), rows, x, meRow, Set.unmodifiable(trunk));
  }
}
