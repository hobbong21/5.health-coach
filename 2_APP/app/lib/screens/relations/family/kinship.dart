import 'family_tree.dart';

class Kinship {
  const Kinship(this.label, [this.degree]);

  /// '나'를 기준으로 한 호칭.
  final String label;

  /// 촌수. 배우자와 인척은 null.
  final int? degree;
}

const _ordinals = ['첫째', '둘째', '셋째', '넷째', '다섯째', '여섯째', '일곱째', '여덟째', '아홉째', '열째'];

/// 0 → 첫째, 1 → 둘째 …
String birthOrder(int index) => index < _ordinals.length ? _ordinals[index] : '${index + 1}째';

/// 공통 조상까지 올라간 수와 내려온 수로 촌수를, 출생 순서로 손위·손아래를 정한다.
Kinship kinshipOf(FamilyTree tree, String targetId, {String? from}) {
  final centerId = from ?? tree.meId;
  if (targetId == centerId) return const Kinship('나', 0);
  final target = tree.person(targetId);
  final blood = _bloodPath(tree, centerId, targetId);
  if (blood != null) return Kinship(_bloodLabel(tree, centerId, blood, target.sex), blood.up + blood.down);

  final marriage = tree.marriageOf(targetId);
  if (marriage == null) return const Kinship('인척');
  final partnerId = marriage.spouseOf(targetId);
  if (partnerId == centerId) return Kinship(target.sex == Sex.male ? '남편' : '아내');
  final partner = _bloodPath(tree, centerId, partnerId);
  return Kinship(partner == null ? '인척' : _spouseLabel(tree, centerId, partner, target.sex));
}

class _Path {
  const _Path(this.up, this.down, this.viaMother, this.older, this.index);
  final int up;
  final int down;
  final bool viaMother;

  /// 갈라지는 자리에서 상대 쪽이 손위인가.
  final bool older;

  /// 상대의 출생 순서.
  final int index;
}

_Path? _bloodPath(FamilyTree tree, String centerId, String targetId) {
  // 중심 인물에게서 위로 올라가며 조상까지의 거리와, 그 조상 바로 아래의 내 쪽 사람을 적는다.
  final ups = <String, ({int up, bool viaMother, String? below})>{centerId: (up: 0, viaMother: false, below: null)};
  final queue = [centerId];
  for (var i = 0; i < queue.length; i++) {
    final id = queue[i], at = ups[id]!, parents = tree.parentsOf(id);
    if (parents == null) continue;
    for (final (p, mother) in [(parents.husbandId, false), (parents.wifeId, true)]) {
      if (ups.containsKey(p)) continue;
      ups[p] = (up: at.up + 1, viaMother: at.up == 0 ? mother : at.viaMother, below: id);
      queue.add(p);
    }
  }
  // 상대의 조상을 아버지·어머니 양쪽으로 넓혀 가며 처음 만나는 공통 조상을 찾는다.
  final climb = <({String id, int down, String? child})>[(id: targetId, down: 0, child: null)];
  for (var i = 0; i < climb.length; i++) {
    final at = climb[i], hit = ups[at.id];
    if (hit != null) {
      var older = false;
      if (at.child != null && hit.below != null) {
        final order = tree.marriageOf(at.id)!.childIds;
        older = order.indexOf(at.child!) < order.indexOf(hit.below!);
      }
      final index = tree.parentsOf(targetId)?.childIds.indexOf(targetId) ?? 0;
      return _Path(hit.up, at.down, hit.viaMother, older, index);
    }
    final parents = tree.parentsOf(at.id);
    if (parents == null) continue;
    for (final p in [parents.husbandId, parents.wifeId]) {
      climb.add((id: p, down: at.down + 1, child: at.id));
    }
  }
  return null;
}

