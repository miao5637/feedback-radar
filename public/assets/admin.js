(() => {
  "use strict";

  const CATEGORY_LABELS = {
    bug: "功能故障",
    feature: "新功能",
    ux: "体验优化",
    question: "使用咨询",
    praise: "好评认可",
    other: "其他",
  };
  const PRIORITY_LABELS = { high: "高优先", medium: "中优先", low: "低优先" };
  const SENTIMENT_LABELS = { positive: "正面", neutral: "中性", negative: "负面" };
  const STATUS_LABELS = { new: "待处理", processing: "处理中", resolved: "已解决", ignored: "已忽略" };

  const STATUSES = ["new", "processing", "resolved", "ignored"];
  const PRIORITIES = ["high", "medium", "low"];
  const SENTIMENTS = ["positive", "neutral", "negative"];
  const CATEGORIES = ["bug", "feature", "ux", "question", "praise", "other"];

  const $ = (id) => document.getElementById(id);

  const els = {
    loginView: $("login-view"),
    appView: $("app-view"),
    loginForm: $("login-form"),
    loginUsername: $("login-username"),
    loginPassword: $("login-password"),
    loginBtn: $("login-btn"),
    loginMsg: $("login-msg"),
    who: $("who"),
    logoutBtn: $("logout-btn"),
    updatedAt: $("updated-at"),
    refreshBtn: $("refresh-btn"),
    kpiGrid: $("kpi-grid"),
    kpiAll: $("kpi-all"),
    kpiNew: $("kpi-new"),
    kpiProcessing: $("kpi-processing"),
    kpiResolved: $("kpi-resolved"),
    kpiHigh: $("kpi-high"),
    aiBanner: $("ai-banner"),
    aiBannerText: $("ai-banner-text"),
    reclassifyAll: $("reclassify-all"),
    notice: $("notice"),
    search: $("search"),
    filterTime: $("filter-time"),
    filterStatus: $("filter-status"),
    filterCategory: $("filter-category"),
    filterSentiment: $("filter-sentiment"),
    filterPriority: $("filter-priority"),
    exportBtn: $("export-btn"),
    list: $("list"),
    pagination: $("pagination"),
    prevPage: $("prev-page"),
    nextPage: $("next-page"),
    pageInfo: $("page-info"),
  };

  const state = {
    page: 1,
    pageSize: 15,
    total: 0,
    totalPages: 1,
    items: [],
    counts: null,
    expanded: new Set(),
    dirty: false,
    focusInDetail: false,
    loading: false,
    lastSignature: "",
    pollTimer: null,
    searchTimer: null,
    noticeTimer: null,
  };

  // ---------- 小工具 ----------

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  const pad4 = (id) => String(id).padStart(4, "0");

  function truncate(text, length) {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    return clean.length > length ? clean.slice(0, length) + "…" : clean;
  }

  function formatTime(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso || "—";
    return date.toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }

  function makeSelect(options, value, ariaLabel) {
    const select = document.createElement("select");
    if (ariaLabel) select.setAttribute("aria-label", ariaLabel);
    for (const [optionValue, label] of options) {
      const option = document.createElement("option");
      option.value = optionValue;
      option.textContent = label;
      select.append(option);
    }
    select.value = value ?? "";
    return select;
  }

  function setNotice(text, isError = false) {
    clearTimeout(state.noticeTimer);
    els.notice.textContent = text;
    els.notice.className = "banner" + (isError ? "" : " info");
    els.notice.hidden = false;
    state.noticeTimer = setTimeout(() => {
      els.notice.hidden = true;
    }, isError ? 8000 : 4500);
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      method: options.method || "GET",
      headers: { "Content-Type": "application/json" },
      body: options.body,
    });
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (response.status === 401 && path !== "/api/admin/login") {
      showLogin();
      throw new Error("登录已失效，请重新登录");
    }
    if (!response.ok) {
      throw new Error((data && data.error) || "请求失败（" + response.status + "）");
    }
    return data || {};
  }

  // ---------- 登录 ----------

  function showLogin() {
    els.appView.hidden = true;
    els.loginView.hidden = false;
    els.loginPassword.value = "";
    els.loginMsg.textContent = "";
    setTimeout(() => els.loginPassword.focus(), 30);
  }

  function enterApp(username) {
    els.who.textContent = username;
    els.loginView.hidden = true;
    els.appView.hidden = false;
    state.page = 1;
    state.expanded.clear();
    state.dirty = false;
    state.lastSignature = "";
    els.list.replaceChildren();
    els.updatedAt.textContent = "正在加载…";
    load();
    if (!state.pollTimer) state.pollTimer = setInterval(pollTick, 5000);
  }

  function pollTick() {
    if (document.hidden || state.loading || state.dirty || state.focusInDetail) return;
    if (els.appView.hidden) return;
    load({ silent: true });
  }

  els.loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    els.loginMsg.textContent = "";
    const username = els.loginUsername.value.trim();
    const password = els.loginPassword.value;
    if (!username || !password) {
      els.loginMsg.textContent = "请输入用户名和密码";
      return;
    }
    els.loginBtn.disabled = true;
    els.loginBtn.textContent = "登录中…";
    try {
      const data = await api("/api/admin/login", {
        method: "POST",
        body: JSON.stringify({ username, password }),
      });
      enterApp(data.username || username);
    } catch (error) {
      els.loginMsg.textContent = error.message;
      els.loginPassword.select();
    } finally {
      els.loginBtn.disabled = false;
      els.loginBtn.textContent = "登录";
    }
  });

  els.logoutBtn.addEventListener("click", async () => {
    try {
      await api("/api/admin/logout", { method: "POST" });
    } catch {
      // 忽略退出接口异常，直接回到登录页
    }
    showLogin();
  });

  // ---------- 筛选 ----------

  function readFilters() {
    return {
      q: els.search.value.trim(),
      status: els.filterStatus.value,
      category: els.filterCategory.value,
      sentiment: els.filterSentiment.value,
      priority: els.filterPriority.value,
      range: els.filterTime.value,
    };
  }

  function hasActiveFilter() {
    return Object.values(readFilters()).some((value) => value !== "");
  }

  // ---------- 加载 ----------

  async function load(options = {}) {
    if (state.loading) return;
    state.loading = true;
    try {
      const params = new URLSearchParams();
      const filters = readFilters();
      for (const [key, value] of Object.entries(filters)) {
        if (value) params.set(key, value);
      }
      params.set("page", String(state.page));
      params.set("pageSize", String(state.pageSize));

      const data = await api("/api/admin/feedback?" + params.toString());
      const signature = JSON.stringify(data.items);
      const changed = signature !== state.lastSignature;
      state.lastSignature = signature;
      state.items = data.items;
      state.total = data.total;
      state.totalPages = data.totalPages;
      state.page = data.page;
      state.counts = data.counts;

      els.updatedAt.textContent =
        "共 " + data.total + " 条符合条件 · 更新于 " +
        new Date().toLocaleTimeString("zh-CN", { hour12: false });

      renderKpis();
      renderPagination();
      if (changed || !options.silent) renderList();
    } catch (error) {
      if (error.message !== "登录已失效，请重新登录") {
        els.updatedAt.textContent = "加载失败：" + error.message;
      }
    } finally {
      state.loading = false;
    }
  }

  // ---------- 渲染：KPI 与提示 ----------

  function renderKpis() {
    const counts = state.counts;
    if (!counts) return;

    els.kpiAll.textContent = counts.total;
    els.kpiNew.textContent = counts.status.new;
    els.kpiProcessing.textContent = counts.status.processing;
    els.kpiResolved.textContent = counts.status.resolved;
    els.kpiHigh.textContent = counts.highOpen;

    const filters = readFilters();
    let active = null;
    if (!filters.status && !filters.priority) active = "all";
    else if (filters.priority === "high" && !filters.status) active = "high";
    else if (filters.status && !filters.priority) active = filters.status;

    for (const button of els.kpiGrid.querySelectorAll("[data-kpi]")) {
      button.classList.toggle("active", button.dataset.kpi === active);
    }
    els.kpiHigh.parentElement.classList.toggle("kpi-alert", counts.highOpen > 0);

    const pending = counts.ai.pending || 0;
    const failed = counts.ai.failed || 0;
    const unfinished = pending + failed;
    els.aiBanner.hidden = unfinished === 0;
    if (unfinished > 0) {
      els.aiBannerText.textContent =
        failed > 0
          ? `有 ${unfinished} 条反馈的 AI 分析没有完成（进行中 ${pending} 条，失败 ${failed} 条）。`
          : `有 ${pending} 条反馈正在等待 AI 分析。`;
      els.reclassifyAll.hidden = failed === 0;
    }
  }

  function renderPagination() {
    const show = state.total > 0;
    els.pagination.hidden = !show;
    if (!show) return;
    els.pageInfo.textContent = `第 ${state.page} / ${state.totalPages} 页 · 共 ${state.total} 条`;
    els.prevPage.disabled = state.page <= 1;
    els.nextPage.disabled = state.page >= state.totalPages;
  }

  // ---------- 渲染：列表 ----------

  function toggleExpanded(id) {
    if (state.dirty) {
      const ok = window.confirm("当前展开的卡片里有还没保存的修改，确定要切换吗？");
      if (!ok) return;
      state.dirty = false;
    }
    if (state.expanded.has(id)) state.expanded.delete(id);
    else state.expanded.add(id);
    state.focusInDetail = false;
    renderList();
  }

  function renderList() {
    els.list.replaceChildren();
    if (state.items.length === 0) {
      els.list.append(
        el(
          "div",
          "empty",
          hasActiveFilter() ? "没有符合当前筛选条件的反馈。" : "还没有收到反馈，去提交页发一条试试吧。",
        ),
      );
      return;
    }
    for (const item of state.items) els.list.append(renderCard(item));
  }

  function renderCard(item) {
    const expanded = state.expanded.has(item.id);
    const card = el("article", "card");

    const head = el("div", "card-head");
    head.tabIndex = 0;
    head.setAttribute("role", "button");
    head.setAttribute("aria-expanded", String(expanded));

    const categoryKey = item.category || "pending";
    head.append(el("span", "pill cat-" + categoryKey, CATEGORY_LABELS[item.category] || "待分析"));
    if (item.ai_status === "failed") head.append(el("span", "pill ai-failed", "AI 失败"));
    else if (item.ai_status === "pending") head.append(el("span", "pill ai-pending", "AI 分析中"));
    if (item.priority) {
      head.append(el("span", "pill pri-" + item.priority, PRIORITY_LABELS[item.priority] || item.priority));
    }
    if (item.sentiment) {
      head.append(el("span", "pill sent-" + item.sentiment, SENTIMENT_LABELS[item.sentiment] || item.sentiment));
    }
    if (item.module) head.append(el("span", "pill", "# " + item.module));
    if (item.human_edited) head.append(el("span", "pill edited", "已人工校准"));

    head.append(el("span", "spacer"));
    head.append(el("span", "card-time", "#" + pad4(item.id) + " · " + formatTime(item.created_at)));

    const statusSelect = makeSelect(
      STATUSES.map((status) => [status, STATUS_LABELS[status]]),
      item.status,
      "处理状态",
    );
    statusSelect.className = "status-select";
    statusSelect.addEventListener("click", (event) => event.stopPropagation());
    statusSelect.addEventListener("change", () => updateStatus(item.id, statusSelect.value));
    head.append(statusSelect);

    head.addEventListener("click", () => toggleExpanded(item.id));
    head.addEventListener("keydown", (event) => {
      if (event.target !== head) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        toggleExpanded(item.id);
      }
    });

    const body = el("div", "card-body");
    body.append(el("h3", "card-title", item.summary || truncate(item.content, 56)));
    body.append(el("p", "card-text", item.content));
    if (item.confidence !== null && item.confidence !== undefined) {
      const tags = el("div", "card-tags");
      tags.append(el("span", "pill", "置信度 " + Math.round(Number(item.confidence) * 100) + "%"));
      if (item.source) tags.append(el("span", "pill", "来源：" + item.source));
      body.append(tags);
    }
    body.addEventListener("click", () => toggleExpanded(item.id));

    card.append(head, body);
    if (expanded) card.append(renderDetail(item));
    return card;
  }

  function metaLine(label, value) {
    const line = el("div", "meta-line");
    line.append(el("b", null, label + "："), document.createTextNode(value));
    return line;
  }

  function fieldWrap(labelText, control) {
    const wrap = document.createElement("div");
    const label = el("label", null, labelText);
    wrap.append(label, control);
    return wrap;
  }

  function renderDetail(item) {
    const detail = el("div", "detail");

    detail.addEventListener("focusin", () => {
      state.focusInDetail = true;
    });
    detail.addEventListener("focusout", () => {
      setTimeout(() => {
        if (!detail.contains(document.activeElement)) state.focusInDetail = false;
      }, 0);
    });
    detail.addEventListener("input", () => {
      state.dirty = true;
    });

    const grid = el("div", "detail-grid");

    // 左栏：原始反馈 + AI 记录
    const left = el("div");
    left.append(el("h4", null, "用户原话"));
    left.append(el("p", "full-text", item.content));
    if (item.quote) left.append(el("blockquote", "quote", "“" + item.quote + "”"));

    const meta = el("div", "meta-list");
    meta.append(metaLine("编号", "#" + pad4(item.id)));
    meta.append(metaLine("联系方式", item.contact || "未填写"));
    meta.append(metaLine("来源渠道", item.source || "—"));
    meta.append(metaLine("提交时间", new Date(item.created_at).toLocaleString("zh-CN", { hour12: false })));
    meta.append(metaLine("处理状态", STATUS_LABELS[item.status] || item.status));
    meta.append(
      metaLine("更新时间", item.updated_at ? new Date(item.updated_at).toLocaleString("zh-CN", { hour12: false }) : "—"),
    );
    left.append(meta);

    if (item.ai_status === "done") {
      const info = [];
      info.push("模型 " + (item.ai_model || "—"));
      if (item.ai_latency_ms !== null && item.ai_latency_ms !== undefined) info.push("耗时 " + item.ai_latency_ms + " ms");
      if (item.ai_tokens_in || item.ai_tokens_out) {
        info.push("token " + (item.ai_tokens_in || 0) + " 输入 / " + (item.ai_tokens_out || 0) + " 输出");
      }
      if (item.ai_prompt_version) info.push("提示词 " + item.ai_prompt_version);
      info.push("已尝试 " + (item.ai_attempts || 1) + " 次");
      left.append(el("p", "meta-list", "AI 记录：" + info.join(" · ")));
    }
    if (item.ai_status === "failed") {
      left.append(
        el(
          "div",
          "ai-error",
          "AI 分析失败（已尝试 " + (item.ai_attempts || 0) + " 次）：" +
            (item.ai_error || "未知错误") + "。可点右侧「重新分析」重试。",
        ),
      );
    }

    // 右栏：人工校准
    const right = el("div");
    right.append(el("h4", null, "人工校准与备注"));
    const editGrid = el("div", "edit-grid");

    const categorySelect = makeSelect(
      [["", "未分类"]].concat(CATEGORIES.map((key) => [key, CATEGORY_LABELS[key]])),
      item.category || "",
      "类型",
    );
    const sentimentSelect = makeSelect(
      [["", "未判定"]].concat(SENTIMENTS.map((key) => [key, SENTIMENT_LABELS[key]])),
      item.sentiment || "",
      "情绪",
    );
    const prioritySelect = makeSelect(
      [["", "未定级"]].concat(PRIORITIES.map((key) => [key, PRIORITY_LABELS[key]])),
      item.priority || "",
      "优先级",
    );
    const summaryInput = document.createElement("input");
    summaryInput.type = "text";
    summaryInput.maxLength = 60;
    summaryInput.value = item.summary || "";
    summaryInput.setAttribute("aria-label", "摘要");

    editGrid.append(
      fieldWrap("类型", categorySelect),
      fieldWrap("情绪", sentimentSelect),
      fieldWrap("优先级", prioritySelect),
      fieldWrap("摘要", summaryInput),
    );
    right.append(editGrid);

    const noteLabel = el("label", "note-label", "备注");
    noteLabel.htmlFor = "note-" + item.id;
    const noteInput = document.createElement("textarea");
    noteInput.id = "note-" + item.id;
    noteInput.className = "note-input";
    noteInput.maxLength = 1000;
    noteInput.placeholder = "记录处理进展、回复内容或判断依据…";
    noteInput.value = item.note || "";
    right.append(noteLabel, noteInput);

    const buttonRow = el("div", "btn-row");
    const saveBtn = el("button", "btn btn-ink btn-sm", "保存修改");
    saveBtn.type = "button";
    const rerunBtn = el("button", "btn btn-ghost btn-sm", "重新分析");
    rerunBtn.type = "button";
    buttonRow.append(saveBtn, rerunBtn);
    right.append(buttonRow);

    saveBtn.addEventListener("click", async () => {
      const summary = summaryInput.value.trim();
      if (summary === "") {
        setNotice("摘要不能为空", true);
        summaryInput.focus();
        return;
      }
      const patch = { summary, note: noteInput.value.trim() };
      if (categorySelect.value) patch.category = categorySelect.value;
      if (sentimentSelect.value) patch.sentiment = sentimentSelect.value;
      if (prioritySelect.value) patch.priority = prioritySelect.value;

      saveBtn.disabled = true;
      try {
        await api("/api/admin/feedback/" + item.id, {
          method: "PATCH",
          body: JSON.stringify(patch),
        });
        state.dirty = false;
        state.focusInDetail = false;
        setNotice("已保存对反馈 #" + pad4(item.id) + " 的修改");
        await load({ silent: true });
      } catch (error) {
        if (error.message !== "登录已失效，请重新登录") setNotice(error.message, true);
      } finally {
        saveBtn.disabled = false;
      }
    });

    rerunBtn.addEventListener("click", async () => {
      rerunBtn.disabled = true;
      rerunBtn.textContent = "分析中…";
      try {
        const data = await api("/api/admin/feedback/" + item.id + "/reclassify", { method: "POST" });
        state.dirty = false;
        state.focusInDetail = false;
        if (data.ok) setNotice("已重新分析反馈 #" + pad4(item.id));
        else setNotice("重新分析失败：" + ((data.item && data.item.ai_error) || "请检查 API Key 或稍后再试"), true);
        await load({ silent: true });
      } catch (error) {
        if (error.message !== "登录已失效，请重新登录") setNotice(error.message, true);
      } finally {
        rerunBtn.disabled = false;
        rerunBtn.textContent = "重新分析";
      }
    });

    grid.append(left, right);
    detail.append(grid);
    return detail;
  }

  // ---------- 操作 ----------

  async function updateStatus(id, status) {
    try {
      await api("/api/admin/feedback/" + id, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      setNotice("反馈 #" + pad4(id) + " 已标记为「" + STATUS_LABELS[status] + "」");
      await load({ silent: true });
    } catch (error) {
      if (error.message !== "登录已失效，请重新登录") {
        setNotice(error.message, true);
        await load({ silent: true });
      }
    }
  }

  // ---------- 事件绑定 ----------

  els.kpiGrid.addEventListener("click", (event) => {
    const button = event.target.closest("[data-kpi]");
    if (!button) return;
    const key = button.dataset.kpi;
    els.filterStatus.value = "";
    els.filterPriority.value = "";
    if (key === "new" || key === "processing" || key === "resolved") {
      els.filterStatus.value = key;
    } else if (key === "high") {
      els.filterPriority.value = "high";
    }
    state.page = 1;
    state.dirty = false;
    load();
  });

  for (const select of [els.filterTime, els.filterStatus, els.filterCategory, els.filterSentiment, els.filterPriority]) {
    select.addEventListener("change", () => {
      state.page = 1;
      state.dirty = false;
      load();
    });
  }

  els.search.addEventListener("input", () => {
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => {
      state.page = 1;
      state.dirty = false;
      load();
    }, 300);
  });

  els.refreshBtn.addEventListener("click", () => {
    state.dirty = false;
    load();
  });

  els.prevPage.addEventListener("click", () => {
    if (state.page > 1) {
      state.page -= 1;
      load();
    }
  });

  els.nextPage.addEventListener("click", () => {
    if (state.page < state.totalPages) {
      state.page += 1;
      load();
    }
  });

  els.exportBtn.addEventListener("click", () => {
    const params = new URLSearchParams();
    const filters = readFilters();
    for (const [key, value] of Object.entries(filters)) {
      if (value) params.set(key, value);
    }
    window.location.assign("/api/admin/export.csv?" + params.toString());
  });

  els.reclassifyAll.addEventListener("click", async () => {
    els.reclassifyAll.disabled = true;
    els.reclassifyAll.textContent = "分析中…";
    try {
      const data = await api("/api/admin/reclassify", { method: "POST" });
      if (data.total === 0) {
        setNotice("没有需要重新分析的反馈");
      } else if (data.failed > 0) {
        setNotice("已重新分析 " + data.done + " 条，" + data.failed + " 条仍失败（请检查 API Key）", true);
      } else {
        setNotice("已重新分析 " + data.done + " 条反馈");
      }
      await load({ silent: true });
    } catch (error) {
      if (error.message !== "登录已失效，请重新登录") setNotice(error.message, true);
    } finally {
      els.reclassifyAll.disabled = false;
      els.reclassifyAll.textContent = "重新分类";
    }
  });

  // ---------- 启动 ----------

  async function boot() {
    try {
      const response = await fetch("/api/admin/me");
      if (response.ok) {
        const data = await response.json();
        enterApp(data.username || "admin");
        return;
      }
    } catch {
      // 网络异常时退回登录页
    }
    showLogin();
  }

  boot();
})();
