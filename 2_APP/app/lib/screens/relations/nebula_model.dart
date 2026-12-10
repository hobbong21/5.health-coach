import 'dart:math' as math;
import 'dart:ui';

// 관계 성운의 데이터 모델 · 배치 · 힘 시뮬레이션(웹 js/pass/relation-nebula.js의 buildModel과 d3 force를 옮김).
// 구조: 큰 원(나의 관계망) ⊃ 분류별 원(가족·학급·직장·친구·모임·기타) ⊃ 소속 그룹 원(내가 속한 실제 그룹)
//       실선 = 서로 수락한 관계, 점선 = 내가 보냈거나 받은 수락 대기 관계(/graph/network?pending=1).

class NebulaCat {
  const NebulaCat(this.label, this.color);
  final String label;
  final Color color;
}

const nebulaCats = {
  'family': NebulaCat('가족', Color(0xFFE26D85)),
  'class': NebulaCat('학급·학교', Color(0xFF4C7FE8)),
  'work': NebulaCat('직장', Color(0xFF2BA57A)),
  'friend': NebulaCat('친구·모임', Color(0xFFE89A2E)),
  'other': NebulaCat('기타', Color(0xFF8B7FD1)),
};
final catKeys = nebulaCats.keys.toList();

/// 그룹 종류(자유 입력) → 분류. 직장을 먼저 본다: "회사 동기"의 '동기'가 학교로 잡히지 않게.
String groupCategory(String? kind) {
  final text = kind ?? '';
  if (RegExp('가족|친척|집안|문중').hasMatch(text)) return 'family';
  if (RegExp('회사|직장|팀|부서|동료|사무|프로젝트').hasMatch(text)) return 'work';
  if (RegExp(r'학교|학급|학과|반$|동창|동기|기수|대학|고교|중학|초등|유치원|학원').hasMatch(text)) return 'class';
  if (RegExp('동호회|모임|클럽|팬|크루|동아리|친구|스터디|교회|성당|절').hasMatch(text)) return 'friend';
  return 'other';
}

class NebulaPerson {
  NebulaPerson({required this.id, required this.idx, required this.name, this.email, this.hop, this.isMe = false, this.pendingOnly = false});
  final String id;
  final int idx;
  String name;
  final String? email;
  final int? hop;
  final bool isMe;
  final bool pendingOnly;
  final deg = {for (final key in catKeys) key: 0};
  int rels = 0;
  final groups = <NebulaGroup>[];
  String primary = 'other';
  NebulaGroup? home;
  int get total => rels;

  // 시뮬레이션 상태
  double x = 0, y = 0, vx = 0, vy = 0, r = 4;
  double? fx, fy;

  /// 마우스를 올리거나 고를 때 점이 커지는 정도(1 = 보통).
  double hs = 1;
}

class NebulaGroup {
  NebulaGroup({required this.id, required this.name, required this.kind, required this.type, this.size, this.synthetic = false});
  final String id;
  final String name;
  final String kind;
  final String type;
  final int? size;
  final bool synthetic;
  final members = <NebulaPerson>[];
  int count = 0;

  // 배치
  double ox = 0, oy = 0, rad = 0, cx = 0, cy = 0, cx0 = 0, cy0 = 0;
}

class NebulaLink {
  NebulaLink(this.source, this.target, this.type, this.label, this.verified, this.outgoing);
  final NebulaPerson source;
  final NebulaPerson target;
  final String type;
  final String label;
  final bool verified;
  final bool? outgoing;
  bool intra = false;
  bool mine = false;
}

class NebulaNeighbor {
  const NebulaNeighbor(this.idx, this.type, this.label, this.verified, this.outgoing);
  final int idx;
  final String type;
  final String label;
  final bool verified;
  final bool? outgoing;
}

class NebulaRegion {
  NebulaRegion(this.type, this.r, this.groups, this.count, this.d);
  final String type;
  final double r;
  final List<NebulaGroup> groups;
  final int count;
  double d;
  double x = 0, y = 0, x0 = 0, y0 = 0;
}

