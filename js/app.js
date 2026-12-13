"use strict";

/**
 * app.js —— 交互与算法调度
 * 把「地图数据 / 图算法 / 画布渲染」串成一条线：用户操作 → 改图 → 重算 → 重绘。
 */

const $ = id => document.getElementById(id);

const App = {
  graph: null,
  meta: null,
  renderer: null,
  tool: "select",
  start: "A",
  end: "D",
  selection: new Set(),
  initialMask: 0,
  dangerValue: 10,
  terrainBrush: "plain",
  selectedEdge: null,
  dragNode: null,
  dragMoved: false,
  linkFrom: null,
  dragging: false,
  dragStart: null,
  animating: false,
  lastResult: null,

  /* ---------------- 初始化 ---------------- */

  init() {
    this.renderer = new Renderer($("mapCanvas"));
    this.bindUI();
    this.bindCanvas();
    this.bindGutters();
    this.loadDemo();
    this.log("界面初始化完成，已加载固定演示地图");
    this.applyQuery();
  },

  /**
   * 分栏拖动：左右两块面板宽度可调，双击手柄恢复默认。
   * 宽度写进 localStorage，下次打开保持。file:// 下 localStorage 可用；
   * 若被浏览器禁用则静默降级，只影响记忆不影响拖动。
   */
  bindGutters() {
    const root = document.documentElement;
    const saved = (k, d) => {
      try {
        const v = localStorage.getItem(k);
        return v ? Math.max(180, Math.min(680, Number(v) || d)) : d;
      } catch (e) { return d; }
    };
    const store = (k, v) => { try { localStorage.setItem(k, String(v)); } catch (e) { /* 忽略 */ } };

    const setup = (gutterId, cssVar, key, dir) => {
      const el = $(gutterId);
      if (!el) return;
      const def = parseInt(getComputedStyle(root).getPropertyValue(cssVar), 10) || 288;
      root.style.setProperty(cssVar, saved(key, def) + "px");

      let startX = 0, startW = 0, dragging = false;
      el.addEventListener("mousedown", e => {
        e.preventDefault();
        dragging = true;
        startX = e.clientX;
        startW = parseInt(getComputedStyle(root).getPropertyValue(cssVar), 10) || def;
        el.classList.add("is-drag");
        document.body.style.cursor = "col-resize";
        document.body.style.userSelect = "none";
      });
      window.addEventListener("mousemove", e => {
        if (!dragging) return;
        const delta = (e.clientX - startX) * dir;
        const w = Math.max(200, Math.min(660, startW + delta));
        root.style.setProperty(cssVar, w + "px");
        this.renderer.resize();
      });
      window.addEventListener("mouseup", () => {
        if (!dragging) return;
        dragging = false;
        el.classList.remove("is-drag");
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        store(key, parseInt(getComputedStyle(root).getPropertyValue(cssVar), 10) || def);
        this.renderer.resize();
      });
      el.addEventListener("dblclick", () => {
        root.style.setProperty(cssVar, def + "px");
        store(key, def);
        this.renderer.resize();
        this.setStatus("面板宽度已恢复默认");
      });
    };

    setup("gutterLeft", "--w-left", "mc-graph-w-left", 1);
    setup("gutterRight", "--w-right", "mc-graph-w-right", -1);
  },

  /**
   * URL 参数钩子，便于复现实验截图：
   * index.html?map=random&seed=20261211&count=12&equip=3&algo=pickup&anim=0
   * map=demo|random，equip 为装备掩码 0..15，anim=0 关闭逐步演示。
   */
  applyQuery() {
    const q = new URLSearchParams(location.search);
    if (!q.toString()) return;

    if (q.get("anim") === "0") $("animToggle").checked = false;

    if (q.has("equip")) {
      const mask = Number(q.get("equip")) || 0;
      $("equipList").querySelectorAll("input").forEach(el => {
        el.checked = (mask & Number(el.value)) !== 0;
      });
      this.initialMask = mask;
      this.refreshStats();
    }

    if (q.get("map") === "random") {
      if (q.has("seed")) $("seedInput").value = q.get("seed");
      if (q.has("count")) {
        const c = Math.max(6, Math.min(20, Number(q.get("count")) || 10));
        $("countInput").value = c;
        $("countHint").textContent = c;
      }
      this.loadRandom();
    }

    const algo = q.get("algo");
    if (algo) {
      setTimeout(() => this.runAlgorithm(algo), 120);
    }
  },

  bindUI() {
    $("btnDemo").addEventListener("click", () => this.loadDemo());
    $("btnRandom").addEventListener("click", () => this.loadRandom());
    $("btnReseed").addEventListener("click", () => {
      $("seedInput").value = Math.floor(Math.random() * 4000000000) + 1;
      this.loadRandom();
    });
    $("countInput").addEventListener("input", e => {
      $("countHint").textContent = e.target.value;
    });

    $("toolGrid").addEventListener("click", e => {
      const btn = e.target.closest(".tool");
      if (!btn) return;
      this.setTool(btn.dataset.tool);
    });

    $("dangerInput").addEventListener("input", e => {
      this.dangerValue = Number(e.target.value);
      $("dangerValue").textContent = this.dangerValue;
      this.renderer.set({ dangerValue: this.dangerValue });
      this.setStatus(`危险度画笔 = ${this.dangerValue}，用「框选危险度」拖出矩形即可批量写入`);
    });

    $("terrainPick").addEventListener("change", e => {
      this.terrainBrush = e.target.value;
      const label = TERRAIN_LABEL[this.terrainBrush] || this.terrainBrush;
      this.setStatus(`地形画笔 = ${label}（通行×${TERRAIN_FACTOR[this.terrainBrush]} · 建路×${BUILD_FACTOR[this.terrainBrush]}）`);
    });

    $("equipList").addEventListener("change", () => {
      this.initialMask = [...$("equipList").querySelectorAll("input:checked")]
        .reduce((acc, el) => acc | Number(el.value), 0);
      this.log("初始装备：" + maskLabel(this.initialMask));
      this.refreshStats();
    });

    document.querySelectorAll(".algo").forEach(btn => {
      btn.addEventListener("click", () => this.runAlgorithm(btn.dataset.algo));
    });

    $("btnClear").addEventListener("click", () => {
      this.renderer.clearHighlights();
      this.selection.clear();
      this.renderer.set({ selection: new Set() });
      $("result").innerHTML = '<p class="empty">已清除结果。点击任一算法重新计算。</p>';
      this.setStatus("结果已清除");
    });

    $("animToggle").addEventListener("change", () => {
      this.log("逐步演示：" + ($("animToggle").checked ? "开启" : "关闭"));
    });
  },

  /* ---------------- 画布交互 ---------------- */

  bindCanvas() {
    const canvas = $("mapCanvas");
    const wrap = $("canvasWrap");

    canvas.addEventListener("mousedown", e => this.onDown(e));
    window.addEventListener("mousemove", e => this.onMove(e));
    window.addEventListener("mouseup", e => this.onUp(e));
    canvas.addEventListener("contextmenu", e => e.preventDefault());

    canvas.addEventListener("dblclick", e => {
      const p = this.renderer.toWorld(e.clientX, e.clientY);
      const id = this.renderer.hitNode(p.x, p.y);
      if (id) this.inspect(id);
    });

    wrap.addEventListener("mousemove", e => {
      const p = this.renderer.toWorld(e.clientX, e.clientY);
      $("cursorBar").textContent = `x ${Math.round(p.x)}  y ${Math.round(p.y)}`;
    });
    wrap.addEventListener("mouseleave", () => {
      $("cursorBar").textContent = "—";
      $("canvasTip").classList.remove("show");
    });
  },

  onDown(e) {
    const p = this.renderer.toWorld(e.clientX, e.clientY);
    const hit = this.renderer.hitNode(p.x, p.y);
    this.dragMoved = false;
    this.pressPoint = p;

    if (e.button === 2) return; // 右键留给浏览器

    /* 框选危险度：任意位置起拖 */
    if (this.tool === "danger") {
      this.rectStart = p;
      this.panning = false;
      return;
    }

    /* 公路切换 / 删除通路 / 改写地形：按边命中 */
    if (this.tool === "road" || this.tool === "terrain" || (this.tool === "delete" && !hit)) {
      const edge = this.renderer.hitEdge(p.x, p.y);
      if (!edge) {
        const msg = this.tool === "road" ? "请点击一条通路切换公路状态"
          : this.tool === "terrain" ? "请点击一条通路，把它改成当前地形画笔的类型"
          : "请点击节点或通路";
        this.setStatus(msg);
        return;
      }
      if (this.tool === "road") this.toggleRoad(edge.a, edge.b);
      else if (this.tool === "terrain") this.paintTerrain(edge.a, edge.b, this.terrainBrush);
      else this.deleteEdge(edge.a, edge.b);
      return;
    }

    /* 连线：两次点击 */
    if (this.tool === "link") {
      if (!hit) { this.setStatus("请点击两个节点完成连线（先点第一个节点）"); return; }
      if (!this.linkFrom) {
        this.linkFrom = hit;
        this.selection = new Set([hit]);
        this.renderer.set({ selection: new Set(this.selection), linkFrom: hit, cursor: p });
        this.setStatus(`已选择 ${hit} ${this.graph.getVertex(hit).name}，再点击另一个节点完成连线`);
        return;
      }
      if (this.linkFrom === hit) {
        this.linkFrom = null;
        this.renderer.set({ linkFrom: null });
        this.setStatus("不能把节点连到自己，已取消连线");
        return;
      }
      const from = this.linkFrom;
      this.linkFrom = null;
      this.renderer.set({ linkFrom: null });
      this.createEdge(from, hit);
      return;
    }

    /* 添加节点：空白处点击 */
    if (this.tool === "add" && !hit) {
      this.createNode(p);
      return;
    }

    if (hit) {
      this.dragNode = hit;
      this.dragOffset = { x: p.x - this.graph.getVertex(hit).x, y: p.y - this.graph.getVertex(hit).y };
      this.renderer.suspendTex = true;   // 拖动期间冻结地形烘焙，保证 60fps
      this.selectNode(hit, e.shiftKey);
      this.inspect(hit);
      return;
    }

    /* 空白处：先看是不是点中了某条通路（选中即可在右侧改写地形） */
    const edgeHit = this.renderer.hitEdge(p.x, p.y);
    if (edgeHit) { this.selectEdge(edgeHit.a, edgeHit.b); return; }

    /* 空白拖动 = 平移视图（此处不做自由平移，保持地图居中） */
    this.dragNode = null;
    this.selectedEdge = null;
    this.selection.clear();
    this.renderer.set({ selection: new Set(), selectedEdge: null });
    $("inspector").innerHTML = '<p class="empty">在地图上点击节点查看与编辑属性。</p>';
    this.setStatus("点击空白处已取消选中 · 当前工具：" + this.tool);
  },

  onMove(e) {
    const p = this.renderer.toWorld(e.clientX, e.clientY);
    this.renderer.view.cursor = p;

    if (this.tool === "danger" && this.rectStart) {
      const rect = normalizeRect(this.rectStart.x, this.rectStart.y, p.x, p.y);
      this.renderer.view.rect = rect;
      this.renderer.view.dangerValue = this.dangerValue;
      this.renderer.draw();
      /* 拖动过程中实时报数：落笔前就知道会改到几个点 */
      const n = verticesInRect(this.graph, rect).length;
      $("cursorBar").textContent = `${Math.round(rect.w)}×${Math.round(rect.h)} · 命中 ${n} 点 · 危险度 ${this.dangerValue}`;
      return;
    }

    if (this.tool === "link" && this.linkFrom) {
      this.renderer.draw();   // 预览线跟随鼠标
      return;
    }

    if (this.dragNode) {
      const v = this.graph.getVertex(this.dragNode);
      v.x = Math.max(20, Math.min(WORLD_BOX.w - 20, p.x - this.dragOffset.x));
      v.y = Math.max(20, Math.min(WORLD_BOX.h - 20, p.y - this.dragOffset.y));
      this.dragMoved = true;
      this.renderer.draw();
      return;
    }

    const hit = this.renderer.hitNode(p.x, p.y);
    if (hit !== this.renderer.view.hover) {
      this.renderer.view.hover = hit;
      this.renderer.draw();
      this.showTip(hit, e);
    } else if (hit) {
      this.showTip(hit, e);
    }
  },

  onUp(e) {
    if (this.tool === "danger" && this.rectStart) {
      const p = this.renderer.toWorld(e.clientX, e.clientY);
      const rect = normalizeRect(this.rectStart.x, this.rectStart.y, p.x, p.y);
      this.rectStart = null;
      this.renderer.view.rect = null;
      if (rect.w < 4 && rect.h < 4) {
        this.renderer.draw();
        return;
      }
      this.applyDanger(rect);
      return;
    }

    if (this.dragNode && this.dragMoved) {
      this.log(`节点 ${this.dragNode} 位置更新为 (${Math.round(this.graph.getVertex(this.dragNode).x)}, ${Math.round(this.graph.getVertex(this.dragNode).y)})`);
    }
    this.dragNode = null;
    this.dragMoved = false;
    if (this.renderer.suspendTex) {
      this.renderer.suspendTex = false;
      this.renderer.texSig = null;   // 松手后重烘焙地形
    }
    if (this.tool !== "danger") this.renderer.draw();
    else if (this.rectStart === null) this.renderer.draw();
  },

  showTip(id, e) {
    const tip = $("canvasTip");
    if (!id) { tip.classList.remove("show"); return; }
    const v = this.graph.getVertex(id);
    const items = v.pickupMask ? ` · 拾取 ${maskLabel(v.pickupMask)}` : "";
    tip.textContent = `${id} ${v.name} · 危险度 ${v.danger}${items}`;
    const host = $("canvasWrap").getBoundingClientRect();
    tip.style.left = Math.min(e.clientX - host.left + 14, host.width - 220) + "px";
    tip.style.top = Math.min(e.clientY - host.top + 14, host.height - 34) + "px";
    tip.classList.add("show");
  },

  /* ---------------- 编辑操作 ---------------- */

  setTool(tool) {
    this.tool = tool;
    this.linkFrom = null;
    document.querySelectorAll(".tool").forEach(b => {
      b.classList.toggle("is-active", b.dataset.tool === tool);
    });
    const hints = {
      select: "拖动节点改变位置；点击节点查看属性。",
      add: "在空白处点击即可新建节点。",
      link: "依次点击两个节点，建立一条地形随机的通路（第一条点下后会拉出黄色虚线预览）。",
      delete: "点击节点删除节点；点击通路删除该边。",
      start: "点击节点设为起点（画布上会立刻出现绿色旗帜）。",
      end: "点击节点设为终点（画布上会立刻出现橙色旗帜）。",
      danger: `按住鼠标拖出矩形，把框内节点危险度批量设为 ${this.dangerValue}；拖动过程中会实时显示命中数量。`,
      road: "点击一条通路，在「修公路 / 拆除公路」之间切换。",
      terrain: `点击一条通路，把它改写为「地形画笔」当前选中的地形（${TERRAIN_LABEL[this.terrainBrush]}）；通行时间与建设成本立刻重算。`
    };
    $("toolHint").textContent = hints[tool] || "";
    this.renderer.set({ tool, dangerValue: this.dangerValue, linkFrom: null });
    this.setStatus("当前工具：" + (hints[tool] || tool));

    /* 起点/终点/删除走单击即生效 */
    if (tool === "delete" || tool === "start" || tool === "end") {
      this.pendingPick = tool;
    } else {
      this.pendingPick = null;
    }
  },

  selectNode(id, additive) {
    if (additive) {
      if (this.selection.has(id)) this.selection.delete(id); else this.selection.add(id);
    } else {
      this.selection = new Set([id]);
    }
    this.renderer.set({ selection: new Set(this.selection) });

    const v = this.graph.getVertex(id);
    if (this.pendingPick === "delete") return this.deleteNode(id);
    if (this.pendingPick === "start") {
      if (this.start === id) { this.setStatus(`${id} 已经是起点了`); return; }
      this.start = id;
      this.renderer.set({ start: id, path: [], highlightEdges: [], highlightNodes: new Map() });
      this.refreshStats();
      this.log(`起点设为 ${id} ${v.name}`);
      this.setStatus(`起点已改为 ${id} ${v.name}（绿旗）· 现在点「Dijkstra 最短路」重算`);
      this.refreshStartEndLine();
      return;
    }
    if (this.pendingPick === "end") {
      if (this.end === id) { this.setStatus(`${id} 已经是终点了`); return; }
      this.end = id;
      this.renderer.set({ end: id, path: [], highlightEdges: [], highlightNodes: new Map() });
      this.refreshStats();
      this.log(`终点设为 ${id} ${v.name}`);
      this.setStatus(`终点已改为 ${id} ${v.name}（橙旗）· 现在点「Dijkstra 最短路」重算`);
      this.refreshStartEndLine();
      return;
    }
  },

  /** 把起点/终点写回状态栏，任何时刻都能看到当前选择 */
  refreshStartEndLine() {
    const tag = $("odTag");
    if (!tag) return;
    const s = this.graph && this.graph.getVertex(this.start);
    const e = this.graph && this.graph.getVertex(this.end);
    tag.textContent = `${this.start} ${s ? s.name : ""} → ${this.end} ${e ? e.name : ""}`;
  },

  createNode(p) {
    const ids = this.graph.ids;
    let code = 65 + ids.length;
    while (this.graph.hasVertex(String.fromCharCode(code))) code++;
    const id = String.fromCharCode(code);
    if (code > 90) { this.setStatus("节点编号已用尽（A~Z）"); return; }
    this.graph.addVertex({
      id,
      name: "新地点",
      x: p.x, y: p.y,
      danger: 0,
      pickupMask: 0
    });
    this.selection = new Set([id]);
    this.renderer.set({ selection: new Set(this.selection) });
    this.renderer.draw();
    this.refreshStats();
    this.inspect(id);
    this.log(`新增节点 ${id}`);
    this.setStatus(`已在 (${Math.round(p.x)}, ${Math.round(p.y)}) 新增节点 ${id} · 现在是 ${this.graph.vertexCount} 个顶点，用「连接两点」把它接进路网`);
  },

  createEdge(a, b) {
    if (this.graph.hasEdge(a, b)) { this.setStatus(`${a}-${b} 之间已有通路`); return; }
    /* 新通路默认按「地形画笔」落笔，随机只在没选过画笔时兜底 */
    const types = ["plain", "forest", "water", "mountain"];
    const terrainType = isTerrainType(this.terrainBrush)
      ? this.terrainBrush
      : types[Math.floor(Math.random() * types.length)];
    const distance = 200 + Math.floor(Math.random() * 600);
    try {
      this.graph.addEdge(a, b, {
        distance,
        terrain: 40 + Math.floor(Math.random() * 260),
        terrainType,
        dangerBase: +(0.4 + Math.random() * 1.4).toFixed(2)
      });
      this.renderer.set({ selection: new Set(), selectedEdge: null });
      this.renderer.draw();
      this.refreshStats();
      this.log(`新增通路 ${a}-${b}（${TERRAIN_LABEL[terrainType]}，${distance} 格）`);
      this.setStatus(`已连上 ${a}—${b}，地形取当前画笔「${TERRAIN_LABEL[terrainType]}」，可随时用「改写地形」改`);
    } catch (err) {
      this.setStatus("新增失败：" + err.message);
    }
  },

  deleteEdge(a, b) {
    const edge = this.graph.neighbors(a).find(e => e.b === b);
    if (!edge) return;
    if (!confirm(`确定删除通路 ${a} — ${b}？`)) return;
    this.graph.removeEdge(a, b);
    this.renderer.set({ path: [], highlightEdges: [], highlightNodes: new Map() });
    this.renderer.draw();
    this.refreshStats();
    this.log(`删除通路 ${a}-${b}`);
    this.setStatus(`已删除通路 ${a} — ${b}`);
  },

  deleteNode(id) {
    const backup = { ...this.graph.getVertex(id) };
    const edges = this.graph.neighbors(id).map(e => ({ b: e.b, ...e }));
    if (!confirm(`确定删除节点 ${id}（${backup.name}）及其 ${edges.length} 条通路？`)) return;
    this.graph.removeVertex(id);
    if (this.start === id) this.start = this.graph.ids[0];
    if (this.end === id) this.end = this.graph.ids[this.graph.ids.length - 1];
    this.selection.delete(id);
    this.renderer.set({
      start: this.start, end: this.end,
      selection: new Set(this.selection),
      path: [], highlightEdges: [], highlightNodes: new Map()
    });
    this.renderer.draw();
    this.refreshStats();
    $("inspector").innerHTML = '<p class="empty">在地图上点击节点查看与编辑属性。</p>';
    this.log(`删除节点 ${id}，连带移除 ${edges.length} 条通路`);
  },

  applyDanger(rect) {
    const hit = verticesInRect(this.graph, rect);
    if (!hit.length) {
      this.setStatus("框选区域内没有节点 —— 矩形要真正罩住节点中心才会命中");
      this.renderer.draw();
      return;
    }
    for (const id of hit) this.graph.getVertex(id).danger = this.dangerValue;
    this.renderer.set({ selection: new Set(hit), path: [], highlightEdges: [], highlightNodes: new Map() });
    this.renderer.draw();
    this.refreshStats();
    this.refreshDangerSummary();
    this.log(`框选 ${hit.length} 个节点（${hit.join("、")}），危险度设为 ${this.dangerValue}`);
    this.setStatus(`已把 ${hit.join("、")} 的危险度改为 ${this.dangerValue}（共 ${hit.length} 点）· 可重新计算路径对比`);
    if (this.selection.size === 1) this.inspect([...this.selection][0]);
  },

  /** 危险度总览：面板上随时能看到哪些节点是危险区 */
  refreshDangerSummary() {
    const box = $("dangerSummary");
    if (!box || !this.graph) return;
    const hot = [];
    for (const id of this.graph.ids) {
      const v = this.graph.getVertex(id);
      if (v.danger > 0) hot.push({ id, name: v.name, d: v.danger });
    }
    const counter = $("dangerCount");
    if (counter) counter.textContent = hot.length ? `${hot.length} 个` : "";
    if (!hot.length) {
      box.innerHTML = '<span class="dsum-none">当前地图没有危险节点</span>';
      return;
    }
    hot.sort((a, b) => b.d - a.d);
    box.innerHTML = hot.map(h =>
      `<span class="dsum" data-id="${h.id}" title="点击定位到 ${h.id} ${h.name}">
         <b>${h.id}</b>${h.name}<em style="--k:${Math.min(1, h.d / 60)}">${h.d}</em>
       </span>`).join("");
    box.querySelectorAll(".dsum").forEach(el => {
      el.addEventListener("click", () => {
        const id = el.dataset.id;
        this.selection = new Set([id]);
        this.renderer.set({ selection: new Set(this.selection) });
        this.inspect(id);
        this.setStatus(`已定位 ${id}`);
      });
    });
  },

  toggleRoad(a, b) {
    const edge = this.graph.neighbors(a).find(e => e.b === b);
    if (!edge) return;
    if (edge.portal) { this.setStatus("传送门不参与公路建设"); return; }
    this.graph.updateEdge(a, b, { hasRoad: !edge.hasRoad });
    const now = this.graph.neighbors(a).find(e => e.b === b);
    this.renderer.draw();
    this.refreshStats();
    this.refreshRoadSummary();
    this.log(`${now.hasRoad ? "修建" : "拆除"}公路 ${a}-${b}（建设成本 ${Math.round(constructionCost(now))}）`);
    this.setStatus(`${a}-${b} 现在${now.hasRoad ? "是" : "不是"}公路 · 已建公路共 ${this.roadCount()} 条`);
  },

  /**
   * 改写一条通路的地形类型。
   * 地形同时决定通行耗时（TERRAIN_FACTOR）与建设成本（BUILD_FACTOR），
   * 所以改完必须让地形纹理重新烘焙（texSig 置空），并重算面板与检查器。
   */
  paintTerrain(a, b, terrainType) {
    const edge = this.graph.neighbors(a).find(e => e.b === b);
    if (!edge) return;
    if (!isTerrainType(terrainType)) { this.setStatus("未知地形：" + terrainType); return; }
    if (edge.portal) { this.setStatus(`${a}—${b} 是传送门，没有可改写的地形`); return; }

    const before = {
      type: edge.terrainType,
      time: travelTime(this.graph, edge, this.initialMask),
      cost: constructionCost(edge)
    };
    if (before.type === terrainType) {
      this.selectEdge(a, b);
      this.setStatus(`${a}—${b} 的地形已经是${TERRAIN_LABEL[terrainType]}`);
      return;
    }

    this.graph.updateEdge(a, b, { terrainType });
    const now = this.graph.neighbors(a).find(e => e.b === b);
    const after = {
      time: travelTime(this.graph, now, this.initialMask),
      cost: constructionCost(now)
    };

    this.renderer.texSig = null;              // 走廊地层换了 → 强制重烘焙
    this.renderer.draw();
    this.refreshStats();
    this.selectEdge(a, b);

    const dt = after.time - before.time;
    const dc = after.cost - before.cost;
    const sign = n => (n >= 0 ? "+" : "−") + Math.abs(n).toFixed(1);
    this.log(`改写地形 ${a}—${b}：${TERRAIN_LABEL[before.type]} → ${TERRAIN_LABEL[terrainType]}` +
      `（通行 ${before.time.toFixed(1)} → ${after.time.toFixed(1)}，成本 ${Math.round(before.cost)} → ${Math.round(after.cost)}）`);
    this.setStatus(`${a}—${b} 地形已改为${TERRAIN_LABEL[terrainType]} · 通行 ${sign(dt)} 时间单位 · 建设成本 ${sign(dc)}`);
  },

  /** 选中一条通路：画布上高亮，检查器切换成「边的属性」 */
  selectEdge(a, b) {
    const edge = this.graph.neighbors(a).find(e => e.b === b);
    if (!edge) return;
    this.selectedEdge = { a, b };
    this.selection = new Set();
    this.renderer.set({ selection: new Set(), selectedEdge: { a, b } });
    this.inspectEdge(a, b);
  },

  roadCount() {
    if (!this.graph) return 0;
    let n = 0;
    for (const id of this.graph.ids) {
      for (const e of this.graph.neighbors(id)) if (id < e.b && e.hasRoad) n++;
    }
    return n;
  },

  refreshRoadSummary() {
    const box = $("roadSummary");
    if (!box || !this.graph) return;
    const list = [];
    for (const id of this.graph.ids) {
      for (const e of this.graph.neighbors(id)) {
        if (id < e.b && e.hasRoad) list.push({ a: id, b: e.b, edge: e, part: constructionCostParts(e) });
      }
    }
    const counter = $("roadCount");
    if (counter) counter.textContent = list.length ? `${list.length} 条` : "";
    if (!list.length) {
      box.innerHTML = '<span class="dsum-none">尚未修建任何公路（用「切换公路」点通路）</span>';
      const f = $("roadFormula");
      if (f) f.innerHTML = "建设成本 = 距离(格) × 地形建路系数：平原1.0 / 森林1.2 / 水域1.8 / 山地2.5 / 岩浆3.2。传送门视为已建成，成本 0。";
      return;
    }

    /* 逐条写出推导式：距离 × 系数 = 成本，点一下即可在地图上定位到该通路 */
    const total = list.reduce((s, x) => s + x.part.cost, 0);
    const totalDist = list.reduce((s, x) => s + x.part.distance, 0);
    box.innerHTML = list.map(x => {
      const p = x.part;
      return `<div class="rsum" data-a="${x.a}" data-b="${x.b}" title="${x.a}—${x.b} · ${TERRAIN_LABEL[p.terrainType] || p.terrainType} · 点击定位">
        <b>${x.a}—${x.b}</b>
        <span class="rsum-f"><u>${Math.round(p.distance)}</u>格 × <i>${p.factor}</i> = <i>${Math.round(p.cost)}</i></span>
      </div>`;
    }).join("") +
      `<div class="rsum-total">合计 ${Math.round(total)}<span>由 ${Math.round(totalDist)} 格折算</span></div>`;


    /* 面板下方固定给出公式与系数表，方便对照每一步从哪来 */
    const f = $("roadFormula");
    if (f) {
      const byTerr = {};
      for (const x of list) {
        const k = x.part.terrainType;
        byTerr[k] = byTerr[k] || { n: 0, d: 0, c: 0 };
        byTerr[k].n++;
        byTerr[k].d += x.part.distance;
        byTerr[k].c += x.part.cost;
      }
      const rows = TERRAIN_TYPES.filter(t => byTerr[t]).map(t => {
        const r = byTerr[t];
        return `${TERRAIN_LABEL[t]}(×${BUILD_FACTOR[t]}) ${r.n} 条 · ${Math.round(r.d)} 格 = ${Math.round(r.c)}`;
      }).join("；");
      f.innerHTML = `<b>建设成本 = 距离(格) × 地形建路系数</b><br>` +
        `${rows}。<br>合计：${Math.round(totalDist)} 格按各自地形折算后为 <b>${Math.round(total)}</b>（MST 用的就是这个成本）。`;
    }

    box.querySelectorAll(".rsum").forEach(el => {
      el.addEventListener("click", () => this.selectEdge(el.dataset.a, el.dataset.b));
    });
  },

  /* ---------------- 属性检查器 ---------------- */

  inspect(id) {
    const v = this.graph.getVertex(id);
    if (!v) return;
    const box = $("inspector");
    const deg = this.graph.neighbors(id).length;
    const pickups = ITEM_ORDER.map(bit => `
      <label class="equip" style="grid-template-columns:16px 10px 1fr;">
        <input type="checkbox" data-pick="${bit}" ${v.pickupMask & bit ? "checked" : ""}>
        <span class="dot dot-${bit === 1 ? "weapon" : bit === 2 ? "boat" : bit === 4 ? "elytra" : "potion"}"></span>
        <b>${ITEM_NAME[bit]}</b>
      </label>`).join("");

    box.innerHTML = `
      <div class="insp-head">
        <span id="inspTitle">${v.id} · ${v.name}</span>
        <em id="inspPick">${maskLabel(v.pickupMask)}</em>
      </div>
      <div class="insp-row"><span>维度</span><b id="inspWorld">${WORLD_LABELS[v.world] || v.world}</b></div>
      <div class="insp-row"><span>坐标</span><b>(${Math.round(v.x)}, ${Math.round(v.y)})</b></div>
      <div class="insp-row"><span>危险度</span><b id="inspDanger">${v.danger}</b></div>
      <div class="insp-row"><span>度数</span><b>${deg}</b></div>
      <div class="insp-edit">
        <label>名称</label><input id="editName" value="${v.name}">
      </div>
      <div class="insp-edit">
        <label>危险度</label><input id="editDanger" type="number" min="0" max="100" value="${v.danger}">
      </div>
      <div class="insp-edit">
        <label>维度</label>
        <select id="editWorld">
          <option value="overworld" ${v.world === "overworld" ? "selected" : ""}>主世界</option>
          <option value="nether" ${v.world === "nether" ? "selected" : ""}>下界</option>
        </select>
      </div>
      <div class="insp-actions">
        <button class="btn btn-sm" data-act="start">设为起点</button>
        <button class="btn btn-sm" data-act="end">设为终点</button>
      </div>
      <div style="margin-top:8px"><span style="font-size:11px;color:var(--dim)">抵达时拾取</span></div>
      ${pickups}
    `;
    box.querySelectorAll("[data-act]").forEach(btn => {
      btn.addEventListener("click", () => {
        if (btn.dataset.act === "start") {
          this.start = id;
          this.renderer.set({ start: id, path: [] });
          this.refreshStartEndLine();
          this.log(`起点设为 ${id} ${v.name}`);
          this.setStatus(`起点已改为 ${id} ${v.name}（绿旗）`);
        } else {
          this.end = id;
          this.renderer.set({ end: id, path: [] });
          this.refreshStartEndLine();
          this.log(`终点设为 ${id} ${v.name}`);
          this.setStatus(`终点已改为 ${id} ${v.name}（橙旗）`);
        }
      });
    });
    box.querySelector("#editName").addEventListener("input", e => {
      v.name = e.target.value || v.id;
      box.querySelector("#inspTitle").textContent = `${v.id} · ${v.name}`;
      this.renderer.draw();
      this.setStatus(`节点 ${id} 名称改为「${v.name}」`);
    });
    box.querySelector("#editDanger").addEventListener("input", e => {
      v.danger = Math.max(0, Math.min(100, Number(e.target.value) || 0));
      box.querySelector("#inspDanger").textContent = v.danger;
      this.renderer.draw();
      this.refreshDangerSummary();
      this.setStatus(`节点 ${id} 危险度 = ${v.danger}（实时生效，重算最短路即可看到变化）`);
    });
    box.querySelector("#editWorld").addEventListener("change", e => {
      v.world = e.target.value;
      box.querySelector("#inspWorld").textContent = WORLD_LABELS[v.world] || v.world;
      this.renderer.draw();
      this.refreshStats();
      this.setStatus(`节点 ${id} 维度改为 ${WORLD_LABELS[v.world] || v.world}，地形已重绘`);
    });
    box.querySelectorAll("[data-pick]").forEach(cb => {
      cb.addEventListener("change", () => {
        const bit = Number(cb.dataset.pick);
        v.pickupMask = cb.checked ? (v.pickupMask | bit) : (v.pickupMask & ~bit);
        box.querySelector("#inspPick").textContent = maskLabel(v.pickupMask);
        this.renderer.draw();
        this.refreshStats();
        this.log(`${id} 拾取装备更新为 ${maskLabel(v.pickupMask)}`);
        this.setStatus(`${id} 拾取装备 = ${maskLabel(v.pickupMask)}`);
      });
    });
  },

  /**
   * 通路检查器：展示这条边的地形、通行耗时分解、建设成本推导，
   * 并给出五个地形按钮作为「改地形」的第二种入口（点画布边是第一种）。
   */
  inspectEdge(a, b) {
    const edge = this.graph.neighbors(a).find(e => e.b === b);
    if (!edge) return;
    const box = $("inspector");
    const va = this.graph.getVertex(a);
    const vb = this.graph.getVertex(b);
    const part = breakdown(this.graph, edge, this.initialMask);
    const build = constructionCostParts(edge);
    const label = TERRAIN_LABEL[edge.terrainType] || edge.terrainType;
    const time = travelTime(this.graph, edge, this.initialMask);

    const cells = TERRAIN_TYPES.map(t => `
      <button data-terr="${t}" class="${t === edge.terrainType ? "is-on" : ""}">
        ${TERRAIN_LABEL[t]}<i>×${BUILD_FACTOR[t]}</i>
      </button>`).join("");

    box.innerHTML = `
      <div class="insp-head">
        <span id="inspTitle">${a}—${b}</span>
        <em>${edge.portal ? "传送门" : (edge.hasRoad ? "公路" : label)}</em>
      </div>
      <div class="insp-row"><span>两端</span><b>${a} ${va.name} ↔ ${b} ${vb.name}</b></div>
      <div class="insp-row"><span>直线距离</span><b>${Math.round(edge.distance)} 格</b></div>
      <div class="insp-row"><span>地形</span><b id="inspTerr">${label}</b></div>
      <div class="insp-row"><span>通行耗时</span><b id="inspTime">${time.toFixed(1)}</b></div>
      <div class="insp-row"><span>建设成本</span><b id="inspCost">${Math.round(build.cost)}</b></div>
      ${edge.portal ? "" : `
      <div class="einsp-formula" id="edgeFormula">
        <b>耗时</b> <code>${part.distance.toFixed(1)} + ${part.terrain.toFixed(1)} + ${part.danger.toFixed(1)} = ${part.total.toFixed(1)}</code>
        <em>距离项 + 地形项 + 危险项（后两项已乘地形系数 ${TERRAIN_FACTOR[edge.terrainType]} 与危险基准）</em><br>
        <b>成本</b> <code>${Math.round(build.distance)} 格 × ${build.factor} = ${Math.round(build.cost)}</code>
        <em>距离 × ${TERRAIN_LABEL[edge.terrainType]}建路系数</em>
      </div>
      <div class="insp-actions"><button class="btn btn-sm" data-act="road">${edge.hasRoad ? "拆除公路" : "修建公路"}</button></div>
      <div style="margin-top:8px"><span style="font-size:11px;color:var(--dim)">点下面任一地形直接改写（通行与成本同权重算）</span></div>
      <div class="einsp-terr" id="edgeTerr">${cells}</div>
      `}
    `;

    const roadBtn = box.querySelector('[data-act="road"]');
    if (roadBtn) roadBtn.addEventListener("click", () => this.toggleRoad(a, b));
    box.querySelectorAll("[data-terr]").forEach(btn => {
      btn.addEventListener("click", () => this.paintTerrain(a, b, btn.dataset.terr));
    });
  },

  /* ---------------- 地图加载 ---------------- */

  loadDemo() {
    this.graph = buildGraphFromSpec(DEMO_GRAPH_SPEC);
    this.meta = { name: DEMO_GRAPH_SPEC.name, seed: "—", start: "A", end: "D" };
    this.start = DEMO_GRAPH_SPEC.start;
    this.end = DEMO_GRAPH_SPEC.end;
    this.afterLoad();
    $("mapName").textContent = DEMO_GRAPH_SPEC.name;
  },

  loadRandom() {
    const seed = Number($("seedInput").value) || 1;
    const count = Number($("countInput").value) || 10;
    try {
      const result = generateRandomMap({ seed, count });
      this.graph = result.graph;
      this.meta = result.meta;
      this.start = result.meta.start;
      this.end = result.meta.end;
      this.afterLoad();
      $("mapName").textContent = result.meta.name;
      this.log(`生成随机地图：种子 ${seed}，${result.graph.vertexCount} 点 / ${result.graph.edgeCount} 边`);
    } catch (err) {
      this.setStatus("生成失败：" + err.message);
    }
  },

  afterLoad() {
    this.selection.clear();
    this.linkFrom = null;
    this.selectedEdge = null;
    this.renderer.set({
      graph: this.graph,
      start: this.start,
      end: this.end,
      selection: new Set(),
      selectedEdge: null,
      path: [],
      highlightEdges: [],
      highlightNodes: new Map(),
      rect: null
    });
    this.renderer.computeFit();
    this.renderer.draw();
    this.refreshStats();
    $("result").innerHTML = '<p class="empty">地图已就绪。点击右侧算法开始计算。</p>';
    $("inspector").innerHTML = '<p class="empty">在地图上点击节点查看与编辑属性。</p>';
  },

  refreshStats() {
    if (!this.graph) return;
    $("statVertices").textContent = this.graph.vertexCount;
    $("statEdges").textContent = this.graph.edgeCount;
    $("statComponents").textContent = components(this.graph).length;
    $("statSeed").textContent = this.meta ? this.meta.seed : "—";
    const check = this.graph.validate();
    const tag = $("dimTag");
    tag.textContent = check.ok ? "结构自检通过" : `结构异常 ${check.problems.length}`;
    tag.classList.toggle("tag-bad", !check.ok);
    this.refreshStartEndLine();
    this.refreshDangerSummary();
    this.refreshRoadSummary();
  },

  /* ---------------- 算法调度 ---------------- */

  async runAlgorithm(kind) {
    if (this.animating) { this.setStatus("正在演示，请稍候"); return; }
    const btn = document.querySelector(`.algo[data-algo="${kind}"]`);
    if (!this.graph) return;
    this.setStatus("计算中…");
    btn.classList.add("is-running");

    /* 先把绘制清干净，避免上次结果叠加 */
    this.renderer.set({ path: [], highlightEdges: [], highlightNodes: new Map() });

    try {
      switch (kind) {
        case "bfs": await this.runBFS(); break;
        case "dfs": await this.runDFS(); break;
        case "mst": await this.runMST(); break;
        case "dijkstra": await this.runDijkstra(); break;
        case "pickup": await this.runPickup(); break;
      }
    } catch (err) {
      $("result").innerHTML = `<p class="empty">计算失败：${err.message}</p>`;
      this.log("错误：" + err.message);
    } finally {
      btn.classList.remove("is-running");
    }
  },

  async runBFS() {
    const t0 = performance.now();
    const res = bfs(this.graph, this.start);
    const dt = performance.now() - t0;
    const comps = components(this.graph);
    const targetReached = res.visited.has(this.end);
    const path = targetReached ? pathFromParent(res.parent, this.start, this.end) : null;

    this.renderer.set({
      highlightNodes: new Map(res.order.map(id => [id, PALETTE.path])),
      highlightEdges: path && path.length > 1
        ? path.slice(1).map((id, i) => ({ a: path[i], b: id, color: PALETTE.path, width: 3, glow: true }))
        : [],
      path: path || []
    });
    this.renderer.draw();

    if ($("animToggle").checked) {
      this.animating = true;
      await this.renderer.playOrder(res.order);
      if (path) await this.renderer.playPath(path);
      this.animating = false;
    }

    const layers = Math.max(...[...res.level.values()]);
    $("result").innerHTML = `
      <div class="res-head"><b>BFS 广度优先搜索</b><span>${dt.toFixed(2)} ms</span></div>
      <div class="chips">
        <span class="chip gold">起点 ${this.start}</span>
        <span class="chip">访问 ${res.order.length}/${this.graph.vertexCount}</span>
        <span class="chip">层数 ${layers}</span>
        <span class="chip">连通分量 ${comps.length}</span>
      </div>
      <div class="res-head" style="border:0;padding-bottom:0;margin-bottom:4px"><b style="font-size:11.5px">访问顺序</b></div>
      <div class="path-line">${res.order.map(id => `<span class="pv">${id}</span>`).join('<span class="ar">›</span>')}</div>
      ${path ? `
        <div class="res-head" style="border:0;padding-bottom:0;margin-bottom:4px"><b style="font-size:11.5px">最少边数路径 ${this.start} → ${this.end}</b></div>
        <div class="path-line">${path.map(id => `<span class="pv">${id}</span>`).join('<span class="ar">›</span>')}</div>
        <p class="hint">BFS 只保证边数最少（${path.length - 1} 条边），不保证通行时间最短。</p>
      ` : '<p class="hint">终点在另一连通分量中，BFS 无法到达。</p>'}
      ${comps.length > 1 ? `<p class="hint">该图分为 ${comps.length} 个连通分量：${comps.map(g => g.join("")).join(" | ")}</p>` : '<div class="ok-line">全图连通，任取两点均有通路</div>'}
    `;
    this.lastResult = { kind: "bfs", cost: null, path };
    this.refreshStats();
    this.log(`BFS 完成：${res.order.join("→")}（${dt.toFixed(2)} ms）`);
    this.setStatus(`BFS 访问 ${res.order.length} 个节点`);
  },

  async runDFS() {
    const t0 = performance.now();
    const rec = dfs(this.graph, this.start);
    const iter = dfsIterative(this.graph, this.start);
    const dt = performance.now() - t0;
    const same = rec.order.join() === iter.order.join();

    this.renderer.set({
      highlightNodes: new Map(rec.order.map(id => [id, "#63c6a0"])),
      highlightEdges: rec.order.slice(1).map((id, i) => ({
        a: rec.parent.get(id), b: id, color: "#63c6a0", width: 2.6, glow: true
      })),
      path: rec.order
    });
    this.renderer.draw();

    if ($("animToggle").checked) {
      this.animating = true;
      await this.renderer.playOrder(rec.order);
      this.animating = false;
    }

    const depths = [...rec.depth.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
    $("result").innerHTML = `
      <div class="res-head"><b>DFS 深度优先搜索</b><span>${dt.toFixed(2)} ms</span></div>
      <div class="chips">
        <span class="chip gold">起点 ${this.start}</span>
        <span class="chip">访问 ${rec.order.length}/${this.graph.vertexCount}</span>
        <span class="chip">最大深度 ${Math.max(...rec.depth.values())}</span>
      </div>
      <div class="res-head" style="border:0;padding-bottom:0;margin-bottom:4px"><b style="font-size:11.5px">递归版访问顺序</b></div>
      <div class="path-line">${rec.order.map(id => `<span class="pv">${id}</span>`).join('<span class="ar">›</span>')}</div>
      <div class="res-head" style="border:0;padding-bottom:0;margin:8px 0 4px"><b style="font-size:11.5px">显式栈版访问顺序</b></div>
      <div class="path-line">${iter.order.map(id => `<span class="pv">${id}</span>`).join('<span class="ar">›</span>')}</div>
      <table class="mini" style="margin-top:8px">
        <tr><th>最深节点</th><th>深度</th></tr>
        ${depths.map(([id, d]) => `<tr><td>${id} ${this.graph.getVertex(id).name}</td><td>${d}</td></tr>`).join("")}
      </table>
      ${same
        ? '<div class="ok-line">两种实现访问序列完全一致，互为验证</div>'
        : '<p class="hint">两种实现序列不同：显式栈需要按反向压栈才能与递归一致。</p>'}
    `;
    this.lastResult = { kind: "dfs", cost: null, path: rec.order };
    this.log(`DFS 完成：${rec.order.join("→")}（${dt.toFixed(2)} ms）`);
    this.setStatus(`DFS 访问 ${rec.order.length} 个节点，最大深度 ${Math.max(...rec.depth.values())}`);
  },

  async runMST() {
    const t0 = performance.now();
    const res = prim(this.graph, constructionCost);
    const check = verifyMST(this.graph, res.forest);
    const alt = kruskal(this.graph, constructionCost);
    const dt = performance.now() - t0;

    const mstEdges = [];
    for (const tree of res.forest) {
      for (const e of tree.edges) {
        mstEdges.push({ a: e.a, b: e.b, color: PALETTE.mst, width: 3.4, glow: true });
      }
    }
    this.renderer.set({ highlightEdges: mstEdges, path: [], highlightNodes: new Map() });
    this.renderer.draw();

    const rows = res.forest.flatMap(tree => tree.edges.map(e =>
      `<tr><td>${e.a} — ${e.b}</td><td>${TERRAIN_LABEL[e.terrainType] || e.terrainType}</td><td>${Math.round(e.cost)}</td></tr>`
    )).join("");

    $("result").innerHTML = `
      <div class="res-head"><b>Prim 最小生成树</b><span>${dt.toFixed(2)} ms</span></div>
      <div class="res-big"><strong>${Math.round(res.totalCost)}</strong><small>总建设成本（格·难度）</small></div>
      <div class="chips">
        <span class="chip cool">${check.edgeCount} 条边</span>
        <span class="chip">理论 ${check.expected} 条</span>
        <span class="chip ${check.noCycle ? "" : "hot"}">${check.noCycle ? "无环" : "存在环"}</span>
        <span class="chip">${res.connected ? "连通" : res.forest.length + " 棵森林"}</span>
      </div>
      <p class="hint">边权 = 距离 × 地形建设系数（平原 1.0 / 森林 1.2 / 水域 1.8 / 山地 2.5 / 岩浆 3.2），与通行时间无关。</p>
      <table class="mini" style="margin-top:8px">
        <tr><th>边</th><th>地形</th><th>成本</th></tr>
        ${rows}
      </table>
      <div class="ok-line">Kruskal 对拍成本 ${Math.round(alt.totalCost)}，${Math.abs(alt.totalCost - res.totalCost) < 1e-6 ? "两算法结果一致" : "结果不一致"}</div>
    `;
    this.lastResult = { kind: "mst", cost: res.totalCost };
    this.log(`Prim 完成：${Math.round(res.totalCost)}，Kruskal ${Math.round(alt.totalCost)}`);
    this.setStatus(`最小生成树总成本 ${Math.round(res.totalCost)}`);
  },

  async runDijkstra() {
    const t0 = performance.now();
    const res = dijkstra(this.graph, this.start, this.end, this.initialMask);
    const dt = performance.now() - t0;

    if (!res.reachable) {
      $("result").innerHTML = `
        <div class="res-head"><b>Dijkstra 最短路</b><span>${dt.toFixed(2)} ms</span></div>
        <p class="hint">终点 ${this.end} 从 ${this.start} 不可达，请检查连通性。</p>`;
      this.log(`Dijkstra：${this.end} 不可达`);
      return;
    }

    this.renderer.set({
      path: res.path,
      highlightEdges: [],
      highlightNodes: new Map([[this.start, "#7ddc7d"], [this.end, "#ff9f5a"]])
    });
    this.renderer.draw();
    if ($("animToggle").checked) {
      this.animating = true;
      await this.renderer.playPath(res.path);
      this.animating = false;
    }

    const masks = res.path.map(() => this.initialMask);
    const acc = sumBreakdown(this.graph, res.path, masks);
    const direct = this.graph.neighbors(this.start).find(e => e.b === this.end);
    const directCost = direct ? travelTime(this.graph, direct, this.initialMask) : null;

    $("result").innerHTML = `
      <div class="res-head"><b>Dijkstra 最短路（装备固定）</b><span>${dt.toFixed(2)} ms</span></div>
      <div class="res-big"><strong>${res.cost.toFixed(1)}</strong><small>通行时间</small></div>
      <div class="chips">
        <span class="chip gold">${maskLabel(this.initialMask)}</span>
        <span class="chip">${res.path.length - 1} 段</span>
        <span class="chip">扩展 ${res.settled.length} 点</span>
      </div>
      <div class="path-line">${res.path.map(id => `<span class="pv">${id}</span>`).join('<span class="ar">›</span>')}</div>
      <table class="mini" style="margin-top:8px">
        <tr><th>代价构成</th><th>时间</th><th>占比</th></tr>
        <tr><td>距离项</td><td>${acc.distance.toFixed(1)}</td><td>${(acc.distance / acc.total * 100).toFixed(1)}%</td></tr>
        <tr><td>地形项</td><td>${acc.terrain.toFixed(1)}</td><td>${(acc.terrain / acc.total * 100).toFixed(1)}%</td></tr>
        <tr><td>危险项</td><td>${acc.danger.toFixed(1)}</td><td>${(acc.danger / acc.total * 100).toFixed(1)}%</td></tr>
        <tr><td><b>合计</b></td><td><b>${acc.total.toFixed(1)}</b></td><td>100%</td></tr>
      </table>
      ${acc.portalCount ? `<p class="hint">路径经过 ${acc.portalCount} 次传送门，每次固定耗时 ${Config.portalTime}。</p>` : ""}
      ${directCost !== null ? `<p class="hint">起点与终点之间有直达通路，直达需 ${directCost.toFixed(1)}，本路径为绕行方案。</p>` : ""}
    `;
    this.lastResult = { kind: "dijkstra", cost: res.cost, path: res.path, acc };
    this.log(`Dijkstra ${this.start}→${this.end}：${res.path.join("→")}，${res.cost.toFixed(1)}（${dt.toFixed(2)} ms）`);
    this.setStatus(`最短通行时间 ${res.cost.toFixed(1)}`);
  },

  async runPickup() {
    const t0 = performance.now();
    const res = routeWithPickups(this.graph, this.start, this.end, this.initialMask);
    const fixed = dijkstra(this.graph, this.start, this.end, this.initialMask);
    const dt = performance.now() - t0;

    if (!res.reachable) {
      $("result").innerHTML = `
        <div class="res-head"><b>状态扩展 Dijkstra</b><span>${dt.toFixed(2)} ms</span></div>
        <p class="hint">终点 ${this.end} 从 ${this.start} 不可达。</p>`;
      return;
    }

    this.renderer.set({
      path: res.path,
      highlightNodes: new Map([
        ...res.acquired.map(a => [a.vertex, "#f2d94e"]),
        [this.start, "#7ddc7d"], [this.end, "#ff9f5a"]
      ])
    });
    this.renderer.draw();
    if ($("animToggle").checked) {
      this.animating = true;
      await this.renderer.playPath(res.path);
      this.animating = false;
    }

    const maskAtStep = res.states.slice(0, -1).map(s => s.mask);
    const acc = sumBreakdown(this.graph, res.path, maskAtStep);
    const saving = fixed.reachable ? fixed.cost - res.cost : 0;
    const pct = fixed.reachable && fixed.cost > 0 ? saving / fixed.cost * 100 : 0;

    const pickupRows = res.states.map((s, i) => {
      const changed = i === 0 || s.mask !== res.states[i - 1].mask;
      if (!changed) return "";
      return `<tr><td>${s.vertex}</td><td>${maskLabel(s.mask)}</td><td>${s.mask}</td></tr>`;
    }).join("");

    $("result").innerHTML = `
      <div class="res-head"><b>状态扩展 Dijkstra（途中拾取）</b><span>${dt.toFixed(2)} ms</span></div>
      <div class="res-big"><strong>${res.cost.toFixed(1)}</strong><small>通行时间</small></div>
      <div class="chips">
        <span class="chip gold">初始 ${maskLabel(this.initialMask)}</span>
        <span class="chip">展开状态 ${res.expanded}</span>
        <span class="chip">状态上限 ${res.maxOpen}</span>
        ${saving > 0.05 ? `<span class="chip cool">比固定装备省 ${saving.toFixed(1)}（${pct.toFixed(1)}%）</span>` : ""}
      </div>
      <div class="path-line">${res.path.map(id => {
        const acquired = res.acquired.some(a => a.vertex === id);
        return `<span class="pv ${acquired ? "pick" : ""}">${id}</span>`;
      }).join('<span class="ar">›</span>')}</div>
      ${res.acquired.length ? `<p class="hint">绕路拾取：${res.acquired.map(a => `${a.vertex} 取到 ${maskLabel(a.mask)}`).join("；")}</p>` : ""}
      <div class="res-head" style="border:0;padding:0;margin:8px 0 4px"><b style="font-size:11.5px">装备状态变化</b></div>
      <table class="mini">
        <tr><th>节点</th><th>装备</th><th>掩码</th></tr>
        ${pickupRows}
      </table>
      ${fixed.reachable ? `
        <table class="mini" style="margin-top:8px">
          <tr><th>方案</th><th>路径</th><th>时间</th></tr>
          <tr><td>固定装备</td><td>${fixed.path.join("→")}</td><td>${fixed.cost.toFixed(1)}</td></tr>
          <tr><td>途中拾取</td><td>${res.path.join("→")}</td><td class="neg">${res.cost.toFixed(1)}</td></tr>
        </table>` : ""}
      <p class="hint">状态空间为「顶点 × 装备掩码」，共 ${this.graph.vertexCount}×${MASK_ALL + 1} = ${this.graph.vertexCount * (MASK_ALL + 1)} 个理论上限。</p>
    `;
    this.lastResult = { kind: "pickup", cost: res.cost, path: res.path, acc, saving };
    this.log(`状态扩展 Dijkstra → ${res.cost.toFixed(1)}；固定装备 ${fixed.reachable ? fixed.cost.toFixed(1) : "不可达"}`);
    this.setStatus(saving > 0.05 ? `绕路拾取更优：节省 ${saving.toFixed(1)}` : `通行时间 ${res.cost.toFixed(1)}`);
  },

  /* ---------------- 状态与日志 ---------------- */

  setStatus(text) { $("statusBar").textContent = text; },

  log(text) {
    const li = document.createElement("li");
    const t = new Date();
    const hh = String(t.getHours()).padStart(2, "0");
    const mm = String(t.getMinutes()).padStart(2, "0");
    const ss = String(t.getSeconds()).padStart(2, "0");
    li.innerHTML = `<b>${hh}:${mm}:${ss}</b> ${text}`;
    const list = $("log");
    list.prepend(li);
    while (list.children.length > 60) list.lastChild.remove();
  }
};

window.addEventListener("DOMContentLoaded", () => App.init());