String _bloodLabel(FamilyTree tree, String centerId, _Path p, Sex sex) {
  final man = sex == Sex.male;
  final outer = p.viaMother ? '외' : '';
  final iAmMan = tree.person(centerId).sex == Sex.male;
  switch ((p.up, p.down)) {
    case (0, 1):
      return '${birthOrder(p.index)} ${man ? '아들' : '딸'}';
    case (0, final d):
      return d <= 4 ? '${const ['', '', '손', '증손', '고손'][d]}${man ? '자' : '녀'}' : '$d대손';
    case (1, 0):
      return man ? '아버지' : '어머니';
    case (final u, 0):
      final pre = u <= 4 ? const ['', '', '', '증조', '고조'][u] : '$u대조';
      return '$outer$pre${man ? '할아버지' : '할머니'}';
    case (1, 1):
      if (man) return p.older ? (iAmMan ? '형' : '오빠') : '남동생';
      return p.older ? (iAmMan ? '누나' : '언니') : '여동생';
    case (1, 2):
      return '조카';
    case (1, 3):
      return '조카손주';
    case (2, 1):
      if (p.viaMother) return man ? '외삼촌' : '이모';
      return man ? (p.older ? '큰아버지' : '작은아버지') : '고모';
    case (2, 2):
      return '$outer사촌';
    default:
      return '$outer${p.up + p.down}촌 친척';
  }
}

String _spouseLabel(FamilyTree tree, String centerId, _Path p, Sex sex) {
  final husband = sex == Sex.male;
  final iAmMan = tree.person(centerId).sex == Sex.male;
  switch ((p.up, p.down)) {
    case (0, 1):
      return husband ? '사위' : '며느리';
    case (0, 2):
      return husband ? '손녀사위' : '손자며느리';
    case (1, 1):
      if (husband) return p.older ? (iAmMan ? '매형' : '형부') : (iAmMan ? '매제' : '제부');
      return p.older ? (iAmMan ? '형수' : '새언니') : (iAmMan ? '제수' : '올케');
    case (1, 2):
      return husband ? '조카사위' : '조카며느리';
    case (2, 1):
      if (p.viaMother) return husband ? '이모부' : '외숙모';
      return husband ? '고모부' : (p.older ? '큰어머니' : '작은어머니');
    case (2, 2):
      return '사촌의 배우자';
    default:
      return '${p.up + p.down}촌의 배우자';
  }
}

/// 서버 가족 관계의 세부 종류(parents, siblings …)로 바꾼다. 해당하는 종류가 없으면 null.
String? tierOf(FamilyTree tree, String targetId) {
  final me = tree.meId;
  if (targetId == me) return null;
  final blood = _bloodPath(tree, me, targetId);
  if (blood != null) {
    return switch ((blood.up, blood.down)) {
      (1, 0) => 'parents',
      (2, 0) => 'grandparents',
      (0, 1) => 'children',
      (0, 2) => 'grandchildren',
      (1, 1) => 'siblings',
      (1, 2) => 'nieces-nephews',
      (2, 1) => 'aunts-uncles',
      (2, 2) => 'cousins',
      _ => null,
    };
  }
  final spouse = tree.marriageOf(me)?.spouseOf(me);
  if (targetId == spouse) return 'spouse';
  if (spouse != null && (tree.parentsOf(spouse)?.includes(targetId) ?? false)) return 'parents-in-law';
  final partner = tree.marriageOf(targetId)?.spouseOf(targetId);
  final path = partner == null ? null : _bloodPath(tree, me, partner);
  return switch ((path?.up, path?.down)) {
    (0, 1) => 'children-in-law',
    (1, 1) => 'siblings-in-law',
    (2, 1) => 'aunts-uncles',
    _ => null,
  };
}

/// [centerId] 가계도에서 [id]를 부르는 말. 다른 사람 기준 가계도의 중심 인물은 내가 부르는 호칭으로 쓴다.
String labelIn(FamilyTree tree, String id, String centerId) =>
    kinshipOf(tree, id, from: id == centerId ? tree.meId : centerId).label;
