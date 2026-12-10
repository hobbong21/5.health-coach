import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/kit.dart';
import '../relations/relation_nebula.dart';
import '../shell/messenger_controller.dart';

// 관계 네트워크(웹 relations.js): 받은 요청(모든 탭 맨 위) + 네트워크 · 가족 · 친구·관계 · 그룹 · 관계 종류.

const _familyTiers = <(String, String, int)>[
  ('grandparents', '조부모', -2), ('parents', '부모', -1), ('parents-in-law', '배우자의 부모', -1), ('aunts-uncles', '삼촌·고모·이모', -1),
  ('spouse', '배우자', 0), ('siblings', '형제자매', 0), ('siblings-in-law', '형제자매의 배우자', 0), ('cousins', '사촌', 0),
  ('children', '자녀', 1), ('children-in-law', '자녀의 배우자', 1), ('nieces-nephews', '조카', 1), ('grandchildren', '손주', 2),
];
const _classRoles = <(String, String)>[('teacher', '선생님'), ('student', '학생'), ('parent', '학부모')];
const _categories = {'family': '가족', 'friend': '친구·모임', 'class': '학급', 'work': '직장', 'other': '기타'};
const _peopleKinds = ['friend', 'class', 'work', 'other'];
const _statusLabels = {
  'confirmed': '인증됨', 'pending': '수락 대기', 'rejected': '거절됨', 'revoked': '해제됨',
  'invited': '초대 중', 'placeholder': '미가입', 'declined': '거절함',
};

String _tierName(String? subtype) => _familyTiers.where((tier) => tier.$1 == subtype).map((tier) => tier.$2).firstOrNull ?? '가족';

/// 관계 이름(예: 어머니, 담임). 건강 홈의 가족 목록에서도 쓴다.
String relationLabel(Map relation) => _label(relation);

String _label(Map relation, [String? kind]) {
  kind ??= '${relation['kind']}';
  final rel = (relation['meta'] as Map?)?['rel'];
  if (rel != null && '$rel'.isNotEmpty) return '$rel';
  if (kind == 'family') {
    final tier = _familyTiers.where((tier) => tier.$1 == relation['subtype']).firstOrNull;
    if (tier != null) return tier.$2;
  }
  if (kind == 'class') {
    final role = _classRoles.where((role) => role.$1 == relation['subtype']).firstOrNull;
    if (role != null) return role.$2;
  }
  return _categories[kind] ?? '';
}

class _StatusChip extends StatelessWidget {
  const _StatusChip(this.status);
  final String status;

  @override
  Widget build(BuildContext context) {
    final color = switch (status) {
      'confirmed' => const Color(0xFF2BA57A),
      'pending' || 'invited' => context.gp.badge,
      'rejected' || 'revoked' || 'declined' => context.gp.danger,
      _ => context.gp.secondaryText,
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
      decoration: BoxDecoration(color: color.withValues(alpha: .12), borderRadius: BorderRadius.circular(10)),
      child: Text(_statusLabels[status] ?? status, style: TextStyle(fontSize: 12, color: color, fontWeight: FontWeight.w600)),
    );
  }
}

class RelationsView extends StatefulWidget {
  const RelationsView({super.key});

  /// 다음에 열 탭(건강 홈의 '우리 가족'에서 가족 탭으로 연다).
  static String tab = 'network';

  @override
  State<RelationsView> createState() => _RelationsViewState();
}

class _RelationsViewState extends State<RelationsView> {
  static String peopleKind = 'friend';
  static String? groupId;
  static bool viaGroups = true;
  int version = 0;
  final subscriptions = <StreamSubscription>[];

  AppSession get session => context.read<AppSession>();

  @override
  void initState() {
    super.initState();
    final realtime = context.read<AppSession>().realtime;
    // 관계·그룹이 바뀌면 열려 있는 화면을 새로 그린다.
    subscriptions.addAll([
      realtime.on('relation:updated').listen((event) {
        final relation = event.map;
        if (relation['toUserId'] == session.userId && relation['status'] == 'pending' && mounted) toast(context, '새 관계 요청이 도착했습니다.');
        reload();
      }),
      realtime.on('group:updated').listen((event) {
        if (event.map['invited'] == true && mounted) toast(context, '새 그룹 초대가 도착했습니다.');
        reload();
      }),
    ]);
  }

  @override
  void dispose() {
    for (final subscription in subscriptions) {
      subscription.cancel();
    }
    super.dispose();
  }

  void reload() {
    if (mounted) setState(() => version++);
  }

  /// 작업 하나 → 성공하면 알림 후 새로 그림.
  Future<void> act(Future<dynamic> Function() action, [String? message]) async {
    if (!await attempt(context, action)) return;
    if (message != null && mounted) toast(context, message);
    reload();
  }

