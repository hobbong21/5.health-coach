import 'dart:convert';

import 'package:gpass/screens/relations/family/family_layout.dart';
import 'package:gpass/screens/relations/family/family_seats.dart';
import 'package:gpass/screens/relations/family/family_tree.dart';
import 'package:gpass/screens/relations/family/kinship.dart';
import 'package:flutter_test/flutter_test.dart';

String idOf(FamilyTree t, String name) => t.people.values.firstWhere((p) => p.name == name).id;

FamilyTree sample() {
  var t = FamilyTree.start(name: '나', sex: Sex.female);
  t = t.addParents(t.meId, fatherName: '부', motherName: '모');
  t = t.addChild(idOf(t, '부'), name: '남동생', sex: Sex.male);
  t = t.addParents(idOf(t, '부'), fatherName: '조부', motherName: '조모');
  t = t.addChild(idOf(t, '조부'), name: '고모', sex: Sex.female);
  t = t.addChild(idOf(t, '조부'), name: '백부', sex: Sex.male);
  t = t.moveChild(idOf(t, '백부'), -1).moveChild(idOf(t, '백부'), -1);
  t = t.addParents(idOf(t, '모'), fatherName: '외조부', motherName: '외조모');
  t = t.addChild(idOf(t, '외조모'), name: '이모', sex: Sex.female);
  return t;
}

void expectGrid(FamilyTree t, FamilyLayout l) {
  for (final a in l.cells) {
    for (final b in l.cells) {
      if (identical(a, b) || a.row != b.row) continue;
      expect(a.right <= b.left + 1e-6 || b.right <= a.left + 1e-6, isTrue, reason: '같은 줄의 칸이 겹침');
    }
    final m = a.isReference ? null : t.marriageOf(a.personId);
    if (m == null) continue;
    final kids = [for (final c in m.childIds) ...l.cells.where((x) => x.personId == c)];
    if (kids.isEmpty) continue;
    expect(kids.first.left, closeTo(a.left, 1e-6));
    expect(kids.last.right, closeTo(a.right, 1e-6));
    for (var i = 0; i < kids.length; i++) {
      expect(kids[i].row, a.row + 1);
      if (i > 0) expect(kids[i].left, closeTo(kids[i - 1].right, 1e-6));
    }
  }
}