/// /graph/network 응답 → 사람 · 관계 · 그룹 · 배치.
class NebulaModel {
  NebulaModel(Map data, String meId) {
    final index = <String, int>{};
    for (final node in ((data['nodes'] as List?) ?? const []).cast<Map>()) {
      final id = '${node['id']}';
      if (node['type'] != 'person' || index.containsKey(id)) continue;
      index[id] = people.length;
      final isMe = node['isMe'] == true || id == meId;
      people.add(NebulaPerson(
        id: id,
        idx: people.length,
        name: '${node['name'] ?? node['label'] ?? '사용자'}',
        email: node['email'] as String?,
        hop: isMe ? 0 : (node['hop'] as num?)?.toInt(),
        isMe: isMe,
        pendingOnly: node['pendingOnly'] == true,
      ));
    }
    if (!index.containsKey(meId)) {
      index[meId] = people.length;
      people.add(NebulaPerson(id: meId, idx: people.length, name: '나', hop: 0, isMe: true));
    }
    me = people[index[meId]!]..name = '나';

    final groupIndex = <String, int>{};
    for (final node in ((data['nodes'] as List?) ?? const []).cast<Map>()) {
      final id = '${node['id']}';
      if (node['type'] != 'group' || groupIndex.containsKey(id)) continue;
      groupIndex[id] = groups.length;
      groups.add(NebulaGroup(
        id: id,
        name: '${node['name'] ?? node['label'] ?? '그룹'}',
        kind: '${node['kind'] ?? ''}',
        type: groupCategory(node['kind'] as String?),
        size: (node['members'] as num?)?.toInt(),
      ));
    }

    final seen = <String>{};
    for (final edge in ((data['edges'] as List?) ?? const []).cast<Map>()) {
      if (edge['type'] == 'member') {
        final pi = index['${edge['source']}'];
        final gi = groupIndex['${edge['target']}'];
        if (pi == null || gi == null) continue;
        final person = people[pi];
        final group = groups[gi];
        if (person.groups.contains(group)) continue;
        group.members.add(person);
        person.groups.add(group);
        continue;
      }
      if (edge['type'] != 'relation') continue;
      final s = index['${edge['source']}'];
      final t = index['${edge['target']}'];
      if (s == null || t == null || s == t) continue;
      final type = nebulaCats.containsKey(edge['category']) ? '${edge['category']}' : 'other';
      final key = '${math.min(s, t)}-${math.max(s, t)}-$type';
      if (!seen.add(key)) continue;
      final label = '${edge['label'] ?? ''}';
      links.add(NebulaLink(people[s], people[t], type, label.isNotEmpty ? label : nebulaCats[type]!.label, edge['verified'] != false, edge['outgoing'] as bool?));
      for (final p in [people[s], people[t]]) {
        p.deg[type] = p.deg[type]! + 1;
        p.rels += 1;
      }
    }

    // 대표 분류: 관계 수 + 소속 그룹 수가 가장 많은 분류(같으면 catKeys 순서)
    for (final p in people) {
      final score = Map.of(p.deg);
      for (final g in p.groups) {
        score[g.type] = score[g.type]! + 1;
      }
      var best = catKeys.firstWhere((key) => score[key]! > 0, orElse: () => 'other');
      for (final key in catKeys) {
        if (score[key]! > score[best]!) best = key;
      }
      p.primary = best;
    }
    // 배치 기준 그룹(home): 대표 분류와 같은 그룹 중 큰 것 → 아무 그룹 → 분류별 '그룹 없음' 묶음
    final loose = <String, NebulaGroup>{};
    for (final p in people) {
      if (p.isMe) continue;
      final same = p.groups.where((g) => g.type == p.primary).toList()..sort((a, b) => b.members.length - a.members.length);
      p.home = same.firstOrNull ??
          p.groups.firstOrNull ??
          loose.putIfAbsent(p.primary, () => NebulaGroup(id: 'loose:${p.primary}', name: nebulaCats[p.primary]!.label, kind: '', type: p.primary, synthetic: true));
      if (p.home!.synthetic && !p.home!.members.contains(p)) p.home!.members.add(p);
    }
    groups.addAll(loose.values);
    for (final g in groups) {
      g.count = people.where((p) => p.home == g).length;
    }

    adj = [for (final _ in people) <NebulaNeighbor>[]];
    for (final l in links) {
      adj[l.source.idx].add(NebulaNeighbor(l.target.idx, l.type, l.label, l.verified, l.outgoing));
      adj[l.target.idx].add(NebulaNeighbor(l.source.idx, l.type, l.label, l.verified, l.outgoing == null ? null : !l.outgoing!));
    }
    _layout();
  }