  @override
  Widget build(BuildContext context) {
    final body = switch (RelationsView.tab) {
      'family' => _FamilyTab(key: ValueKey('family$version'), act: act),
      'people' => _PeopleTab(key: ValueKey('people$version$peopleKind'), act: act, kind: peopleKind, onKind: (kind) => setState(() => peopleKind = kind)),
      'groups' => _GroupsTab(key: ValueKey('groups$version$groupId'), act: act, groupId: groupId, onSelect: (id) => setState(() => groupId = id)),
      'types' => _TypesTab(key: ValueKey('types$version'), act: act),
      _ => _NetworkTab(
          key: ValueKey('network$version$viaGroups'),
          viaGroups: viaGroups,
          onToggleGroups: () => setState(() => viaGroups = !viaGroups),
          onOpenGroup: (id) => setState(() {
            RelationsView.tab = 'groups';
            groupId = id;
          }),
        ),
    };
    final header = [
      PillTabs(
        items: const [('network', '네트워크'), ('family', '가족'), ('people', '친구·관계'), ('groups', '그룹'), ('types', '관계 종류')],
        selected: RelationsView.tab,
        onSelect: (value) => setState(() => RelationsView.tab = value),
      ),
      _Requests(key: ValueKey('requests$version'), act: act),
    ];
    return WorkspaceList(children: [...header, body]);
  }
}

typedef _Act = Future<void> Function(Future<dynamic> Function() action, [String? message]);

/// 네트워크 탭(웹 renderNetworkTab): 관계 성운. 깊이는 2단계(나 → 1단계 → 친구의 친구)로 고정(소유자 결정 2026-10-19).
class _NetworkTab extends StatelessWidget {
  const _NetworkTab({super.key, required this.viaGroups, required this.onToggleGroups, required this.onOpenGroup});
  final bool viaGroups;
  final VoidCallback onToggleGroups;
  final void Function(String groupId) onOpenGroup;

  @override
  Widget build(BuildContext context) {
    final session = context.read<AppSession>();
    final query = Uri(queryParameters: {'depth': '2', 'groups': viaGroups ? '1' : '0', 'certs': '0', 'pending': '1'}).query;
    return Loader<Map>(
      shrink: true,
      load: () async => await session.api.get('/graph/network?$query') as Map,
      builder: (context, data, _) {
        final persons = ((data['nodes'] as List?) ?? const []).cast<Map>().where((node) => node['type'] == 'person' && node['isMe'] != true).length;
        return Section(
          title: '관계 네트워크',
          trailing: CountChip('${data['engine'] == 'memgraph' ? '그래프 엔진: Memgraph' : '그래프 엔진: 기본 저장소(대체)'} · 사람 $persons명'),
          children: [
            LayoutBuilder(builder: (context, constraints) {
              final height = math.min(640.0, math.max(460.0, MediaQuery.sizeOf(context).height - 220));
              return ClipRRect(
                borderRadius: BorderRadius.circular(12),
                child: SizedBox(
                  height: height,
                  child: RelationNebula(
                    data: data,
                    meId: session.userId,
                    viaGroups: viaGroups,
                    truncated: data['truncated'] == true,
                    onToggleGroups: onToggleGroups,
                    onChat: (id) => guard(context, () => context.read<MessengerController>().openChatWith(id)),
                    onOpenGroup: onOpenGroup,
                  ),
                ),
              );
            }),
            const Footnote(
              '상대가 수락한 관계(실선)와 내가 보냈거나 받은 수락 대기 관계(점선), 내가 속한 그룹을 그립니다. 나에게서 2단계(친구의 친구)까지만 그리며, 2단계 사람은 이메일 없이 이름만 보입니다.',
              padding: EdgeInsets.only(top: 10),
            ),
          ],
        );
      },
    );
  }
}

/// 받은 요청: 관계 요청 + 그룹 초대.
class _Requests extends StatelessWidget {
  const _Requests({super.key, required this.act});
  final _Act act;

