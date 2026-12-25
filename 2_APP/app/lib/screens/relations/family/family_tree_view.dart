import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../../core/images.dart';
import '../../../core/session.dart';
import '../../../core/theme.dart';
import '../../../widgets/common.dart';
import '../../../widgets/kit.dart';
import 'family_controller.dart';
import 'family_grid.dart';
import 'family_layout.dart';
import 'family_seats.dart';
import 'family_tree.dart';
import 'kinship.dart';
import 'portrait.dart';

Future<FamilyController> loadFamily(AppSession session) => FamilyController.load(
  session.api,
  name: session.displayName,
  photo: session.user['avatar'] as String?,
  gender: session.user['gender'] as String?,
);

/// 가족 관계 노드(NODE-DESIGN 방식): 가로줄 = 세대, 세로칸 = 한 부모의 가족.
/// 노드를 고르고 아래 그림 버튼을 누르면 가족이 바로 늘어난다.
class FamilyTreeView extends StatefulWidget {
  const FamilyTreeView({super.key, required this.controller, required this.onChat, this.onFullscreen});
  final FamilyController controller;
  final void Function(String userId) onChat;

  /// 없으면 이미 전체 화면이다.
  final VoidCallback? onFullscreen;

  @override
  State<FamilyTreeView> createState() => _FamilyTreeViewState();
}

class _FamilyTreeViewState extends State<FamilyTreeView> {
  final _grid = GlobalKey<FamilyGridState>();
  FamilyController get c => widget.controller;

  @override
  void initState() {
    super.initState();
    c.message.addListener(_say);
  }

  @override
  void didUpdateWidget(FamilyTreeView old) {
    super.didUpdateWidget(old);
    if (old.controller != c) {
      old.controller.message.removeListener(_say);
      c.message.addListener(_say);
    }
  }

  @override
  void dispose() {
    c.message.removeListener(_say);
    super.dispose();
  }

  void _say() {
    final text = c.message.value;
    if (text != null && mounted) toast(context, text);
  }

  Future<void> _photo(String id) => guard(context, () async {
    final photo = await pickImageDataUrl(maxSide: 160);
    if (photo != null && mounted) c.setPhoto(id, photo);
  });

  Future<void> _deleteTree(FamilyTree tree, String id) async {
    final gone = tree.peopleOnlyIn(id).length;
    final ok = await confirm(
      context,
      '${_treeName(tree, id)}를 지울까요?',
      gone == 0 ? '가족은 모두 다른 가계도에 남습니다.' : '이 가계도에만 있는 가족 $gone명도 함께 지워집니다. 가입한 가족과의 관계는 그대로입니다.',
      action: '지우기',
      danger: true,
    );
    if (ok && mounted) c.deleteTree(id);
  }