  final people = <NebulaPerson>[];
  final links = <NebulaLink>[];
  final groups = <NebulaGroup>[];
  late final NebulaPerson me;
  late final List<List<NebulaNeighbor>> adj;
  late final List<String> presentCats;
  final regions = <String, NebulaRegion>{};
  double bigR = 0;
  late Rect world;

  double get verifiedRatio => links.isEmpty ? 0 : links.where((l) => l.verified).length / links.length;
  NebulaNeighbor? meRel(NebulaPerson p) => adj[me.idx].where((n) => n.idx == p.idx).firstOrNull;
  int mutualCount(NebulaPerson p) {
    final mine = adj[me.idx].map((n) => n.idx).toSet();
    return adj[p.idx].where((n) => mine.contains(n.idx)).length;
  }

  // ---------- 배치: 나를 중심으로 한 원 포장 ----------
  void _layout() {
    var seed = 20261019;
    double rnd() {
      seed = (seed * 1664525 + 1013904223) & 0xFFFFFFFF;
      return seed / 4294967296;
    }

    presentCats = catKeys.where((key) => groups.any((g) => g.type == key && g.count > 0)).toList();
    final angle = <String, double>{};
    for (var i = 0; i < presentCats.length; i++) {
      angle[presentCats[i]] = -math.pi * 3 / 4 + (i * math.pi * 2) / math.max(1, presentCats.length);
    }
    const core = 110.0; // 가운데 '나'를 위한 여백
    final direct = links.where((l) => l.source == me || l.target == me).map((l) => l.source == me ? l.target.idx : l.source.idx).toSet();
    for (final type in presentCats) {
      final gs = groups.where((g) => g.type == type && g.count > 0).toList()..sort((a, b) => b.count - a.count);
      final circles = [for (final g in gs) _Circle(9 + math.sqrt(g.count) * 11)];
      _packSiblings(circles);
      final enc = _enclose(circles);
      for (var i = 0; i < gs.length; i++) {
        gs[i]
          ..ox = circles[i].x - enc.x
          ..oy = circles[i].y - enc.y
          ..rad = circles[i].r;
      }
      // 나와 직접 이어진 사람이 가장 많은 그룹이 가운데(나) 쪽을 향하도록 회전
      int directIn(NebulaGroup g) => g.members.where((p) => direct.contains(p.idx)).length;
      final mine = ([...gs]..sort((a, b) => directIn(b) - directIn(a))).firstOrNull;
      if (mine != null && math.sqrt(mine.ox * mine.ox + mine.oy * mine.oy) > 1) {
        final rot = angle[type]! + math.pi - math.atan2(mine.oy, mine.ox);
        final c = math.cos(rot);
        final s = math.sin(rot);
        for (final g in gs) {
          final ox = g.ox * c - g.oy * s;
          final oy = g.ox * s + g.oy * c;
          g
            ..ox = ox
            ..oy = oy;
        }
      }
      regions[type] = NebulaRegion(type, enc.r + 22, gs, gs.fold(0, (sum, g) => sum + g.count), core + enc.r + 22);
    }
    // 분류별 원끼리 겹치지 않을 때까지 바깥으로 민다
    for (var it = 0, ok = false; !ok && it < 400; it++) {
      ok = true;
      for (var i = 0; i < presentCats.length; i++) {
        for (var j = i + 1; j < presentCats.length; j++) {
          final a = regions[presentCats[i]]!;
          final b = regions[presentCats[j]]!;
          final dx = math.cos(angle[a.type]!) * a.d - math.cos(angle[b.type]!) * b.d;
          final dy = math.sin(angle[a.type]!) * a.d - math.sin(angle[b.type]!) * b.d;
          if (math.sqrt(dx * dx + dy * dy) < a.r + b.r + 40) {
            a.d += 3;
            b.d += 3;
            ok = false;
          }
        }
      }
    }
    bigR = [core + 60, ...presentCats.map((key) => regions[key]!.d + regions[key]!.r)].reduce(math.max) + 40;
    for (final type in presentCats) {
      final rg = regions[type]!;
      rg.d = bigR - 40 - rg.r;
      rg.x = rg.x0 = math.cos(angle[type]!) * rg.d;
      rg.y = rg.y0 = math.sin(angle[type]!) * rg.d;
      for (final g in rg.groups) {
        g.cx = g.cx0 = rg.x + g.ox;
        g.cy = g.cy0 = rg.y + g.oy;
      }
    }
    world = Rect.fromLTRB(-bigR, -bigR - 36, bigR, bigR);
    for (final p in people) {
      if (p.isMe) {
        p
          ..x = 0
          ..y = 0
          ..fx = 0
          ..fy = 0
          ..r = 8;
        continue;
      }
      final home = p.home!;
      final a = rnd() * math.pi * 2;
      final dist = math.sqrt(rnd()) * home.rad * 0.6;
      p.x = home.cx + math.cos(a) * dist;
      p.y = home.cy + math.sin(a) * dist;
      // 그룹 인원이 적으면 크게, 많으면 작게(관계 수에 따라 약간 가감)
      final c = home.count;
      p.r = math.min(8.5, math.max(2.6, ((9 + math.sqrt(c) * 11) * 0.4) / math.sqrt(c))) + math.sqrt(p.total) * 0.22;
    }
    for (final l in links) {
      l.intra = l.source.home != null && l.source.home == l.target.home;
      l.mine = l.source.isMe || l.target.isMe;
    }
  }
}

