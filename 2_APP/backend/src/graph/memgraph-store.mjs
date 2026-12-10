// Memgraph 그래프 저장소(Bolt + Cypher). Neo4j와 같은 쿼리 언어를 쓴다.
//
// 그래프 모델
//   (:Person {id, name})                      활성 사용자
//   (:Group  {id, name, kind})                사용자가 만든 그룹(개수 제한 없음)
//   (:Person)-[:RELATES {id, edge:'relation', status, category, subtype, rel, weight}]->(:Person)
//   (:Person)-[:MEMBER_OF {id, edge:'member', status, role}]->(:Group)
// 원본은 SQLite이며 여기에는 상호 확인(confirmed)된 관계·소속만 투영한다.
// 너비 우선 탐색은 Memgraph 확장 문법(*BFS)을 쓴다. Neo4j로 옮길 때는 이 부분만 표준 가변 길이 패턴으로 바꾸면 된다.
import neo4j from "neo4j-driver";
import { RELATION_CATEGORIES, weightedPath } from "./model.mjs";

const BATCH = 5000;

// 탐색 깊이·분류는 Memgraph 확장 문법 안에 들어가므로, 검증된 값만 문자열로 넣는다.
function categoryFilter(categories) {
  const valid = categories.filter((category) => RELATION_CATEGORIES.includes(category));
  return valid.length ? `e.category IN [${valid.map((category) => `'${category}'`).join(", ")}]` : "true";
}
const UUID = /^[0-9a-f-]{36}$/u;
// 그룹은 요청한 사람이 속한 그룹만 지난다(검증된 UUID만 쿼리에 넣는다).
function groupFilter(allowedGroups) {
  const ids = allowedGroups.filter((id) => UUID.test(id));
  return ids.length ? `(n.kind IS NULL OR n.id IN [${ids.map((id) => `'${id}'`).join(", ")}])` : "n.kind IS NULL";
}
const safeDepth = (depth) => {
  if (!Number.isInteger(depth) || depth < 1 || depth > 100) throw new Error("invalid depth");
  return depth;
};

