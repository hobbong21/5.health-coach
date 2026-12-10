// SQLite 대체 그래프 저장소. Memgraph 주소(GPASS_GRAPH_URL)가 없거나 연결·동기화가 실패했을 때 쓴다.
// Memgraph 저장소와 같은 함수·같은 결과 모양을 돌려주며, 원본 표(relations, group_members)를 직접 탐색한다.
import { edgeWeight, parseMeta, weightedPath } from "./model.mjs";

const CHUNK = 500;

function chunks(list) {
  const out = [];
  for (let index = 0; index < list.length; index += CHUNK) out.push(list.slice(index, index + CHUNK));
  return out;
}
const marks = (list) => list.map(() => "?").join(",");

export function createSqliteGraphStore(database) {
  // 확인된(상호 수락된) 관계만 따라간다. 탈퇴·정지 계정으로는 이어지지 않는다.
  function relationEdges(fromIds, categories) {
    const rows = [];
    for (const part of chunks(fromIds)) {
      rows.push(...database.prepare(`SELECT r.id, r.from_user_id, r.to_user_id, r.kind, r.subtype, r.meta FROM relations r
        JOIN users u ON u.id = r.to_user_id AND u.status = 'active'
        WHERE r.status = 'confirmed' AND r.from_user_id IN (${marks(part)})
        ${categories.length ? `AND r.kind IN (${marks(categories)})` : ""}`).all(...part, ...categories));
    }
    return rows;
  }

  function membershipsOfPeople(personIds) {
    const rows = [];
    for (const part of chunks(personIds)) {
      rows.push(...database.prepare(`SELECT group_id, user_id, role FROM group_members
        WHERE status = 'confirmed' AND user_id IN (${marks(part)})`).all(...part));
    }
    return rows;
  }

  function membershipsOfGroups(groupIds) {
    const rows = [];
    for (const part of chunks(groupIds)) {
      rows.push(...database.prepare(`SELECT gm.group_id, gm.user_id, gm.role FROM group_members gm
        JOIN users u ON u.id = gm.user_id AND u.status = 'active'
        WHERE gm.status = 'confirmed' AND gm.group_id IN (${marks(part)})`).all(...part));
    }
    return rows;
  }

  // 너비 우선 탐색. 노드 키는 "p:<사용자>" 또는 "g:<그룹>"이고, 그룹을 거치면 사람→그룹→사람이 2단계다.
  // 그룹은 요청한 사람이 속한 그룹(allowedGroups)만 지난다. 남의 그룹 이름·구성원이 드러나지 않게 하기 위해서다.
  function bfs(startId, { depth, categories, viaGroups, maxNodes, allowedGroups = [] }) {
    const allowed = new Set(allowedGroups);
    const hops = new Map([[`p:${startId}`, 0]]);
    let frontier = [`p:${startId}`];
    let truncated = false;
    for (let hop = 1; hop <= depth && frontier.length && !truncated; hop += 1) {
      const people = frontier.filter((key) => key.startsWith("p:")).map((key) => key.slice(2));
      const groups = frontier.filter((key) => key.startsWith("g:")).map((key) => key.slice(2));
      const next = [];
      const visit = (key) => {
        if (hops.has(key)) return;
        if (hops.size >= maxNodes) { truncated = true; return; }
        hops.set(key, hop);
        next.push(key);
      };
      if (people.length) relationEdges(people, categories).forEach((row) => visit(`p:${row.to_user_id}`));
      if (viaGroups && people.length) membershipsOfPeople(people).forEach((row) => { if (allowed.has(row.group_id)) visit(`g:${row.group_id}`); });
      if (viaGroups && groups.length) membershipsOfGroups(groups).forEach((row) => visit(`p:${row.user_id}`));
      frontier = next;
    }
    return { hops, truncated };
  }

  return {
    name: "sqlite",

    async layers(startId, options) {
      const { hops } = bfs(startId, { ...options, viaGroups: false });
      const layers = new Map();
      for (const [key, hop] of hops) {
        if (hop === 0) continue;
        if (!layers.has(hop)) layers.set(hop, []);
        layers.get(hop).push(key.slice(2));
      }
      return [...layers].sort(([a], [b]) => a - b).map(([hop, ids]) => ({ hop, ids }));
    },

    async network(startId, options) {
      const { hops, truncated } = bfs(startId, options);
      const people = [...hops.keys()].filter((key) => key.startsWith("p:")).map((key) => key.slice(2));
      const groups = [...hops.keys()].filter((key) => key.startsWith("g:")).map((key) => key.slice(2));
      const peopleSet = new Set(people);
      const groupSet = new Set(groups);
      const edges = [];
      // 방문한 사람들 사이의 확인된 관계를 모두 그린다(탐색 트리에 쓰인 선만이 아님).
      for (const row of relationEdges(people, options.categories)) {
        if (!peopleSet.has(row.to_user_id)) continue;
        const meta = parseMeta(row.meta);
        edges.push({ id: row.id, type: "relation", source: row.from_user_id, target: row.to_user_id, category: row.kind, subtype: row.subtype, rel: meta?.rel ?? null, weight: edgeWeight(row) });
      }
      if (options.viaGroups && groups.length) {
        for (const row of membershipsOfGroups(groups)) {
          if (peopleSet.has(row.user_id) && groupSet.has(row.group_id))
            edges.push({ id: `m:${row.group_id}:${row.user_id}`, type: "member", source: row.user_id, target: row.group_id, role: row.role });
        }
      }
      return {
        nodes: [...hops].map(([key, hop]) => ({ id: key.slice(2), type: key.startsWith("p:") ? "person" : "group", hop })),
        edges,
        truncated,
      };
    },

    async shortestPath(fromId, toId, { depth, categories }) {
      if (fromId === toId) return { nodes: [fromId], edges: [] };
      const parents = new Map([[fromId, null]]);
      let frontier = [fromId];
      for (let hop = 1; hop <= depth && frontier.length && !parents.has(toId); hop += 1) {
        const next = [];
        for (const row of relationEdges(frontier, categories)) {
          if (parents.has(row.to_user_id)) continue;
          parents.set(row.to_user_id, row);
          next.push(row.to_user_id);
        }
        frontier = next;
      }
      if (!parents.has(toId)) return null;
      const edges = [];
      for (let current = toId; parents.get(current); current = parents.get(current).from_user_id) {
        const row = parents.get(current);
        edges.unshift({ from: row.from_user_id, to: row.to_user_id, category: row.kind, subtype: row.subtype, rel: parseMeta(row.meta)?.rel ?? null });
      }
      return { nodes: [fromId, ...edges.map((edge) => edge.to)], edges };
    },

    // 촌수: 가족 관계만 너비 우선으로 모은 뒤 가중 최단 경로를 계산한다(Memgraph 저장소와 같은 함수).
    async kinship(fromId, toId, { depth, maxNodes }) {
      if (fromId === toId) return { degree: 0, nodes: [fromId], edges: [] };
      const family = await this.network(fromId, { depth, categories: ["family"], viaGroups: false, maxNodes, allowedGroups: [] });
      if (!family.nodes.some((node) => node.id === toId)) return null;
      const edges = family.edges.filter((edge) => edge.type === "relation")
        .map((edge) => ({ from: edge.source, to: edge.target, category: edge.category, subtype: edge.subtype, rel: edge.rel, weight: edge.weight }));
      return weightedPath(edges, fromId, toId, depth);
    },

    async status() {
      const count = (sql) => database.prepare(sql).get().count;
      return {
        store: "sqlite",
        people: count("SELECT COUNT(*) AS count FROM users WHERE status = 'active'"),
        groups: count("SELECT COUNT(*) AS count FROM groups"),
        relations: count("SELECT COUNT(*) AS count FROM relations WHERE status = 'confirmed'"),
        memberships: count("SELECT COUNT(*) AS count FROM group_members WHERE status = 'confirmed'"),
      };
    },
  };
}