class _Circle {
  _Circle(this.r);
  final double r;
  double x = 0, y = 0;
}

/// 원들을 겹치지 않게 붙여 놓는다(d3.packSiblings와 같은 목적: 큰 원부터 원점 가까이, 서로 맞닿게).
void _packSiblings(List<_Circle> circles) {
  if (circles.isEmpty) return;
  final placed = <_Circle>[circles.first..x = 0..y = 0];
  for (final c in circles.skip(1)) {
    double? bestX, bestY, bestD;
    bool free(double x, double y) => placed.every((o) => math.sqrt((o.x - x) * (o.x - x) + (o.y - y) * (o.y - y)) >= o.r + c.r - 1e-6);
    void consider(double x, double y) {
      if (!free(x, y)) return;
      final d = x * x + y * y;
      if (bestD == null || d < bestD!) {
        bestX = x;
        bestY = y;
        bestD = d;
      }
    }

    // 놓인 원 하나에 닿는 자리(여러 각도)와 두 원에 동시에 닿는 자리를 모두 본다.
    for (final a in placed) {
      for (var k = 0; k < 24; k++) {
        final t = k * math.pi / 12;
        consider(a.x + math.cos(t) * (a.r + c.r), a.y + math.sin(t) * (a.r + c.r));
      }
      for (final b in placed) {
        if (identical(a, b)) continue;
        final ra = a.r + c.r;
        final rb = b.r + c.r;
        final dx = b.x - a.x;
        final dy = b.y - a.y;
        final d = math.sqrt(dx * dx + dy * dy);
        if (d == 0 || d > ra + rb || d < (ra - rb).abs()) continue;
        final along = (ra * ra - rb * rb + d * d) / (2 * d);
        final h = math.sqrt(math.max(0, ra * ra - along * along));
        final mx = a.x + dx * along / d;
        final my = a.y + dy * along / d;
        consider(mx + dy * h / d, my - dx * h / d);
        consider(mx - dy * h / d, my + dx * h / d);
      }
    }
    c
      ..x = bestX ?? 0
      ..y = bestY ?? 0;
    placed.add(c);
  }
}