  @override
  Widget build(BuildContext context) {
    final session = context.read<AppSession>();
    return Loader<(List<Map>, List<Map>)>(
      shrink: true,
      load: () async {
        final results = await Future.wait([session.api.get('/relations/incoming'), session.api.get('/groups')]);
        final groups = ((results[1] as Map)['groups'] as List).cast<Map>();
        return ((results[0] as List).cast<Map>(), groups.where((group) => group['myStatus'] == 'invited').toList());
      },
      builder: (context, data, _) {
        final (incoming, invites) = data;
        if (incoming.isEmpty && invites.isEmpty) return const SizedBox.shrink();
        return Section(title: '받은 요청', trailing: CountChip('${incoming.length + invites.length}'), padding: false, children: [
          for (final request in incoming)
            ContactRow(
              name: '${(request['from'] as Map)['name']}',
              avatar: (request['from'] as Map)['avatar'] as String?,
              subtitle: '${_categories[request['kind']] ?? ''} · ${_label(request)} 관계를 요청했습니다',
              actions: [
                QuietButton('수락', onPressed: () => act(() => session.api.patch('/relations/${request['id']}/respond', {'action': 'confirm'}), '관계를 수락했습니다.')),
                QuietButton('거절', danger: true, onPressed: () => act(() => session.api.patch('/relations/${request['id']}/respond', {'action': 'reject'}), '요청을 거절했습니다.')),
              ],
            ),
          for (final group in invites)
            ContactRow(
              name: '${group['name']}',
              leading: LetterBox('${group['name']}'.characters.firstOrNull ?? '그'),
              subtitle: '${group['kind']} 그룹 초대',
              actions: [
                for (final (answer, text) in [('accept', '참여'), ('decline', '거절')])
                  QuietButton(text, danger: answer == 'decline', onPressed: () => act(() async {
                        final detail = await session.api.get('/groups/${group['id']}') as Map;
                        final mine = (detail['members'] as List).cast<Map>().firstWhere((member) => (member['user'] as Map?)?['id'] == session.userId);
                        await session.api.patch('/groups/${group['id']}/members/${mine['id']}/respond', {'action': answer});
                      }, answer == 'accept' ? '그룹에 참여했습니다.' : '초대를 거절했습니다.')),
              ],
            ),
        ]);
      },
    );
  }
}

/// 이름·이메일로 가입자 찾기(2글자 이상, 0.25초 뒤 검색). 고르면 onPick.
class _UserSearch extends StatefulWidget {
  const _UserSearch({required this.label, required this.controller, required this.onPick, this.hint = '2글자 이상 입력'});
  final String label;
  final String hint;
  final TextEditingController controller;
  final void Function(Map? user) onPick;

  @override
  State<_UserSearch> createState() => _UserSearchState();
}

class _UserSearchState extends State<_UserSearch> {
  Timer? timer;
  List<Map>? results;

  @override
  void dispose() {
    timer?.cancel();
    super.dispose();
  }

  void changed(String text) {
    widget.onPick(null);
    timer?.cancel();
    final term = text.trim();
    if (term.length < 2) {
      setState(() => results = null);
      return;
    }
    timer = Timer(const Duration(milliseconds: 250), () async {
      final data = await guard(context, () => context.read<AppSession>().api.get('/users?q=${Uri.encodeQueryComponent(term)}'));
      if (data is Map && mounted) setState(() => results = (data['users'] as List).cast<Map>());
    });
  }

  @override
  Widget build(BuildContext context) {
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      LabeledField(label: widget.label, controller: widget.controller, hint: widget.hint, maxLength: 80, onChanged: changed),
      if (results != null && results!.isEmpty) const EmptyHint('일치하는 가입자가 없습니다.'),
      for (final user in results ?? const <Map>[])
        ContactRow(
          name: '${user['name']}',
          avatar: user['avatar'] as String?,
          subtitle: '${user['email'] ?? ''}',
          onTap: () {
            widget.controller.text = '${user['name']}';
            widget.onPick(user);
            setState(() => results = null);
          },
        ),
    ]);
  }
}

/// 관계 요청 양식. 기본 세부 종류와 내가 만든 관계 종류를 함께 고른다.
class _RequestForm extends StatefulWidget {
  const _RequestForm({super.key, required this.kind, required this.types, required this.act, this.onKind});
  final String kind;
  final List<Map> types;
  final _Act act;
  final void Function(String kind)? onKind;

  @override
  State<_RequestForm> createState() => _RequestFormState();
}

class _RequestFormState extends State<_RequestForm> {
  final query = TextEditingController();
  final rel = TextEditingController();
  final attendance = TextEditingController();
  Map? picked;
  late String subtype = options.first.$1;

  List<(String, String)> get options {
    final builtIn = widget.kind == 'family'
        ? [for (final tier in _familyTiers) (tier.$1, tier.$2)]
        : widget.kind == 'class'
            ? _classRoles
            : [('', '${_categories[widget.kind]} (기본)')];
    return [
      ...builtIn,
      for (final type in widget.types.where((type) => type['category'] == widget.kind))
        (
          '${type['subtype']}',
          '${type['name']}${type['reverseName'] != null ? ' ↔ ${type['reverseName']}' : ''}${type['degree'] == null ? '' : ' · ${type['degree']}촌'}',
        ),
    ];
  }

  @override
  void dispose() {
    query.dispose();
    rel.dispose();
    attendance.dispose();
    super.dispose();
  }

