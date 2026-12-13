"use strict";

/**
 * test.js —— 纯 Node 自动化测试（不需要浏览器）
 * 运行：node tests/test.js
 * 覆盖：图存储、权值模型、BFS/DFS、Prim/Kruskal、Dijkstra、状态扩展、随机地图、边界用例。
 */

const path = require("path");
const fs = require("fs");

const ROOT = path.join(__dirname, "..", "js");

/*
 * 浏览器端脚本使用全局作用域，这里按 <script> 的加载顺序拼接后一次性求值。
 * 注意：顶层 const/class 声明不会成为全局对象的属性，因此必须显式导出。
 */
const vm = require("vm");
const sandbox = {
  console,
  performance: { now: () => Date.now() },
  Date, Math, Map, Set, JSON, Number, String, Object, Array, Infinity, NaN
};
const context = vm.createContext(sandbox);

const FILES = ["graph.js", "weights.js", "algorithms.js", "map.js"];
const EXPORTED = [
  "Graph", "ITEM", "ITEM_ORDER", "ITEM_NAME", "MASK_ALL", "maskLabel",
  "Config", "travelTime", "constructionCost", "breakdown", "sumBreakdown",
  "TERRAIN_FACTOR", "BUILD_FACTOR", "TERRAIN_TYPES",
  "constructionCostParts", "buildFactorOf", "isTerrainType",
  "bfs", "dfs", "dfsIterative", "pathFromParent", "components",
  "prim", "verifyMST", "kruskal", "dijkstra", "routeWithPickups", "bellmanFord",
  "DEMO_GRAPH_SPEC", "buildGraphFromSpec", "generateRandomMap",
  "normalizeRect", "verticesInRect", "mulberry32"
];

const bundle = FILES.map(f => fs.readFileSync(path.join(ROOT, f), "utf8")).join("\n;\n")
  + "\n;\nthis.__x = { " + EXPORTED.map(n => `${n}: typeof ${n} !== "undefined" ? ${n} : undefined`).join(", ") + " };\n";

vm.runInContext(bundle, context, { filename: "bundle.js" });

const {
  Graph, ITEM, ITEM_ORDER, ITEM_NAME, MASK_ALL, maskLabel,
  travelTime, constructionCost, breakdown, sumBreakdown,
  TERRAIN_FACTOR, BUILD_FACTOR, TERRAIN_TYPES,
  constructionCostParts, buildFactorOf, isTerrainType,
  bfs, dfs, dfsIterative, pathFromParent, components,
  prim, verifyMST, kruskal, dijkstra, routeWithPickups, bellmanFord,
  DEMO_GRAPH_SPEC, buildGraphFromSpec, generateRandomMap,
  normalizeRect, verticesInRect, mulberry32
} = context.__x;

let passed = 0;
let failed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (err) {
    failed++;
    failures.push({ name, message: err.message });
    console.log(`  FAIL ${name}\n       ${err.message}`);
  }
}