/// 모든 원을 감싸는 원(중심은 원들의 경계 상자 가운데에서 조금씩 좁혀 찾는다).
({double x, double y, double r}) _enclose(List<_Circle> circles) {
  if (circles.isEmpty) return (x: 0, y: 0, r: 0);
  double radiusAt(double x, double y) => circles.map((c) => math.sqrt((c.x - x) * (c.x - x) + (c.y - y) * (c.y - y)) + c.r).reduce(math.max);
  var x = (circles.map((c) => c.x - c.r).reduce(math.min) + circles.map((c) => c.x + c.r).reduce(math.max)) / 2;
  var y = (circles.map((c) => c.y - c.r).reduce(math.min) + circles.map((c) => c.y + c.r).reduce(math.max)) / 2;
  var r = radiusAt(x, y);
  var step = r / 2;
  while (step > 0.05) {
    var moved = false;
    for (final (dx, dy) in [(1.0, 0.0), (-1.0, 0.0), (0.0, 1.0), (0.0, -1.0)]) {
      final nr = radiusAt(x + dx * step, y + dy * step);
      if (nr < r) {
        x += dx * step;
        y += dy * step;
        r = nr;
        moved = true;
      }
    }
    if (!moved) step /= 2;
  }
  return (x: x, y: y, r: r);
}

/// d3-force와 같은 방식의 힘 시뮬레이션(관계선 · 밀어내기 · 그룹 중심으로 당기기 · 겹침 방지).
class NebulaSimulation {
  NebulaSimulation(this.model) {
    final count = List.filled(model.people.length, 0);
    for (final l in model.links) {
      count[l.source.idx] += 1;
      count[l.target.idx] += 1;
    }
    _bias = [for (final l in model.links) count[l.source.idx] / (count[l.source.idx] + count[l.target.idx])];
  }

  final NebulaModel model;
  late final List<double> _bias;
  double alpha = 1;
  double alphaTarget = 0;
  static const alphaMin = 0.001;
  static const alphaDecay = 0.03;
  static const velocityDecay = 0.4;

  bool get running => alpha >= alphaMin || alphaTarget > 0;

  void restart(double value) => alpha = value;

  void tick([int times = 1]) {
    for (var n = 0; n < times; n++) {
      alpha += (alphaTarget - alpha) * alphaDecay;
      _links();
      _charge();
      _center();
      _collide();
      _collide();
      for (final p in model.people) {
        if (p.fx != null) {
          p
            ..x = p.fx!
            ..vx = 0;
        } else {
          p.vx *= 1 - velocityDecay;
          p.x += p.vx;
        }
        if (p.fy != null) {
          p
            ..y = p.fy!
            ..vy = 0;
        } else {
          p.vy *= 1 - velocityDecay;
          p.y += p.vy;
        }
      }
    }
  }

  void _links() {
    final links = model.links;
    for (var i = 0; i < links.length; i++) {
      final l = links[i];
      final s = l.source;
      final t = l.target;
      final distance = l.intra ? (l.type == 'family' ? 8.0 : 14.0) : 60.0;
      final strength = l.intra ? (l.type == 'family' ? 0.7 : 0.22) : 0.002;
      var x = t.x + t.vx - s.x - s.vx;
      var y = t.y + t.vy - s.y - s.vy;
      if (x == 0 && y == 0) {
        x = 1e-6;
        y = 1e-6;
      }
      var len = math.sqrt(x * x + y * y);
      len = (len - distance) / len * alpha * strength;
      x *= len;
      y *= len;
      final b = _bias[i];
      t.vx -= x * b;
      t.vy -= y * b;
      s.vx += x * (1 - b);
      s.vy += y * (1 - b);
    }
  }