  Future<void> _sit(Unseated who) async {
    final seats = seatsFor(c.tree!, who.tier, unnamedOnly: who.user == null);
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (sheet) => SafeArea(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(sheet).height * .7),
          child: ListView(
            shrinkWrap: true,
            children: [
              _SheetTitle('${who.name}님의 자리를 골라 주세요'),
              if (seats.isEmpty) const EmptyHint('맞는 자리가 없습니다. 먼저 이어 줄 부모 · 형제 · 배우자를 가계도에 추가해 주세요.', icon: Icons.account_tree_outlined),
              for (final seat in seats)
                ListTile(
                  leading: Icon(seat.isNew ? Icons.add_circle_outline : Icons.person_pin_outlined, color: context.cs.primary),
                  title: Text(seat.label),
                  subtitle: seat.isNew ? const Text('새 노드로 추가') : null,
                  onTap: () {
                    Navigator.pop(sheet);
                    c.sit(who, seat);
                  },
                ),
              if (who.user == null)
                ListTile(
                  leading: Icon(Icons.delete_outline, color: context.gp.danger),
                  title: Text('목록에서 빼기', style: TextStyle(color: context.gp.danger)),
                  onTap: () {
                    Navigator.pop(sheet);
                    c.dropNote(who.id);
                  },
                ),
            ],
          ),
        ),
      ),
    );
  }

  /// 고른 노드에 가입한 가족을 잇는다. 관계 종류가 맞는 사람만 보여 준다.
  Future<void> _link(Person person, List<Unseated> people) async {
    final who = await showModalBottomSheet<Unseated>(
      context: context,
      showDragHandle: true,
      builder: (sheet) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            const _SheetTitle('연결할 가족'),
            for (final u in people)
              ListTile(
                leading: Avatar(name: u.name, url: u.user!.photo, size: 40),
                title: Text(u.name),
                subtitle: Text(u.user!.confirmed ? '인증됨' : '수락 대기'),
                onTap: () => Navigator.pop(sheet, u),
              ),
          ],
        ),
      ),
    );
    if (who != null && mounted) c.sit(who, Seat('', () => (c.tree!, person.id)));
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: c,
    builder: (context, _) {
      final tree = c.tree;
      if (tree == null) return _SexChoice(onPick: c.start);
      final layout = FamilyLayout.of(tree, centerId: c.centerId, folded: c.folded);
      final full = widget.onFullscreen == null;
      final grid = FamilyGrid(
        key: _grid,
        tree: tree,
        centerId: c.centerId,
        selectedId: c.selectedId,
        folded: c.folded,
        onOpenTree: c.openTree,
        onSelect: c.select,
        onToggleFold: c.toggleFold,
        onRename: c.rename,
        onPhoto: _photo,
      );
      final person = tree.person(c.selectedId);
      final unseated = c.unseated;
      final tier = tierOf(tree, person.id);
      final linkable = person.userId != null || person.status == LinkStatus.self
          ? const <Unseated>[]
          : unseated.where((u) => u.user != null && (u.tier == tier || !kinshipTiers.contains(u.tier))).toList();
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: full ? MainAxisSize.max : MainAxisSize.min,
        children: [
          _toolbar(tree),
          if (full) Expanded(child: grid) else SizedBox(height: familyGridHeight(layout.rowCount).clamp(300.0, 460.0), child: grid),
          // 전체 화면에서 이름을 쓰는 동안에는 노드가 가려지지 않게 아래를 숨긴다.
          if (!full || MediaQuery.viewInsetsOf(context).bottom == 0) ...[
            _PersonPanel(
              controller: c,
              tree: tree,
              person: person,
              onChat: widget.onChat,
              onLink: linkable.isEmpty ? null : () => _link(person, linkable),
              onName: () => _grid.currentState?.editName(person.id),
              onPhoto: () => _photo(person.id),
            ),
            if (unseated.isNotEmpty) _Tray(people: unseated, onPick: _sit, scroll: full),
          ],
        ],
      );
    },
  );

  Widget _toolbar(FamilyTree tree) => Padding(
    padding: const EdgeInsets.fromLTRB(4, 2, 4, 2),
    child: Row(
      children: [
        Expanded(
          child: tree.centerIds.length < 2
              ? Padding(
                  padding: const EdgeInsets.only(left: 10),
                  child: Text('노드를 눌러 가족 추가', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
                )
              : PillTabs(
                  padding: const EdgeInsets.symmetric(horizontal: 6),
                  items: [for (final id in tree.centerIds) (id, _treeName(tree, id))],
                  selected: c.centerId,
                  onSelect: c.openTree,
                ),
        ),
        if (c.centerId != tree.meId)
          IconButton(
            tooltip: '이 가계도 지우기',
            onPressed: () => _deleteTree(tree, c.centerId),
            icon: Icon(Icons.delete_outline, color: context.gp.danger),
          ),
        IconButton(tooltip: '되돌리기', onPressed: c.canUndo ? c.undo : null, icon: const Icon(Icons.undo)),
        IconButton(tooltip: '전체 보기', onPressed: () => _grid.currentState?.fitAll(), icon: const Icon(Icons.fit_screen_outlined)),
        IconButton(
          tooltip: widget.onFullscreen == null ? '전체 화면 닫기' : '전체 화면',
          onPressed: widget.onFullscreen ?? () => Navigator.of(context).pop(),
          icon: Icon(widget.onFullscreen == null ? Icons.fullscreen_exit : Icons.fullscreen),
        ),
      ],
    ),
  );
}

/// 전체 화면 가계도. 목록 화면이 새로 그려져도 영향받지 않게 따로 불러온다.
class FamilyTreePage extends StatefulWidget {
  const FamilyTreePage({super.key, required this.onChat});
  final void Function(String userId) onChat;

  @override
  State<FamilyTreePage> createState() => _FamilyTreePageState();
}

class _FamilyTreePageState extends State<FamilyTreePage> {
  FamilyController? _controller;

  @override
  void dispose() {
    _controller?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: Loader<FamilyController>(
        shrink: true,
        load: () async {
          final next = await loadFamily(context.read<AppSession>());
          if (!mounted) return next;
          _controller?.dispose();
          return _controller = next;
        },
        builder: (context, controller, reload) => FamilyTreeView(
          controller: controller..onConflict = reload,
          onChat: (id) {
            Navigator.of(context).pop();
            widget.onChat(id);
          },
        ),
      ),
    ),
  );
}