function eq(actual, expected, note = "") {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${note} 期望 ${e}，实际 ${a}`);
}

function near(actual, expected, tol = 1e-6, note = "") {
  if (Math.abs(actual - expected) > tol) {
    throw new Error(`${note} 期望 ${expected}±${tol}，实际 ${actual}`);
  }
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

const g = () => buildGraphFromSpec(DEMO_GRAPH_SPEC);

console.log("\n=== 1. 图存储与邻接表 ===");

check("顶点与边的规模正确", () => {
  const graph = g();
  eq(graph.vertexCount, 8, "顶点数");
  eq(graph.edgeCount, 12, "无向边数");
});

check("邻接表双向对称", () => {
  const graph = g();
  const report = graph.validate();
  assert(report.ok, "自检未通过：" + report.problems.join("；"));
  eq(report.halfEdges, 24, "半边数");
});

check("邻接表 A 的邻居顺序与权重", () => {
  const graph = g();
  const list = graph.neighbors("A").map(e => `${e.b}:${Math.round(travelTime(graph, e, 0))}`);
  eq(list, ["D:2246", "B:310", "C:607", "E:780"], "A 的邻接表");
});

check("邻接矩阵由邻接表派生且对称", () => {
  const graph = g();
  const { ids, matrix } = graph.toMatrix(e => travelTime(graph, e, 0));
  eq(ids.length, 8, "矩阵维度");
  for (let i = 0; i < ids.length; i++) {
    eq(matrix[i][i], 0, `对角元 ${ids[i]}`);
    for (let j = 0; j < ids.length; j++) {
      near(matrix[i][j], matrix[j][i], 1e-9, `对称性 ${ids[i]}${ids[j]}`);
    }
  }
  eq(matrix[0][1], 310, "A-B 权值");
  eq(matrix[0][3], 2246, "A-D 权值");
});

check("重复节点编号被拒绝", () => {
  const graph = new Graph();
  graph.addVertex({ id: "A" });
  let caught = null;
  try { graph.addVertex({ id: "A" }); } catch (e) { caught = e; }
  assert(caught && /重复节点编号/.test(caught.message), "未抛出重复编号异常");
});

check("自环边被拒绝", () => {
  const graph = new Graph();
  graph.addVertex({ id: "A" });
  let caught = null;
  try { graph.addEdge("A", "A", { distance: 1 }); } catch (e) { caught = e; }
  assert(caught && /自环/.test(caught.message), "未抛出自环异常");
});

check("负权被拒绝", () => {
  const graph = new Graph();
  graph.addVertex({ id: "A" });
  graph.addVertex({ id: "B" });
  let caught = null;
  try { graph.addEdge("A", "B", { distance: -5 }); } catch (e) { caught = e; }
  assert(caught && /非负有限数/.test(caught.message), "未抛出负权异常");
});

console.log("\n=== 2. 权值模型 ===");

check("传送门固定 30", () => {
  const graph = g();
  const portal = graph.neighbors("E").find(e => e.b === "F");
  eq(travelTime(graph, portal, 0), 30, "传送门耗时");
});

check("无装备时 A-D 直达 = 2246", () => {
  const graph = g();
  const edge = graph.neighbors("A").find(e => e.b === "D");
  near(travelTime(graph, edge, 0), 2246, 1e-9, "A-D");
});

check("武器压缩危险项到 0.4 倍", () => {
  const graph = g();
  const edge = graph.neighbors("C").find(e => e.b === "D");
  const bare = breakdown(graph, edge, 0);
  const armed = breakdown(graph, edge, ITEM.WEAPON);
  near(armed.danger, bare.danger * 0.4, 1e-9, "危险项");
});

check("船只作用于水域", () => {
  const graph = g();
  const water = graph.neighbors("C").find(e => e.b === "D");
  const plain = graph.neighbors("A").find(e => e.b === "B");
  near(travelTime(graph, water, ITEM.BOAT), travelTime(graph, water, 0) - breakdown(graph, water, 0).terrain * 5 / 6, 1e-6, "水域");
  near(travelTime(graph, plain, ITEM.BOAT), travelTime(graph, plain, 0), 1e-9, "平原不受影响");
});

check("鞘翅只作用于山地", () => {
  const graph = g();
  const mountain = graph.neighbors("A").find(e => e.b === "D");
  const bare = breakdown(graph, mountain, 0);
  const winged = breakdown(graph, mountain, ITEM.ELYTRA);
  near(winged.terrain, bare.terrain / 5, 1e-9, "山地地形项");
});

check("药水全局 ×0.85", () => {
  const graph = g();
  const edge = graph.neighbors("A").find(e => e.b === "D");
  near(travelTime(graph, edge, ITEM.POTION), travelTime(graph, edge, 0) * 0.85, 1e-9, "药水");
});

check("建设成本与通行时间互相独立", () => {
  const graph = g();
  const edge = graph.neighbors("A").find(e => e.b === "D");
  eq(constructionCost(edge), 800 * 2.5, "山地建设成本");
  near(travelTime(graph, edge, 0), 2246, 1e-9, "通行时间");
  assert(constructionCost(edge) !== travelTime(graph, edge, 0), "两者不应相等");
});

console.log("\n=== 3. 遍历算法 ===");

check("BFS 访问顺序", () => {
  const graph = g();
  eq(bfs(graph, "A").order, ["A", "D", "B", "C", "E", "H", "F", "G"], "BFS");
});

check("BFS 层级正确", () => {
  const graph = g();
  const { level } = bfs(graph, "A");
  eq(level.get("A"), 0);
  eq(level.get("D"), 1);
  eq(level.get("B"), 1);
  eq(level.get("H"), 2);
});

check("BFS 最少边数路径 A→D 为直达", () => {
  const graph = g();
  const { parent } = bfs(graph, "A");
  eq(pathFromParent(parent, "A", "D"), ["A", "D"]);
});

check("DFS 递归顺序", () => {
  const graph = g();
  eq(dfs(graph, "A").order, ["A", "D", "C", "B", "E", "F", "G", "H"], "DFS");
});

check("DFS 递归与显式栈结果一致", () => {
  const graph = g();
  eq(dfsIterative(graph, "A").order, dfs(graph, "A").order);
});

check("DFS 访问的进入/离开序号成对", () => {
  const graph = g();
  const { enter, leave, order } = dfs(graph, "A");
  eq(order.length, graph.vertexCount, "访问数");
  for (const id of graph.ids) {
    assert(enter.get(id) < leave.get(id), `${id} 离开序号应大于进入序号`);
  }
});

check("连通分量为 1", () => {
  eq(components(g()).length, 1);
});

check("断开一条边后产生 2 个连通分量", () => {
  const graph = g();
  /* E、H 是主世界与下界之间的唯一桥梁：断开后 {F,G} 独立 */
  graph.removeVertex("E");
  graph.removeVertex("H");
  eq(components(graph).length, 2);
});

console.log("\n=== 4. 最小生成树 ===");

check("Prim 总成本 2770、7 条边", () => {
  const graph = g();
  const res = prim(graph, constructionCost);
  near(res.totalCost, 2770, 1e-9, "总成本");
  const total = res.forest.reduce((s, t) => s + t.edges.length, 0);
  eq(total, 7, "边数");
});

check("Prim 结果无环且覆盖全部节点", () => {
  const graph = g();
  const res = prim(graph, constructionCost);
  const check = verifyMST(graph, res.forest);
  assert(check.noCycle, "存在环");
  assert(check.spansAll, "未覆盖全部节点");
  assert(check.ok, "校验未通过");
});

check("Kruskal 与 Prim 成本一致", () => {
  const graph = g();
  near(kruskal(graph, constructionCost).totalCost, prim(graph, constructionCost).totalCost, 1e-9, "两算法");
});

check("非连通图返回森林", () => {
  const graph = g();
  /* 删除 B 后主世界仍然连通（A-E-B 断开但 A-C-D-H-G-F-E 仍在） */
  graph.removeVertex("B");
  const res = prim(graph, constructionCost);
  assert(res.connected, "删除 B 后应仍连通");
  /* 再断开 E、H，让 {F,G} 独立成第二棵树 */
  graph.removeVertex("E");
  graph.removeVertex("H");
  const res2 = prim(graph, constructionCost);
  assert(!res2.connected, "应判定为不连通");
  eq(res2.forest.length, 2, "应得到 2 棵树");
});

console.log("\n=== 5. 最短路 ===");

check("固定装备 Dijkstra（空手）", () => {
  const graph = g();
  const res = dijkstra(graph, "A", "D", 0);
  eq(res.path, ["A", "C", "D"], "路径");
  near(res.cost, 1505, 1e-9, "耗时");
});

check("Dijkstra 与 Bellman-Ford 一致", () => {
  const graph = g();
  const masks = [0, ITEM.WEAPON, ITEM.BOAT, ITEM.ELYTRA, ITEM.POTION, MASK_ALL];
  for (const mask of masks) {
    const d = dijkstra(graph, "A", "D", mask);
    const bf = bellmanFord(graph, "A", e => travelTime(graph, e, mask));
    near(d.cost, bf.dist.get("D"), 1e-9, `掩码 ${mask}`);
    assert(!bf.negativeCycle, `掩码 ${mask} 出现负环`);
  }
});

check("不可达返回 reachable=false", () => {
  const graph = g();
  ["E", "H"].forEach(id => graph.removeVertex(id));
  const res = dijkstra(graph, "A", "F", 0);
  assert(!res.reachable, "应判定不可达");
  eq(res.path, []);
});

check("起点等于终点返回 0", () => {
  const graph = g();
  const res = dijkstra(graph, "A", "A", 0);
  assert(res.reachable, "应可达");
  eq(res.path, ["A"]);
  eq(res.cost, 0);
});

console.log("\n=== 6. 状态扩展 Dijkstra（绕路取装备）===");

check("空手出发时绕路取装备更快", () => {
  const graph = g();
  const res = routeWithPickups(graph, "A", "D", 0);
  eq(res.path, ["A", "B", "C", "D"], "路径");
  near(res.cost, 1232, 1e-9, "耗时");
});

check("拾取记录正确", () => {
  const graph = g();
  const res = routeWithPickups(graph, "A", "D", 0);
  eq(res.acquired.length, 1, "拾取次数");
  eq(res.acquired[0].vertex, "B");
  eq(res.acquired[0].mask, ITEM.WEAPON | ITEM.BOAT);
});

check("状态序列与掩码单调不减", () => {
  const graph = g();
  const res = routeWithPickups(graph, "A", "D", 0);
  eq(res.states.map(s => s.vertex), res.path);
  for (let i = 1; i < res.states.length; i++) {
    assert((res.states[i].mask & res.states[i - 1].mask) === res.states[i - 1].mask,
      `掩码在第 ${i} 步发生回退`);
  }
});

check("绕路方案不劣于固定装备方案", () => {
  const graph = g();
  for (const mask of [0, ITEM.WEAPON, ITEM.BOAT, ITEM.ELYTRA, ITEM.POTION, MASK_ALL]) {
    const fixed = dijkstra(graph, "A", "D", mask);
    const flex = routeWithPickups(graph, "A", "D", mask);
    assert(flex.cost <= fixed.cost + 1e-9, `掩码 ${mask}：绕路反而更慢`);
  }
});

check("已持有全部装备时退化为普通最短路", () => {
  const graph = g();
  const fixed = dijkstra(graph, "A", "D", MASK_ALL);
  const flex = routeWithPickups(graph, "A", "D", MASK_ALL);
  near(flex.cost, fixed.cost, 1e-9, "全装备");
});

console.log("\n=== 7. 地图生成 ===");

check("同种子生成同构地图", () => {
  const a = generateRandomMap({ seed: 12345, count: 12 });
  const b = generateRandomMap({ seed: 12345, count: 12 });
  eq(a.graph.vertexCount, b.graph.vertexCount);
  eq(a.graph.edgeCount, b.graph.edgeCount);
  eq(a.graph.ids, b.graph.ids);
  for (const id of a.graph.ids) {
    eq(a.graph.getVertex(id).name, b.graph.getVertex(id).name);
    eq(a.graph.getVertex(id).pickupMask, b.graph.getVertex(id).pickupMask);
  }
});

check("不同种子生成不同地图", () => {
  const a = generateRandomMap({ seed: 1, count: 10 });
  const b = generateRandomMap({ seed: 999, count: 10 });
  assert(a.graph.edgeCount !== b.graph.edgeCount ||
    a.graph.ids.some(id => a.graph.getVertex(id).name !== b.graph.getVertex(id).name),
    "两张地图完全一致");
});

check("20 个随机种子全部结构合法且连通", () => {
  for (let seed = 1; seed <= 20; seed++) {
    const { graph } = generateRandomMap({ seed, count: 10 });
    const report = graph.validate();
    assert(report.ok, `种子 ${seed} 自检失败：${report.problems.join("；")}`);
    eq(components(graph).length, 1, `种子 ${seed} 连通分量`);
  }
});

check("随机地图最短路可达且有限", () => {
  for (let seed = 1; seed <= 20; seed++) {
    const { graph, meta } = generateRandomMap({ seed, count: 10 });
    const res = dijkstra(graph, meta.start, meta.end, 0);
    assert(res.reachable && Number.isFinite(res.cost) && res.cost > 0, `种子 ${seed} 最短路异常`);
  }
});

check("mulberry32 可复现", () => {
  const a = mulberry32(42);
  const b = mulberry32(42);
  for (let i = 0; i < 5; i++) eq(a(), b(), `第 ${i} 个随机数`);
});

console.log("\n=== 8. 框选与坐标 ===");

check("归一化矩形支持反向拖动", () => {
  eq(normalizeRect(100, 200, 40, 60), { x: 40, y: 60, w: 60, h: 140 });
});

check("框选命中节点", () => {
  const graph = g();
  const rect = { x: 100, y: 270, w: 220, h: 180 }; // 覆盖 A(120,430)、B(300,300)
  const hit = verticesInRect(graph, rect).sort();
  eq(hit, ["A", "B"]);
});

check("框选空白区域命中为空", () => {
  const graph = g();
  eq(verticesInRect(graph, { x: 700, y: 20, w: 50, h: 50 }), []);
});

console.log("\n=== 9. 删除与重建 ===");

check("删除中间节点后图仍合法", () => {
  const graph = g();
  graph.removeVertex("B");
  eq(graph.vertexCount, 7);
  eq(graph.edgeCount, 9);
  const report = graph.validate();
  assert(report.ok, "删除后自检失败：" + report.problems.join("；"));
});

check("删除边可恢复", () => {
  const graph = g();
  graph.removeEdge("A", "B");
  eq(graph.edgeCount, 11);
  eq(graph.hasEdge("A", "B"), false);
  graph.addEdge("A", "B", { distance: 250, terrain: 60, terrainType: "plain", dangerBase: 0.6 });
  eq(graph.edgeCount, 12);
  assert(graph.validate().ok, "重建后自检失败");
});

check("修改边的危险度会影响权值", () => {
  const graph = g();
  const edge = graph.neighbors("A").find(e => e.b === "D");
  const before = travelTime(graph, edge, 0);
  graph.getVertex("A").danger = 50;
  graph.getVertex("D").danger = 50;
  const after = travelTime(graph, edge, 0);
  assert(after > before, "危险度提高后权值应增大");
  /* 危险项 = dangerBase × 两端平均危险度：平均危险度由 5 升到 50，增量为 1.2 × 45 */
  near(after - before, 1.2 * 45, 1e-9, "危险增量");
});

console.log("\n=== 10. 地形改写与成本推导 ===");

check("地形类型白名单与系数表一一对应", () => {
  eq([...TERRAIN_TYPES], ["plain", "forest", "water", "mountain", "lava"]);
  for (const t of TERRAIN_TYPES) {
    assert(typeof TERRAIN_FACTOR[t] === "number", `缺少通行系数 ${t}`);
    assert(typeof BUILD_FACTOR[t] === "number", `缺少建路系数 ${t}`);
    assert(isTerrainType(t), `白名单漏了 ${t}`);
  }
  eq(isTerrainType("swamp"), false);
  eq(isTerrainType(undefined), false);
});

check("buildFactorOf 取系数并对未知值兜底为 1", () => {
  eq(buildFactorOf("plain"), 1.0);
  eq(buildFactorOf("lava"), 3.2);
  eq(buildFactorOf("swamp"), 1);
});

check("constructionCostParts 的算式与 constructionCost 完全一致", () => {
  const graph = g();
  for (const id of graph.ids) {
    for (const e of graph.neighbors(id)) {
      const part = constructionCostParts(e);
      near(part.cost, constructionCost(e), 1e-9, `${id}→${e.b} 成本`);
      near(part.cost, part.distance * part.factor, 1e-9, `${id}→${e.b} 距离×系数`);
      eq(part.terrainType, e.terrainType);
    }
  }
});

check("传送门成本为 0 且不产生算式", () => {
  const graph = new Graph();
  graph.addVertex({ id: "P", name: "门", x: 100, y: 100, danger: 0 });
  graph.addVertex({ id: "Q", name: "门2", x: 300, y: 300, danger: 0 });
  graph.addEdge("P", "Q", { distance: 800, terrain: 200, terrainType: "water", dangerBase: 1, portal: true });
  const portal = graph.neighbors("P").find(e => e.b === "Q");
  const part = constructionCostParts(portal);
  eq(part.portal, true);
  eq(part.cost, 0);
  eq(part.factor, 0);
  eq(constructionCost(portal), 0);
});

check("updateEdge 改写地形后两侧半边同步生效", () => {
  const graph = g();
  graph.updateEdge("A", "D", { terrainType: "lava" });
  const forward = graph.neighbors("A").find(e => e.b === "D");
  const backward = graph.neighbors("D").find(e => e.b === "A");
  eq(forward.terrainType, "lava");
  eq(backward.terrainType, "lava");
});

check("改写地形同时改变通行时间与建设成本", () => {
  const graph = g();
  const edge = () => graph.neighbors("A").find(e => e.b === "D");
  const originalType = edge().terrainType;
  const time0 = travelTime(graph, edge(), 0);
  const cost0 = constructionCost(edge());

  graph.updateEdge("A", "D", { terrainType: "lava" });
  const timeLava = travelTime(graph, edge(), 0);
  const costLava = constructionCost(edge());
  assert(timeLava > time0, "岩浆应当比原地形更耗时");
  near(costLava, edge().distance * 3.2, 1e-9, "岩浆建路成本");

  graph.updateEdge("A", "D", { terrainType: originalType });
  near(travelTime(graph, edge(), 0), time0, 1e-9, "改回原地形应恢复原耗时");
  near(constructionCost(edge()), cost0, 1e-9, "改回原地形应恢复原成本");
});

check("改写地形不破坏图结构自检", () => {
  const graph = g();
  graph.updateEdge("B", "C", { terrainType: "water" });
  const report = graph.validate();
  assert(report.ok, "自检失败：" + report.problems.join("；"));
  eq(graph.edgeCount, 12);
  eq(report.halfEdges, 24);
});

check("非法地形被 updateEdge 拒绝且原值不变", () => {
  const graph = g();
  const before = graph.neighbors("A").find(e => e.b === "B").terrainType;
  let threw = false;
  try { graph.updateEdge("A", "B", { terrainType: "swamp" }); } catch (e) { threw = true; }
  assert(threw, "非法地形应当抛错");
  eq(graph.neighbors("A").find(e => e.b === "B").terrainType, before);
});

check("五种地形逐一改写后最短路依然可达", () => {
  for (const t of TERRAIN_TYPES) {
    const graph = g();
    for (const id of graph.ids) {
      for (const e of graph.neighbors(id)) {
        if (id < e.b && !e.portal) graph.updateEdge(id, e.b, { terrainType: t });
      }
    }
    assert(graph.validate().ok, `${t} 改写后结构异常`);
    const res = dijkstra(graph, "A", "D", 0);
    assert(res.reachable && Number.isFinite(res.cost) && res.cost > 0, `${t} 全图改写后最短路异常`);
  }
});

check("全图改写为岩浆后最短路成本不低于平原", () => {
  const paint = t => {
    const graph = g();
    for (const id of graph.ids) {
      for (const e of graph.neighbors(id)) {
        if (id < e.b && !e.portal) graph.updateEdge(id, e.b, { terrainType: t });
      }
    }
    return dijkstra(graph, "A", "D", MASK_ALL).cost;
  };
  assert(paint("lava") >= paint("plain"), "岩浆全图应不便宜于平原全图");
});

check("随机地图里每条边都有合法地形", () => {
  for (let seed = 1; seed <= 10; seed++) {
    const { graph } = generateRandomMap({ seed, count: 8 });
    for (const id of graph.ids) {
      for (const e of graph.neighbors(id)) {
        assert(isTerrainType(e.terrainType), `种子 ${seed} 边 ${id}→${e.b} 地形非法：${e.terrainType}`);
      }
    }
  }
});

console.log("\n=== 11. 装备掩码 ===");

check("掩码名称组合正确", () => {
  eq(maskLabel(0), "空手");
  eq(maskLabel(ITEM.WEAPON), "武器");
  eq(maskLabel(ITEM.WEAPON | ITEM.BOAT), "武器+船");
  eq(maskLabel(MASK_ALL), "武器+船+鞘翅+迅捷药水");
});

check("16 种掩码全部可用", () => {
  const graph = g();
  for (let mask = 0; mask <= MASK_ALL; mask++) {
    const res = dijkstra(graph, "A", "D", mask);
    assert(res.reachable, `掩码 ${mask} 不可达`);
    assert(res.cost > 0, `掩码 ${mask} 成本异常`);
  }
});

/* ---------------- 汇总 ---------------- */

console.log("\n" + "=".repeat(48));
console.log(`总计 ${passed + failed} 项：通过 ${passed}，失败 ${failed}`);
if (failed) {
  console.log("\n失败清单：");
  for (const f of failures) console.log(`  · ${f.name}：${f.message}`);
}
console.log("=".repeat(48) + "\n");

process.exit(failed ? 1 : 0);