  Future<void> submit() async {
    if (picked == null) {
      toast(context, '검색 결과에서 사람을 선택해 주세요.');
      return;
    }
    final kind = widget.kind;
    final chosen = subtype.isNotEmpty ? subtype : (kind == 'friend' ? '1' : null);
    final meta = {
      if (rel.text.trim().isNotEmpty) 'rel': rel.text.trim(),
      if (attendance.text.trim().isNotEmpty) 'attendanceNo': int.tryParse(attendance.text.trim()),
    };
    await widget.act(
      () => context.read<AppSession>().api.post('/relations', {
        'toUserId': picked!['id'],
        'kind': kind,
        'subtype': ?chosen,
        if (meta.isNotEmpty) 'meta': meta,
      }),
      '관계를 요청했습니다. 상대가 수락하면 인증됩니다.',
    );
  }

  @override
  Widget build(BuildContext context) {
    return Section(title: widget.kind == 'family' ? '가입한 가족에게 관계 요청' : '가입한 사람에게 관계 요청', children: [
      _UserSearch(label: '이름 또는 이메일로 찾기', controller: query, onPick: (user) => picked = user),
      if (widget.onKind != null)
        LabeledSelect<String>(
          label: '분류',
          value: widget.kind,
          items: [for (final key in _peopleKinds) (key, _categories[key]!)],
          onChanged: widget.onKind!,
        ),
      LabeledSelect<String>(label: '관계', value: subtype, items: options, onChanged: (value) => setState(() => subtype = value)),
      if (widget.kind == 'family') LabeledField(label: '부르는 호칭 (선택)', controller: rel, maxLength: 16, hint: '예: 아버지, 큰형'),
      if (widget.kind == 'class') LabeledField(label: '출석번호 (선택)', controller: attendance, maxLength: 3, keyboardType: TextInputType.number),
      FormFooter(
        note: "상대가 수락해야 인증된 관계가 됩니다. 원하는 관계가 없으면 '관계 종류' 탭에서 만드세요.",
        actions: [SaveButton('요청 보내기', onPressed: submit)],
      ),
    ]);
  }
}

List<Widget> _relationActions(BuildContext context, Map relation, _Act act) {
  final api = context.read<AppSession>().api;
  final status = '${relation['status']}';
  return [
    _StatusChip(status),
    if (status == 'confirmed')
      QuietButton('대화', onPressed: () => guard(context, () => context.read<MessengerController>().openChatWith('${(relation['to'] as Map)['id']}'))),
    QuietButton(status == 'pending' ? '취소' : '해제', danger: true,
        onPressed: () => act(() => api.patch('/relations/${relation['id']}/revoke', const {}), '관계를 해제했습니다.')),
  ];
}

// ---------------------------------------------------------------------------
// 가족: 세대별 가계도 + 구성원 + 요청 + 미가입자
// ---------------------------------------------------------------------------
class _FamilyTab extends StatefulWidget {
  const _FamilyTab({super.key, required this.act});
  final _Act act;

  @override
  State<_FamilyTab> createState() => _FamilyTabState();
}

class _FamilyTabState extends State<_FamilyTab> {
  final placeholderName = TextEditingController();
  String placeholderTier = _familyTiers.first.$1;