/// 가계도 이름은 내가 부르는 호칭이나 이름으로 붙인다.
String _treeName(FamilyTree tree, String id) {
  if (id == tree.meId) return '내 가계도';
  final name = tree.person(id).name;
  return '${name.isEmpty ? kinshipOf(tree, id).label : name} 가계도';
}

class _SheetTitle extends StatelessWidget {
  const _SheetTitle(this.text);
  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
    child: Text(text, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w600)),
  );
}

/// 회원 정보에 성별이 없을 때만 한 번 묻는다.
class _SexChoice extends StatelessWidget {
  const _SexChoice({required this.onPick});
  final ValueChanged<Sex> onPick;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.all(20),
    child: Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        const Text('나는 누구인가요?', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w600)),
        const SizedBox(height: 14),
        Row(
          spacing: 12,
          children: [
            for (final (sex, label) in [(Sex.male, '남자'), (Sex.female, '여자')])
              Expanded(child: _AddTile(sex: sex, stage: LifeStage.adult, label: label, semantics: label, onTap: () => onPick(sex))),
          ],
        ),
      ],
    ),
  );
}

class _PersonPanel extends StatelessWidget {
  const _PersonPanel({
    required this.controller,
    required this.tree,
    required this.person,
    required this.onChat,
    required this.onLink,
    required this.onName,
    required this.onPhoto,
  });
  final FamilyController controller;
  final FamilyTree tree;
  final Person person;
  final void Function(String userId) onChat;
  final VoidCallback? onLink;
  final VoidCallback onName;
  final VoidCallback onPhoto;

