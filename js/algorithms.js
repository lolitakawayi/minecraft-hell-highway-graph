"use strict";

/**
 * algorithms.js —— 图算法层
 * 包含：BFS / DFS（递归+显式栈）/ Prim（支持森林）/ Dijkstra / 装备状态扩展 Dijkstra。
 * 所有函数只依赖图结构与权值函数，不触碰 DOM 与画布。
 */

/* 浏览器中 travelTime 由 weights.js 提供；Node 下由测试脚本注入 global.travelTime */

/* ---------------- 工具：最小索引扫描 ---------------- */

/** 在开放表里取距离最小者。小规模图用线性扫描比维护二叉堆更稳定。 */
function takeMin(open, dist) {
  let bestIndex = 0;
  for (let i = 1; i < open.length; i++) {
    if (dist.get(open[i]) < dist.get(open[bestIndex])) bestIndex = i;
  }
  return open.splice(bestIndex, 1)[0];
}

/* ---------------- 遍历 ---------------- */

/**
 * 广度优先搜索
 * @returns {{order:string[], parent:Map, level:Map, visited:Set}}
 * 时间 O(V+E)，空间 O(V)
 */
function bfs(graph, startId) {
  if (!graph.hasVertex(startId)) throw new Error("起点不存在：" + startId);
  const visited = new Set([startId]);
  const queue = [startId];
  const parent = new Map([[startId, null]]);
  const level = new Map([[startId, 0]]);
  const order = [];
  for (let head = 0; head < queue.length; head++) {
    const u = queue[head];
    order.push(u);
    for (const edge of graph.neighbors(u)) {
      if (visited.has(edge.b)) continue;
      visited.add(edge.b);
      parent.set(edge.b, u);
      level.set(edge.b, level.get(u) + 1);
      queue.push(edge.b);
    }
  }
  return { order, parent, level, visited };
}

/** 深度优先搜索（递归版） */
function dfs(graph, startId) {
  if (!graph.hasVertex(startId)) throw new Error("起点不存在：" + startId);
  const visited = new Set();
  const parent = new Map([[startId, null]]);
  const order = [];
  const depth = new Map([[startId, 0]]);
  const enter = new Map();   // 首次访问序号，用于报告中的时间戳
  const leave = new Map();   // 子树回溯序号

  const visit = (u, d) => {
    visited.add(u);
    enter.set(u, order.length);
    order.push(u);
    for (const edge of graph.neighbors(u)) {
      if (visited.has(edge.b)) continue;
      parent.set(edge.b, u);
      depth.set(edge.b, d + 1);
      visit(edge.b, d + 1);
    }
    leave.set(u, order.length);
  };
  visit(startId, 0);
  return { order, parent, depth, visited, enter, leave };
}

/**
 * 深度优先搜索（显式栈版）
 * 注意：入栈顺序需反向，才能与递归版访问序列一致。
 */
function dfsIterative(graph, startId) {
  if (!graph.hasVertex(startId)) throw new Error("起点不存在：" + startId);
  const visited = new Set();
  const parent = new Map([[startId, null]]);
  const depth = new Map([[startId, 0]]);
  const order = [];
  const stack = [startId];
  while (stack.length) {
    const u = stack.pop();
    if (visited.has(u)) continue;
    visited.add(u);
    order.push(u);
    const list = graph.neighbors(u);
    for (let i = list.length - 1; i >= 0; i--) {
      const v = list[i].b;
      if (visited.has(v)) continue;
      if (!parent.has(v)) {
        parent.set(v, u);
        depth.set(v, (depth.get(u) || 0) + 1);
      }
      stack.push(v);
    }
  }
  return { order, parent, depth, visited };
}

/** 由 parent 链还原 BFS 最少边数路径 */
function pathFromParent(parent, startId, targetId) {
  if (!parent.has(targetId)) return null;
  const path = [];
  for (let u = targetId; u !== null; u = parent.get(u)) path.push(u);
  return path.reverse();
}

/** 连通分量划分，返回 [[id...], ...] */
function components(graph) {
  const seen = new Set();
  const groups = [];
  for (const id of graph.ids) {
    if (seen.has(id)) continue;
    const group = [];
    const queue = [id];
    seen.add(id);
    for (let h = 0; h < queue.length; h++) {
      const u = queue[h];
      group.push(u);
      for (const edge of graph.neighbors(u)) {
        if (!seen.has(edge.b)) { seen.add(edge.b); queue.push(edge.b); }
      }
    }
    groups.push(group);
  }
  return groups;
}