  /// 칸 나누기: 가까운 점끼리만 계산한다(밀어내기 70, 겹침 확인).
  Map<int, List<NebulaPerson>> _grid(double cell, {bool predicted = false}) {
    final grid = <int, List<NebulaPerson>>{};
    for (final p in model.people) {
      final x = predicted ? p.x + p.vx : p.x;
      final y = predicted ? p.y + p.vy : p.y;
      grid.putIfAbsent(_key((x / cell).floor(), (y / cell).floor()), () => []).add(p);
    }
    return grid;
  }

  static int _key(int gx, int gy) => (gx + 32768) * 65536 + (gy + 32768);

  void _charge() {
    const strength = -9.0;
    const maxDistance = 70.0;
    final grid = _grid(maxDistance);
    for (final p in model.people) {
      final gx = (p.x / maxDistance).floor();
      final gy = (p.y / maxDistance).floor();
      for (var dx = -1; dx <= 1; dx++) {
        for (var dy = -1; dy <= 1; dy++) {
          for (final o in grid[_key(gx + dx, gy + dy)] ?? const <NebulaPerson>[]) {
            if (identical(o, p)) continue;
            var x = o.x - p.x;
            var y = o.y - p.y;
            var l = x * x + y * y;
            if (l >= maxDistance * maxDistance) continue;
            if (x == 0) {
              x = (p.idx - o.idx) * 1e-6;
              l += x * x;
            }
            if (l < 1) l = math.sqrt(l);
            p.vx += x * strength * alpha / l;
            p.vy += y * strength * alpha / l;
          }
        }
      }
    }
  }

  void _center() {
    const strength = 0.12;
    for (final p in model.people) {
      final home = p.home;
      p.vx += ((home?.cx ?? 0) - p.x) * strength * alpha;
      p.vy += ((home?.cy ?? 0) - p.y) * strength * alpha;
    }
  }

  void _collide() {
    final maxR = model.people.fold<double>(0, (m, p) => math.max(m, p.r + 1));
    final cell = math.max(1.0, maxR * 2);
    final grid = _grid(cell, predicted: true);
    for (final p in model.people) {
      final ri = p.r + 1;
      final xi = p.x + p.vx;
      final yi = p.y + p.vy;
      final gx = (xi / cell).floor();
      final gy = (yi / cell).floor();
      for (var dx = -1; dx <= 1; dx++) {
        for (var dy = -1; dy <= 1; dy++) {
          for (final o in grid[_key(gx + dx, gy + dy)] ?? const <NebulaPerson>[]) {
            if (o.idx <= p.idx) continue;
            final rj = o.r + 1;
            final r = ri + rj;
            var x = xi - o.x - o.vx;
            var y = yi - o.y - o.vy;
            var l = x * x + y * y;
            if (l >= r * r) continue;
            if (x == 0) {
              x = 1e-6;
              l += x * x;
            }
            l = math.sqrt(l);
            l = (r - l) / l;
            x *= l;
            y *= l;
            final share = (rj * rj) / (ri * ri + rj * rj);
            p.vx += x * share;
            p.vy += y * share;
            o.vx -= x * (1 - share);
            o.vy -= y * (1 - share);
          }
        }
      }
    }
  }

  /// (x, y)에서 radius 안의 가장 가까운 사람.
  NebulaPerson? find(double x, double y, double radius) {
    NebulaPerson? best;
    var bestD = radius * radius;
    for (final p in model.people) {
      final d = (p.x - x) * (p.x - x) + (p.y - y) * (p.y - y);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    return best;
  }
}
