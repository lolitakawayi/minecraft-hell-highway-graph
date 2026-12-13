"use strict";

/**
 * weights.js —— 权值模型
 * 统一把「这段路要花多久」折算成时间单位，供最短路、共享边权缓存与代价分解使用。
 * 与建设成本分离：建设成本只用于最小生成树。
 */

const Config = Object.freeze({
  portalTime: 30,        // 维度跨越固定耗时
  netherScale: 8,        // 主世界 8 格 = 下界 1 格
  roadFactor: 0.65,      // 已修公路的时间系数
  boatFactor: 6,         // 船对水域地形耗时的压缩倍数
  elytraFactor: 5,       // 鞘翅对山地地形耗时的压缩倍数
  potionFactor: 0.85,    // 迅捷药水的全局时间系数
  weaponFactor: 0.4,     // 武器对危险耗时的压缩
  dangerBase: 18,        // 每点危险度对应的基准秒数
  terrainBase: 1
});

/* 浏览器中 ITEM 由 graph.js 先行提供；Node 下由测试脚本注入 global.ITEM */

/** 地形基准耗时系数（再乘边的 terrain 字段） */
const TERRAIN_FACTOR = Object.freeze({
  plain: 1.0,
  forest: 1.15,
  water: 1.35,
  mountain: 1.6,
  lava: 2.2
});

/** 建设成本系数：修路难度，与通行时间无关 */
const BUILD_FACTOR = Object.freeze({
  plain: 1.0,
  forest: 1.2,
  water: 1.8,
  mountain: 2.5,
  lava: 3.2
});

/** 合法地形枚举，供 UI 生成画笔与校验改值 */
const TERRAIN_TYPES = Object.freeze(["plain", "forest", "water", "mountain", "lava"]);

/**
 * 通行时间：距离项 / 维度缩放 + 地形项 + 危险项，再乘公路与药水系数。
 * @param {object} graph 图实例
 * @param {object} edge 边对象
 * @param {number} mask 当前装备掩码
 */
function travelTime(graph, edge, mask = 0) {
  if (edge.portal) return Config.portalTime;

  const hasBoat = !!(mask & ITEM.BOAT) && edge.terrainType === "water";
  const hasElytra = !!(mask & ITEM.ELYTRA) && edge.terrainType === "mountain";
  const terrainTime = (edge.terrain * (TERRAIN_FACTOR[edge.terrainType] || 1))
    / (hasBoat ? Config.boatFactor : 1)
    / (hasElytra ? Config.elytraFactor : 1);

  const a = graph.getVertex(edge.a);
  const b = graph.getVertex(edge.b);
  const avgDanger = ((a ? a.danger : 0) + (b ? b.danger : 0)) / 2;
  const dangerTime = edge.dangerBase * avgDanger
    * (mask & ITEM.WEAPON ? Config.weaponFactor : 1);

  const scale = edge.dimension === "nether" ? Config.netherScale : 1;
  const road = edge.hasRoad ? Config.roadFactor : 1;
  const potion = mask & ITEM.POTION ? Config.potionFactor : 1;

  return (edge.distance / scale + terrainTime + dangerTime) * road * potion;
}

/** 建设成本：只与距离和地形有关，传送门视为已建成 */
function constructionCost(edge) {
  if (edge.portal) return 0;
  return edge.distance * (BUILD_FACTOR[edge.terrainType] || 1);
}

/**
 * 建设成本的算式拆解，供「已建公路」面板与边检查器展示推导过程：
 * 成本 = 距离(格) × 该地形建路系数。传送门返回 portal=true、各项为 0。
 */
function constructionCostParts(edge) {
  if (edge.portal) {
    return { portal: true, distance: 0, factor: 0, cost: 0, terrainType: edge.terrainType };
  }
  const factor = BUILD_FACTOR[edge.terrainType] || 1;
  return {
    portal: false,
    distance: edge.distance,
    factor,
    cost: edge.distance * factor,
    terrainType: edge.terrainType
  };
}

/** 改地形时同步换算用：给定地形类型返回它的建路系数 */
function buildFactorOf(terrainType) {
  return BUILD_FACTOR[terrainType] || 1;
}

/** 地形是否合法（UI 写入前先校验，避免脏值流进图里） */
function isTerrainType(terrainType) {
  return TERRAIN_TYPES.indexOf(terrainType) !== -1;
}

/** 单条边的代价分解，用于报告展示 */
function breakdown(graph, edge, mask = 0) {
  if (edge.portal) {
    return { distance: 0, terrain: 0, danger: 0, total: Config.portalTime, portal: true };
  }
  const a = graph.getVertex(edge.a);
  const b = graph.getVertex(edge.b);
  const avgDanger = ((a ? a.danger : 0) + (b ? b.danger : 0)) / 2;
  const hasBoat = !!(mask & ITEM.BOAT) && edge.terrainType === "water";
  const hasElytra = !!(mask & ITEM.ELYTRA) && edge.terrainType === "mountain";
  const scale = edge.dimension === "nether" ? Config.netherScale : 1;
  const road = edge.hasRoad ? Config.roadFactor : 1;
  const potion = mask & ITEM.POTION ? Config.potionFactor : 1;
  return {
    distance: (edge.distance / scale) * road * potion,
    terrain: (edge.terrain * (TERRAIN_FACTOR[edge.terrainType] || 1)
      / (hasBoat ? Config.boatFactor : 1) / (hasElytra ? Config.elytraFactor : 1)) * road * potion,
    danger: edge.dangerBase * avgDanger * (mask & ITEM.WEAPON ? Config.weaponFactor : 1) * road * potion,
    total: travelTime(graph, edge, mask),
    portal: false
  };
}

/** 对整条路径求和，maskAtStep[i] 表示走第 i 段路时身上的装备 */
function sumBreakdown(graph, path, maskAtStep) {
  const acc = { distance: 0, terrain: 0, danger: 0, total: 0, portalCount: 0 };
  for (let i = 1; i < path.length; i++) {
    const edge = graph.neighbors(path[i - 1]).find(e => e.b === path[i]);
    if (!edge) continue;
    const part = breakdown(graph, edge, maskAtStep[i - 1] || 0);
    acc.distance += part.distance;
    acc.terrain += part.terrain;
    acc.danger += part.danger;
    acc.total += part.total;
    if (part.portal) acc.portalCount++;
  }
  return acc;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    Config, TERRAIN_FACTOR, BUILD_FACTOR, TERRAIN_TYPES,
    travelTime, constructionCost, constructionCostParts, buildFactorOf, isTerrainType,
    breakdown, sumBreakdown
  };
}
