"use strict";

/**
 * graph.js —— 图存储层
 * 职责：顶点/边的增删查、邻接表维护、邻接矩阵派生、结构自检。
 * 不依赖 DOM，可单独在 Node 中运行。
 */

const ITEM = Object.freeze({
  WEAPON: 1,   // 武器
  BOAT: 2,     // 船
  ELYTRA: 4,   // 鞘翅
  POTION: 8    // 迅捷药水
});

const ITEM_ORDER = [ITEM.WEAPON, ITEM.BOAT, ITEM.ELYTRA, ITEM.POTION];

const ITEM_NAME = Object.freeze({
  [ITEM.WEAPON]: "武器",
  [ITEM.BOAT]: "船",
  [ITEM.ELYTRA]: "鞘翅",
  [ITEM.POTION]: "迅捷药水"
});

const MASK_ALL = ITEM.WEAPON | ITEM.BOAT | ITEM.ELYTRA | ITEM.POTION;

/** 把掩码翻译成中文名称，0 表示空手 */
function maskLabel(mask) {
  if (!mask) return "空手";
  return ITEM_ORDER.filter(bit => mask & bit).map(bit => ITEM_NAME[bit]).join("+");
}

class Graph {
  constructor() {
    /** @type {Map<string, object>} 顶点表 */
    this.vertices = new Map();
    /** @type {Map<string, object[]>} 邻接表：id -> 出边数组 */
    this.adj = new Map();
  }

  addVertex(vertex) {
    if (!vertex || typeof vertex.id !== "string" || !vertex.id) {
      throw new Error("顶点缺少合法 id");
    }
    if (this.vertices.has(vertex.id)) {
      throw new Error("重复节点编号：" + vertex.id);
    }
    const stored = {
      name: vertex.id,
      world: "overworld",
      x: 0, y: 0,
      danger: 0,
      pickupMask: 0,
      ...vertex
    };
    if (stored.danger < 0) stored.danger = 0;
    if (stored.danger > 100) stored.danger = 100;
    this.vertices.set(stored.id, stored);
    this.adj.set(stored.id, []);
    return stored;
  }

  addEdge(a, b, options = {}) {
    if (a === b) throw new Error("不允许自环边：" + a);
    if (!this.vertices.has(a) || !this.vertices.has(b)) {
      throw new Error("边端点不存在：" + a + "-" + b);
    }
    if (this.adj.get(a).some(e => e.b === b)) {
      throw new Error("重复边：" + a + "-" + b);
    }
    const edge = {
      a, b,
      distance: 0,
      terrain: 0,
      terrainType: "plain",
      dangerBase: 0,
      dimension: "overworld",
      portal: false,
      hasRoad: false,
      ...options
    };
    if (!Number.isFinite(edge.distance) || edge.distance < 0) {
      throw new Error("距离必须为非负有限数");
    }
    if (!Number.isFinite(edge.terrain) || edge.terrain < 0) {
      throw new Error("地形耗时必须为非负有限数");
    }
    if (!Number.isFinite(edge.dangerBase) || edge.dangerBase < 0) {
      throw new Error("危险系数必须为非负有限数");
    }
    this.adj.get(a).push(edge);
    this.adj.get(b).push({ ...edge, a: b, b: a });
    return edge;
  }

  updateEdge(a, b, patch) {
    const forward = this.adj.get(a) && this.adj.get(a).find(e => e.b === b);
    const backward = this.adj.get(b) && this.adj.get(b).find(e => e.b === a);
    if (!forward || !backward) throw new Error("边不存在：" + a + "-" + b);
    for (const key of ["distance", "terrain", "dangerBase"]) {
      if (patch[key] !== undefined && (!Number.isFinite(patch[key]) || patch[key] < 0)) {
        throw new Error(key + " 必须为非负有限数");
      }
    }
    /* 地形类型只允许白名单值：地形同时决定通行时间与建设成本，脏值会污染两条链路 */
    if (patch.terrainType !== undefined && !isTerrainType(patch.terrainType)) {
      throw new Error("未知地形类型：" + patch.terrainType);
    }
    Object.assign(forward, patch);
    Object.assign(backward, patch);
    return forward;
  }

  removeEdge(a, b) {
    if (!this.adj.has(a) || !this.adj.has(b)) return false;
    const before = this.adj.get(a).length + this.adj.get(b).length;
    this.adj.set(a, this.adj.get(a).filter(e => e.b !== b));
    this.adj.set(b, this.adj.get(b).filter(e => e.b !== a));
    return this.adj.get(a).length + this.adj.get(b).length < before;
  }

  removeVertex(id) {
    if (!this.vertices.has(id)) return false;
    this.vertices.delete(id);
    this.adj.delete(id);
    for (const [key, list] of this.adj) {
      this.adj.set(key, list.filter(e => e.b !== id));
    }
    return true;
  }

  hasVertex(id) { return this.vertices.has(id); }
  hasEdge(a, b) { return !!this.adj.get(a) && this.adj.get(a).some(e => e.b === b); }
  neighbors(id) {
    const list = this.adj.get(id);
    if (!list) throw new Error("节点不存在：" + id);
    return list;
  }
  getVertex(id) { return this.vertices.get(id) || null; }
  get vertexCount() { return this.vertices.size; }
  get edgeCount() {
    let half = 0;
    for (const list of this.adj.values()) half += list.length;
    return half / 2;
  }
  get ids() { return [...this.vertices.keys()]; }

  /** 由邻接表派生邻接矩阵，未连接记 0 —— 用于教学对照与结果核对 */
  toMatrix(weightFn) {
    const ids = this.ids;
    const index = new Map(ids.map((id, i) => [id, i]));
    const matrix = ids.map(() => ids.map(() => 0));
    for (const id of ids) {
      for (const edge of this.neighbors(id)) {
        matrix[index.get(edge.a)][index.get(edge.b)] =
          Math.round(weightFn(edge) * 1000) / 1000;
      }
    }
    return { ids, matrix };
  }

  /** 自定义地图的额外校验：挖掘非法边后清扫 */
  prune() {
    for (const [id, list] of this.adj) {
      this.adj.set(id, list.filter(e => this.vertices.has(e.b)));
    }
  }

  /**
   * 结构自检：双向对称、无悬空端点、无自环、权值非负。
   * 返回 { ok, problems[], halfEdges }
   */
  validate(weightFn = e => e.distance) {
    const problems = [];
    let half = 0;
    for (const [id, list] of this.adj) {
      for (const edge of list) {
        half++;
        if (!this.vertices.has(edge.b)) problems.push(`悬空端点 ${id}→${edge.b}`);
        if (edge.b === id) problems.push(`自环 ${id}`);
        const back = this.adj.get(edge.b);
        if (!back || !back.some(e => e.b === id)) problems.push(`缺少反向边 ${id}↔${edge.b}`);
        const w = weightFn(edge);
        if (!Number.isFinite(w) || w < 0) problems.push(`非法权值 ${id}→${edge.b}`);
      }
    }
    return { ok: problems.length === 0, problems, halfEdges: half };
  }
}

/* ---- Node/浏览器双端导出（不使用 ES Module，保证 file:// 直接可跑） ---- */
if (typeof module !== "undefined" && module.exports) {
  module.exports = { Graph, ITEM, ITEM_ORDER, ITEM_NAME, MASK_ALL, maskLabel };
}
