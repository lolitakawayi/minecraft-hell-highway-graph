"use strict";

/**
 * render.js —— 画布渲染层（我的世界俯视地图，1 像素 = 1 方块）
 *
 * 设计要点：
 *  1. 地形层烘焙在一张 780×560 的离屏画布上（正好等于世界方块的格数），
 *     主画布只做一次 drawImage 放大，关闭插值 → 每个方块就是一块实心像素。
 *  2. 配色取自 Minecraft 官方 MapColor 基础色（草地 0x7FB238、森林 0x007C00、
 *     水 0x4040FF、沙 0xF7E9A3、雪 0xFFFFFF、岩浆 0xFF0000、下界岩 0x700200…）。
 *  3. 质感靠确定性哈希抖动：同一格永远同一个色，刷新/重绘不会跳。
 *  4. 细节：森林树点、雪原噪点、水边浅黄沙环、岩浆暗红脉络。
 *  5. 结构：村庄（若干 5×5 小屋 + 土路）、城堡（石墙 + 城垛 + 城门）、
 *     传送门（黑曜石框 + 紫色门面）、小屋、码头。
 *  6. 节点标记在屏幕坐标里画，尺寸不随缩放变化；每种地点有自己的图标
 *     （家 = Steve 头像、传送门 = 黑曜石地狱门、城堡、村庄、船…）。
 */

/* ---------------- 官方 MapColor 基础色 ---------------- */

const RGB = hex => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const SHADES = obj => {
  const out = {};
  for (const k in obj) out[k] = obj[k].map(RGB);
  return out;
};

/* 每个地形 3~4 个明暗档，逐格抖动出「方块颗粒」 */
const C = SHADES({
  plains: ["#4E7A1F", "#5F8A29", "#6C9A2F", "#7FB238", "#8CC43E"],
  plainsDry: ["#7E8A32", "#8A9C3C", "#9AB046", "#A8BC50"],
  plainsDark: ["#3F6118", "#4A701E", "#557F24"],
  forest: ["#054905", "#075607", "#0A6B0A", "#118C11"],
  forestTree: ["#04300A", "#06370C", "#0B4A12", "#12501A"],
  water: ["#1A1A78", "#2323A0", "#2A2AB0", "#4040FF"],
  waterShore: ["#3A5AD0", "#4A6FE0", "#5B7DEB", "#6E8FF0"],
  mountain: ["#4E4E4E", "#5C5C5C", "#707070", "#7E7E7E", "#8A8A8A"],
  snow: ["#DDE6F0", "#E9EFF6", "#F2F7FC", "#FFFFFF"],
  ice: ["#A0C8F0", "#B8D8F8"],
  sand: ["#DCC97C", "#E8D68C", "#EFE096", "#F7E9A3"],
  lava: ["#C4200F", "#E22710", "#FF3A1E", "#FF6A2A"],
  netherrack: ["#3E0100", "#4A0100", "#5E0100", "#700200", "#7E0A05"],
  crimson: ["#8E2223", "#A82A2B", "#BD3031"],
  dirt: ["#6B4A32", "#7A5539", "#8A6143", "#976D4D"],
  stone: ["#5C5C5C", "#6A6A6A", "#7A7A7A", "#8A8A8A"],
  obsidian: ["#120B1C", "#1E1330", "#2A1B44"],
  gravel: ["#6E6E6E", "#7E7E7E", "#8E8E8E"]
});

/* 结构用色 */
const B = Object.freeze({
  wall: "#976D4D",
  wallDark: "#6B4A32",
  roof: "#A0784A",
  roofDark: "#8A6238",
  door: "#4A3420",
  path: "#A98A5E",
  pathDark: "#7A5F3C",
  stone: "#8A8A8A",
  stoneDark: "#707070",
  stoneLight: "#9E9E9E",
  obsidian: "#1A1024",
  portalCore: "#A97CE0",
  portalDeep: "#7A4FC0",
  portalHot: "#C9A6F5",
  lava: "#FF3A1E",
  banner: "#BD3031",
  plank: "#B08A4B",
  void: "#0B090C"
});

/* 地形标识（写进生物群系地图的字节） */
const BIOME = Object.freeze({
  VOID: 0,
  PLAINS: 1,
  FOREST: 2,
  WATER: 3,
  MOUNTAIN: 4,
  SAND: 5,
  SNOW: 6,
  LAVA: 7,
  NETHER: 8,
  CRIMSON: 9,
  DIRT: 10,
  STONE: 11,
  OBSIDIAN: 12,
  BASALT: 13,
  GRAVEL: 14
});

/* 渲染层自用的少量固定色 */
const PALETTE = Object.freeze({
  path: "#F2D94E",
  pathGlow: "rgba(242, 217, 78, .18)",
  mst: "#63C6A0",
  danger: "#D9534F",
  portal: "#A97CE0",
  road: "#C9A227",
  text: "#FFFFFF",
  textDim: "#E8E0CE",
  ink: "rgba(0, 0, 0, .72)"
});

const WORLD_BOX = Object.freeze({ w: 780, h: 560 });

/* ---------------- 确定性哈希 ---------------- */