  @override
  void dispose() {
    placeholderName.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final session = context.read<AppSession>();
    final api = session.api;
    return Loader<(List<Map>, List<Map>, List<Map>, Map)>(
      shrink: true,
      load: () async {
        final results = await Future.wait([api.get('/relations/me?kind=family'), api.get('/graphs/family'), api.get('/relation-types'), api.get('/certificates/eligibility')]);
        final placeholders = (((results[1] as Map)['data'] as Map?)?['placeholders'] as List?)?.cast<Map>() ?? <Map>[];
        return ((results[0] as List).cast<Map>(), placeholders, (results[2] as List).cast<Map>(), results[3] as Map);
      },
      builder: (context, data, _) {
        final (relations, placeholders, types, eligibility) = data;
        final active = relations.where((relation) => !['revoked', 'rejected'].contains(relation['status'])).toList();
        int generationOf(String? subtype, [Map? meta]) =>
            _familyTiers.where((tier) => tier.$1 == subtype).map((tier) => tier.$3).firstOrNull ?? (meta?['generation'] is int ? meta!['generation'] as int : 0);
        final people = [
          _TreePerson(session.userId, session.displayName, 'confirmed', '나', 0, self: true),
          for (final relation in active)
            _TreePerson('${(relation['to'] as Map)['id']}', '${(relation['to'] as Map)['name']}', '${relation['status']}', _label(relation, 'family'),
                generationOf(relation['subtype'] as String?, relation['meta'] as Map?)),
          for (final person in placeholders)
            _TreePerson('${person['id']}', '${person['name']}', 'placeholder', _tierName(person['subtype'] as String?), generationOf(person['subtype'] as String?)),
        ];
        final rule = (eligibility['family'] as Map?) ?? const {};
        Future<void> savePlaceholders(List<Map> list) => widget.act(() => api.put('/graphs/family', {'data': {'placeholders': list}}));
        return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Section(
            title: '가계도',
            trailing: CountChip('인증 ${active.where((relation) => relation['status'] == 'confirmed').length}명'),
            children: [
              _FamilyTree(people: people),
              const Footnote('✓ 표시는 상대가 수락한 가족입니다. 점선은 수락 대기 중이거나 가입하지 않은 사람입니다. 사람별 촌수는 네트워크 탭에서 볼 수 있습니다.', padding: EdgeInsets.only(top: 8)),
            ],
          ),
          Section(
            title: '가족 구성원',
            padding: false,
            trailing: QuietButton(
              rule['eligible'] == true ? '가족증 발급 가능 →' : '가족증까지 ${((rule['minimum'] as num?) ?? 0) - ((rule['confirmed'] as num?) ?? 0)}명',
              onPressed: () => context.read<MessengerController>().setView('myid'),
            ),
            children: [
              if (active.isEmpty && placeholders.isEmpty) const EmptyHint('아직 가족 구성원이 없습니다.'),
              for (final relation in active)
                ContactRow(
                  name: '${(relation['to'] as Map)['name']}',
                  avatar: (relation['to'] as Map)['avatar'] as String?,
                  subtitle: _label(relation, 'family'),
                  actions: _relationActions(context, relation, widget.act),
                ),
              for (final person in placeholders)
                ContactRow(
                  name: '${person['name']}',
                  subtitle: _tierName(person['subtype'] as String?),
                  actions: [
                    const _StatusChip('placeholder'),
                    QuietButton('빼기', danger: true, onPressed: () => savePlaceholders(placeholders.where((item) => item['id'] != person['id']).toList())),
                  ],
                ),
            ],
          ),
          _RequestForm(kind: 'family', types: types, act: widget.act),
          Section(title: '아직 가입하지 않은 가족 추가', children: [
            LabeledField(label: '이름', controller: placeholderName, maxLength: 32),
            LabeledSelect<String>(
              label: '관계',
              value: placeholderTier,
              items: [for (final tier in _familyTiers) (tier.$1, tier.$2)],
              onChanged: (value) => setState(() => placeholderTier = value),
            ),
            FormFooter(
              note: '가계도에만 표시되고 인증·증명서·네트워크에는 포함되지 않습니다.',
              actions: [
                SaveButton('추가', onPressed: () {
                  final name = placeholderName.text.trim();
                  if (name.isEmpty) return;
                  if (placeholders.length >= 500) {
                    toast(context, '미가입 가족은 500명까지 추가할 수 있습니다.');
                    return;
                  }
                  final id = 'p-${DateTime.now().microsecondsSinceEpoch.toRadixString(16)}${math.Random().nextInt(1 << 32).toRadixString(16)}';
                  savePlaceholders([...placeholders, {'id': id, 'name': name, 'subtype': placeholderTier}]);
                }),
              ],
            ),
          ]),
        ]);
      },
    );
  }
}

class _TreePerson {
  const _TreePerson(this.id, this.name, this.status, this.note, this.generation, {this.self = false});
  final String id;
  final String name;
  final String status;
  final String note;
  final int generation;
  final bool self;
}

/// 세대별 가계도(웹 familyTreeSvg): 세대마다 한 줄, 나에게서 각 사람으로 선. 점선 = 대기·미가입.
class _FamilyTree extends StatelessWidget {
  const _FamilyTree({required this.people});
  final List<_TreePerson> people;

  @override
  Widget build(BuildContext context) {
    final rows = [-2, -1, 0, 1, 2].map((generation) => people.where((person) => person.generation == generation).toList()).where((row) => row.isNotEmpty).toList();
    return LayoutBuilder(builder: (context, constraints) {
      final width = constraints.maxWidth.clamp(300.0, 880.0);
      final placed = <(_TreePerson, Offset)>[
        for (var rowIndex = 0; rowIndex < rows.length; rowIndex++)
          for (var index = 0; index < rows[rowIndex].length; index++)
            (rows[rowIndex][index], Offset((index + 1) * width / (rows[rowIndex].length + 1), 50.0 + rowIndex * 110)),
      ];
      final me = placed.firstWhere((entry) => entry.$1.self).$2;
      return SizedBox(
        width: width,
        height: rows.length * 110.0 + 40,
        child: Semantics(
          label: '세대별 가계도',
          child: Stack(clipBehavior: Clip.none, children: [
            Positioned.fill(
              child: CustomPaint(painter: _TreeEdges(me, [for (final (person, at) in placed) if (!person.self) (at, person.status)], context.gp)),
            ),
            for (final (person, at) in placed)
              Positioned(
                left: at.dx - 50,
                top: at.dy - 21,
                width: 100,
                child: Column(children: [
                  Opacity(
                    opacity: person.status == 'placeholder' ? .6 : 1,
                    child: Container(
                      decoration: person.self ? BoxDecoration(shape: BoxShape.circle, border: Border.all(color: context.cs.primary, width: 2.5)) : null,
                      child: Avatar(name: person.name, size: 42),
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(person.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600)),
                  Text('${person.self ? '나' : person.note}${person.status == 'confirmed' && !person.self ? ' ✓' : ''}',
                      maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 11.5, color: context.gp.secondaryText)),
                ]),
              ),
          ]),
        ),
      );
    });
  }
}

