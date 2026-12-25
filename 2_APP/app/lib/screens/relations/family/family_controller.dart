import 'package:flutter/foundation.dart';

import '../../../core/api.dart';
import 'family_layout.dart';
import 'family_seats.dart';
import 'family_tree.dart';

/// 아직 노드에 앉지 않은 가족: 가입한 가족(서버 관계) 또는 예전에 적어 둔 미가입 가족.
class Unseated {
  const Unseated({required this.id, required this.name, required this.tier, this.user});
  final String id;
  final String name;
  final String? tier;

  /// 가입한 가족이면 서버 값, 미가입 가족이면 null.
  final LinkedUser? user;
}

typedef _Doc = ({FamilyTree? tree, List<Map> notes});

/// 가계도 문서(`/graphs/family`)의 편집과 저장. 사람의 인증 상태는 서버 관계에서만 가져온다.
class FamilyController extends ChangeNotifier {
  FamilyController._(this._api, this.relations, this._saved) : _doc = _saved, _selected = _saved.tree?.meId, _center = _saved.tree?.meId;

  /// 화면을 새로 열 때 아직 저장 중인 변경이 있으면 기다린다.
  static Future<void>? _saving;

  static Future<FamilyController> load(ApiClient api, {required String name, String? photo, String? gender}) async {
    final saving = _saving;
    if (saving != null) await saving;
    final results = await Future.wait([api.get('/graphs/family'), api.get('/relations/me?kind=family')]);
    final document = results[0] as Map, data = document['data'] as Map?;
    final relations = (results[1] as List).cast<Map>().where((r) => !['revoked', 'rejected'].contains(r['status'])).toList();
    final controller = FamilyController._(api, relations, (
      tree: data?['tree'] == null ? null : FamilyTree.fromJson(Map<String, dynamic>.from(data!['tree'] as Map)),
      notes: ((data?['placeholders'] as List?) ?? const []).cast<Map>(),
    ));
    controller
      .._updatedAt = document['updatedAt'] as String?
      .._extra = {...?data}
      .._name = name
      .._photo = photo;
    // 저장된 가계도가 없으면 본인 · 아버지 · 어머니로 시작한다. 처음 바꿀 때 저장된다.
    final sex = Sex.values.asNameMap()[gender];
    if (controller._doc.tree == null && sex != null) {
      controller._doc = (tree: FamilyTree.start(sex: sex).addParents('p1'), notes: controller._doc.notes);
      controller._selected = controller._center = 'p1';
    }
    controller._sync();
    controller._saved = controller._doc;
    // 새로 불러와도 보던 가계도와 사람을 유지한다.
    if (controller._doc.tree?.hasTree(_lastCenter ?? '') ?? false) {
      controller._center = _lastCenter;
      controller._selected = _lastSelected;
    }
    controller._settle();
    return controller;
  }

  final ApiClient _api;

  /// 저장할 때 다른 기기의 변경을 덮어쓰지 않도록 함께 보내는 기준 시각.
  String? _updatedAt;

  /// 이 화면이 모르는 값(예전 서비스에서 옮긴 자료 등)도 지우지 않고 그대로 돌려보낸다.
  late final Map _extra;

  /// 다른 기기에서 먼저 바뀌어 저장하지 못했을 때. 화면은 새로 불러온다.
  VoidCallback? onConflict;

  /// 살아 있는 가족 관계(수락됨 · 수락 대기).
  final List<Map> relations;
  late final String _name;
  late final String? _photo;
  _Doc _doc;
  _Doc _saved;
  _Doc? _undo;
  String? _selected, _center;
  Set<String> _folded = const {};
  bool _busy = false, _disposed = false;

  static String? _lastCenter, _lastSelected;

  @override
  void notifyListeners() {
    _lastCenter = _center;
    _lastSelected = _selected;
    super.notifyListeners();
  }

  /// 한 번 보여 줄 안내.
  final ValueNotifier<String?> message = ValueNotifier(null);

  FamilyTree? get tree => _doc.tree;
  String get selectedId => _selected!;
  String get centerId => _center!;
  Set<String> get folded => _folded;
  bool get canUndo => _undo != null;

  late final Map<String, LinkedUser> _users = {
    for (final r in relations)
      '${(r['to'] as Map)['id']}': LinkedUser(
        name: '${(r['to'] as Map)['name']}',
        photo: (r['to'] as Map)['avatar'] as String?,
        confirmed: r['status'] == 'confirmed',
      ),
  };

  List<Unseated> get unseated {
    final seated = tree?.linkedUserIds ?? const <String>{};
    return [
      for (final r in relations)
        if (!seated.contains('${(r['to'] as Map)['id']}'))
          Unseated(
            id: '${(r['to'] as Map)['id']}',
            name: '${(r['to'] as Map)['name']}',
            tier: r['subtype'] as String?,
            user: _users['${(r['to'] as Map)['id']}'],
          ),
      for (final p in _doc.notes) Unseated(id: '${p['id']}', name: '${p['name']}', tier: p['subtype'] as String?),
    ];
  }

  void _sync() {
    final t = _doc.tree;
    if (t != null) _doc = (tree: t.sync(myName: _name, myPhoto: _photo, users: _users), notes: _doc.notes);
  }

  void start(Sex sex) => _change((_) => FamilyTree.start(sex: sex).addParents('p1'), select: 'p1', center: 'p1');

