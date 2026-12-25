/// 가족 트리의 규칙을 담은 순수 Dart 모듈(NODE-DESIGN에서 옮김). 화면·저장소에 의존하지 않는다.
library;

import 'family_layout.dart';

enum Sex { male, female }

/// 관계 확인 상태. 서버 관계에서만 정해지며([FamilyTree.sync]) 문서에 저장하거나 화면에서 바꾸지 않는다.
/// [record]는 가입한 가족과 연결하지 않은, 내가 적어 둔 가족이다.
enum LinkStatus { self, confirmed, pending, record }

/// 서버에서 받은 가입 가족. 이름·사진·상태는 서버 값을 그대로 쓴다.
class LinkedUser {
  const LinkedUser({required this.name, this.photo, required this.confirmed});
  final String name;
  final String? photo;
  final bool confirmed;
}

class FamilyRuleException implements Exception {
  const FamilyRuleException(this.message);
  final String message;
  @override
  String toString() => message;
}

class Person {
  const Person({required this.id, required this.name, required this.sex, this.status = LinkStatus.record, this.photo, this.userId});

  factory Person.fromJson(Map<String, dynamic> j, {bool self = false}) => Person(
    id: j['id'] as String,
    name: j['name'] as String,
    sex: Sex.values.byName(j['sex'] as String),
    status: self ? LinkStatus.self : LinkStatus.record,
    photo: j['photo'] as String?,
    userId: j['userId'] as String?,
  );

  final String id;

  /// 비어 있을 수 있다. 그때는 화면에서 호칭으로 부른다.
  final String name;
  final Sex sex;
  final LinkStatus status;

  /// data URL 또는 서버 사진 주소.
  final String? photo;

  /// 연결한 가입자. 이름과 사진은 그 사람이 정한 값을 쓴다.
  final String? userId;

  Person copyWith({String? name, Sex? sex}) =>
      Person(id: id, name: name ?? this.name, sex: sex ?? this.sex, status: status, photo: photo, userId: userId);

  /// 상태는 저장하지 않는다. 가입자와 본인의 사진도 서버에 있으므로 넣지 않는다.
  Map<String, dynamic> toJson() => {
    'id': id,
    'name': name,
    'sex': sex.name,
    if (photo != null && userId == null && status != LinkStatus.self) 'photo': photo,
    'userId': ?userId,
  };
}

/// 결혼. 자녀는 사람이 아니라 결혼에 속하므로, 결혼 없이는 자녀를 만들 수 없다.
class Marriage {
  const Marriage({required this.id, required this.husbandId, required this.wifeId, this.childIds = const []});

  factory Marriage.fromJson(Map<String, dynamic> j) => Marriage(
    id: j['id'] as String,
    husbandId: j['husbandId'] as String,
    wifeId: j['wifeId'] as String,
    childIds: List.unmodifiable((j['childIds'] as List).cast<String>()),
  );

  final String id;
  final String husbandId;
  final String wifeId;

  /// 출생 순서. 0번이 첫째이며 화면에서 가장 왼쪽에 놓인다.
  final List<String> childIds;

  bool includes(String personId) => husbandId == personId || wifeId == personId;
  String spouseOf(String personId) => personId == husbandId ? wifeId : husbandId;

  Marriage withChildren(List<String> ids) =>
      Marriage(id: id, husbandId: husbandId, wifeId: wifeId, childIds: List.unmodifiable(ids));

  Map<String, dynamic> toJson() => {'id': id, 'husbandId': husbandId, 'wifeId': wifeId, 'childIds': childIds};
}

/// 바꿀 때마다 새 값을 돌려주는 불변 트리.
class FamilyTree {
  FamilyTree._(
    this.meId,
    this._nextId,
    Map<String, Person> people,
    Map<String, Marriage> marriages,
    List<String> centerIds,
  ) : centerIds = List.unmodifiable(centerIds),
      people = Map.unmodifiable(people),
      marriages = Map.unmodifiable(marriages) {
    for (final m in marriages.values) {
      _marriageByPerson[m.husbandId] = m;
      _marriageByPerson[m.wifeId] = m;
      for (final c in m.childIds) {
        _parentsByChild[c] = m;
      }
    }
  }

  factory FamilyTree.start({String name = '', required Sex sex}) => FamilyTree._(
    'p1',
    2,
    {'p1': Person(id: 'p1', name: name.trim(), sex: sex, status: LinkStatus.self)},
    const {},
    const ['p1'],
  );

  factory FamilyTree.fromJson(Map<String, dynamic> j) {
    final people = [for (final p in (j['people'] as List).cast<Map<String, dynamic>>()) Person.fromJson(p, self: p['id'] == j['meId'])];
    final marriages = [for (final m in j['marriages'] as List) Marriage.fromJson(m as Map<String, dynamic>)];
    return FamilyTree._(
      j['meId'] as String,
      j['nextId'] as int,
      {for (final p in people) p.id: p},
      {for (final m in marriages) m.id: m},
      (j['centerIds'] as List?)?.cast<String>() ?? [j['meId'] as String],
    );
  }