/* ---------------- 最小生成树 ---------------- */

/**
 * Prim 算法（带森林支持）
 * 边权取「道路建设成本」，与最短路使用的时间权分离。
 * @param {object} graph
 * @param {(edge:object)=>number} costFn
 * @returns {{forest:Array, totalCost:number, connected:boolean}}
 */
function prim(graph, costFn) {
  if (graph.vertexCount === 0) return { forest: [], totalCost: 0, connected: true };
  const forest = [];
  const finished = new Set();
  let totalCost = 0;

  for (const startId of graph.ids) {
    if (finished.has(startId)) continue;
    const inTree = new Set([startId]);
    const edges = [];
    let cost = 0;
    while (inTree.size < graph.vertexCount) {
      let best = null;
      for (const u of inTree) {
        for (const edge of graph.neighbors(u)) {
          if (inTree.has(edge.b) || finished.has(edge.b)) continue;
          const w = costFn(edge);
          if (!best || w < best.w) best = { edge, w };
        }
      }
      if (!best) break; // 当前分量已扩展完，剩余节点属于别的分量
      inTree.add(best.edge.b);
      edges.push({ ...best.edge, cost: best.w });
      cost += best.w;
    }
    for (const v of inTree) finished.add(v);
    totalCost += cost;
    forest.push({ root: startId, vertices: [...inTree], edges, cost });
  }
  return { forest, totalCost, connected: forest.length === 1 };
}

/**
 * 最小生成树的并查集校验：边数 = V-1、无环、覆盖全部节点。
 * 只用于测试与报告，不参与界面主流程。
 */
function verifyMST(graph, forest) {
  const parent = new Map(graph.ids.map(id => [id, id]));
  const find = x => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  };
  let cycle = false;
  let count = 0;
  for (const tree of forest) {
    for (const e of tree.edges) {
      count++;
      const ra = find(e.a), rb = find(e.b);
      if (ra === rb) cycle = true; else parent.set(ra, rb);
    }
  }
  const roots = new Set(graph.ids.map(find));
  return {
    edgeCount: count,
    expected: Math.max(0, graph.vertexCount - 1),
    noCycle: !cycle,
    spansAll: roots.size === 1,
    ok: !cycle && count === Math.max(0, graph.vertexCount - 1) && roots.size === 1
  };
}

/** Kruskal 对照实现，用于与 Prim 交叉验证（报告扩展实验） */
function kruskal(graph, costFn) {
  const edges = [];
  for (const id of graph.ids) {
    for (const e of graph.neighbors(id)) {
      if (id < e.b) edges.push({ ...e, cost: costFn(e) });
    }
  }
  edges.sort((x, y) => x.cost - y.cost);
  const parent = new Map(graph.ids.map(id => [id, id]));
  const find = x => {
    while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); }
    return x;
  };
  const chosen = [];
  let total = 0;
  for (const e of edges) {
    const ra = find(e.a), rb = find(e.b);
    if (ra === rb) continue;
    parent.set(ra, rb);
    chosen.push(e);
    total += e.cost;
    if (chosen.length === graph.vertexCount - 1) break;
  }
  return { edges: chosen, totalCost: total };
}

/* ---------------- 最短路 ---------------- */

/**
 * Dijkstra（装备固定，不在途中拾取）
 * @param {object} graph
 * @param {string} startId
 * @param {string} targetId
 * @param {number} initialMask 全程生效的装备掩码
 * @param {(edge:object)=>number} [weightFn] 共享边权缓存，缺省按 mask 现算
 * @returns {{reachable:boolean, path:string[], cost:number, dist:Map, settled:string[]}}
 */
function dijkstra(graph, startId, targetId, initialMask = 0, weightFn = null) {
  if (!graph.hasVertex(startId)) throw new Error("起点不存在：" + startId);
  if (!graph.hasVertex(targetId)) throw new Error("终点不存在：" + targetId);
  const w = weightFn || (edge => travelTime(graph, edge, initialMask));
  const dist = new Map([[startId, 0]]);
  const parent = new Map([[startId, null]]);
  const open = [startId];
  const done = new Set();
  const settled = [];

  while (open.length) {
    const u = takeMin(open, dist);
    if (done.has(u)) continue;
    done.add(u);
    settled.push(u);
    if (u === targetId) break;
    for (const edge of graph.neighbors(u)) {
      if (done.has(edge.b)) continue;
      const candidate = dist.get(u) + w(edge);
      if (candidate < (dist.get(edge.b) ?? Infinity)) {
        dist.set(edge.b, candidate);
        parent.set(edge.b, u);
        if (!open.includes(edge.b)) open.push(edge.b);
      }
    }
  }

  if (!dist.has(targetId)) {
    return { reachable: false, path: [], cost: Infinity, dist, settled };
  }
  return { reachable: true, path: pathFromParent(parent, startId, targetId), cost: dist.get(targetId), dist, settled };
}

