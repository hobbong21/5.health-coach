// 관계 그래프 진입점.
// - GPASS_GRAPH_URL(예: bolt://memgraph:7687)이 있으면 Memgraph로 탐색하고, 없으면 SQLite 대체 저장소를 쓴다.
// - 원본은 항상 SQLite다. 쓰기가 끝난 뒤 바뀐 부분만 Memgraph에 투영(증분 동기화)한다.
// - 동기화나 조회가 실패하면 "dirty"로 표시하고 읽기를 SQLite로 돌린 뒤, 백그라운드에서 전체 재구성을 다시 시도한다.
//   그래서 Memgraph가 잠시 멈춰도 결과가 틀리지 않고 느려질 뿐이다.
import { database } from "../db/database.mjs";
import { createMemgraphStore } from "./memgraph-store.mjs";
import { edgeWeight, GRAPH_LIMITS, parseMeta } from "./model.mjs";
import { createSqliteGraphStore } from "./sqlite-store.mjs";

const sqliteStore = createSqliteGraphStore(database);
const memgraph = process.env.GPASS_GRAPH_URL
  ? createMemgraphStore({ url: process.env.GPASS_GRAPH_URL, user: process.env.GPASS_GRAPH_USER ?? "", password: process.env.GPASS_GRAPH_PASSWORD ?? "" })
  : null;

const state = { dirty: Boolean(memgraph), lastSyncAt: null, lastError: null, rebuilds: 0 };
let queue = Promise.resolve();
let changeSeq = 0;
let retryTimer = null;
let retryDelay = 5_000;

// Memgraph 쓰기는 한 줄로 세워 순서가 뒤바뀌지 않게 한다.
const enqueue = (work) => {
  queue = queue.then(work, work);
  return queue;
};

const relationRows = (where, params) => database.prepare(`SELECT r.id, r.from_user_id, r.to_user_id, r.kind, r.subtype, r.meta FROM relations r
  JOIN users a ON a.id = r.from_user_id AND a.status = 'active'
  JOIN users b ON b.id = r.to_user_id AND b.status = 'active'
  WHERE r.status = 'confirmed' ${where}`).all(...params)
  .map((row) => ({ id: row.id, from: row.from_user_id, to: row.to_user_id, category: row.kind, subtype: row.subtype ?? null, rel: parseMeta(row.meta)?.rel ?? null, weight: edgeWeight(row) }));

const membershipRows = (where, params) => database.prepare(`SELECT gm.id, gm.group_id, gm.user_id, gm.role FROM group_members gm
  JOIN users u ON u.id = gm.user_id AND u.status = 'active'
  WHERE gm.status = 'confirmed' ${where}`).all(...params)
  .map((row) => ({ id: row.id, groupId: row.group_id, userId: row.user_id, role: row.role ?? null }));

function snapshot() {
  return {
    people: database.prepare("SELECT id, display_name AS name FROM users WHERE status = 'active'").all(),
    groups: database.prepare("SELECT id, name, kind FROM groups").all(),
    relations: relationRows("", []),
    memberships: membershipRows("", []),
  };
}

function markDirty(error) {
  state.dirty = true;
  state.lastError = String(error?.message ?? error);
  scheduleRebuild();
}

function scheduleRebuild() {
  if (!memgraph || retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    rebuild().catch(() => {});
  }, retryDelay);
  retryTimer.unref();
  retryDelay = Math.min(retryDelay * 2, 5 * 60_000);
}

async function rebuild() {
  if (!memgraph) return;
  await enqueue(async () => {
    // 재구성 도중 들어온 변경이 빠지지 않도록, 변경 번호가 그대로일 때까지 반복한다.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const seq = changeSeq;
      await memgraph.rebuild(snapshot());
      if (seq === changeSeq) {
        state.dirty = false;
        state.lastError = null;
        state.lastSyncAt = new Date().toISOString();
        state.rebuilds += 1;
        retryDelay = 5_000;
        return;
      }
    }
    throw new Error("graph changed too often during rebuild");
  }).catch((error) => {
    markDirty(error);
    throw error;
  });
}

// 증분 동기화: dirty 상태면 어차피 전체 재구성이 예약되어 있으므로 건너뛴다.
function sync(work) {
  changeSeq += 1;
  if (!memgraph) return Promise.resolve();
  if (state.dirty) { scheduleRebuild(); return Promise.resolve(); }
  return enqueue(async () => {
    try {
      await work();
      state.lastSyncAt = new Date().toISOString();
    } catch (error) {
      markDirty(error);
    }
  });
}

async function readWith(operation) {
  if (memgraph && !state.dirty) {
    try {
      return await operation(memgraph);
    } catch (error) {
      markDirty(error);
    }
  }
  return operation(sqliteStore);
}

const withLimits = (options = {}) => ({
  depth: options.depth ?? GRAPH_LIMITS.maxDepth,
  categories: options.categories ?? [],
  viaGroups: Boolean(options.viaGroups),
  maxNodes: Math.min(options.maxNodes ?? GRAPH_LIMITS.maxNodes, GRAPH_LIMITS.maxNodes),
  allowedGroups: options.allowedGroups ?? [],
});

export const graph = {
  limits: GRAPH_LIMITS,

  async start() {
    if (!memgraph) return;
    try {
      await memgraph.ping();
      await rebuild();
    } catch (error) {
      markDirty(error);
      process.stderr.write(`[graph] Memgraph 사용 불가, SQLite로 대체: ${state.lastError}\n`);
    }
  },

  async close() {
    clearTimeout(retryTimer);
    await queue.catch(() => {});
    await memgraph?.close();
  },

  rebuild,

  // ----- 동기화(원본 SQLite에 쓴 직후 호출) -----
  syncUser(userId) {
    return sync(async () => {
      const user = database.prepare("SELECT id, display_name AS name, status FROM users WHERE id = ?").get(userId);
      if (user?.status === "active") await memgraph.upsertPerson({ id: user.id, name: user.name });
      else await memgraph.removePerson(userId);
    });
  },
  syncPair(a, b) {
    return sync(() => memgraph.replacePair(a, b,
      relationRows("AND ((r.from_user_id = ? AND r.to_user_id = ?) OR (r.from_user_id = ? AND r.to_user_id = ?))", [a, b, b, a])));
  },
  syncGroup(groupId) {
    return sync(() => {
      const group = database.prepare("SELECT id, name, kind FROM groups WHERE id = ?").get(groupId) ?? null;
      return memgraph.replaceGroup(groupId, group, group ? membershipRows("AND gm.group_id = ?", [groupId]) : []);
    });
  },

  // ----- 탐색 -----
  layers: (startId, options) => readWith((store) => store.layers(startId, withLimits(options))),
  network: (startId, options) => readWith((store) => store.network(startId, withLimits(options))),
  shortestPath: (fromId, toId, options) => readWith((store) => store.shortestPath(fromId, toId, withLimits(options))),
  kinship: (fromId, toId, options) => readWith((store) => store.kinship(fromId, toId, withLimits(options))),

  async status() {
    const configured = Boolean(memgraph);
    const active = configured && !state.dirty ? "memgraph" : "sqlite";
    let counts = null;
    try { counts = await (active === "memgraph" ? memgraph : sqliteStore).status(); } catch { counts = null; }
    return {
      engine: active,
      configured: configured ? "memgraph" : "sqlite",
      degraded: configured && state.dirty,
      lastSyncAt: state.lastSyncAt,
      lastError: state.lastError,
      limits: GRAPH_LIMITS,
      counts,
    };
  },
};
