import 'family_tree.dart';
import 'kinship.dart';

/// 자리 없는 가족을 앉힐 수 있는 곳. 있던 노드이거나, 누르면 새로 생기는 노드다.
class Seat {
  const Seat(this.label, this.create, {this.isNew = false});
  final String label;
  final bool isNew;

  /// 노드가 준비된 가계도와 그 노드의 id.
  final (FamilyTree, String) Function() create;
}

/// [tier](서버 관계의 세부 종류)에 맞는 자리만 고른다. 모르는 종류(직접 만든 관계)면 빈 노드를 모두 보여 준다.
/// [unnamedOnly]면 이름이 없는 노드만 고른다(미가입 가족은 이름이 곧 그 사람이므로).
List<Seat> seatsFor(FamilyTree tree, String? tier, {bool unnamedOnly = false}) {
  final known = kinshipTiers.contains(tier);
  final seats = <Seat>[
    for (final p in tree.people.values)
      if (p.id != tree.meId && p.userId == null && (!unnamedOnly || p.name.isEmpty) && (!known || tierOf(tree, p.id) == tier))
        Seat([_call(tree, p.id), if (p.name.isNotEmpty) p.name].join(' · '), () => (tree, p.id)),
  ];

  (FamilyTree, String) child(String parent, Sex sex) => (tree.addChild(parent, sex: sex), tree.nextPersonId);
  void children(String parent, String prefix, String son, String daughter) => seats.addAll([
    Seat('$prefix$son', () => child(parent, Sex.male), isNew: true),
    Seat('$prefix$daughter', () => child(parent, Sex.female), isNew: true),
  ]);
  void parents(String of, String father, String mother, {FamilyTree Function()? make}) {
    final build = make ?? () => tree.addParents(of);
    for (final (label, pick) in [(father, (Marriage m) => m.husbandId), (mother, (Marriage m) => m.wifeId)]) {
      seats.add(Seat(label, () {
        final next = build();
        return (next, pick(next.parentsOf(of)!));
      }, isNew: true));
    }
  }

  void spouse(String of, String label) => seats.add(Seat(label, () => (tree.marry(of), tree.nextPersonId), isNew: true));

  final me = tree.meId, own = tree.marriageOf(me), up = tree.parentsOf(me);
  Iterable<String> at(String t) => tree.people.keys.where((id) => tierOf(tree, id) == t).toList();
  String named(String id) => tree.person(id).name.isEmpty ? _call(tree, id) : tree.person(id).name;

  switch (tier) {
    case 'parents' when up == null:
      parents(me, '아버지', '어머니');
    case 'siblings' when up != null:
      children(up.husbandId, '', '형제', '자매');
    case 'spouse' when own == null:
      spouse(me, tree.person(me).sex == Sex.male ? '아내' : '남편');
    case 'children' when own != null:
      children(me, '', '아들', '딸');
    case 'grandparents' when up != null:
      if (tree.parentsOf(up.husbandId) == null) parents(up.husbandId, '할아버지', '할머니');
      if (tree.parentsOf(up.wifeId) == null) parents(up.wifeId, '외할아버지', '외할머니');
    case 'aunts-uncles' when up != null:
      for (final (id, side) in [(up.husbandId, '아버지의 '), (up.wifeId, '어머니의 ')]) {
        final m = tree.parentsOf(id);
        if (m != null) children(m.husbandId, side, '형제', '자매');
      }
    case 'parents-in-law' when own != null:
      final partner = own.spouseOf(me);
      if (tree.parentsOf(partner) == null) {
        // 배우자의 부모는 배우자 기준 가계도에서 보이므로 그 가계도를 함께 만든다.
        parents(partner, '배우자의 아버지', '배우자의 어머니', make: () => tree.createTree(partner));
      }
    case 'siblings-in-law' || 'children-in-law':
      for (final id in at(tier == 'siblings-in-law' ? 'siblings' : 'children')) {
        if (tree.marriageOf(id) == null) spouse(id, '${named(id)}의 배우자');
      }
    case 'nieces-nephews' || 'grandchildren' || 'cousins':
      final parentTier = {'nieces-nephews': 'siblings', 'grandchildren': 'children', 'cousins': 'aunts-uncles'}[tier]!;
      final done = <String>{};
      for (final id in at(parentTier)) {
        final m = tree.marriageOf(id);
        if (m != null && done.add(m.id)) children(id, '${named(id)}의 ', '아들', '딸');
      }
  }
  return seats;
}

const kinshipTiers = {
  'grandparents', 'parents', 'parents-in-law', 'aunts-uncles', 'spouse', 'siblings', 'siblings-in-law', 'cousins',
  'children', 'children-in-law', 'nieces-nephews', 'grandchildren',
};

String _call(FamilyTree tree, String id) {
  final label = kinshipOf(tree, id).label;
  return label == '인척' && tierOf(tree, id) == 'parents-in-law'
      ? (tree.person(id).sex == Sex.male ? '배우자의 아버지' : '배우자의 어머니')
      : label;
}