  void select(String id) {
    _selected = id;
    notifyListeners();
  }

  /// [id]를 중심으로 한 가계도를 연다. 없으면 새로 만든다.
  void openTree(String id) {
    if (!tree!.hasTree(id)) return _change((t) => t!.createTree(id), select: id, center: id);
    _selected = _center = id;
    notifyListeners();
  }

  void deleteTree(String id) => _change((t) => t!.deleteTree(id), select: tree!.meId, center: tree!.meId);

  void toggleFold(String marriageId) {
    _folded = {..._folded};
    if (!_folded.remove(marriageId)) _folded.add(marriageId);
    notifyListeners();
  }

  // 추가한 뒤에도 선택은 그대로 둔다. 같은 사람에게 이어서 추가할 수 있다.
  void addParents(String childId) => _change((t) => t!.addParents(childId));
  void marry(String id) => _change((t) => t!.marry(id));
  void addChild(String parentId, Sex sex) => _change((t) => t!.addChild(parentId, sex: sex), unfold: tree!.marriageOf(parentId)?.id);
  void move(String id, int delta) => _change((t) => t!.moveChild(id, delta));
  void rename(String id, String name) => _change((t) => t!.rename(id, name));
  void setPhoto(String id, String? photo) => _change((t) => t!.setPhoto(id, photo));
  void setSex(String id, Sex sex) => _change((t) => t!.setSex(id, sex));
  void unlink(String id) => _change((t) => t!.unlink(id));
  void remove(String id) {
    final t = tree!;
    // 배우자를 지우면 그 사람의 짝, 자녀를 지우면 부모를 고른다. 지금 가계도에 없으면 중심 인물로 돌아간다.
    final next = t.marriageOf(id)?.spouseOf(id) ?? t.parentsOf(id)?.husbandId ?? centerId;
    _change((t) => t!.remove(id), select: next);
  }

  /// [who]를 [seat]에 앉힌다. 미가입 가족은 노드에 이름을 옮기고 목록에서 뺀다.
  void sit(Unseated who, Seat seat) {
    try {
      final (base, id) = seat.create();
      final next = who.user == null ? base.rename(id, who.name) : base.link(id, who.id, who.user!);
      final holds = [centerId, ...next.centerIds].firstWhere((c) => FamilyLayout.of(next, centerId: c).personIds.contains(id), orElse: () => next.meId);
      _change(
        (_) => next,
        select: id,
        center: holds,
        notes: who.user == null ? _doc.notes.where((p) => '${p['id']}' != who.id).toList() : null,
      );
      _folded = const {};
    } on FamilyRuleException catch (e) {
      say(e.message);
    }
  }

  void dropNote(String id) => _change((t) => t, notes: _doc.notes.where((p) => '${p['id']}' != id).toList());

  void undo() {
    final previous = _undo;
    if (previous == null) return;
    _undo = null;
    _doc = previous;
    _settle();
    _save();
  }

  void say(String text) {
    message.value = null;
    message.value = text;
  }

  void _change(FamilyTree? Function(FamilyTree?) edit, {String? select, String? center, String? unfold, List<Map>? notes}) {
    try {
      final before = _doc;
      _doc = (tree: edit(tree), notes: notes ?? _doc.notes);
      _undo = before;
      _selected = select ?? _selected;
      _center = center ?? _center;
      if (unfold != null) _folded = {..._folded}..remove(unfold);
      _sync();
      _settle();
      _save();
    } on FamilyRuleException catch (e) {
      say(e.message);
    }
  }

  /// 되돌리거나 지운 뒤에도 지금 가계도에 보이는 사람이 선택되게 한다.
  void _settle() {
    final t = tree;
    if (t != null) {
      if (!t.hasTree(_center ?? '')) _center = t.meId;
      if (!FamilyLayout.of(t, centerId: _center).personIds.contains(_selected)) _selected = _center;
    }
    if (!_disposed) notifyListeners();
  }

  // 연속으로 바꾸면 마지막 상태만 이어서 저장한다. 실패하면 마지막으로 저장된 가계도로 돌아간다.
  void _save() {
    if (_busy) return;
    _busy = true;
    _saving = () async {
      var conflicted = false;
      try {
        while (!identical(_doc, _saved)) {
          final next = _doc;
          final result = await _api.put('/graphs/family', {
            'data': {...(_extra..remove('tree')), 'placeholders': next.notes, 'tree': ?next.tree?.toJson()},
            'baseUpdatedAt': _updatedAt,
          });
          _updatedAt = (result as Map)['updatedAt'] as String?;
          _saved = next;
        }
      } catch (error) {
        _doc = _saved;
        _undo = null;
        if (!_disposed) {
          _settle();
          if (error is ApiException && error.status == 409) {
            say('다른 기기에서 가계도가 바뀌어 새로 불러왔습니다. 방금 바꾼 내용은 다시 해 주세요.');
            conflicted = true;
          } else {
            say('저장하지 못해 이전 상태로 되돌렸습니다. ${error is ApiException ? error.message : ''}'.trim());
          }
        }
      } finally {
        _busy = false;
        _saving = null;
      }
      if (conflicted && !_disposed) onConflict?.call();
    }();
  }

  @override
  void dispose() {
    _disposed = true;
    message.dispose();
    super.dispose();
  }
}