  @override
  Widget build(BuildContext context) {
    final c = controller, centerId = c.centerId;
    final kin = labelIn(tree, person.id, centerId), degree = kinshipOf(tree, person.id, from: centerId).degree ?? 0;
    final marriage = tree.marriageOf(person.id), own = tree.parentsOf(person.id);
    final layout = FamilyLayout.of(tree, centerId: centerId);
    // 이 가계도에 부모·형제 자리가 있는 사람만 위와 옆으로 넓힌다. 결혼으로 들어온 사람은 자기 가계도에서 넓힌다.
    final born = person.id == tree.parentsOf(centerId)?.wifeId || layout.cells.any((x) => x.personId == person.id);
    final spouse = layout.cells.any((x) => x.spouseId == person.id);
    final parents = born ? own : null;
    final generation = layout.cells.firstWhere((x) => x.holds(person.id)).row - layout.meRow;
    final stage = LifeStage.of(generation), below = LifeStage.of(generation + 1);
    final order = parents?.childIds.indexOf(person.id) ?? 0;
    final other = person.sex == Sex.male ? Sex.female : Sex.male;
    final title = person.name.isEmpty ? kin : person.name;
    final self = person.status == LinkStatus.self, editable = !self && person.userId == null;
    final status = switch (person.status) {
      LinkStatus.confirmed => '인증됨',
      LinkStatus.pending => '수락 대기',
      LinkStatus.record => '직접 적음',
      LinkStatus.self => null,
    };
    final detail = [if (person.name.isNotEmpty) kin, if (degree > 0) '$degree촌', ?status].join(' · ');
    final menu = <(String, VoidCallback)>[
      if (editable) ...[
        ('이름 바꾸기', onName),
        (person.photo == null ? '사진 넣기' : '사진 바꾸기', onPhoto),
        if (person.photo != null) ('사진 지우기', () => c.setPhoto(person.id, null)),
      ],
      if (!self && marriage == null) ('${other == Sex.male ? '남자' : '여자'}로 바꾸기', () => c.setSex(person.id, other)),
      if (person.userId != null) ('노드와 연결 끊기', () => c.unlink(person.id)),
      if (tree.canRemove(person.id)) ('가계도에서 빼기', () => c.remove(person.id)),
    ];

    return Container(
      decoration: BoxDecoration(
        color: context.cs.surface,
        border: Border(top: BorderSide(color: context.gp.border)),
      ),
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              ExcludeSemantics(
                child: Portrait(sex: person.sex, stage: stage, status: person.status, center: person.id == centerId, size: 44, photo: person.photo),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600)),
                    if (detail.isNotEmpty)
                      Text(detail, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
                  ],
                ),
              ),
              if (parents != null && parents.childIds.length > 1) ...[
                IconButton(
                  tooltip: '순서 앞으로',
                  visualDensity: VisualDensity.compact,
                  onPressed: order > 0 ? () => c.move(person.id, -1) : null,
                  icon: const Icon(Icons.chevron_left),
                ),
                Text(birthOrder(order), style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600)),
                IconButton(
                  tooltip: '순서 뒤로',
                  visualDensity: VisualDensity.compact,
                  onPressed: tree.canMoveChild(person.id, 1) ? () => c.move(person.id, 1) : null,
                  icon: const Icon(Icons.chevron_right),
                ),
              ],
              if (menu.isNotEmpty)
                PopupMenuButton<VoidCallback>(
                  tooltip: '$title 수정',
                  onSelected: (run) => run(),
                  itemBuilder: (_) => [for (final (label, run) in menu) PopupMenuItem(value: run, child: Text(label))],
                ),
            ],
          ),
          const SizedBox(height: 10),
          Row(
            spacing: 8,
            children: [
              for (final (sex, age, label, add) in [
                if (marriage == null)
                  (other, stage, other == Sex.male ? '남편' : '아내', () => c.marry(person.id))
                else ...[
                  (Sex.male, below, '아들', () => c.addChild(person.id, Sex.male)),
                  (Sex.female, below, '딸', () => c.addChild(person.id, Sex.female)),
                ],
                if (parents != null) ...[
                  (Sex.male, stage, '형제', () => c.addChild(parents.husbandId, Sex.male)),
                  (Sex.female, stage, '자매', () => c.addChild(parents.husbandId, Sex.female)),
                ] else if (born)
                  (Sex.male, LifeStage.of(generation - 1), '부모님', () => c.addParents(person.id)),
              ])
                Expanded(
                  child: _AddTile(sex: sex, stage: age, label: '+ $label', semantics: '$label 추가', onTap: add),
                ),
            ],
          ),
          if (onLink != null || spouse || person.status == LinkStatus.confirmed)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Wrap(
                children: [
                  if (onLink != null) QuietButton('가입한 가족 연결', icon: Icons.link, onPressed: onLink),
                  if (person.status == LinkStatus.confirmed)
                    QuietButton('대화', icon: Icons.chat_bubble_outline, onPressed: () => onChat(person.userId!)),
                  if (spouse)
                    QuietButton(
                      tree.hasTree(person.id) ? '${_treeName(tree, person.id)} 보기' : '$title 기준 가계도 만들기',
                      icon: Icons.account_tree_outlined,
                      onPressed: () => c.openTree(person.id),
                    ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

/// 누르면 바로 가족이 추가되는 그림 버튼.
class _AddTile extends StatelessWidget {
  const _AddTile({required this.sex, required this.stage, required this.label, required this.semantics, required this.onTap});
  final Sex sex;
  final LifeStage stage;
  final String label;
  final String semantics;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Semantics(
    button: true,
    label: semantics,
    excludeSemantics: true,
    child: Material(
      color: context.cs.primary.withValues(alpha: .1),
      borderRadius: BorderRadius.circular(12),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 8, horizontal: 4),
          child: Column(
            children: [
              Portrait(sex: sex, stage: stage, size: 38),
              const SizedBox(height: 4),
              FittedBox(
                fit: BoxFit.scaleDown,
                child: Text(label, style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600)),
              ),
            ],
          ),
        ),
      ),
    ),
  );
}

/// 가족이지만 아직 노드가 없는 사람들.
class _Tray extends StatelessWidget {
  const _Tray({required this.people, required this.onPick, required this.scroll});
  final List<Unseated> people;
  final void Function(Unseated) onPick;

  /// 전체 화면에서는 가계도를 가리지 않게 한 줄로 민다.
  final bool scroll;

  @override
  Widget build(BuildContext context) {
    final chips = [
      for (final u in people)
        ActionChip(
          avatar: Avatar(name: u.name, url: u.user?.photo, size: 24),
          label: Text('${u.name} · ${u.user == null ? '미가입' : u.user!.confirmed ? '인증됨' : '수락 대기'}'),
          onPressed: () => onPick(u),
        ),
    ];
    return Container(
      decoration: BoxDecoration(
        color: context.cs.surface,
        border: Border(top: BorderSide(color: context.gp.border)),
      ),
      padding: const EdgeInsets.fromLTRB(14, 10, 14, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('자리 없는 가족 ${people.length}명 · 눌러서 노드에 앉히세요', style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
          const SizedBox(height: 6),
          if (scroll)
            SingleChildScrollView(scrollDirection: Axis.horizontal, child: Row(spacing: 8, children: chips))
          else
            Wrap(spacing: 8, runSpacing: 4, children: chips),
        ],
      ),
    );
  }
}