export function createMemgraphStore({ url, user = "", password = "" }) {
  const driver = neo4j.driver(url, neo4j.auth.basic(user, password), {
    disableLosslessIntegers: true,
    connectionTimeout: 3000,
    maxConnectionPoolSize: 20,
  });

  async function read(query, params = {}) {
    const session = driver.session({ defaultAccessMode: neo4j.session.READ });
    try {
      return (await session.run(query, params)).records.map((record) => record.toObject());
    } finally {
      await session.close();
    }
  }

  async function write(work) {
    const session = driver.session({ defaultAccessMode: neo4j.session.WRITE });
    try {
      return await session.executeWrite(work);
    } finally {
      await session.close();
    }
  }

  async function autoCommit(query) {
    const session = driver.session();
    try { await session.run(query); } finally { await session.close(); }
  }

  const createRelations = (tx, relations) => tx.run(`UNWIND $relations AS r
    MATCH (a:Person {id: r.from}), (b:Person {id: r.to})
    CREATE (a)-[:RELATES {id: r.id, edge: 'relation', status: 'confirmed', category: r.category, subtype: r.subtype, rel: r.rel, weight: r.weight}]->(b)`, { relations });
  const createMemberships = (tx, memberships) => tx.run(`UNWIND $memberships AS m
    MATCH (a:Person {id: m.userId}), (g:Group {id: m.groupId})
    CREATE (a)-[:MEMBER_OF {id: m.id, edge: 'member', status: 'confirmed', role: m.role}]->(g)`, { memberships });

  return {
    name: "memgraph",

    async close() { await driver.close(); },

    async ping() { await read("RETURN 1 AS ok"); },

    // 전체 재구성: 시작할 때, 그리고 증분 동기화가 실패한 뒤 복구할 때 쓴다.
    async rebuild({ people, groups, relations, memberships }) {
      for (const query of ["CREATE INDEX ON :Person(id)", "CREATE INDEX ON :Group(id)"]) {
        try { await autoCommit(query); } catch { /* 이미 있는 색인은 무시 */ }
      }
      await write((tx) => tx.run("MATCH (n) DETACH DELETE n"));
      const inBatches = async (list, fn) => {
        for (let index = 0; index < list.length; index += BATCH) await write((tx) => fn(tx, list.slice(index, index + BATCH)));
      };
      await inBatches(people, (tx, batch) => tx.run("UNWIND $people AS p CREATE (:Person {id: p.id, name: p.name})", { people: batch }));
      await inBatches(groups, (tx, batch) => tx.run("UNWIND $groups AS g CREATE (:Group {id: g.id, name: g.name, kind: g.kind})", { groups: batch }));
      await inBatches(relations, createRelations);
      await inBatches(memberships, createMemberships);
    },

    async upsertPerson(person) {
      await write((tx) => tx.run("MERGE (p:Person {id: $id}) SET p.name = $name", person));
    },

    async removePerson(id) {
      await write((tx) => tx.run("MATCH (p:Person {id: $id}) DETACH DELETE p", { id }));
    },

    // 두 사람 사이의 관계선을 원본 상태로 바꿔 끼운다.
    async replacePair(a, b, relations) {
      await write(async (tx) => {
        await tx.run("MATCH (:Person {id: $a})-[e:RELATES]-(:Person {id: $b}) DELETE e", { a, b });
        if (relations.length) await createRelations(tx, relations);
      });
    },

    async replaceGroup(groupId, group, memberships) {
      await write(async (tx) => {
        await tx.run("MATCH (g:Group {id: $groupId}) DETACH DELETE g", { groupId });
        if (!group) return;
        await tx.run("CREATE (:Group {id: $id, name: $name, kind: $kind})", group);
        if (memberships.length) await createMemberships(tx, memberships);
      });
    },

    async layers(startId, { depth, categories }) {
      const rows = await read(`MATCH (s:Person {id: $start})
        MATCH p = (s)-[:RELATES *BFS ..${safeDepth(depth)} (e, n | e.status = 'confirmed' AND ${categoryFilter(categories)})]->(x:Person)
        RETURN x.id AS id, size(relationships(p)) AS hop`, { start: startId });
      const layers = new Map();
      for (const row of rows) {
        if (!layers.has(row.hop)) layers.set(row.hop, []);
        layers.get(row.hop).push(row.id);
      }
      return [...layers].sort(([a], [b]) => a - b).map(([hop, ids]) => ({ hop, ids }));
    },

    async network(startId, { depth, categories, viaGroups, maxNodes, allowedGroups = [] }) {
      const types = viaGroups ? "RELATES|MEMBER_OF" : "RELATES";
      const filter = `e.status = 'confirmed' AND ((e.edge = 'member' AND ${groupFilter(allowedGroups)}) OR (e.edge = 'relation' AND ${categoryFilter(categories)}))`;
      const reached = await read(`MATCH (s:Person {id: $start})
        MATCH p = (s)-[:${types} *BFS ..${safeDepth(depth)} (e, n | ${filter})]-(x)
        RETURN x.id AS id, CASE WHEN x:Group THEN 'group' ELSE 'person' END AS type, size(relationships(p)) AS hop
        ORDER BY hop LIMIT $limit`, { start: startId, limit: neo4j.int(maxNodes - 1) });
      const nodes = [{ id: startId, type: "person", hop: 0 }, ...reached];
      const people = nodes.filter((node) => node.type === "person").map((node) => node.id);
      const groups = nodes.filter((node) => node.type === "group").map((node) => node.id);
      const relationRows = await read(`MATCH (a:Person)-[e:RELATES]->(b:Person)
        WHERE a.id IN $people AND b.id IN $people AND e.status = 'confirmed' AND ${categoryFilter(categories)}
        RETURN e.id AS id, a.id AS source, b.id AS target, e.category AS category, e.subtype AS subtype, e.rel AS rel, e.weight AS weight`, { people });
      const memberRows = viaGroups && groups.length ? await read(`MATCH (a:Person)-[e:MEMBER_OF]->(g:Group)
        WHERE a.id IN $people AND g.id IN $groups AND e.status = 'confirmed'
        RETURN e.id AS id, a.id AS source, g.id AS target, e.role AS role`, { people, groups }) : [];
      return {
        nodes,
        edges: [
          ...relationRows.map((row) => ({ type: "relation", ...row, subtype: row.subtype ?? null, rel: row.rel ?? null })),
          ...memberRows.map((row) => ({ type: "member", ...row, role: row.role ?? null })),
        ],
        truncated: reached.length >= maxNodes - 1,
      };
    },

    async shortestPath(fromId, toId, { depth, categories }) {
      if (fromId === toId) return { nodes: [fromId], edges: [] };
      const [row] = await read(`MATCH (a:Person {id: $from}), (b:Person {id: $to})
        MATCH p = (a)-[:RELATES *BFS ..${safeDepth(depth)} (e, n | e.status = 'confirmed' AND ${categoryFilter(categories)})]->(b)
        RETURN [x IN nodes(p) | x.id] AS nodes,
          [r IN relationships(p) | {from: startNode(r).id, to: endNode(r).id, category: r.category, subtype: r.subtype, rel: r.rel}] AS edges
        LIMIT 1`, { from: fromId, to: toId });
      return row ? { nodes: row.nodes, edges: row.edges.map((edge) => ({ ...edge, subtype: edge.subtype ?? null, rel: edge.rel ?? null })) } : null;
    },

    // 촌수: Memgraph 너비 우선 탐색으로 가족 관계선만 모은 뒤, 그 부분 그래프에서 가중 최단 경로를 계산한다.
    // (*WSHORTEST는 끝점을 고정하면 기대와 다른 경로를 돌려줘 쓰지 않는다. 계산은 SQLite 저장소와 같은 함수다.)
    async kinship(fromId, toId, { depth, maxNodes }) {
      if (fromId === toId) return { degree: 0, nodes: [fromId], edges: [] };
      const family = await this.network(fromId, { depth, categories: ["family"], viaGroups: false, maxNodes, allowedGroups: [] });
      if (!family.nodes.some((node) => node.id === toId)) return null;
      const edges = family.edges.filter((edge) => edge.type === "relation")
        .map((edge) => ({ from: edge.source, to: edge.target, category: edge.category, subtype: edge.subtype, rel: edge.rel, weight: edge.weight }));
      return weightedPath(edges, fromId, toId, depth);
    },

    async status() {
      const [counts] = await read(`OPTIONAL MATCH (p:Person) WITH count(p) AS people
        OPTIONAL MATCH (g:Group) WITH people, count(g) AS groups
        OPTIONAL MATCH ()-[r:RELATES]->() WITH people, groups, count(r) AS relations
        OPTIONAL MATCH ()-[m:MEMBER_OF]->() RETURN people, groups, relations, count(m) AS memberships`);
      return { store: "memgraph", ...counts };
    },
  };
}
