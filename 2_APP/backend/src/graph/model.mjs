// 관계 그래프의 공통 규칙: 분류, 촌수 가중치, 탐색 상한.
// SQLite 대체 저장소와 Memgraph 저장소가 같은 규칙을 쓰도록 여기 한 곳에 둔다.

export const RELATION_CATEGORIES = ["family", "friend", "class", "work", "other"];
export const CATEGORY_LABELS = { family: "가족", friend: "친구·모임", class: "학급", work: "직장", other: "기타" };

// 가족 관계의 촌수(민법 기준). 배우자는 무촌(0), 인척은 배우자를 거친 촌수.
// 경로의 가중치 합이 두 사람의 촌수가 된다: 나→아버지(1)→큰아버지(형제 2) = 3촌.
export const FAMILY_DEGREE = {
  parents: 1, children: 1,
  grandparents: 2, grandchildren: 2,
  siblings: 2,
  "aunts-uncles": 3, "nieces-nephews": 3,
  cousins: 4,
  spouse: 0,
  "parents-in-law": 1, "children-in-law": 1, "siblings-in-law": 2,
};

const readInt = (name, fallback, min, max) => {
  const value = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isInteger(value) ? Math.min(Math.max(value, min), max) : fallback;
};

// 깊이와 결과 수에는 논리적 제한이 없고, 서버 보호용 상한만 설정값으로 둔다.
export const GRAPH_LIMITS = {
  maxDepth: readInt("GPASS_GRAPH_MAX_DEPTH", 20, 1, 100),
  maxNodes: readInt("GPASS_GRAPH_MAX_NODES", 2000, 10, 50_000),
};

export function clampDepth(value, fallback) {
  const depth = Number.parseInt(String(value ?? ""), 10);
  if (Number.isNaN(depth)) return Math.min(fallback, GRAPH_LIMITS.maxDepth);
  return Math.min(Math.max(depth, 1), GRAPH_LIMITS.maxDepth);
}

export function parseMeta(value) {
  try { return value ? JSON.parse(value) : null; } catch { return null; }
}

// 촌수 탐색 비용 = 촌수 + 아주 작은 단계 비용.
// 배우자(0촌) 왕복 같은 0 비용 순환을 막고, 촌수가 같으면 단계가 적은 경로를 고르게 한다. 실제 촌수는 가중치 합으로 따로 센다.
export const HOP_COST = 0.001;

// 관계 한 줄(relations 행)의 촌수 가중치. 가족이 아니면 1단계로 센다.
export function edgeWeight(row) {
  if (row.kind !== "family") return 1;
  const meta = typeof row.meta === "string" ? parseMeta(row.meta) : row.meta;
  if (Number.isInteger(meta?.degree)) return meta.degree;
  return FAMILY_DEGREE[row.subtype] ?? 1;
}

// 관계 세부 종류(subtype)의 한국어 이름. 사용자가 정한 호칭(meta.rel)이 없을 때 쓴다.
export const SUBTYPE_LABELS = {
  grandparents: "조부모", parents: "부모", "parents-in-law": "배우자의 부모", "aunts-uncles": "삼촌·고모·이모",
  spouse: "배우자", siblings: "형제자매", "siblings-in-law": "형제자매의 배우자", cousins: "사촌",
  children: "자녀", "children-in-law": "자녀의 배우자", "nieces-nephews": "조카", grandchildren: "손주",
  teacher: "선생님", student: "학생", parent: "학부모", 1: "모임원",
};

// 촌수 계산(가중 최단 경로, 다익스트라). edges는 {from, to, weight, ...} 방향 있는 관계선 목록.
// 비용은 촌수 + 단계 비용(HOP_COST)이라 0촌 순환이 생기지 않고, 결과 촌수는 실제 가중치 합이다.
export function weightedPath(edges, fromId, toId, maxHops) {
  if (fromId === toId) return { degree: 0, nodes: [fromId], edges: [] };
  const outgoing = new Map();
  for (const edge of edges) {
    if (!outgoing.has(edge.from)) outgoing.set(edge.from, []);
    outgoing.get(edge.from).push(edge);
  }
  const best = new Map([[fromId, { cost: 0, hops: 0, via: null }]]);
  const done = new Set();
  for (;;) {
    let current = null;
    for (const [id, entry] of best) if (!done.has(id) && (current === null || entry.cost < best.get(current).cost)) current = id;
    if (current === null) return null;
    if (current === toId) break;
    done.add(current);
    const here = best.get(current);
    if (here.hops >= maxHops) continue;
    for (const edge of outgoing.get(current) ?? []) {
      const cost = here.cost + edge.weight + HOP_COST;
      const known = best.get(edge.to);
      if (!done.has(edge.to) && (!known || cost < known.cost)) best.set(edge.to, { cost, hops: here.hops + 1, via: edge });
    }
  }
  const path = [];
  for (let id = toId; best.get(id).via; id = best.get(id).via.from) path.unshift(best.get(id).via);
  return { degree: path.reduce((sum, edge) => sum + edge.weight, 0), nodes: [fromId, ...path.map((edge) => edge.to)], edges: path };
}
