"use strict";

/**
 * map.js —— 地图数据层
 * 1) 内置固定演示地图（与报告、PPT 的 A~H 样例一致，保证结论可复现）
 * 2) 可复现随机地图生成器（种子 → 同构地图）
 * 3) 危险度框选命中检测、地形抽样
 */

/* ---------------- 可复现随机数 ---------------- */

function mulberry32(seed) {
  let a = seed >>> 0;
  return function random() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------------- 内置固定演示地图 ---------------- */

/**
 * A 家 / B 村庄（武器+船）/ C 河口营地 / D 城堡
 * E 主世界传送门 / F 下界传送门 / G 下界出口 / H 主世界出口
 * 设计意图：直达 A-D 的 800 格山路很慢；绕到 B 拿武器和船后走 A-B-C-D 反而最快。
 */
const DEMO_GRAPH_SPEC = {
  name: "固定演示地图（家 → 城堡）",
  seed: 20261211,
  start: "A",
  end: "D",
  vertices: [
    { id: "A", name: "家", world: "overworld", x: 120, y: 430, danger: 0, pickupMask: 0 },
    { id: "B", name: "村庄", world: "overworld", x: 300, y: 300, danger: 0, pickupMask: ITEM.WEAPON | ITEM.BOAT },
    { id: "C", name: "河口营地", world: "overworld", x: 470, y: 400, danger: 10, pickupMask: 0 },
    { id: "D", name: "城堡", world: "overworld", x: 660, y: 250, danger: 10, pickupMask: 0 },
    { id: "E", name: "主世界传送门", world: "overworld", x: 150, y: 160, danger: 0, pickupMask: 0 },
    { id: "F", name: "下界传送门", world: "nether", x: 300, y: 120, danger: 0, pickupMask: 0 },
    { id: "G", name: "下界出口", world: "nether", x: 560, y: 120, danger: 0, pickupMask: 0 },
    { id: "H", name: "主世界出口", world: "overworld", x: 640, y: 420, danger: 0, pickupMask: 0 }
  ],
  edges: [
    { a: "A", b: "D", distance: 800, terrain: 900, terrainType: "mountain", dangerBase: 1.2 },
    { a: "A", b: "B", distance: 250, terrain: 60, terrainType: "plain", dangerBase: 0.6 },
    { a: "B", b: "C", distance: 300, terrain: 80, terrainType: "forest", dangerBase: 0.8 },
    { a: "C", b: "D", distance: 450, terrain: 320, terrainType: "water", dangerBase: 1.6 },
    { a: "A", b: "C", distance: 250, terrain: 260, terrainType: "water", dangerBase: 1.2 },
    { a: "A", b: "E", distance: 600, terrain: 180, terrainType: "plain", dangerBase: 0.8 },
    { a: "E", b: "F", portal: true, distance: 0, terrain: 0, dangerBase: 0 },
    { a: "F", b: "G", distance: 1200, terrain: 200, terrainType: "lava", dimension: "nether", dangerBase: 1.4 },
    { a: "G", b: "H", portal: true, distance: 0, terrain: 0, dangerBase: 0 },
    { a: "H", b: "D", distance: 800, terrain: 120, terrainType: "plain", dangerBase: 0.9 },
    { a: "B", b: "E", distance: 550, terrain: 90, terrainType: "plain", dangerBase: 0.7 },
    { a: "C", b: "H", distance: 750, terrain: 160, terrainType: "forest", dangerBase: 1.0 }
  ]
};

/** 把规格对象灌入一个空图 */
function buildGraphFromSpec(spec) {
  const graph = new Graph();
  for (const v of spec.vertices) graph.addVertex({ ...v });
  for (const e of spec.edges) {
    graph.addEdge(e.a, e.b, {
      distance: e.distance || 0,
      terrain: e.terrain || 0,
      terrainType: e.terrainType || "plain",
      dangerBase: e.dangerBase || 0,
      dimension: e.dimension || "overworld",
      portal: !!e.portal,
      hasRoad: !!e.hasRoad
    });
  }
  return graph;
}

/* ---------------- 随机地图生成 ---------------- */

const WORLD_LABELS = { overworld: "主世界", nether: "下界" };

const PLACE_NAMES = [
  "村庄", "农场", "矿场", "刷怪塔", "林地府邸", "沉船",
  "前哨站", "废墟", "码头", "哨塔", "渔村", "采石场",
  "沼泽小屋", "沙漠神殿", "丛林神庙", "冰屋", "掠夺者营地", "废弃矿井"
];

const NETHER_NAMES = [
  "下界要塞", "堡垒遗迹", "灵魂沙谷", "绯红森林", "诡异森林",
  "玄武岩三角洲", "萤石洞", "猪灵哨站"
];

const TERRAIN_POOL = [
  "plain", "plain", "plain", "forest", "forest", "water", "mountain", "lava"
];

const TERRAIN_LABEL = {
  plain: "平原", forest: "森林", water: "水域", mountain: "山地", lava: "岩浆"
};

/* 两个维度的布局区域（世界坐标，与 render.js 的 WORLD_BOX 780×560 对应） */
const LAYOUT = {
  overworld: { x0: 70, x1: 470, y0: 80, y1: 500 },
  nether: { x0: 570, x1: 730, y0: 120, y1: 440 }
};

/** 在矩形内按黄金角螺旋撒点，避免随机聚团 */
function scatterPoints(rect, n, random) {
  const cx = (rect.x0 + rect.x1) / 2;
  const cy = (rect.y0 + rect.y1) / 2;
  const rx = (rect.x1 - rect.x0) / 2;
  const ry = (rect.y1 - rect.y0) / 2;
  const pts = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  const rot = random() * Math.PI * 2;
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0 : Math.sqrt((i + 0.45) / n);
    const a = rot + i * golden;
    /* 抖动幅度控制在半径的 18% 以内，保证点仍在框内且分布均匀 */
    const jitter = 0.82 + random() * 0.18;
    const x = cx + Math.cos(a) * rx * t * jitter;
    const y = cy + Math.sin(a) * ry * t * jitter;
    pts.push({
      x: Math.round(Math.max(rect.x0, Math.min(rect.x1, x))),
      y: Math.round(Math.max(rect.y0, Math.min(rect.y1, y)))
    });
  }
  /* 按 y 再按 x 排序，让编号顺序在视觉上自下而上、自左而右 */
  pts.sort((p, q) => (p.y - q.y) || (p.x - q.x));
  return pts;
}