class _TreeEdges extends CustomPainter {
  _TreeEdges(this.me, this.targets, this.colors);
  final Offset me;
  final List<(Offset, String)> targets;
  final GpassColors colors;

  @override
  void paint(Canvas canvas, Size size) {
    for (final (target, status) in targets) {
      final paint = Paint()
        ..color = status == 'confirmed' ? const Color(0xFF2BA57A) : colors.secondaryText.withValues(alpha: .6)
        ..strokeWidth = 1.6;
      if (status == 'confirmed') {
        canvas.drawLine(me, target, paint);
        continue;
      }
      final delta = target - me;
      final length = delta.distance;
      final step = delta / length;
      for (var at = 0.0; at < length; at += 9) {
        canvas.drawLine(me + step * at, me + step * math.min(at + 5, length), paint);
      }
    }
  }

  @override
  bool shouldRepaint(_TreeEdges old) => old.me != me || old.targets != targets;
}

// ---------------------------------------------------------------------------
// 친구·관계 (친구·모임, 학급, 직장, 기타)
// ---------------------------------------------------------------------------
class _PeopleTab extends StatelessWidget {
  const _PeopleTab({super.key, required this.act, required this.kind, required this.onKind});
  final _Act act;
  final String kind;
  final void Function(String kind) onKind;

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    return Loader<(List<Map>, List<Map>, List<Map>)>(
      shrink: true,
      load: () async {
        final results = await Future.wait([api.get('/relations/me'), api.get('/relation-types'), api.get('/relations/friends-of-friends')]);
        return ((results[0] as List).cast<Map>(), (results[1] as List).cast<Map>(), (results[2] as List).cast<Map>());
      },
      builder: (context, data, _) {
        final (relations, types, suggestions) = data;
        final active = relations.where((relation) => relation['kind'] != 'family' && !['revoked', 'rejected'].contains(relation['status'])).toList();
        return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Section(title: '친구·관계', trailing: CountChip('${active.length}'), padding: false, children: [
            if (active.isEmpty) const EmptyHint('아직 친구·학급·직장 관계가 없습니다.'),
            for (final relation in active)
              ContactRow(
                name: '${(relation['to'] as Map)['name']}',
                avatar: (relation['to'] as Map)['avatar'] as String?,
                subtitle: '${_categories[relation['kind']]} · ${_label(relation)}'
                    '${(relation['meta'] as Map?)?['attendanceNo'] != null ? ' · ${(relation['meta'] as Map)['attendanceNo']}번' : ''}',
                actions: _relationActions(context, relation, act),
              ),
          ]),
          _RequestForm(key: ValueKey(kind), kind: kind, types: types, act: act, onKind: onKind),
          Section(title: '친구의 친구', padding: false, children: [
            if (suggestions.isEmpty) const EmptyHint('인증된 친구가 늘면 추천이 표시됩니다.'),
            for (final entry in suggestions)
              ContactRow(
                name: '${(entry['user'] as Map)['name']}',
                avatar: (entry['user'] as Map)['avatar'] as String?,
                subtitle: '함께 아는 친구 ${(entry['viaUserIds'] as List).length}명',
                actions: [
                  QuietButton('요청', onPressed: () => act(
                        () => api.post('/relations', {'toUserId': (entry['user'] as Map)['id'], 'kind': 'friend', 'subtype': '1'}),
                        '친구 관계를 요청했습니다.',
                      )),
                ],
              ),
          ]),
        ]);
      },
    );
  }
}

// ---------------------------------------------------------------------------
// 그룹 (개수 제한 없음)
// ---------------------------------------------------------------------------
class _GroupsTab extends StatefulWidget {
  const _GroupsTab({super.key, required this.act, required this.groupId, required this.onSelect});
  final _Act act;
  final String? groupId;
  final void Function(String? id) onSelect;

  @override
  State<_GroupsTab> createState() => _GroupsTabState();
}

class _GroupsTabState extends State<_GroupsTab> {
  final name = TextEditingController();
  final kind = TextEditingController();
  final description = TextEditingController();
  final invite = TextEditingController();
  final role = TextEditingController();
  Map? picked;