/**
 * 状态扩展 Dijkstra：状态 = (顶点, 装备掩码)
 * 抵达节点即拾取其装备（不可逆并集），从而允许“绕路取装备反而不慢”。
 * @returns {{reachable, path, cost, states, acquired, expanded, maxOpen}}
 */
function routeWithPickups(graph, startId, targetId, initialMask = 0) {
  if (!graph.hasVertex(startId)) throw new Error("起点不存在：" + startId);
  if (!graph.hasVertex(targetId)) throw new Error("终点不存在：" + targetId);

  const keyOf = (v, m) => v + "|" + m;
  const startMask = initialMask | (graph.getVertex(startId).pickupMask || 0);
  const startKey = keyOf(startId, startMask);

  const dist = new Map([[startKey, 0]]);
  const parent = new Map([[startKey, null]]);
  const open = [startKey];
  const done = new Set();
  let targetKey = null;
  let expanded = 0;
  let maxOpen = 1;

  while (open.length) {
    const key = takeMin(open, dist);
    if (done.has(key)) continue;
    done.add(key);
    expanded++;
    maxOpen = Math.max(maxOpen, open.length);

    const cut = key.lastIndexOf("|");
    const u = key.slice(0, cut);
    const mask = Number(key.slice(cut + 1));

    if (u === targetId) { targetKey = key; break; }

    for (const edge of graph.neighbors(u)) {
      const v = edge.b;
      const nextMask = mask | (graph.getVertex(v).pickupMask || 0);
      const nextKey = keyOf(v, nextMask);
      if (done.has(nextKey)) continue;
      const candidate = dist.get(key) + travelTime(graph, edge, mask);
      if (candidate < (dist.get(nextKey) ?? Infinity)) {
        dist.set(nextKey, candidate);
        parent.set(nextKey, key);
        if (!open.includes(nextKey)) open.push(nextKey);
      }
    }
  }

  if (!targetKey) {
    return { reachable: false, path: [], cost: Infinity, states: [], acquired: [], expanded, maxOpen };
  }

  const path = [];
  const states = [];
  const acquired = [];
  let key = targetKey;
  while (key !== null) {
    const cut = key.lastIndexOf("|");
    const u = key.slice(0, cut);
    const mask = Number(key.slice(cut + 1));
    path.push(u);
    states.push({ vertex: u, mask });
    const prev = parent.get(key);
    if (prev !== null && prev !== undefined) {
      const prevMask = Number(prev.slice(prev.lastIndexOf("|") + 1));
      if (mask !== prevMask) acquired.push({ vertex: u, mask });
    }
    key = prev;
  }
  path.reverse();
  states.reverse();
  acquired.reverse();
  return { reachable: true, path, cost: dist.get(targetKey), states, acquired, expanded, maxOpen };
}

/**
 * Bellman-Ford：负权检测与正确性对照（扩展实验）。
 * 本项目的物理模型保证非负权，此实现用于测试层断言“没有负环”。
 */
function bellmanFord(graph, startId, weightFn) {
  const dist = new Map(graph.ids.map(id => [id, Infinity]));
  const parent = new Map(graph.ids.map(id => [id, null]));
  dist.set(startId, 0);
  const n = graph.vertexCount;
  for (let round = 0; round < n - 1; round++) {
    let changed = false;
    for (const u of graph.ids) {
      if (dist.get(u) === Infinity) continue;
      for (const edge of graph.neighbors(u)) {
        const candidate = dist.get(u) + weightFn(edge);
        if (candidate < dist.get(edge.b)) {
          dist.set(edge.b, candidate);
          parent.set(edge.b, u);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  let negativeCycle = false;
  for (const u of graph.ids) {
    if (dist.get(u) === Infinity) continue;
    for (const edge of graph.neighbors(u)) {
      if (dist.get(u) + weightFn(edge) < dist.get(edge.b)) { negativeCycle = true; break; }
    }
  }
  return { dist, parent, negativeCycle };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    bfs, dfs, dfsIterative, pathFromParent, components,
    prim, verifyMST, kruskal,
    dijkstra, routeWithPickups, bellmanFord
  };
}