  final String meId;

  /// 가계도의 중심 인물들. 첫 번째는 나이고, 나머지는 결혼한 사람을 기준으로 새로 만든 가계도다.
  /// 사람은 한 번만 저장되므로 어느 가계도에서 고쳐도 모두에 반영된다.
  final List<String> centerIds;
  final int _nextId;
  final Map<String, Person> people;
  final Map<String, Marriage> marriages;
  final Map<String, Marriage> _marriageByPerson = {};
  final Map<String, Marriage> _parentsByChild = {};

  FamilyTree _with(int nextId, Map<String, Person> people, Map<String, Marriage> marriages, [List<String>? centers]) =>
      FamilyTree._(meId, nextId, people, marriages, centers ?? centerIds);

  bool hasTree(String personId) => centerIds.contains(personId);

  /// 결혼한 사람을 중심으로 새 가계도를 만든다. 부모님이 없으면 함께 만들어 3명으로 시작한다.
  FamilyTree createTree(String personId) {
    person(personId);
    if (hasTree(personId)) throw const FamilyRuleException('이미 가계도가 있습니다.');
    if (marriageOf(personId) == null) throw const FamilyRuleException('결혼한 가족만 가계도를 따로 만들 수 있습니다.');
    final base = parentsOf(personId) == null ? addParents(personId) : this;
    return base._with(base._nextId, base.people, base.marriages, [...centerIds, personId]);
  }

  /// [centerId]의 가계도를 지우면 함께 사라지는 사람들. 다른 가계도에도 나오는 사람은 빠진다.
  Set<String> peopleOnlyIn(String centerId) {
    final kept = {
      for (final c in centerIds)
        if (c != centerId) ...FamilyLayout.of(this, centerId: c).personIds,
    };
    return people.keys.toSet().difference(kept);
  }

  FamilyTree deleteTree(String centerId) {
    if (centerId == meId) throw const FamilyRuleException('내 가계도는 지울 수 없습니다.');
    if (!hasTree(centerId)) throw const FamilyRuleException('가계도를 찾을 수 없습니다.');
    final gone = peopleOnlyIn(centerId);
    return _with(
      _nextId,
      {
        for (final p in people.values)
          if (!gone.contains(p.id)) p.id: p,
      },
      {
        for (final m in marriages.values)
          if (!gone.contains(m.husbandId) && !gone.contains(m.wifeId))
            m.id: m.withChildren([
              for (final c in m.childIds)
                if (!gone.contains(c)) c,
            ]),
      },
      [
        for (final c in centerIds)
          if (c != centerId) c,
      ],
    );
  }

  Person person(String id) => people[id] ?? (throw const FamilyRuleException('가족을 찾을 수 없습니다.'));
  Marriage? marriageOf(String personId) => _marriageByPerson[personId];

  /// 이 사람을 자녀로 둔 부모의 결혼.
  Marriage? parentsOf(String personId) => _parentsByChild[personId];

  /// 새로 만들어지는 사람의 id는 이 값이다(선택 상태를 옮길 때 쓴다).
  String get nextPersonId => 'p$_nextId';

  FamilyTree addParents(
    String childId, {
    String fatherName = '',
    String motherName = '',
  }) {
    person(childId);
    if (parentsOf(childId) != null) throw const FamilyRuleException('부모님이 이미 등록되어 있습니다.');
    final father = _create(_nextId, fatherName, Sex.male);
    final mother = _create(_nextId + 1, motherName, Sex.female);
    final m = Marriage(id: 'm${_nextId + 2}', husbandId: father.id, wifeId: mother.id, childIds: [childId]);
    return _with(_nextId + 3, {...people, father.id: father, mother.id: mother}, {...marriages, m.id: m});
  }

  FamilyTree marry(String personId, {String spouseName = ''}) {
    final p = person(personId);
    if (marriageOf(personId) != null) throw const FamilyRuleException('이미 결혼이 등록되어 있습니다.');
    final spouse = _create(_nextId, spouseName, p.sex == Sex.male ? Sex.female : Sex.male);
    final m = Marriage(
      id: 'm${_nextId + 1}',
      husbandId: p.sex == Sex.male ? p.id : spouse.id,
      wifeId: p.sex == Sex.male ? spouse.id : p.id,
    );
    return _with(_nextId + 2, {...people, spouse.id: spouse}, {...marriages, m.id: m});
  }

  /// [parentId] 부부의 막내로 추가한다. 순서는 [moveChild]로 바꾼다.
  FamilyTree addChild(String parentId, {String name = '', required Sex sex}) {
    person(parentId);
    final m = marriageOf(parentId);
    if (m == null) throw const FamilyRuleException('결혼을 등록해야 자녀를 추가할 수 있습니다.');
    final child = _create(_nextId, name, sex);
    return _with(
      _nextId + 1,
      {...people, child.id: child},
      {
        ...marriages,
        m.id: m.withChildren([...m.childIds, child.id]),
      },
    );
  }