  @override
  void dispose() {
    for (final controller in [name, kind, description, invite, role]) {
      controller.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final session = context.read<AppSession>();
    final api = session.api;
    return Loader<(List<Map>, List<String>, Map?)>(
      shrink: true,
      load: () async {
        final data = await api.get('/groups') as Map;
        final groups = (data['groups'] as List).cast<Map>().where((group) => group['myStatus'] == 'confirmed' || group['isOwner'] == true).toList();
        final id = groups.any((group) => group['id'] == widget.groupId) ? widget.groupId : null;
        final detail = id == null ? null : await api.get('/groups/$id') as Map;
        return (groups, ((data['kindSuggestions'] as List?) ?? const []).map((kind) => '$kind').toList(), detail);
      },
      builder: (context, data, _) {
        final (groups, suggestions, detail) = data;
        return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Section(title: '내 그룹', trailing: CountChip('${groups.length}개'), padding: false, children: [
            if (groups.isEmpty) const EmptyHint('아직 그룹이 없습니다. 아래에서 만들어 보세요.'),
            for (final group in groups)
              Builder(builder: (context) {
                final counts = (group['counts'] as Map?) ?? const {};
                return ContactRow(
                  name: '${group['name']}',
                  leading: LetterBox('${group['name']}'.characters.firstOrNull ?? '그'),
                  selected: group['id'] == widget.groupId,
                  subtitle: '${group['kind']} · 구성원 ${counts['confirmed'] ?? 0}명'
                      '${(counts['invited'] ?? 0) != 0 ? ' · 초대 중 ${counts['invited']}명' : ''}'
                      '${(counts['placeholders'] ?? 0) != 0 ? ' · 미가입 ${counts['placeholders']}명' : ''}',
                  actions: [Text(group['isOwner'] == true ? '만든 그룹' : '참여 중', style: const TextStyle(fontWeight: FontWeight.w600))],
                  onTap: () => widget.onSelect('${group['id']}'),
                );
              }),
          ]),
          if (detail != null) _detail(context, detail),
          Section(title: '새 그룹 만들기', children: [
            LabeledField(label: '그룹 이름', controller: name, maxLength: 40, hint: '예: 주말 등산회'),
            Autocomplete<String>(
              optionsBuilder: (value) => suggestions.where((item) => item.contains(value.text)),
              fieldViewBuilder: (context, controller, focus, submit) {
                controller.addListener(() => kind.text = controller.text);
                return Padding(
                  padding: const EdgeInsets.only(bottom: 12),
                  child: TextField(
                    controller: controller,
                    focusNode: focus,
                    maxLength: 20,
                    decoration: const InputDecoration(labelText: '종류 (자유 입력)', hintText: '예: 동호회', counterText: ''),
                  ),
                );
              },
            ),
            LabeledField(label: '설명 (선택)', controller: description, maxLength: 200),
            FormFooter(
              note: '그룹은 개수 제한 없이 만들 수 있습니다. 초대받은 사람이 참여해야 구성원이 됩니다.',
              actions: [
                SaveButton('만들기', onPressed: () async {
                  if (name.text.trim().isEmpty) return;
                  final group = await guard(context, () => api.post('/groups', {
                        'name': name.text.trim(),
                        'kind': kind.text.trim().isEmpty ? '기타' : kind.text.trim(),
                        'description': description.text.trim(),
                      }));
                  if (group is Map && context.mounted) {
                    toast(context, '그룹을 만들었습니다.');
                    widget.onSelect('${group['id']}');
                  }
                }),
              ],
            ),
          ]),
        ]);
      },
    );
  }

  Widget _detail(BuildContext context, Map group) {
    final session = context.read<AppSession>();
    final api = session.api;
    final id = '${group['id']}';
    final owner = group['isOwner'] == true;
    final members = (group['members'] as List).cast<Map>();
    final me = members.cast<Map?>().firstWhere((member) => (member?['user'] as Map?)?['id'] == session.userId, orElse: () => null);
    return Section(title: '${group['name']}', trailing: QuietButton('닫기', onPressed: () => widget.onSelect(null)), children: [
      Text('${group['kind']}${'${group['description'] ?? ''}'.isNotEmpty ? ' · ${group['description']}' : ''} · ${longDate(group['createdAt'])} 만듦',
          style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText)),
      const SizedBox(height: 6),
      for (final member in members)
        ContactRow(
          name: '${(member['user'] as Map?)?['name'] ?? member['name']}',
          avatar: (member['user'] as Map?)?['avatar'] as String?,
          subtitle: '${member['role'] ?? (member['user'] != null ? '구성원' : '미가입자')}',
          actions: [
            _StatusChip('${member['status']}'),
            if (owner && (member['user'] as Map?)?['id'] != session.userId)
              QuietButton('빼기', danger: true, onPressed: () => widget.act(() => api.delete('/groups/$id/members/${member['id']}'), '구성원을 뺐습니다.')),
          ],
        ),
      if (owner || group['myStatus'] == 'confirmed') ...[
        const SizedBox(height: 8),
        _UserSearch(label: '가입자 초대 (이름 또는 이메일)', hint: '', controller: invite, onPick: (user) => picked = user),
        LabeledField(label: '역할 (선택)', controller: role, maxLength: 20, hint: '예: 총무'),
        FormFooter(note: '미가입자는 이름만 올릴 수 있습니다(인증 아님).', actions: [
          QuietButton('이름만 추가', onPressed: () {
            final text = invite.text.trim();
            if (text.isEmpty) {
              toast(context, '이름을 입력하세요.');
              return;
            }
            widget.act(
              () => api.post('/groups/$id/members', {'name': text, if (role.text.trim().isNotEmpty) 'role': role.text.trim()}),
              '미가입자를 이름으로 올렸습니다.',
            );
          }),
          SaveButton('초대', onPressed: () {
            if (picked == null) {
              toast(context, "검색 결과에서 사람을 선택하거나 '이름만 추가'를 누르세요.");
              return;
            }
            widget.act(
              () => api.post('/groups/$id/members', {'userId': picked!['id'], if (role.text.trim().isNotEmpty) 'role': role.text.trim()}),
              '초대를 보냈습니다. 상대가 참여하면 구성원이 됩니다.',
            );
          }),
        ]),
      ],
      const SizedBox(height: 8),
      Align(
        alignment: Alignment.centerLeft,
        child: owner
            ? ArmedButton(
                label: '그룹 삭제',
                armedLabel: '한 번 더 누르면 그룹을 지웁니다',
                onConfirmed: () async {
                  if (await attempt(context, () => api.delete('/groups/$id'))) {
                    if (context.mounted) toast(context, '그룹을 지웠습니다.');
                    widget.onSelect(null);
                  }
                },
              )
            : me != null
                ? QuietButton('그룹 나가기', danger: true, onPressed: () async {
                    if (await attempt(context, () => api.delete('/groups/$id/members/${me['id']}'))) {
                      if (context.mounted) toast(context, '그룹에서 나왔습니다.');
                      widget.onSelect(null);
                    }
                  })
                : const SizedBox.shrink(),
      ),
    ]);
  }
}

