import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gpass/core/api.dart';
import 'package:gpass/core/theme.dart';
import 'package:gpass/screens/relations/family/family_controller.dart';
import 'package:gpass/screens/relations/family/family_seats.dart';
import 'package:gpass/screens/relations/family/family_tree.dart';
import 'package:gpass/screens/relations/family/family_tree_view.dart';

class FakeApi extends ApiClient {
  FakeApi() : super(LocalStore());
  Map? data = {
    'placeholders': [
      {'id': 'n1', 'name': '정외숙', 'subtype': 'parents'},
    ],
  };
  bool fail = false;
  String? stamp;

  @override
  Future<dynamic> get(String path) async => path.startsWith('/graphs')
      ? {'data': data, 'updatedAt': stamp}
      : [
          {'to': {'id': 'u1', 'name': '김시영'}, 'status': 'confirmed', 'subtype': 'parents'},
          {'to': {'id': 'u2', 'name': '김동생'}, 'status': 'pending', 'subtype': 'siblings'},
          {'to': {'id': 'u3', 'name': '끊긴 사람'}, 'status': 'revoked', 'subtype': 'siblings'},
        ];

  @override
  Future<dynamic> put(String path, Object body) async {
    if (fail) throw ApiException(413, 'payload_too_large', '그래프 데이터가 너무 큽니다');
    if ((body as Map)['baseUpdatedAt'] != stamp) throw ApiException(409, 'conflict', '다른 기기에서 먼저 바뀌었습니다');
    data = body['data'] as Map;
    return {'updatedAt': stamp = '${(int.tryParse(stamp ?? '') ?? 0) + 1}'};
  }
}

Future<FamilyController> open(FakeApi api, {String? gender = 'female'}) => FamilyController.load(api, name: '김하늘', gender: gender);

void main() {
  test('보기만 하면 저장하지 않고, 앉히면 가입 여부에 맞게 저장된다', () async {
    final api = FakeApi();
    final c = await open(api);
    expect(api.data!.containsKey('tree'), isFalse);
    expect(c.unseated.map((u) => u.name), ['김시영', '김동생', '정외숙']);

    c.sit(c.unseated.first, seatsFor(c.tree!, 'parents').first);
    final note = c.unseated.last;
    c.sit(note, seatsFor(c.tree!, 'parents', unnamedOnly: true).single);
    await pumpEventQueue();
    expect(c.unseated.map((u) => u.name), ['김동생']);
    expect(api.data!['placeholders'], isEmpty);

    final again = await open(api);
    final parents = again.tree!.parentsOf('p1')!;
    expect(again.tree!.person(parents.husbandId).status, LinkStatus.confirmed);
    expect((again.tree!.person(parents.wifeId).name, again.tree!.person(parents.wifeId).status), ('정외숙', LinkStatus.record));

    c.undo();
    await pumpEventQueue();
    expect(c.unseated.map((u) => u.name), ['김동생', '정외숙']);
    expect(api.data!['placeholders'], hasLength(1));
  });

  test('다른 기기에서 먼저 바뀌면 덮어쓰지 않고 새로 불러오게 하며, 모르는 값은 지우지 않는다', () async {
    final api = FakeApi()..data = {'people': ['옛 자료']};
    final phone = await open(api), tablet = await open(api);
    phone.marry('p1');
    await pumpEventQueue();
    expect(api.data!['people'], ['옛 자료']);
    var reloads = 0;
    tablet
      ..onConflict = (() => reloads++)
      ..addChild(tablet.tree!.parentsOf('p1')!.husbandId, Sex.male);
    await pumpEventQueue();
    expect(reloads, 1);
    expect((api.data!['tree'] as Map)['people'], hasLength(4));
    expect((await open(api)).tree!.marriageOf('p1'), isNotNull);
  });

  test('저장에 실패하면 마지막으로 저장된 가계도로 돌아가고 이유를 알린다', () async {
    final api = FakeApi();
    final c = await open(api);
    c.marry('p1');
    await pumpEventQueue();
    api.fail = true;
    c
      ..addChild('p1', Sex.male)
      ..addChild('p1', Sex.female);
    await pumpEventQueue();
    expect(c.tree!.marriageOf('p1')!.childIds, isEmpty);
    expect(c.message.value, contains('그래프 데이터가 너무 큽니다'));
  });

  for (final (dark, full, scale) in [(false, false, 1.0), (true, false, 1.3), (false, true, 1.3), (true, true, 1.0)]) {
    testWidgets('휴대폰 폭에서 넘치지 않는다 (야간 $dark, 전체 화면 $full, 글자 $scale)', (tester) async {
      tester.view
        ..physicalSize = const Size(360, 720)
        ..devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final c = (await tester.runAsync(() => open(FakeApi())))!;
      final view = FamilyTreeView(controller: c, onChat: (_) {}, onFullscreen: full ? null : () {});
      await tester.pumpWidget(MaterialApp(
        theme: buildTheme(dark: dark, accent: 'blue'),
        builder: (context, child) => MediaQuery(data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(scale)), child: child!),
        home: Scaffold(body: full ? view : ListView(children: [view])),
      ));
      c
        ..marry('p1')
        ..addChild('p1', Sex.male)
        ..addChild('p1', Sex.female)
        ..openTree(c.tree!.marriageOf('p1')!.husbandId);
      await tester.pumpAndSettle();
      expect(find.text('내 가계도'), findsOneWidget);
      c.openTree('p1');
      c.select(c.tree!.marriageOf('p1')!.childIds.first);
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.text('+ 형제'), findsOneWidget);
    });
  }

  testWidgets('회원 정보에 성별이 없으면 한 번 고르고 시작한다', (tester) async {
    final c = (await tester.runAsync(() => open(FakeApi(), gender: null)))!;
    await tester.pumpWidget(MaterialApp(
      theme: buildTheme(dark: false, accent: 'blue'),
      home: Scaffold(body: ListView(children: [FamilyTreeView(controller: c, onChat: (_) {}, onFullscreen: () {})])),
    ));
    await tester.tap(find.text('남자'));
    await tester.pumpAndSettle();
    expect(find.text('+ 아내'), findsOneWidget);
  });
}