  bool canMoveChild(String childId, int delta) {
    final m = parentsOf(childId);
    if (m == null) return false;
    final to = m.childIds.indexOf(childId) + delta;
    return to >= 0 && to < m.childIds.length;
  }

  /// 출생 순서를 바꾼다. -1은 손위(왼쪽), 1은 손아래(오른쪽).
  FamilyTree moveChild(String childId, int delta) {
    if (!canMoveChild(childId, delta)) throw const FamilyRuleException('더 옮길 수 없습니다.');
    final m = parentsOf(childId)!;
    final ids = [...m.childIds];
    final from = ids.indexOf(childId);
    ids.insert(from + delta, ids.removeAt(from));
    return _with(_nextId, people, {...marriages, m.id: m.withChildren(ids)});
  }

  FamilyTree _put(Person p) => _with(_nextId, {...people, p.id: p}, marriages);

  /// 이미 노드에 앉은 가입자들.
  Set<String> get linkedUserIds => {for (final p in people.values) ?p.userId};

  /// 노드를 가입한 가족과 잇는다. 한 사람은 한 노드에만 앉는다.
  FamilyTree link(String personId, String userId, LinkedUser user) {
    final p = person(personId);
    if (p.status == LinkStatus.self) throw const FamilyRuleException('본인 노드에는 다른 사람을 연결할 수 없습니다.');
    if (p.userId != null) throw const FamilyRuleException('이미 다른 가족과 연결된 노드입니다.');
    if (linkedUserIds.contains(userId)) throw const FamilyRuleException('이미 가계도에 있는 가족입니다.');
    return _put(
      Person(
        id: p.id,
        name: user.name,
        sex: p.sex,
        status: user.confirmed ? LinkStatus.confirmed : LinkStatus.pending,
        photo: user.photo,
        userId: userId,
      ),
    );
  }

  /// 노드와 이름은 남기고 가입자와의 연결만 끊는다. 서버의 관계는 그대로다.
  FamilyTree unlink(String personId) {
    final p = person(personId);
    return p.userId == null ? this : _put(Person(id: p.id, name: p.name, sex: p.sex));
  }

  /// 서버 관계에 맞춰 이름·사진·상태를 다시 정한다. 해제된 관계의 노드는 연결이 끊긴다.
  FamilyTree sync({required String myName, String? myPhoto, required Map<String, LinkedUser> users}) => _with(
    _nextId,
    {
      for (final p in people.values)
        p.id: switch (users[p.userId]) {
          _ when p.id == meId => Person(id: p.id, name: myName, sex: p.sex, status: LinkStatus.self, photo: myPhoto),
          final user? => Person(
            id: p.id,
            name: user.name,
            sex: p.sex,
            status: user.confirmed ? LinkStatus.confirmed : LinkStatus.pending,
            photo: user.photo,
            userId: p.userId,
          ),
          null => p.userId == null ? p : Person(id: p.id, name: p.name, sex: p.sex),
        },
    },
    marriages,
  );

  FamilyTree rename(String personId, String name) =>
      _put(person(personId).copyWith(name: name.trim()));

  /// 잘못 넣은 성별을 고친다. 결혼은 남편과 아내로 이루어지므로 결혼한 뒤에는 바꿀 수 없다.
  FamilyTree setSex(String personId, Sex sex) {
    final p = person(personId);
    if (p.sex == sex) return this;
    if (marriageOf(personId) != null) throw const FamilyRuleException('결혼한 가족의 성별은 바꿀 수 없습니다.');
    return _put(p.copyWith(sex: sex));
  }

  /// [photo]가 null이면 사진을 지운다.
  FamilyTree setPhoto(String personId, String? photo) {
    final p = person(personId);
    return _put(Person(id: p.id, name: p.name, sex: p.sex, status: p.status, photo: photo, userId: p.userId));
  }

  /// 끊겨도 다른 가족이 고아가 되지 않을 때만 지울 수 있다.
  bool canRemove(String personId) {
    if (hasTree(personId)) return false;
    final m = marriageOf(personId);
    if (m == null) return true;
    // 배우자로 들어온 사람: 자녀도, 등록된 친부모도 없어야 한다.
    return m.childIds.isEmpty && parentsOf(personId) == null;
  }

  FamilyTree remove(String personId) {
    person(personId);
    if (!canRemove(personId)) throw const FamilyRuleException('이어진 가족이 있어 지울 수 없습니다.');
    final parents = parentsOf(personId), own = marriageOf(personId);
    return _with(_nextId, {...people}..remove(personId), {
      for (final m in marriages.values)
        if (m.id != own?.id) m.id: m.id == parents?.id ? m.withChildren([...m.childIds]..remove(personId)) : m,
    });
  }

  Map<String, dynamic> toJson() => {
    'meId': meId,
    'centerIds': centerIds,
    'nextId': _nextId,
    'people': [for (final p in people.values) p.toJson()],
    'marriages': [for (final m in marriages.values) m.toJson()],
  };

  static Person _create(int n, String name, Sex sex) => Person(id: 'p$n', name: name.trim(), sex: sex);
}