/** 从名字池里不重复地取名，池子用完则追加序号 */
function makeNamer(pool) {
  const rest = pool.slice();
  let extra = 1;
  return () => (rest.length ? rest.splice(Math.floor(Math.random() * rest.length), 1)[0] : `地点${extra++}`);
}

/**
 * 生成随机地图
 * @param {object} options { seed, count }
 * @returns {{graph:Graph, meta:object}}
 */
function generateRandomMap(options = {}) {
  const seed = (options.seed ?? (Date.now() & 0xffffffff)) >>> 0;
  const count = Math.max(6, Math.min(20, options.count || 10));
  const random = mulberry32(seed);

  /* 先用同一个种子派生出稳定的洗牌，保证名字可复现且不重复 */
  const shufflePool = pool => {
    const list = pool.slice();
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  };
  const overNames = shufflePool(PLACE_NAMES);
  const netherNames = shufflePool(NETHER_NAMES);
  let overExtra = 1;
  let netherExtra = 1;
  const nextOverName = () => (overNames.length ? overNames.pop() : `地点${overExtra++}`);
  const nextNetherName = () => (netherNames.length ? netherNames.pop() : `下界地点${netherExtra++}`);

  /* 维度分配：首末节点固定为主世界，其余每 4 个抽 1 个下界，至少 2 个 */
  const netherCount = Math.max(2, Math.min(count - 3, Math.round(count * 0.25)));
  const inner = [];
  for (let i = 1; i < count - 1; i++) inner.push(i);
  /* 用种子决定哪些内点属于下界 */
  for (let i = inner.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [inner[i], inner[j]] = [inner[j], inner[i]];
  }
  const netherIdx = new Set(inner.slice(0, netherCount));

  const ids = [];
  for (let i = 0; i < count; i++) ids.push(String.fromCharCode(65 + i));

  const overIds = ids.filter((_, i) => !netherIdx.has(i));
  const netherIds = ids.filter((_, i) => netherIdx.has(i));

  const overPts = scatterPoints(LAYOUT.overworld, overIds.length, random);
  const netherPts = scatterPoints(LAYOUT.nether, netherIds.length, random);

  const graph = new Graph();

  overIds.forEach((id, k) => {
    const isStart = id === ids[0];
    const isEnd = id === ids[ids.length - 1];
    graph.addVertex({
      id,
      name: isStart ? "起点·营地" : isEnd ? "终点·要塞" : nextOverName(),
      world: "overworld",
      x: overPts[k].x,
      y: overPts[k].y,
      danger: 0,
      pickupMask: (!isStart && !isEnd && random() < 0.3)
        ? (random() < 0.5 ? ITEM.WEAPON : ITEM.BOAT)
        : 0
    });
  });

  netherIds.forEach((id, k) => {
    graph.addVertex({
      id,
      name: nextNetherName(),
      world: "nether",
      x: netherPts[k].x,
      y: netherPts[k].y,
      danger: 0,
      pickupMask: random() < 0.18 ? ITEM.ELYTRA : 0
    });
  });

  /* 1) 每个维度内部各建一条链，保证两层各自连通 */
  const chainWithin = list => {
    for (let i = 1; i < list.length; i++) addRandomEdge(graph, list[i - 1], list[i], random, true);
  };
  chainWithin(overIds);
  chainWithin(netherIds);

  /* 2) 跨维度传送门：把欧氏距离最近的一对连起来（相当于找对应坐标） */
  const nearestPair = () => {
    let best = null;
    for (const a of overIds) {
      for (const b of netherIds) {
        const va = graph.getVertex(a);
        const vb = graph.getVertex(b);
        const d = (va.x - vb.x) ** 2 + (va.y - vb.y) ** 2;
        if (!best || d < best.d) best = { a, b, d };
      }
    }
    return best;
  };
  const portalPair = nearestPair();
  if (portalPair) graph.addEdge(portalPair.a, portalPair.b, { portal: true });

  /* 3) 补边：只连同一维度内部的点，跨维度通路一律由传送门承担 */
  const target = count - 1 + Math.floor(count * 0.75);
  let guard = 0;
  while (graph.edgeCount < target && guard++ < count * 60) {
    const a = ids[Math.floor(random() * ids.length)];
    const b = ids[Math.floor(random() * ids.length)];
    if (a === b || graph.hasEdge(a, b)) continue;
    if (graph.getVertex(a).world !== graph.getVertex(b).world) continue;
    addRandomEdge(graph, a, b, random, false);
  }

  return {
    graph,
    meta: {
      seed,
      name: "随机地图 #" + seed,
      start: ids[0],
      end: ids[ids.length - 1],
      nether: graph.ids.filter(id => graph.getVertex(id).world === "nether")
    }
  };
}