// ---------------------------------------------------------------------------
// 관계 종류 (직접 정의)
// ---------------------------------------------------------------------------
class _TypesTab extends StatefulWidget {
  const _TypesTab({super.key, required this.act});
  final _Act act;

  @override
  State<_TypesTab> createState() => _TypesTabState();
}

class _TypesTabState extends State<_TypesTab> {
  String category = 'family';
  final name = TextEditingController();
  final reverse = TextEditingController();
  final degree = TextEditingController();

  @override
  void dispose() {
    for (final controller in [name, reverse, degree]) {
      controller.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    return Loader<List<Map>>(
      shrink: true,
      load: () async => (await api.get('/relation-types') as List).cast<Map>(),
      builder: (context, types, _) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Section(title: '내가 만든 관계 종류', trailing: CountChip('${types.length}'), padding: false, children: [
          if (types.isEmpty) const EmptyHint('아직 만든 관계 종류가 없습니다.'),
          for (final type in types)
            ContactRow(
              name: '${type['name']}${type['reverseName'] != null ? ' ↔ ${type['reverseName']}' : ''}',
              leading: const SizedBox.shrink(),
              subtitle: '${_categories[type['category']]}${type['degree'] == null ? '' : ' · ${type['degree']}촌'}',
              actions: [
                QuietButton('삭제', danger: true, onPressed: () => widget.act(() => api.delete('/relation-types/${type['id']}'), '관계 종류를 지웠습니다.')),
              ],
            ),
        ]),
        Section(title: '새 관계 종류', children: [
          LabeledSelect<String>(
            label: '분류',
            value: category,
            items: [for (final entry in _categories.entries) (entry.key, entry.value)],
            onChanged: (value) => setState(() => category = value),
          ),
          LabeledField(label: '상대가 나에게 어떤 사람인가요?', controller: name, maxLength: 20, hint: '예: 부사수, 멘티, 대부'),
          LabeledField(label: '상대 쪽에서 본 나 (선택)', controller: reverse, maxLength: 20, hint: '예: 사수, 멘토'),
          LabeledField(label: '촌수 (가족 분류만, 선택)', controller: degree, maxLength: 2, hint: '예: 5', keyboardType: TextInputType.number),
          FormFooter(
            note: '요청을 수락한 상대에게는 반대쪽 이름으로 보입니다. 촌수는 네트워크의 촌수 계산에 쓰입니다.',
            actions: [
              SaveButton('만들기', onPressed: () {
                if (name.text.trim().isEmpty) return;
                widget.act(
                  () => api.post('/relation-types', {
                    'category': category,
                    'name': name.text.trim(),
                    'reverseName': reverse.text.trim().isEmpty ? null : reverse.text.trim(),
                    if (degree.text.trim().isNotEmpty) 'degree': int.tryParse(degree.text.trim()),
                  }),
                  '관계 종류를 만들었습니다. 관계 요청 양식에서 고를 수 있습니다.',
                );
              }),
            ],
          ),
        ]),
      ]),
    );
  }
}