function hash2(x, y, s) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(s | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/* ---- 平滑 value noise：格点取哈希 + 双线性插值，得到自然的成片起伏 ---- */

const smoothstep = t => t * t * (3 - 2 * t);

/** 单层 value noise，cell 为格点边长（像素） */
function noise2(x, y, cell, seed) {
  const gx = x / cell, gy = y / cell;
  const x0 = Math.floor(gx), y0 = Math.floor(gy);
  const fx = smoothstep(gx - x0), fy = smoothstep(gy - y0);
  const a = hash2(x0, y0, seed);
  const b = hash2(x0 + 1, y0, seed);
  const c = hash2(x0, y0 + 1, seed);
  const d = hash2(x0 + 1, y0 + 1, seed);
  const top = a + (b - a) * fx;
  const bot = c + (d - c) * fx;
  return top + (bot - top) * fy;
}

/** 三层叠加：大尺度地貌 + 中尺度色块 + 小尺度颗粒 */
function fbm2(x, y, seed) {
  return noise2(x, y, 96, seed) * 0.52
       + noise2(x, y, 34, seed + 331) * 0.31
       + noise2(x, y, 11, seed + 977) * 0.17;
}

/* ---------------- 生物群系栅格 ---------------- */

/** 边缘按噪声啃掉一部分像素，区域边界呈碎点状，不像矢量矩形 */
function fillBioRect(bio, rect, id, seed, feather = 9) {
  const W = WORLD_BOX.w, H = WORLD_BOX.h;
  const x0 = Math.max(0, Math.round(rect.x0));
  const x1 = Math.min(W - 1, Math.round(rect.x1));
  const y0 = Math.max(0, Math.round(rect.y0));
  const y1 = Math.min(H - 1, Math.round(rect.y1));
  for (let y = y0; y <= y1; y++) {
    const row = y * W;
    const dy = Math.min(y - y0, y1 - y);
    for (let x = x0; x <= x1; x++) {
      const dx = Math.min(x - x0, x1 - x);
      const d = Math.min(dx, dy);
      if (d < feather) {
        /* 越靠近边越容易被丢弃：中心必填，最外圈只剩约 30% */
        const keep = 0.30 + (d / feather) * 0.70;
        if (hash2(x, y, seed) > keep) continue;
      }
      bio[row + x] = id;
    }
  }
}

function inBox(box, p) {
  return p.x >= box.x0 && p.x <= box.x1 && p.y >= box.y0 && p.y <= box.y1;
}

/** 有机椭圆斑块：逐行算半宽 + 边缘粗糙化，避免规则圆形 */
function stampBlob(bio, cx, cy, rx, ry, id, seed) {
  const W = WORLD_BOX.w, H = WORLD_BOX.h;
  const y0 = Math.max(0, Math.floor(cy - ry));
  const y1 = Math.min(H - 1, Math.ceil(cy + ry));
  const rxs = Math.max(1, rx), rys = Math.max(1, ry);
  for (let y = y0; y <= y1; y++) {
    const ny = (y - cy) / rys;
    if (ny < -1 || ny > 1) continue;
    const base = Math.sqrt(Math.max(0, 1 - ny * ny));
    const wob = 0.80 + 0.36 * hash2(0, y, seed);
    const hw = rxs * base * wob;
    if (hw < 0.5) continue;
    const xs = Math.max(0, Math.round(cx - hw));
    const xe = Math.min(W - 1, Math.round(cx + hw));
    const row = y * W;
    for (let x = xs; x <= xe; x++) {
      /* 边缘按 2×2 粒度啃掉一些像素，边界不会像矢量圆 */
      if (hash2(x >> 1, y >> 1, seed + 31) < 0.10) continue;
      bio[row + x] = id;
    }
  }
}

/**
 * 沿线段铺一串斑块（河流、森林带、岩浆脉络都用它）。
 * 关键点：斑块中心做「垂直方向噪声偏移」，宽度也随噪声涨落，
 * 这样长条地形不会退化成一条笔直的斜线，而是自然的弯折带状地貌。
 */
function stampChain(bio, x0, y0, x1, y1, spec, seed) {
  const len = Math.hypot(x1 - x0, y1 - y0);
  if (len < 1) {
    stampBlob(bio, x0, y0, spec.r, spec.r * (spec.sy || 1), spec.id, seed);
    return;
  }
  const nx = -(y1 - y0) / len;   // 单位法向
  const ny = (x1 - x0) / len;
  const step = Math.max(3, spec.r * 0.34);
  const n = Math.max(2, Math.ceil(len / step));
  const amp = (spec.curve != null ? spec.curve : 0.55) * spec.r;

  for (let i = 0; i <= n; i++) {
    const t = i / n;
    /* 低频摆动 + 高频抖动，两次采样让带状边界有粗细变化 */
    const wob = (noise2(i * 9, 0, 26, seed) - 0.5) * 2 * amp
              + (hash2(i, 1, seed) - 0.5) * amp * 0.5;
    const cx = x0 + (x1 - x0) * t + nx * wob;
    const cy = y0 + (y1 - y0) * t + ny * wob;
    const k = 0.70 + 0.60 * noise2(i * 7, 5, 20, seed + 61);
    const rr = spec.r * k;
    stampBlob(bio, cx, cy, rr, rr * (spec.sy || 1), spec.id, seed + i * 131);
    /* 每 4 步额外贴一个偏心斑块，边缘出锯齿与毛刺 */
    if (i % 4 === 0) {
      const ox = (hash2(i, 7, seed) - 0.5) * spec.r * 1.5;
      const oy = (hash2(i, 13, seed) - 0.5) * spec.r * 1.5;
      stampBlob(bio, cx + ox, cy + oy, rr * 0.62, rr * 0.62 * (spec.sy || 1), spec.id, seed + i * 17);
    }
  }
}

/* 不同地形沿路铺成多宽的带。
   顺序很关键：先铺水域（河流），再铺山地（山脊），最后铺森林与平原，
   这样河流不会被森林盖死，山脚也不会被草吃光。 */
const TERRAIN_BAND = {
  plain: { id: BIOME.PLAINS, r: 21, curve: 0.50 },
  forest: { id: BIOME.FOREST, r: 29, curve: 0.62 },
  water: { id: BIOME.WATER, r: 22, curve: 0.78, sy: 0.82 },
  mountain: { id: BIOME.MOUNTAIN, r: 27, curve: 0.60, sy: 0.86 },
  lava: { id: BIOME.LAVA, r: 4.2, sy: 0.9, curve: 0.4 }
};

/* 绘制优先级：数字小的先铺，大的后铺（后铺覆盖先铺） */
const TERRAIN_ORDER = { water: 0, lava: 1, mountain: 2, forest: 3, plain: 4 };

const NETHER_BAND = {
  plain: { id: BIOME.CRIMSON, r: 17, curve: 0.5 },
  forest: { id: BIOME.CRIMSON, r: 21, curve: 0.55 },
  water: { id: BIOME.LAVA, r: 12, curve: 0.6 },
  mountain: { id: BIOME.BASALT, r: 18, curve: 0.5 },
  lava: { id: BIOME.LAVA, r: 5, curve: 0.4 }
};

const NETHER_ORDER = { water: 0, lava: 1, mountain: 2, forest: 3, plain: 4 };

/* ---------------- 结构类型判定 ---------------- */

function structureKind(v) {
  const n = v.name || "";
  if (/城堡|要塞|堡垒/.test(n)) return "castle";
  if (/传送门|地狱门|下界门/.test(n)) return "portal";
  if (/河口|码头|港口|渡口/.test(n)) return "dock";
  if (/家|小屋|木屋|营地|帐篷/.test(n)) return "home";
  if (/村|镇|哨站|营地/.test(n)) return "village";
  if (v.world === "nether") return "portal";
  return null;
}

/* 节点图标类型（屏幕坐标里画的那枚小图标） */
function iconKind(v) {
  const n = v.name || "";
  if (/传送门|地狱门|下界门/.test(n)) return "portal";
  if (/家|小屋|木屋/.test(n)) return "steve";
  if (/城堡|要塞|堡垒/.test(n)) return "castle";
  if (/村|镇|营地|哨站/.test(n)) return "village";
  if (/河口|码头|港口|渡口/.test(n)) return "boat";
  if (/出口|入口/.test(n)) return "exit";
  if (v.world === "nether") return "nether";
  return "grass";
}

/* ================================================================= */

class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    this.fit = { scale: 1, ox: 0, oy: 0 };
    this.view = {
      graph: null,
      start: null,
      end: null,
      selection: new Set(),
      hover: null,
      tool: "select",
      dangerValue: 10,
      highlightEdges: [],        // [{a,b,color,width,dash,glow}]
      highlightNodes: new Map(), // id -> color
      path: [],
      pathMask: [],
      rect: null,
      linkFrom: null,            // 连线工具的起点（画虚线预览）
      cursor: null,              // 当前鼠标的世界坐标
      selectedEdge: null,        // 被选中的通路 {a,b}，用于「改写地形」时的定位高亮
      pulse: 0
    };

    /* 地形纹理（1 方块 = 1 像素），只在图结构变化时重烘焙 */
    this.tex = document.createElement("canvas");
    this.tex.width = WORLD_BOX.w;
    this.tex.height = WORLD_BOX.h;
    this.texCtx = this.tex.getContext("2d");
    this.texSig = null;
    this.texSeed = 1;
    /* 拖动节点时先冻结地形烘焙，避免每帧重算 43 万像素 */
    this.suspendTex = false;

    this.resize();
    window.addEventListener("resize", () => this.resize());
  }

  resize() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    this.width = Math.max(320, Math.floor(rect.width));
    this.height = Math.max(280, Math.floor(rect.height));
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.canvas.style.width = this.width + "px";
    this.canvas.style.height = this.height + "px";
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.computeFit();
    this.draw();
  }

  computeFit() {
    const pad = 26;
    const scale = Math.min(
      (this.width - pad * 2) / WORLD_BOX.w,
      (this.height - pad * 2) / WORLD_BOX.h
    );
    this.fit.scale = Math.max(0.35, scale);
    this.fit.ox = (this.width - WORLD_BOX.w * this.fit.scale) / 2;
    this.fit.oy = (this.height - WORLD_BOX.h * this.fit.scale) / 2;
  }

  toScreen(x, y) {
    return { x: x * this.fit.scale + this.fit.ox, y: y * this.fit.scale + this.fit.oy };
  }

  toWorld(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: (clientX - rect.left - this.fit.ox) / this.fit.scale,
      y: (clientY - rect.top - this.fit.oy) / this.fit.scale
    };
  }

  set(data) {
    Object.assign(this.view, data);
    this.draw();
  }

  clearHighlights() {
    this.view.highlightEdges = [];
    this.view.highlightNodes = new Map();
    this.view.path = [];
    this.view.pathMask = [];
    this.draw();
  }

  /* ================= 主绘制 ================= */

  draw() {
    const ctx = this.ctx;
    const { graph } = this.view;
    ctx.clearRect(0, 0, this.width, this.height);
    if (!graph) return;

    this.ensureTexture(graph);

    /* ---- 世界层：地形 + 通路 + 算法高亮（全部按 780×560 世界坐标画） ---- */
    ctx.save();
    ctx.translate(this.fit.ox, this.fit.oy);
    ctx.scale(this.fit.scale, this.fit.scale);

    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.tex, 0, 0);
    ctx.imageSmoothingEnabled = true;

    this.drawEdges(graph);
    this.drawSelectedEdge(graph);
    this.drawHighlights(graph);
    this.drawPath(graph);
    this.drawLinkPreview(graph);
    if (this.view.rect) this.drawRect();
    ctx.restore();

    /* ---- 屏幕层：分区标签 + 节点标记（尺寸恒定，缩小时也不会糊） ---- */
    this.drawRegionLabels(graph);
    this.drawNodes(graph);
  }

  /* ================= 地形纹理 ================= */

  textureSignature(graph) {
    const parts = [graph.vertexCount, graph.edgeCount];
    for (const id of graph.ids) {
      const v = graph.getVertex(id);
      parts.push(id, v.x, v.y, v.world, v.name);
    }
    for (const id of graph.ids) {
      for (const edge of graph.neighbors(id)) {
        if (id > edge.b) continue;
        /* terrainType 决定走廊铺什么地层；distance 决定走廊宽窄 → 两者都必须进签名 */
        parts.push(id, edge.b, edge.terrainType, edge.portal ? 1 : 0, Math.round(edge.distance));
      }
    }
    return parts.join("|");
  }

  ensureTexture(graph) {
    if (this.suspendTex && this.texSig) return;
    const sig = this.textureSignature(graph);
    if (this.texSig === sig) return;
    this.texSig = sig;
    this.texSeed = hashString(sig);
    this.buildTexture(graph);
  }

  /**
   * 维度分区：
   *  - 主世界占满整张地图（整块大地）；
   *  - 下界是叠在大地之上的一块「维度条带」，由下界节点的包围盒撑开，
   *    并保证最小尺寸，避免两个下界节点共线时退化成一条细缝。
   * 返回的 netherMask 用于把两边地形严格隔开，互不侵入。
   */
  regionsOf(graph) {
    const over = [], nether = [];
    for (const id of graph.ids) {
      const v = graph.getVertex(id);
      (v.world === "nether" ? nether : over).push(v);
    }

    const bounds = list => {
      if (!list.length) return null;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const v of list) {
        x0 = Math.min(x0, v.x); y0 = Math.min(y0, v.y);
        x1 = Math.max(x1, v.x); y1 = Math.max(y1, v.y);
      }
      return { x0, y0, x1, y1 };
    };

    let netherBox = null;
    const nb = bounds(nether);
    if (nb) {
      const pad = 46;
      let x0 = nb.x0 - pad, x1 = nb.x1 + pad;
      let y0 = nb.y0 - pad, y1 = nb.y1 + pad;
      /* 最小 150×118，保证条带看起来是一块完整地貌 */
      const grow = (a, b, min) => {
        const need = min - (b - a);
        if (need <= 0) return [a, b];
        return [a - need / 2, b + need / 2];
      };
      [x0, x1] = grow(x0, x1, 150);
      [y0, y1] = grow(y0, y1, 118);
      netherBox = {
        x0: Math.max(6, Math.round(x0)), y0: Math.max(6, Math.round(y0)),
        x1: Math.min(WORLD_BOX.w - 7, Math.round(x1)), y1: Math.min(WORLD_BOX.h - 7, Math.round(y1))
      };
    }

    return {
      over: { x0: 0, y0: 0, x1: WORLD_BOX.w - 1, y1: WORLD_BOX.h - 1 },
      nether: netherBox,
      overVerts: over,
      netherVerts: nether
    };
  }

  buildTexture(graph) {
    const seed = this.texSeed;
    const regions = this.regionsOf(graph);
    const bio = new Uint8Array(WORLD_BOX.w * WORLD_BOX.h);

    /* 1) 分区底色：主世界整块草原 / 下界是叠在上面的一块带碎边的下界岩 */
    if (regions.over) fillBioRect(bio, regions.over, BIOME.PLAINS, seed + 7, 0);
    if (regions.nether) fillBioRect(bio, regions.nether, BIOME.NETHER, seed + 11, 15);

    /* 2) 每条边把自己的地形铺成一条走廊，且不越出所属维度。
          按「水 → 岩浆 → 山地 → 森林 → 平原」的顺序铺，避免河被草盖死。 */
    const nb = regions.nether;
    const edges = [];
    for (const id of graph.ids) {
      for (const edge of graph.neighbors(id)) {
        if (id > edge.b) continue;
        if (edge.portal) continue;
        edges.push({ a: id, b: edge.b, edge });
      }
    }
    edges.sort((p, q) => {
      const pa = graph.getVertex(p.a).world === "nether";
      const qa = graph.getVertex(q.a).world === "nether";
      if (pa !== qa) return pa ? 1 : -1;
      const po = (pa ? NETHER_ORDER : TERRAIN_ORDER)[p.edge.terrainType] ?? 5;
      const qo = (qa ? NETHER_ORDER : TERRAIN_ORDER)[q.edge.terrainType] ?? 5;
      return po - qo;
    });

    for (const { a: id, b: bid, edge } of edges) {
      const a = graph.getVertex(id);
      const b = graph.getVertex(bid);
      const isNether = a.world === "nether";
      if (isNether && !nb) continue;
      const table = isNether ? NETHER_BAND : TERRAIN_BAND;
      const spec = table[edge.terrainType] || table.plain;
      const eSeed = seed + hashString(id + bid + edge.terrainType);
      const scratch = new Uint8Array(bio.length);
      stampChain(scratch, a.x, a.y, b.x, b.y, spec, eSeed);
      const x0 = isNether ? Math.floor(nb.x0) : 0;
      const x1 = isNether ? Math.ceil(nb.x1) : WORLD_BOX.w - 1;
      const y0 = isNether ? Math.floor(nb.y0) : 0;
      const y1 = isNether ? Math.ceil(nb.y1) : WORLD_BOX.h - 1;
      for (let y = Math.max(0, y0); y <= Math.min(WORLD_BOX.h - 1, y1); y++) {
        const row = y * WORLD_BOX.w;
        for (let x = Math.max(0, x0); x <= Math.min(WORLD_BOX.w - 1, x1); x++) {
          if (!scratch[row + x]) continue;
          /* 主世界走廊不得压进下界条带 */
          if (!isNether && nb && x >= nb.x0 && x <= nb.x1 && y >= nb.y0 && y <= nb.y1) continue;
          bio[row + x] = scratch[row + x];
        }
      }
    }

    /* 3) 主世界空旷处放雪原与沙漠，下界放绯红菌岩 */
    if (regions.over) {
      const spots = this.emptySpots(regions.over, regions.overVerts, regions.nether);
      if (spots[0]) stampBlob(bio, spots[0].x, spots[0].y, 30, 24, BIOME.SNOW, seed + 401);
      if (spots[1]) stampBlob(bio, spots[1].x, spots[1].y, 34, 26, BIOME.SAND, seed + 409);
    }
    if (regions.nether) {
      const r = regions.nether;
      for (let i = 0; i < 6; i++) {
        const x = r.x0 + (r.x1 - r.x0) * hash2(i, 3, seed);
        const y = r.y0 + (r.y1 - r.y0) * hash2(i, 9, seed);
        stampBlob(bio, x, y, 8 + hash2(i, 11, seed) * 10, 6 + hash2(i, 13, seed) * 8, BIOME.CRIMSON, seed + i * 71);
      }
    }

    /* 4) 逐像素上色（抖动 + 细节） */
    this.paintPixels(bio, seed);

    /* 5) 结构层：村庄 / 城堡 / 传送门 / 小屋 / 码头 */
    this.paintStructures(graph);
  }

  /** 在矩形里挑离所有节点最远的几个位置（间隔 ≥90），用来放雪原和沙漠 */
  emptySpots(rect, verts, avoid) {
    const cand = [];
    for (let y = rect.y0 + 30; y <= rect.y1 - 30; y += 11) {
      for (let x = rect.x0 + 30; x <= rect.x1 - 30; x += 11) {
        if (avoid && x >= avoid.x0 - 24 && x <= avoid.x1 + 24 && y >= avoid.y0 - 24 && y <= avoid.y1 + 24) continue;
        let d = Infinity;
        for (const v of verts) {
          const dd = Math.hypot(v.x - x, v.y - y);
          if (dd < d) d = dd;
        }
        cand.push({ x, y, d });
      }
    }
    cand.sort((p, q) => q.d - p.d);
    const picked = [];
    for (const c of cand) {
      if (picked.every(p => Math.hypot(p.x - c.x, p.y - c.y) > 110)) picked.push(c);
      if (picked.length >= 2) break;
    }
    return picked;
  }

  /**
   * 逐像素上色：官方色阶 + 平滑噪声起伏 + 各群系细节。
   * 噪声场先按 2 像素粒度预算成 Float32Array，再双线性放大，
   * 这样 43 万像素的烘焙控制在几十毫秒内。
   */
  paintPixels(bio, seed) {
    const W = WORLD_BOX.w, H = WORLD_BOX.h;
    const ctx = this.texCtx;
    const img = ctx.createImageData(W, H);
    const data = img.data;
    const at = (x, y) => (x < 0 || y < 0 || x >= W || y >= H) ? 0 : bio[y * W + x];
    const near = (x, y, id, r) =>
      at(x - r, y) === id || at(x + r, y) === id || at(x, y - r) === id || at(x, y + r) === id;

    /* 半分辨率噪声场（390×280），逐像素双线性取样 */
    const NW = Math.ceil(W / 2), NH = Math.ceil(H / 2);
    const field = new Float32Array(NW * NH);
    for (let j = 0; j < NH; j++) {
      for (let i = 0; i < NW; i++) field[j * NW + i] = fbm2(i * 2, j * 2, seed);
    }
    const sample = (x, y) => {
      const fx = x / 2, fy = y / 2;
      const i0 = Math.min(NW - 1, fx | 0), j0 = Math.min(NH - 1, fy | 0);
      const i1 = Math.min(NW - 1, i0 + 1), j1 = Math.min(NH - 1, j0 + 1);
      const tx = fx - i0, ty = fy - j0;
      const a = field[j0 * NW + i0], b = field[j0 * NW + i1];
      const c = field[j1 * NW + i0], d = field[j1 * NW + i1];
      const top = a + (b - a) * tx;
      const bot = c + (d - c) * tx;
      return top + (bot - top) * ty;
    };

    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        const b = bio[row + x];
        const i = (row + x) * 4;
        if (b === BIOME.VOID) {
          data[i] = 11; data[i + 1] = 9; data[i + 2] = 12; data[i + 3] = 255;
          continue;
        }
        const fine = hash2(x, y, seed);        // 单格颗粒
        const n = sample(x, y);                // 0..1 的平滑地貌
        const mid = hash2(x >> 2, y >> 2, seed + 17);
        let c;

        switch (b) {
          case BIOME.PLAINS: {
            /* 噪声决定冷暖与明暗：0.5 附近是标准草绿，偏低偏干、偏高偏深 */
            if (n > 0.62) c = C.plainsDry[((fine * 3) + (n > 0.72 ? 1 : 0)) | 0];
            else if (n < 0.40) c = C.plainsDark[(fine * 3) | 0];
            else c = C.plains[(fine * 5) | 0];
            /* 细碎的深草点，让大色块里透出草叶 */
            if (mid > 0.90) c = C.plainsDark[(fine * 3) | 0];
            if (fine > 0.9972) c = [232, 210, 76];
            if (fine < 0.0018) c = [217, 74, 74];
            /* 水岸沙环：2 格内变沙，3 格内稀疏过渡 */
            if (near(x, y, BIOME.WATER, 2)) c = C.sand[(fine * 4) | 0];
            else if (near(x, y, BIOME.WATER, 3) && fine > 0.5) c = C.sand[0];
            break;
          }
          case BIOME.FOREST: {
            c = C.forest[(fine * 4) | 0];
            /* 树冠：噪声高的地方密、低的地方疏，形成林中空地 */
            const dense = n > 0.54;
            const tree = dense ? fine < 0.46 : fine < 0.10;
            if (tree) c = C.forestTree[(fine * 4) | 0];
            if (n > 0.72 && mid > 0.6) c = C.forestTree[0];
            if (near(x, y, BIOME.WATER, 2)) c = C.sand[(fine * 4) | 0];
            break;
          }
          case BIOME.WATER: {
            const deep = at(x - 1, y) === BIOME.WATER && at(x + 1, y) === BIOME.WATER &&
                         at(x, y - 1) === BIOME.WATER && at(x, y + 1) === BIOME.WATER;
            c = deep ? C.water[(fine * 4) | 0] : C.waterShore[(fine * 4) | 0];
            if (deep && (y % 6 === 0) && fine > 0.45) c = C.waterShore[3];
            break;
          }
          case BIOME.MOUNTAIN: {
            c = C.mountain[(fine * 5) | 0];
            /* 高处积雪：用噪声高度，而不是块状阈值 */
            if (n > 0.58 || (mid > 0.88 && fine > 0.3)) c = C.snow[(fine * 4) | 0];
            if (fine < 0.012) c = C.gravel[(fine * 3) | 0];
            break;
          }
          case BIOME.SAND:
            c = C.sand[(fine * 4) | 0];
            if (n < 0.42) c = C.sand[0];
            break;
          case BIOME.SNOW:
            c = C.snow[(fine * 4) | 0];
            if (n < 0.40) c = C.ice[(fine * 2) | 0];
            break;
          case BIOME.LAVA: {
            const core = at(x - 1, y) === BIOME.LAVA && at(x + 1, y) === BIOME.LAVA &&
                         at(x, y - 1) === BIOME.LAVA && at(x, y + 1) === BIOME.LAVA;
            c = core ? C.lava[2 + ((fine * 2) | 0)] : C.lava[(fine * 2) | 0];
            if (core && fine > 0.82) c = [255, 200, 120];
            break;
          }
          case BIOME.NETHER:
            c = C.netherrack[(fine * 5) | 0];
            if (n < 0.38) c = C.netherrack[0];
            if (mid > 0.93) c = C.netherrack[4];
            break;
          case BIOME.CRIMSON:
            c = C.crimson[(fine * 3) | 0];
            if (n < 0.40) c = C.netherrack[2];
            break;
          case BIOME.BASALT:
            c = C.stone[(fine * 2) | 0];
            if (n > 0.60) c = C.obsidian[1];
            break;
          case BIOME.GRAVEL:
            c = C.gravel[(fine * 3) | 0];
            break;
          case BIOME.STONE:
            c = ((y >> 1) % 2 === 0 ? (x % 5 === 0) : ((x + 2) % 5 === 0))
              ? C.stone[0] : C.stone[2];
            break;
          case BIOME.DIRT:
            c = C.dirt[(fine * 4) | 0];
            break;
          case BIOME.OBSIDIAN:
            c = C.obsidian[(fine * 3) | 0];
            break;
          default:
            c = C.plains[1];
        }

        data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  /* ---------- 结构层（直接往纹理上画整数像素矩形，天然不带抗锯齿） ---------- */

  paintStructures(graph) {
    const ctx = this.texCtx;
    for (const id of graph.ids) {
      const v = graph.getVertex(id);
      const kind = structureKind(v);
      if (!kind) continue;
      ctx.save();
      ctx.translate(Math.round(v.x), Math.round(v.y));
      switch (kind) {
        case "village": this.paintVillage(ctx); break;
        case "castle": this.paintCastle(ctx); break;
        case "portal": this.paintPortal(ctx); break;
        case "home": this.paintHome(ctx); break;
        case "dock": this.paintDock(ctx); break;
      }
      ctx.restore();
    }
  }

  /** 村庄：四座 5×5 小屋 + 十字土路 + 水井 */
  paintVillage(ctx) {
    const huts = [[-26, -17], [25, -19], [-23, 18], [26, 17]];

    /* 十字土路：先压暗边，再铺亮面 */
    ctx.fillStyle = B.pathDark;
    ctx.fillRect(-32, -2, 64, 4);
    ctx.fillRect(-2, -26, 4, 52);
    ctx.fillStyle = B.path;
    ctx.fillRect(-32, -1, 64, 2);
    ctx.fillRect(-1, -26, 2, 52);

    for (const [hx, hy] of huts) {
      /* 从屋门口连一条 2 格宽的土路到十字路口 */
      ctx.fillStyle = B.path;
      if (hx < 0) ctx.fillRect(hx + 3, -1, -hx, 2);
      else ctx.fillRect(0, -1, hx, 2);
      if (hy < 0) ctx.fillRect(-1, hy + 3, 2, -hy);
      else ctx.fillRect(-1, 0, 2, hy);

      /* 屋身（5×5 方块） */
      ctx.fillStyle = B.wallDark;
      ctx.fillRect(hx - 2, hy - 2, 5, 5);
      ctx.fillStyle = B.roof;
      ctx.fillRect(hx - 2, hy - 2, 5, 3);
      ctx.fillStyle = B.roofDark;
      ctx.fillRect(hx - 2, hy, 5, 1);
      ctx.fillStyle = B.door;
      ctx.fillRect(hx, hy + 2, 1, 1);
    }

    /* 水井：4×4 石框 + 中间 2×2 水 */
    ctx.fillStyle = B.stone;
    ctx.fillRect(-3, -3, 6, 6);
    ctx.fillStyle = "#2A2AB0";
    ctx.fillRect(-2, -2, 4, 4);
    ctx.fillStyle = "#4040FF";
    ctx.fillRect(-1, -1, 2, 2);
  }

  /** 城堡：石墙 + 城垛 + 角楼 + 城门 + 旗帜 */
  paintCastle(ctx) {
    const w = 30, h = 22;
    ctx.fillStyle = B.stoneDark;
    ctx.fillRect(-w, -h, w * 2, 3);
    ctx.fillRect(-w, h - 3, w * 2, 3);
    ctx.fillRect(-w, -h, 3, h * 2);
    ctx.fillRect(w - 3, -h, 3, h * 2);
    ctx.fillStyle = B.stoneLight;
    ctx.fillRect(-w, -h, w * 2, 1);
    ctx.fillRect(-w, -h, 1, h * 2);
    /* 城垛 */
    for (let i = -w; i < w; i += 6) {
      ctx.fillRect(i, -h - 2, 3, 2);
      ctx.fillRect(i, h, 3, 2);
    }
    for (let j = -h; j < h; j += 6) {
      ctx.fillRect(-w - 2, j, 2, 3);
      ctx.fillRect(w, j, 2, 3);
    }
    /* 角楼 */
    ctx.fillStyle = B.stone;
    ctx.fillRect(-w - 3, -h - 3, 8, 8);
    ctx.fillRect(w - 5, -h - 3, 8, 8);
    ctx.fillRect(-w - 3, h - 5, 8, 8);
    ctx.fillRect(w - 5, h - 5, 8, 8);
    /* 城门 */
    ctx.fillStyle = B.door;
    ctx.fillRect(-3, h - 4, 6, 4);
    /* 旗帜 */
    ctx.fillStyle = "#5A4028";
    ctx.fillRect(-1, -h - 14, 2, 11);
    ctx.fillStyle = B.banner;
    ctx.fillRect(1, -h - 14, 6, 4);
  }

  /** 传送门：黑曜石框 + 紫色门面 */
  paintPortal(ctx) {
    ctx.fillStyle = B.obsidian;
    ctx.fillRect(-5, -6, 10, 12);
    ctx.fillStyle = B.portalDeep;
    ctx.fillRect(-3, -4, 6, 8);
    ctx.fillStyle = B.portalCore;
    ctx.fillRect(-2, -3, 4, 6);
    ctx.fillStyle = B.portalHot;
    ctx.fillRect(-1, -2, 2, 3);
    ctx.fillStyle = "#2A1B44";
    ctx.fillRect(-3, -4, 1, 1);
    ctx.fillRect(2, 2, 1, 1);
  }

  /** 小屋：木屋 + 屋顶 + 门 + 门前土路 */
  paintHome(ctx) {
    ctx.fillStyle = B.wallDark;
    ctx.fillRect(-6, -5, 12, 10);
    ctx.fillStyle = B.roof;
    ctx.fillRect(-6, -5, 12, 6);
    ctx.fillStyle = B.roofDark;
    ctx.fillRect(-6, 0, 12, 1);
    ctx.fillStyle = B.door;
    ctx.fillRect(-1, 2, 2, 3);
    ctx.fillStyle = B.path;
    ctx.fillRect(-1, 5, 2, 8);
  }

  /** 码头：木板栈桥 + 小船 */
  paintDock(ctx) {
    ctx.fillStyle = B.plank;
    ctx.fillRect(-12, -2, 24, 4);
    ctx.fillStyle = "#8B5A2B";
    ctx.fillRect(-14, 4, 9, 4);
    ctx.fillStyle = "#E8E0CE";
    ctx.fillRect(-11, 1, 3, 4);
  }

  /* ================= 通路 ================= */

  drawEdges(graph) {
    for (const id of graph.ids) {
      for (const edge of graph.neighbors(id)) {
        if (id > edge.b) continue;
        const a = graph.getVertex(id);
        const b = graph.getVertex(edge.b);
        this.strokeEdge(a, b, edge);
      }
    }
  }

  strokeEdge(a, b, edge) {
    const ctx = this.ctx;
    ctx.save();
    ctx.lineCap = "round";

    if (edge.portal) {
      /* 传送门连线：紫色虚线，表示不走路 */
      ctx.strokeStyle = "rgba(0,0,0,.45)";
      ctx.lineWidth = 5;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.setLineDash([7, 5]);
      ctx.strokeStyle = PALETTE.portal;
      ctx.lineWidth = 2.6;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
      return;
    }

    const base = this.terrainInk(edge.terrainType);
    const weight = travelTime(this.view.graph, edge, 0);
    const t = Math.max(0, Math.min(1, weight / 3000));

    /* 深色底衬：保证在草原/雪地/水面上都看得清 */
    ctx.strokeStyle = "rgba(0,0,0,.38)";
    ctx.lineWidth = 4.6 + t * 2.2;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();

    /* 地形色芯线：权重越重越粗 */
    ctx.strokeStyle = base;
    ctx.lineWidth = 1.7 + t * 2.4;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();

    /* 已建公路：土路 + 中心亮线 */
    if (edge.hasRoad) {
      ctx.strokeStyle = "rgba(40,26,14,.85)";
      ctx.lineWidth = 5.4;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.strokeStyle = B.path;
      ctx.lineWidth = 3.6;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.setLineDash([8, 6]);
      ctx.strokeStyle = "#F2E0A8";
      ctx.lineWidth = 1.1;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  /** 被选中的通路：外描一圈金色光晕，让「改地形」的落点一眼可见 */
  drawSelectedEdge(graph) {
    const sel = this.view.selectedEdge;
    if (!sel) return;
    const a = graph.getVertex(sel.a);
    const b = graph.getVertex(sel.b);
    if (!a || !b) return;
    const edge = graph.neighbors(sel.a).find(e => e.b === sel.b);
    if (!edge) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.lineCap = "round";
    ctx.strokeStyle = "rgba(255,212,102,.95)";
    ctx.lineWidth = 7.5;
    ctx.globalAlpha = 0.32;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "#FFD871";
    ctx.lineWidth = 2.2;
    ctx.setLineDash([4, 4]);
    ctx.lineDashOffset = -((performance.now() / 60) % 16);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  /** 地形色的提亮版，用作连线颜色 */
  terrainInk(type) {
    switch (type) {
      case "water": return "#7FB6FF";
      case "forest": return "#63C66A";
      case "mountain": return "#C8CDD4";
      case "lava": return "#FF7A45";
      default: return "#E8DC9A";
    }
  }

  drawHighlights(graph) {
    const ctx = this.ctx;
    for (const item of this.view.highlightEdges) {
      const a = graph.getVertex(item.a);
      const b = graph.getVertex(item.b);
      if (!a || !b) continue;
      ctx.save();
      ctx.lineCap = "round";
      if (item.dash) ctx.setLineDash(item.dash);
      if (item.glow) {
        ctx.strokeStyle = this.alpha(item.color, .22);
        ctx.lineWidth = (item.width || 3) + 8;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
      ctx.strokeStyle = item.color;
      ctx.lineWidth = item.width || 3;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.restore();
    }
  }

  drawPath(graph) {
    const path = this.view.path;
    if (!path || path.length < 2) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    ctx.strokeStyle = PALETTE.pathGlow;
    ctx.lineWidth = 15;
    this.tracePath(path, graph);
    ctx.stroke();

    ctx.strokeStyle = PALETTE.path;
    ctx.lineWidth = 3.4;
    ctx.setLineDash([]);
    this.tracePath(path, graph);
    ctx.stroke();

    for (let i = 1; i < path.length; i++) {
      const a = graph.getVertex(path[i - 1]);
      const b = graph.getVertex(path[i]);
      if (!a || !b) continue;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      ctx.save();
      ctx.translate(mx, my);
      ctx.rotate(ang);
      ctx.fillStyle = PALETTE.path;
      ctx.beginPath();
      ctx.moveTo(8, 0);
      ctx.lineTo(-5, 5);
      ctx.lineTo(-5, -5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  tracePath(path, graph) {
    const ctx = this.ctx;
    ctx.beginPath();
    for (let i = 0; i < path.length; i++) {
      const v = graph.getVertex(path[i]);
      if (!v) continue;
      if (i === 0) ctx.moveTo(v.x, v.y); else ctx.lineTo(v.x, v.y);
    }
  }

  /* ================= 连线预览 ================= */

  drawLinkPreview(graph) {
    const from = this.view.linkFrom;
    if (!from) return;
    const a = graph.getVertex(from);
    if (!a) return;
    const to = this.view.cursor;
    const ctx = this.ctx;
    ctx.save();
    ctx.setLineDash([7, 5]);
    ctx.strokeStyle = "rgba(242,217,78,.9)";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    if (to) ctx.lineTo(to.x, to.y);
    else ctx.lineTo(a.x + 1, a.y + 1);
    ctx.stroke();
    ctx.setLineDash([]);
    /* 起点端画一个高亮圈，明确「已经选中它了」 */
    ctx.beginPath();
    ctx.arc(a.x, a.y, 20, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(242,217,78,.95)";
    ctx.lineWidth = 2;
    ctx.stroke();
    if (to) {
      ctx.beginPath();
      ctx.arc(to.x, to.y, 6, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(242,217,78,.85)";
      ctx.fill();
    }
    ctx.restore();
  }

  /* ================= 框选危险度 ================= */

  drawRect() {
    const ctx = this.ctx;
    const r = this.view.rect;
    const dv = this.view.dangerValue;
    const hit = verticesInRect(this.view.graph, r).length;
    const empty = r.w < 4 && r.h < 4;

    ctx.save();
    ctx.fillStyle = empty ? "rgba(150,150,150,.10)" : "rgba(217,83,79,.22)";
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeStyle = empty ? "rgba(200,200,200,.6)" : PALETTE.danger;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(r.x, r.y, r.w, r.h);
    ctx.setLineDash([]);

    /* 命中节点高亮：框内每个点画一个红圈，落笔前就知道会改到谁 */
    if (!empty) {
      for (const id of verticesInRect(this.view.graph, r)) {
        const v = this.view.graph.getVertex(id);
        ctx.beginPath();
        ctx.arc(v.x, v.y, 16, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(255,120,110,.95)";
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }

    const worldW = this.width / this.fit.scale;
    const label = empty
      ? "拖出一个矩形框选节点"
      : `松手把 ${hit} 个节点设为危险度 ${dv} · ${Math.round(r.w)}×${Math.round(r.h)}`;
    ctx.font = "600 11.5px 'Microsoft YaHei', sans-serif";
    const w = ctx.measureText(label).width + 16;
    const bx = Math.max(4, Math.min(r.x, worldW - w - 4));
    const by = Math.max(20, r.y - 24);
    ctx.fillStyle = "rgba(12,8,6,.92)";
    this.roundRect(bx, by, w, 20, 4);
    ctx.fill();
    ctx.strokeStyle = empty ? "rgba(180,180,180,.5)" : PALETTE.danger;
    ctx.lineWidth = 1;
    this.roundRect(bx, by, w, 20, 4);
    ctx.stroke();
    ctx.fillStyle = empty ? "#DDD6C8" : "#FFD9C9";
    ctx.fillText(label, bx + 8, by + 14);
    ctx.restore();
  }

  /* ================= 分区标签（屏幕层） ================= */

  drawRegionLabels(graph) {
    const regions = this.regionsOf(graph);
    const ctx = this.ctx;
    const paint = (rect, text, accent, side) => {
      if (!rect) return;
      /* 下界条带的标签贴左上角会压住节点，改贴左下角外侧 */
      const p = side === "bottom"
        ? this.toScreen(rect.x0, rect.y1)
        : this.toScreen(rect.x0, rect.y0);
      ctx.save();
      ctx.font = "700 11px 'Microsoft YaHei', sans-serif";
      const w = ctx.measureText(text).width + 20;
      const bx = p.x + 4;
      const by = side === "bottom" ? p.y + 6 : p.y + 4;
      ctx.fillStyle = "rgba(10,8,6,.82)";
      this.roundRect(bx, by, w, 20, 3);
      ctx.fill();
      ctx.fillStyle = accent;
      ctx.fillRect(bx, by, 3, 20);
      ctx.fillStyle = "#F0E6D2";
      ctx.fillText(text, bx + 9, by + 14);
      ctx.restore();
    };
    paint(regions.over, "主世界 Overworld", "#7FB238", "top");
    paint(regions.nether, "下界 Nether", "#BD3031", "bottom");
  }

  /* ================= 节点标记（屏幕层） ================= */

  drawNodes(graph) {
    const ctx = this.ctx;
    const now = performance.now();
    const tool = this.view.tool;

    /* 标签避让：先登记节点本体与编号，再给名称找不冲突的位置 */
    const taken = [];
    const overlaps = (box) => taken.some(p =>
      Math.abs(p.x - box.x) * 2 < (p.w + box.w) &&
      Math.abs(p.y - box.y) * 2 < (p.h + box.h));
    const claim = box => { taken.push(box); return box; };

    for (const id of graph.ids) {
      const v = graph.getVertex(id);
      const p = this.toScreen(v.x, v.y);
      const isStart = id === this.view.start;
      const isEnd = id === this.view.end;
      const isSel = this.view.selection.has(id);
      const isHover = this.view.hover === id;
      const hot = this.view.highlightNodes.get(id);
      const R = (isStart || isEnd) ? 19 : 16;

      claim({ x: p.x, y: p.y, w: R * 2, h: R * 2 });

      /* --- 危险度热晕 --- */
      if (v.danger > 0) {
        const rad = R + 8 + v.danger * 0.14;
        const g = ctx.createRadialGradient(p.x, p.y, R * 0.4, p.x, p.y, rad);
        const a = Math.min(0.55, 0.10 + v.danger / 260);
        g.addColorStop(0, `rgba(217,83,79,${a})`);
        g.addColorStop(1, "rgba(217,83,79,0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
        ctx.fill();
      }

      /* --- 选中呼吸圈 --- */
      if (isSel) {
        const t = (Math.sin(now / 260) + 1) / 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, R + 6 + t * 2.5, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255,255,255,${0.55 + t * 0.3})`;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      /* --- 起点/终点外环 --- */
      if (isStart || isEnd) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, R + 4, 0, Math.PI * 2);
        ctx.strokeStyle = isStart ? "#7DDC7D" : "#FF9F5A";
        ctx.lineWidth = 2.4;
        ctx.stroke();
      }

      /* --- 工具预览：当前工具会把这个点变成什么 --- */
      if (isHover && (tool === "start" || tool === "end")) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, R + 9, 0, Math.PI * 2);
        ctx.strokeStyle = tool === "start" ? "rgba(125,220,125,.85)" : "rgba(255,159,90,.85)";
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      /* --- 本体：MC 物品槽风格 --- */
      const borderColor = hot
        ? hot
        : isStart ? "#7DDC7D"
        : isEnd ? "#FF9F5A"
        : isSel ? "#FFFFFF"
        : isHover ? "#F0E0A8"
        : this.dangerEdge(v.danger);

      ctx.save();
      ctx.translate(p.x, p.y);
      /* 阴影 */
      ctx.fillStyle = "rgba(0,0,0,.45)";
      this.roundRect(-R + 1.5, -R + 2, R * 2, R * 2, 4);
      ctx.fill();
      /* 槽底 */
      ctx.fillStyle = v.world === "nether" ? "#2A1218" : "#2B2B2B";
      this.roundRect(-R, -R, R * 2, R * 2, 4);
      ctx.fill();
      /* 立体高光 / 暗边 */
      ctx.fillStyle = "rgba(255,255,255,.16)";
      ctx.fillRect(-R + 1, -R + 1, R * 2 - 2, 1);
      ctx.fillRect(-R + 1, -R + 1, 1, R * 2 - 2);
      ctx.fillStyle = "rgba(0,0,0,.35)";
      ctx.fillRect(-R + 1, R - 2, R * 2 - 2, 1);
      /* 边框 */
      ctx.strokeStyle = borderColor;
      ctx.lineWidth = (isStart || isEnd) ? 2.4 : 1.8;
      this.roundRect(-R, -R, R * 2, R * 2, 4);
      ctx.stroke();
      /* 图标 */
      this.drawIcon(iconKind(v), 0, 0, R * 1.30);
      ctx.restore();

      /* --- 起点/终点小旗 --- */
      if (isStart || isEnd) {
        const fx = p.x + R - 1, fy = p.y - R - 3;
        ctx.strokeStyle = "rgba(0,0,0,.7)";
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(fx, fy + 1);
        ctx.lineTo(fx, fy - 13);
        ctx.stroke();
        ctx.strokeStyle = isStart ? "#7DDC7D" : "#FF9F5A";
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(fx, fy + 1);
        ctx.lineTo(fx, fy - 13);
        ctx.stroke();
        ctx.fillStyle = isStart ? "#7DDC7D" : "#FF9F5A";
        ctx.beginPath();
        ctx.moveTo(fx, fy - 13);
        ctx.lineTo(fx + 12, fy - 9.5);
        ctx.lineTo(fx, fy - 6);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = "rgba(0,0,0,.55)";
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      /* --- 编号 + 名称（名称自动避让，不压住别的节点） --- */
      ctx.textAlign = "center";
      ctx.font = "700 14px 'Microsoft YaHei', sans-serif";
      const idW = ctx.measureText(id).width + 4;
      const idBox = { x: p.x, y: p.y - R - 14, w: idW, h: 16 };
      claim(idBox);
      ctx.lineWidth = 3.6;
      ctx.strokeStyle = PALETTE.ink;
      ctx.strokeText(id, p.x, p.y - R - 8);
      ctx.fillStyle = "#FFFFFF";
      ctx.fillText(id, p.x, p.y - R - 8);

      ctx.font = "700 12px 'Microsoft YaHei', sans-serif";
      const nameW = ctx.measureText(v.name).width + 4;
      const cands = [
        { x: p.x, y: p.y + R + 15 },              // 下方
        { x: p.x, y: p.y - R - 26 },              // 上方（编号之上）
        { x: p.x, y: p.y + R + 31 },              // 下方更远
        { x: p.x, y: p.y - R - 42 }
      ];
      let spot = cands[cands.length - 1];
      for (const c of cands) {
        const box = { x: c.x, y: c.y - 5, w: nameW, h: 15 };
        if (!overlaps(box)) { spot = c; claim(box); break; }
      }
      ctx.lineWidth = 3.6;
      ctx.strokeStyle = PALETTE.ink;
      ctx.strokeText(v.name, spot.x, spot.y);
      ctx.fillStyle = PALETTE.textDim;
      ctx.fillText(v.name, spot.x, spot.y);

      /* --- 危险度数值（挂在名称外侧，先登记再画，避免压字） --- */
      if (v.danger > 0) {
        const txt = `危 ${Math.round(v.danger)}`;
        ctx.font = "700 10.5px 'Microsoft YaHei', sans-serif";
        const w = ctx.measureText(txt).width + 10;
        /* 名称在下 → 徽章再往下；名称在上 → 徽章再往上 */
        const below = spot.y > p.y;
        const by = below ? spot.y + 5 : spot.y - 20;
        const box = { x: p.x, y: by + 7, w, h: 15 };
        if (!overlaps(box)) claim(box);
        ctx.fillStyle = "rgba(90,12,10,.92)";
        this.roundRect(p.x - w / 2, by, w, 15, 3);
        ctx.fill();
        ctx.strokeStyle = "rgba(255,120,110,.55)";
        ctx.lineWidth = 1;
        this.roundRect(p.x - w / 2, by, w, 15, 3);
        ctx.stroke();
        ctx.fillStyle = "#FFC3BA";
        ctx.fillText(txt, p.x, by + 11);
      }
      ctx.textAlign = "left";
    }
  }

  /** 危险度越高，边框越红 */
  dangerEdge(d) {
    if (d <= 0) return "#5A5148";
    const k = Math.min(1, d / 60);
    const r = Math.round(90 + 165 * k);
    const g = Math.round(80 - 40 * k);
    const b = Math.round(72 - 30 * k);
    return `rgb(${r},${g},${b})`;
  }

  /* ---------- 像素小图标 ---------- */

  drawIcon(kind, cx, cy, size) {
    const ctx = this.ctx;
    const u = size / 10;
    const ox = cx - size / 2;
    const oy = cy - size / 2;
    const px = (x, y, w, h, c) => {
      ctx.fillStyle = c;
      ctx.fillRect(ox + x * u, oy + y * u, w * u, h * u);
    };

    switch (kind) {
      case "steve": {
        px(0, 0, 10, 3, "#3B2A1B");
        px(0, 3, 2, 3, "#3B2A1B");
        px(8, 3, 2, 3, "#3B2A1B");
        px(2, 3, 6, 6, "#C69C6D");
        px(2, 9, 6, 1, "#A87C50");
        px(2, 4, 2, 1, "#FFFFFF");
        px(3, 4, 1, 1, "#4A3AA8");
        px(6, 4, 2, 1, "#FFFFFF");
        px(6, 4, 1, 1, "#4A3AA8");
        px(4, 5, 2, 1, "#B07E4E");
        px(3, 7, 4, 1, "#8A5A40");
        break;
      }
      case "portal": {
        /* 黑曜石框 + 紫色漩涡 + 内部亮斑 */
        px(0, 0, 10, 1, "#0E0814");
        px(0, 9, 10, 1, "#0E0814");
        px(0, 1, 1, 8, "#160E20");
        px(9, 1, 1, 8, "#160E20");
        px(0, 0, 1, 1, "#241634");
        px(9, 0, 1, 1, "#241634");
        px(0, 9, 1, 1, "#241634");
        px(9, 9, 1, 1, "#241634");
        px(1, 1, 8, 8, "#6A3FB0");
        px(2, 2, 3, 2, "#9A6BDA");
        px(5, 2, 2, 1, "#B98FEE");
        px(2, 5, 2, 2, "#B98FEE");
        px(5, 5, 3, 3, "#D8BEFC");
        px(7, 3, 1, 2, "#4A2A8A");
        px(3, 7, 2, 1, "#4A2A8A");
        break;
      }
      case "castle": {
        /* 城墙 + 两座塔楼 + 城门 + 旗 */
        px(0, 4, 10, 5, "#8A9096");
        px(0, 4, 10, 1, "#B0B6BC");
        px(0, 3, 2, 1, "#8A9096");
        px(4, 3, 2, 1, "#8A9096");
        px(8, 3, 2, 1, "#8A9096");
        px(0, 1, 2, 3, "#7A8086");
        px(8, 1, 2, 3, "#7A8086");
        px(0, 1, 2, 1, "#9EA4AA");
        px(8, 1, 2, 1, "#9EA4AA");
        px(0, 6, 10, 1, "#6E747A");
        px(4, 6, 2, 3, "#3A2A18");
        px(2, 7, 1, 2, "#2A1E10");
        px(7, 7, 1, 2, "#2A1E10");
        px(9, 0, 1, 2, "#BD3031");
        break;
      }
      case "village": {
        px(1, 2, 4, 2, "#A0603A");
        px(1, 4, 4, 2, "#8B6A3F");
        px(5, 3, 4, 2, "#A0603A");
        px(5, 5, 4, 2, "#8B6A3F");
        px(1, 7, 8, 1, "#976D4D");
        px(4, 6, 2, 3, "#976D4D");
        px(0, 8, 10, 2, "#7FB238");
        break;
      }
      case "boat": {
        px(1, 5, 8, 3, "#8B5A2B");
        px(2, 4, 6, 1, "#A06A34");
        px(4, 1, 1, 4, "#E8E0CE");
        px(5, 1, 3, 3, "#F2EBD6");
        px(0, 8, 10, 2, "#3A3AE0");
        break;
      }
      case "exit": {
        px(0, 1, 1, 8, "#1A1024");
        px(1, 1, 6, 1, "#1A1024");
        px(1, 8, 6, 1, "#1A1024");
        px(1, 2, 6, 6, "#7A4FC0");
        px(6, 4, 4, 2, "#F2D94E");
        px(8, 3, 2, 1, "#F2D94E");
        px(8, 6, 2, 1, "#F2D94E");
        break;
      }
      case "nether": {
        px(0, 0, 10, 10, "#700200");
        px(1, 6, 5, 2, "#FF3A1E");
        px(6, 2, 2, 2, "#FF6A2A");
        px(3, 1, 1, 1, "#8E2223");
        px(7, 7, 2, 2, "#8E2223");
        break;
      }
      default: {
        px(0, 0, 10, 6, "#7FB238");
        px(1, 1, 2, 1, "#8CC43E");
        px(6, 2, 2, 1, "#6C9A2F");
        px(0, 6, 10, 4, "#976D4D");
        px(2, 7, 1, 1, "#7A5539");
        px(7, 8, 1, 1, "#8A6143");
      }
    }
  }

  /* ================= 通用小工具 ================= */

  roundRect(x, y, w, h, r) {
    const ctx = this.ctx;
    ctx.beginPath();
    if (w < 2 * r) r = w / 2;
    if (h < 2 * r) r = h / 2;
    if (r <= 0) { ctx.rect(x, y, w, h); return; }
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  alpha(hex, a) {
    if (hex.startsWith("rgba") || hex.startsWith("rgb")) return hex;
    const n = parseInt(hex.replace("#", ""), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }

  async playPath(path, onStep) {
    if (!path || path.length === 0) return;
    for (let i = 1; i <= path.length; i++) {
      this.view.path = path.slice(0, i);
      this.draw();
      if (onStep) onStep(i - 1);
      await new Promise(r => setTimeout(r, Math.max(70, 340 / Math.sqrt(path.length))));
    }
  }

  async playOrder(order, onStep) {
    const nodes = new Map();
    for (let i = 0; i < order.length; i++) {
      nodes.set(order[i], PALETTE.path);
      this.view.highlightNodes = new Map(nodes);
      this.draw();
      if (onStep) onStep(i, order[i]);
      await new Promise(r => setTimeout(r, 260));
    }
  }

  hitNode(x, y, radius = 19) {
    const graph = this.view.graph;
    if (!graph) return null;
    const r = radius / this.fit.scale;
    let best = null;
    let bestD = r * r;
    for (const id of graph.ids) {
      const v = graph.getVertex(id);
      const dx = v.x - x;
      const dy = v.y - y;
      const d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = id; }
    }
    return best;
  }

  hitEdge(x, y, tolerance = 9) {
    const graph = this.view.graph;
    if (!graph) return null;
    const tol = tolerance / this.fit.scale;
    let best = null;
    let bestD = tol;
    for (const id of graph.ids) {
      const a = graph.getVertex(id);
      for (const edge of graph.neighbors(id)) {
        if (id > edge.b) continue;
        const b = graph.getVertex(edge.b);
        const d = this.distanceToSegment(x, y, a.x, a.y, b.x, b.y);
        if (d < bestD) { bestD = d; best = { a: id, b: edge.b }; }
      }
    }
    return best;
  }

  distanceToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }
}