function addRandomEdge(graph, a, b, random, allowLong) {
  const sameWorld = graph.getVertex(a).world === graph.getVertex(b).world;
  const terrainType = sameWorld
    ? TERRAIN_POOL[Math.floor(random() * TERRAIN_POOL.length)]
    : "plain";
  const distance = allowLong
    ? 120 + Math.floor(random() * 320)
    : 200 + Math.floor(random() * 700);
  graph.addEdge(a, b, {
    distance,
    terrain: 30 + Math.floor(random() * 320),
    terrainType,
    dangerBase: +(0.4 + random() * 1.6).toFixed(2),
    dimension: sameWorld ? graph.getVertex(a).world : "overworld"
  });
}

function hasPortal(graph) {
  for (const id of graph.ids) {
    if (graph.neighbors(id).some(e => e.portal)) return true;
  }
  return false;
}

/* ---------------- 框选工具 ---------------- */

/** 归一化矩形：允许从右下往左上拖 */
function normalizeRect(x1, y1, x2, y2) {
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w: Math.abs(x2 - x1),
    h: Math.abs(y2 - y1)
  };
}

function pointInRect(px, py, rect) {
  return px >= rect.x && px <= rect.x + rect.w && py >= rect.y && py <= rect.y + rect.h;
}

/** 框选命中的节点 id（世界坐标与画布坐标同尺度） */
function verticesInRect(graph, rect) {
  const hit = [];
  for (const id of graph.ids) {
    const v = graph.getVertex(id);
    if (pointInRect(v.x, v.y, rect)) hit.push(id);
  }
  return hit;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    mulberry32, DEMO_GRAPH_SPEC, WORLD_LABELS, TERRAIN_LABEL, PLACE_NAMES,
    buildGraphFromSpec, generateRandomMap, addRandomEdge,
    normalizeRect, pointInRect, verticesInRect
  };
}
