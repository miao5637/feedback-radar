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
    modal: $("modal"),
    modalTitle: $("modal-title"),
    modalText: $("modal-text"),
    modalOk: $("modal-ok"),
    modalCancel: $("modal-cancel"),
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
    pendingReload: false,
    batchPollTimer: null,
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
    els.notice.className = "toast" + (isError ? " toast-error" : "");
    els.notice.hidden = false;
    state.noticeTimer = setTimeout(() => {
      els.notice.hidden = true;
    }, isError ? 6000 : 3500);
  }

  els.notice.addEventListener("click", () => {
    clearTimeout(state.noticeTimer);
    els.notice.hidden = true;
  });

  // ---------- 确认弹窗（替代原生 window.confirm） ----------

  const modal = { resolve: null, lastFocus: null };

  function closeModal(result) {
    els.modal.hidden = true;
    const resolve = modal.resolve;
    modal.resolve = null;
    const lastFocus = modal.lastFocus;
    modal.lastFocus = null;
    if (lastFocus && typeof lastFocus.focus === "function" && document.contains(lastFocus)) {
      lastFocus.focus();
    }
    if (resolve) resolve(result);
  }

  function confirmDialog({ title, message, confirmText = "确定", cancelText = "取消", danger = false }) {
    if (modal.resolve) closeModal(false);
    els.modalTitle.textContent = title;
    els.modalText.textContent = message;
    els.modalOk.textContent = confirmText;
    els.modalCancel.textContent = cancelText;
    els.modalOk.className = "btn btn-sm " + (danger ? "btn-danger-solid" : "btn-ink");
    modal.lastFocus = document.activeElement;
    els.modal.hidden = false;
    // 危险操作默认把焦点放在“取消”上，避免误按回车
    (danger ? els.modalCancel : els.modalOk).focus();
    return new Promise((resolve) => {
      modal.resolve = resolve;
    });
  }

  els.modalOk.addEventListener("click", () => closeModal(true));
  els.modalCancel.addEventListener("click", () => closeModal(false));
  els.modal.addEventListener("click", (event) => {
    if (event.target === els.modal) closeModal(false);
  });
  els.modal.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeModal(false);
      return;
    }
    if (event.key === "Tab") {
      const focusables = [els.modalCancel, els.modalOk];
      const index = focusables.indexOf(document.activeElement);
      event.preventDefault();
      const next = (index + (event.shiftKey ? -1 : 1) + focusables.length) % focusables.length;
      focusables[next].focus();
    }
  });

  // Esc 收起已展开的详情；有未保存修改时不响应，避免误丢内容
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!els.modal.hidden || els.appView.hidden) return;
    if (state.expanded.size === 0 || state.dirty) return;
    state.expanded.clear();
    state.focusInDetail = false;
    renderList();
  });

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
    resumeBatch();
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
    if (state.loading) {
      state.pendingReload = true;
      return;
    }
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
      if (state.pendingReload) {
        state.pendingReload = false;
        load();
      }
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

  async function toggleExpanded(id) {
    if (state.dirty) {
      const ok = await confirmDialog({
        title: "放弃未保存的修改？",
        message: "当前展开的卡片里有还没保存的修改，切换后会丢失。",
        confirmText: "放弃并切换",
        danger: true,
      });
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

    // 头部只放核心标签；情绪、模块、相似、负责人、人工校准等次要标签在窄屏折叠进正文
    const head = el("div", "card-head");
    if (item.ai_status === "failed" && !item.human_edited) {
      head.append(el("span", "pill ai-failed", "AI 失败"));
    } else if (item.ai_status === "pending") {
      head.append(el("span", "pill ai-pending", "AI 分析中"));
    }
    const categoryKey = item.category || "pending";
    head.append(el("span", "pill cat-" + categoryKey, CATEGORY_LABELS[item.category] || "待分析"));
    if (item.priority) {
      head.append(el("span", "pill pri-" + item.priority, PRIORITY_LABELS[item.priority] || item.priority));
    }

    const secondary = [];
    if (item.sentiment) {
      const cls = "sent-" + item.sentiment;
      const text = SENTIMENT_LABELS[item.sentiment] || item.sentiment;
      head.append(el("span", "pill opt " + cls, text));
      secondary.push([cls, text]);
    }
    if (item.module) {
      head.append(el("span", "pill opt", "# " + item.module));
      secondary.push(["", "# " + item.module]);
    }
    if (item.similar_count > 1) {
      head.append(el("span", "pill opt similar", "相似 ×" + item.similar_count));
      secondary.push(["similar", "相似 ×" + item.similar_count]);
    }
    if (item.assignee) {
      head.append(el("span", "pill opt assignee-pill", "负责人：" + item.assignee));
      secondary.push(["assignee-pill", "负责人：" + item.assignee]);
    }
    if (item.human_edited) {
      head.append(el("span", "pill opt edited", "已人工校准"));
      secondary.push(["edited", "已人工校准"]);
    }

    const statusSelect = makeSelect(
      STATUSES.map((status) => [status, STATUS_LABELS[status]]),
      item.status,
      "处理状态",
    );
    statusSelect.className = "status-select";
    statusSelect.addEventListener("click", (event) => event.stopPropagation());
    statusSelect.addEventListener("change", () => updateStatus(item.id, statusSelect.value));

    const tail = el("div", "card-tail");
    tail.append(el("span", "card-time", "#" + pad4(item.id) + " · " + formatTime(item.created_at)));
    tail.append(statusSelect);
    head.append(tail);

    head.addEventListener("click", () => toggleExpanded(item.id));

    const body = el("div", "card-body");
    body.append(el("h3", "card-title", item.summary || truncate(item.content, 56)));
    body.append(el("p", "card-text", item.content));
    if (item.confidence !== null && item.confidence !== undefined) {
      const tags = el("div", "card-tags");
      tags.append(el("span", "pill", "置信度 " + Math.round(Number(item.confidence) * 100) + "%"));
      if (item.source) tags.append(el("span", "pill", "来源：" + item.source));
      body.append(tags);
    }
    if (secondary.length > 0) {
      const more = el("div", "card-tags card-more");
      for (const [cls, text] of secondary) {
        more.append(el("span", "pill" + (cls ? " " + cls : ""), text));
      }
      body.append(more);
    }
    const expandBtn = el("button", "expand-btn", expanded ? "收起详情 ▴" : "展开详情 ▾");
    expandBtn.type = "button";
    expandBtn.setAttribute("aria-expanded", String(expanded));
    expandBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      toggleExpanded(item.id);
    });
    body.append(expandBtn);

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

    const assigneeInput = document.createElement("input");
    assigneeInput.type = "text";
    assigneeInput.maxLength = 30;
    assigneeInput.value = item.assignee || "";
    assigneeInput.placeholder = "未分配";
    assigneeInput.setAttribute("aria-label", "负责人");

    editGrid.append(
      fieldWrap("类型", categorySelect),
      fieldWrap("情绪", sentimentSelect),
      fieldWrap("优先级", prioritySelect),
      fieldWrap("摘要", summaryInput),
      fieldWrap("负责人", assigneeInput),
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

    if (item.contact) {
      const clearContactBtn = el("button", "btn btn-ghost btn-sm", "清除联系方式");
      clearContactBtn.type = "button";
      clearContactBtn.addEventListener("click", async () => {
        const ok = await confirmDialog({
          title: "清除联系方式？",
          message: "将永久清除反馈 #" + pad4(item.id) + " 的联系方式，清除后无法恢复。",
          confirmText: "清除",
          danger: true,
        });
        if (!ok) return;
        clearContactBtn.disabled = true;
        try {
          await api("/api/admin/feedback/" + item.id, {
            method: "PATCH",
            body: JSON.stringify({ contact: null }),
          });
          state.dirty = false;
          state.focusInDetail = false;
          setNotice("已清除反馈 #" + pad4(item.id) + " 的联系方式");
          await load({ silent: true });
        } catch (error) {
          clearContactBtn.disabled = false;
          if (error.message !== "登录已失效，请重新登录") setNotice(error.message, true);
        }
      });
      buttonRow.append(clearContactBtn);
    }

    const deleteBtn = el("button", "btn btn-danger btn-sm", "删除");
    deleteBtn.type = "button";
    deleteBtn.addEventListener("click", async () => {
      const ok = await confirmDialog({
        title: "删除这条反馈？",
        message: "将永久删除反馈 #" + pad4(item.id) + " 及其处理记录，删除后无法恢复。",
        confirmText: "删除",
        danger: true,
      });
      if (!ok) return;
      deleteBtn.disabled = true;
      try {
        await api("/api/admin/feedback/" + item.id, { method: "DELETE" });
        state.dirty = false;
        state.focusInDetail = false;
        state.expanded.delete(item.id);
        setNotice("已删除反馈 #" + pad4(item.id));
        await load({ silent: true });
      } catch (error) {
        deleteBtn.disabled = false;
        if (error.message !== "登录已失效，请重新登录") setNotice(error.message, true);
      }
    });
    buttonRow.append(deleteBtn);
    right.append(buttonRow);

    saveBtn.addEventListener("click", async () => {
      const summary = summaryInput.value.trim();
      if (summary === "") {
        setNotice("摘要不能为空", true);
        summaryInput.focus();
        return;
      }
      // 只提交真正发生变化的字段，避免“打开就点保存”被误标为人工校准
      const patch = {};
      const nextCategory = categorySelect.value || null;
      const nextSentiment = sentimentSelect.value || null;
      const nextPriority = prioritySelect.value || null;
      if (nextCategory !== (item.category || null)) patch.category = nextCategory;
      if (nextSentiment !== (item.sentiment || null)) patch.sentiment = nextSentiment;
      if (nextPriority !== (item.priority || null)) patch.priority = nextPriority;
      if (summary !== (item.summary || "")) patch.summary = summary;
      const assignee = assigneeInput.value.trim();
      if (assignee !== (item.assignee || "")) patch.assignee = assignee === "" ? null : assignee;
      const note = noteInput.value.trim();
      if (note !== (item.note || "")) patch.note = note;

      if (Object.keys(patch).length === 0) {
        state.dirty = false;
        state.focusInDetail = false;
        setNotice("没有需要保存的修改");
        return;
      }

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
      let force = false;
      if (item.human_edited) {
        const ok = await confirmDialog({
          title: "覆盖人工校准？",
          message: "这条反馈已经人工校准过，重新分析会覆盖人工修改的标签和摘要。",
          confirmText: "覆盖并重新分析",
          danger: true,
        });
        if (!ok) return;
        force = true;
      }
      rerunBtn.disabled = true;
      rerunBtn.textContent = "分析中…";
      try {
        const data = await api("/api/admin/feedback/" + item.id + "/reclassify", {
          method: "POST",
          body: JSON.stringify({ force }),
        });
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

    // 处理时间线：按需加载，记录提交、AI 分诊、人工校准、状态流转等事件
    const timelineTitle = el("h4", "timeline-title", "处理记录");
    const timelineList = el("ol", "timeline");
    timelineList.append(el("li", "timeline-empty", "处理记录加载中…"));
    detail.append(timelineTitle, timelineList);
    api("/api/admin/feedback/" + item.id + "/events")
      .then((data) => {
        const items = Array.isArray(data.items) ? data.items : [];
        timelineList.replaceChildren();
        if (items.length === 0) {
          timelineList.append(el("li", "timeline-empty", "暂无处理记录"));
          return;
        }
        for (const event of items) {
          const row = el("li", "timeline-item");
          row.append(el("span", "timeline-time", formatTime(event.created_at)));
          row.append(el("span", "timeline-actor", event.actor));
          row.append(el("span", "timeline-detail", event.detail));
          timelineList.append(row);
        }
      })
      .catch(() => {
        timelineList.replaceChildren(el("li", "timeline-empty", "处理记录加载失败"));
      });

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

  els.exportBtn.addEventListener("click", async () => {
    const params = new URLSearchParams();
    const filters = readFilters();
    for (const [key, value] of Object.entries(filters)) {
      if (value) params.set(key, value);
    }
    els.exportBtn.disabled = true;
    try {
      const response = await fetch("/api/admin/export.csv?" + params.toString());
      if (response.status === 401) {
        showLogin();
        return;
      }
      if (!response.ok) {
        let message = "导出失败（" + response.status + "）";
        try {
          message = (await response.json()).error || message;
        } catch {
          // 保留默认提示
        }
        throw new Error(message);
      }
      const blob = await response.blob();
      const disposition = response.headers.get("Content-Disposition") || "";
      const matched = disposition.match(/filename="([^"]+)"/);
      const filename = matched ? matched[1] : "feedback-radar.csv";
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      const rows = response.headers.get("X-Export-Rows") || "0";
      const total = response.headers.get("X-Export-Total") || rows;
      const truncated = response.headers.get("X-Export-Truncated") === "true";
      if (truncated) {
        setNotice("已导出前 " + rows + " 条（共 " + total + " 条，超出单次导出上限）");
      } else {
        setNotice("已导出 " + rows + " 条反馈");
      }
    } catch (error) {
      setNotice(error.message || "导出失败，请稍后再试", true);
    } finally {
      els.exportBtn.disabled = false;
    }
  });

  // ---------- 批量重新分类（后台任务 + 轮询进度） ----------

  function setBatchButton(running) {
    els.reclassifyAll.disabled = running;
    els.reclassifyAll.textContent = running ? "分析中…" : "重新分类";
  }

  function pollBatch() {
    clearTimeout(state.batchPollTimer);
    state.batchPollTimer = setTimeout(async () => {
      try {
        const data = await api("/api/admin/reclassify/status");
        if (data.running) {
          setBatchButton(true);
          els.aiBannerText.textContent =
            "正在重新分析… 已完成 " + data.done + " / " + data.total + " 条";
          pollBatch();
          return;
        }
        setBatchButton(false);
        if (data.total > 0) {
          const parts = ["已重新分析 " + data.done + " 条"];
          if (data.failed > 0) parts.push(data.failed + " 条仍失败（请检查 API Key、余额或网络）");
          if (data.skipped > 0) parts.push("跳过 " + data.skipped + " 条已人工校准的反馈");
          setNotice(parts.join("，") + "。", data.failed > 0);
        }
        await load();
      } catch (error) {
        setBatchButton(false);
        if (error.message !== "登录已失效，请重新登录") {
          setNotice("查询重新分析进度失败：" + error.message, true);
        }
      }
    }, 1200);
  }

  async function resumeBatch() {
    try {
      const data = await api("/api/admin/reclassify/status");
      if (data.running) {
        setBatchButton(true);
        pollBatch();
      }
    } catch {
      // 忽略：页面刚打开时的网络抖动不影响使用
    }
  }

  els.reclassifyAll.addEventListener("click", async () => {
    if (els.reclassifyAll.disabled) return;
    setBatchButton(true);
    try {
      const data = await api("/api/admin/reclassify", { method: "POST", body: "{}" });
      if (!data.started) {
        setBatchButton(false);
        let message = "没有需要重新分析的反馈";
        if (data.skipped > 0) {
          message += "（已跳过 " + data.skipped + " 条已人工校准的记录）";
        }
        setNotice(message);
        await load({ silent: true });
        return;
      }
      setNotice("已开始重新分析 " + data.total + " 条反馈，完成后会自动提示…");
      pollBatch();
    } catch (error) {
      setBatchButton(false);
      if (error.message !== "登录已失效，请重新登录") setNotice(error.message, true);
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