void main() {
  test('결혼하지 않으면 자녀를 추가할 수 없다', () {
    var t = FamilyTree.start(name: '나', sex: Sex.female);
    expect(() => t.addChild(t.meId, name: '아이', sex: Sex.male), throwsA(isA<FamilyRuleException>()));
    t = t.marry(t.meId, spouseName: '남편');
    t = t.addChild(t.meId, name: '아이', sex: Sex.male);
    expect(t.marriageOf(t.meId)!.childIds, hasLength(1));
    expect(() => t.marry(t.meId, spouseName: '또'), throwsA(isA<FamilyRuleException>()));
  });

  test('자녀는 성별과 상관없이 첫째부터 왼쪽에서 오른쪽으로 놓인다', () {
    var t = FamilyTree.start(name: '나', sex: Sex.male).marry('p1', spouseName: '아내');
    for (final (n, s) in [('하나', Sex.female), ('둘', Sex.male), ('셋', Sex.female)]) {
      t = t.addChild('p1', name: n, sex: s);
    }
    List<String> order() =>
        (FamilyLayout.of(t).cells.where((c) => c.row == 1).toList()..sort((a, b) => a.left.compareTo(b.left)))
            .map((c) => t.person(c.personId).name)
            .toList();
    expect(order(), ['하나', '둘', '셋']);
    t = t.moveChild(idOf(t, '셋'), -1);
    expect(order(), ['하나', '셋', '둘']);
  });

  test('자녀가 늘면 부모 칸이 넓어진다', () {
    var t = FamilyTree.start(name: '나', sex: Sex.male).marry('p1', spouseName: '아내');
    expect(FamilyLayout.of(t).width, 2);
    for (var i = 0; i < 5; i++) {
      t = t.addChild('p1', name: '자녀$i', sex: Sex.values[i % 2]);
    }
    final l = FamilyLayout.of(t);
    expect(l.cells.firstWhere((c) => c.personId == 'p1').width, 5);
    expectGrid(t, l);
  });

  test('부모와 친가·외가 형제자매는 같은 가로줄에 놓인다', () {
    final t = sample(), l = FamilyLayout.of(t);
    int row(String n) => l.cells.firstWhere((c) => c.personId == idOf(t, n)).row;
    expect(
      {
        for (final n in ['부', '모', '고모', '백부', '이모']) row(n),
      },
      {1},
    );
    expect(
      {
        for (final n in ['조부', '외조부']) row(n),
      },
      {0},
    );
    expect(row('나'), 2);
    expectGrid(t, l);
  });

  test('한쪽 조부모만 더 높이 올라가도 세대 줄이 맞는다', () {
    var t = sample();
    t = t.addParents(idOf(t, '외조부'), fatherName: '외증조부', motherName: '외증조모');
    final l = FamilyLayout.of(t);
    expect(l.meRow, 3);
    int row(String n) => l.cells.firstWhere((c) => c.personId == idOf(t, n)).row;
    expect(row('부'), row('이모'));
    expect(kinshipOf(t, idOf(t, '외증조부')).label, '외증조할아버지');
    expectGrid(t, l);
  });

  test('결혼과 자녀를 20세대 반복해도 격자가 유지된다', () {
    var t = sample();
    var id = t.meId;
    for (var g = 0; g < 20; g++) {
      t = t.marry(id, spouseName: '배우자$g');
      for (var i = 0; i < 3; i++) {
        t = t.addChild(id, name: '$g-$i', sex: Sex.values[(g + i) % 2]);
      }
      id = idOf(t, '$g-${g % 3}');
    }
    final l = FamilyLayout.of(t);
    expect(l.rowCount, 23);
    expect(kinshipOf(t, id).degree, 20);
    expectGrid(t, l);
  });

  test('접으면 아래 칸이 사라지고, 나의 직계는 접히지 않는다', () {
    var t = sample().marry('p1', spouseName: '남편');
    t = t.addChild('p1', name: '아이', sex: Sex.male);
    final all = {for (final m in t.marriages.values) m.id};
    final ids = FamilyLayout.of(t, folded: all).cells.map((c) => c.personId);
    expect(ids, contains(t.meId));
    expect(ids, isNot(contains(idOf(t, '아이'))));
  });

  test('호칭과 촌수', () {
    var t = sample();
    void check(String n, String label, int? degree) {
      final k = kinshipOf(t, idOf(t, n));
      expect((k.label, k.degree), (label, degree), reason: n);
    }

    check('부', '아버지', 1);
    check('모', '어머니', 1);
    check('조모', '할머니', 2);
    check('외조부', '외할아버지', 2);
    check('백부', '큰아버지', 3);
    check('고모', '고모', 3);
    check('이모', '이모', 3);
    check('남동생', '남동생', 2);
    t = t.moveChild(idOf(t, '남동생'), -1);
    check('남동생', '오빠', 2);
    t = t.marry(idOf(t, '남동생'), spouseName: '그 아내').addChild(idOf(t, '남동생'), name: '조카', sex: Sex.male);
    check('그 아내', '새언니', null);
    check('조카', '조카', 3);
    t = t.marry(idOf(t, '이모'), spouseName: '그 남편').addChild(idOf(t, '이모'), name: '이종', sex: Sex.female);
    check('그 남편', '이모부', null);
    check('이종', '외사촌', 4);
    t = t.marry(t.meId, spouseName: '남편').addChild(t.meId, name: '아이', sex: Sex.female);
    check('남편', '남편', null);
    check('아이', '첫째 딸', 1);
  });

  test('아내 기준 가계도는 아내와 부모님으로 시작하고 남편과 자녀를 함께 보여 준다', () {
    var t = FamilyTree.start(name: '나', sex: Sex.male).addParents('p1', fatherName: '부', motherName: '모');
    t = t.marry('p1', spouseName: '아내').addChild('p1', name: '아이', sex: Sex.female);
    final wife = idOf(t, '아내');
    expect(() => t.createTree(idOf(t, '아이')), throwsA(isA<FamilyRuleException>()));
    final before = FamilyLayout.of(t).cells.length;
    t = t.createTree(wife);
    expect(t.centerIds, [t.meId, wife]);
    expect(() => t.createTree(wife), throwsA(isA<FamilyRuleException>()));
    expect(FamilyLayout.of(t).cells, hasLength(before), reason: '내 가계도는 그대로다');

    final l = FamilyLayout.of(t, centerId: wife);
    expect(l.cells.map((c) => (c.row, c.personId)), [(0, t.parentsOf(wife)!.husbandId), (1, wife), (2, idOf(t, '아이'))]);
    String label(String id) => kinshipOf(t, id, from: wife).label;
    expect(label(wife), '나');
    expect(label(t.parentsOf(wife)!.husbandId), '아버지');
    expect(label(t.meId), '남편');
    expect(label(idOf(t, '아이')), '첫째 딸');

    // 아내 쪽에 형제를 더하고 자녀 이름을 바꾸면 같은 사람에게 반영된다
    t = t.addChild(t.parentsOf(wife)!.husbandId, name: '처남', sex: Sex.male);
    expect(kinshipOf(t, idOf(t, '처남'), from: wife).label, '남동생');
    expectGrid(t, FamilyLayout.of(t, centerId: wife));
    expectGrid(t, FamilyLayout.of(t));
    final loaded = FamilyTree.fromJson(jsonDecode(jsonEncode(t.toJson())) as Map<String, dynamic>);
    expect(loaded.centerIds, t.centerIds);
    expect(t.canRemove(wife), isFalse);
  });

  test('형제의 배우자에게 부모님이 생겨도 조카 호칭이 바뀌지 않는다', () {
    var t = sample();
    t = t.addChild(idOf(t, '부'), name: '여동생', sex: Sex.female);
    t = t.marry(idOf(t, '여동생'), spouseName: '제부').addChild(idOf(t, '여동생'), name: '조카', sex: Sex.male);
    t = t.createTree(idOf(t, '제부'));
    expect(kinshipOf(t, idOf(t, '조카')).label, '조카');
    expect(kinshipOf(t, idOf(t, '제부')).label, '제부');
  });

  test('가계도를 지우면 그 가계도에만 있던 가족만 사라진다', () {
    var t = sample().marry('p1', spouseName: '남편').addChild('p1', name: '아이', sex: Sex.male);
    final before = jsonEncode(t.toJson()['people']), husband = idOf(t, '남편'), mother = idOf(t, '모');
    t = t.createTree(husband);
    t = t.addChild(t.parentsOf(husband)!.husbandId, name: '시누이', sex: Sex.female);
    expect(t.peopleOnlyIn(husband), hasLength(3));
    final d = t.deleteTree(husband);
    expect(jsonEncode(d.toJson()['people']), before);
    expect(d.centerIds, ['p1']);
    expect(d.parentsOf(husband), isNull);
    expect(d.marriageOf('p1')!.childIds, [idOf(d, '아이')]);
    expectGrid(d, FamilyLayout.of(d));
    expect(() => d.deleteTree('p1'), throwsA(isA<FamilyRuleException>()));

    // 외가는 내 가계도에도 보이므로 어머니 가계도를 지워도 남는다
    final m = d.createTree(mother);
    expect(m.peopleOnlyIn(mother), isEmpty);
    expect(m.deleteTree(mother).people, hasLength(d.people.length));
  });

  test('중간 가계도를 지워도 거기서 이어진 다른 가계도는 유지된다', () {
    var t = FamilyTree.start(sex: Sex.male).addParents('p1').marry('p1', spouseName: '아내');
    final wife = idOf(t, '아내');
    t = t.createTree(wife);
    t = t.addChild(t.parentsOf(wife)!.husbandId, name: '처남', sex: Sex.male);
    t = t.marry(idOf(t, '처남'), spouseName: '처남댁').createTree(idOf(t.marry(idOf(t, '처남'), spouseName: '처남댁'), '처남댁'));
    final other = idOf(t, '처남댁'), size = FamilyLayout.of(t, centerId: other).personIds.length;
    t = t.deleteTree(wife);
    expect(t.centerIds, ['p1', other]);
    expect(FamilyLayout.of(t, centerId: other).personIds, hasLength(size));
    expect(t.people.values.map((p) => p.name), containsAll(['아내', '처남', '처남댁']));
    expectGrid(t, FamilyLayout.of(t, centerId: other));
  });

  test('가계도 정보가 없던 예전 저장본도 읽는다', () {
    final json = sample().toJson()..remove('centerIds');
    expect(FamilyTree.fromJson(json).centerIds, ['p1']);
  });

  test('이어진 가족이 있으면 지울 수 없다', () {
    final t = sample();
    expect(t.canRemove(t.meId), isFalse);
    expect(t.canRemove(idOf(t, '부')), isFalse);
    expect(t.canRemove(idOf(t, '모')), isFalse);
    final r = t.remove(idOf(t, '이모'));
    expect(r.people.values.map((p) => p.name), isNot(contains('이모')));
  });

  test('저장했다 읽어도 같다', () {
    final base = sample();
    final t = base.setPhoto(idOf(base, '부'), 'data:image/png;base64,AQID'), json = jsonEncode(t.toJson());
    expect(t.rename(idOf(t, '부'), '새 이름').person(idOf(t, '부')).photo, 'data:image/png;base64,AQID');
    expect(jsonEncode(FamilyTree.fromJson(jsonDecode(json) as Map<String, dynamic>).toJson()), json);
  });

  test('인증 상태는 서버 관계에서만 나오고 저장되지 않는다', () {
    var t = FamilyTree.start(sex: Sex.female).addParents('p1');
    final father = t.parentsOf('p1')!.husbandId;
    t = t.link(father, 'u1', const LinkedUser(name: '김시영', confirmed: true));
    expect(t.person(father).status, LinkStatus.confirmed);
    expect(() => t.link(t.parentsOf('p1')!.wifeId, 'u1', const LinkedUser(name: '김시영', confirmed: true)), throwsA(isA<FamilyRuleException>()));

    final json = jsonDecode(jsonEncode(t.toJson())) as Map<String, dynamic>;
    expect(jsonEncode(json), isNot(contains('confirmed')));
    final loaded = FamilyTree.fromJson(json);
    expect(loaded.person(father).status, LinkStatus.record);
    expect(loaded.person('p1').status, LinkStatus.self);

    final pending = loaded.sync(myName: '김하늘', users: {'u1': const LinkedUser(name: '새 이름', confirmed: false)});
    expect((pending.person(father).status, pending.person(father).name), (LinkStatus.pending, '새 이름'));
    // 관계가 해제되면 노드는 남고 연결만 끊긴다
    final revoked = pending.sync(myName: '김하늘', users: const {});
    expect((revoked.person(father).userId, revoked.person(father).status), (null, LinkStatus.record));
    expect(revoked.people, hasLength(3));
  });

  test('새로 만든 자리는 관계 종류와 같은 촌수의 노드다', () {
    var t = sample().marry('p1', spouseName: '남편').addChild('p1', name: '아이', sex: Sex.male);
    t = t.marry(idOf(t, '남동생'), spouseName: '올케').marry(idOf(t, '이모'), spouseName: '이모부').marry(idOf(t, '아이'), spouseName: '며느리');
    var made = 0;
    for (final tier in kinshipTiers) {
      for (final seat in seatsFor(t, tier)) {
        final (next, id) = seat.create();
        expect(tierOf(next, id), tier, reason: '$tier ${seat.label}');
        expect(next.centerIds.any((c) => FamilyLayout.of(next, centerId: c).personIds.contains(id)), isTrue, reason: seat.label);
        if (seat.isNew) made++;
      }
    }
    expect(made, greaterThan(12));
    expect(seatsFor(t, 'parents', unnamedOnly: true), isEmpty);
    expect(seatsFor(FamilyTree.start(sex: Sex.male), 'children'), isEmpty, reason: '결혼해야 자녀 자리가 생긴다');
  });
}
