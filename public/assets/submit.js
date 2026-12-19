(() => {
  const form = document.getElementById("feedback-form");
  const content = document.getElementById("content");
  const contact = document.getElementById("contact");
  const source = document.getElementById("source");
  const website = document.getElementById("website");
  const counter = document.getElementById("counter");
  const submitBtn = document.getElementById("submit-btn");
  const formMsg = document.getElementById("form-msg");
  const receipt = document.getElementById("receipt");
  const ticketNo = document.getElementById("ticket-no");
  const receiptTags = document.getElementById("receipt-tags");
  const receiptStatus = document.getElementById("receipt-status");
  const againBtn = document.getElementById("again-btn");
  const statTotal = document.getElementById("stat-total");
  const statHandled = document.getElementById("stat-handled");
  const recent = document.getElementById("recent");
  const recentList = document.getElementById("recent-list");

  const DEFAULT_RECEIPT_STATUS = "AI 正在分析这条反馈…";
  let analysisTimer = null;
  let analysisRun = 0;

  function showMessage(text, type) {
    formMsg.textContent = text;
    formMsg.className = "form-msg" + (type ? " " + type : "");
  }

  function refreshSummary() {
    fetch("/api/public/summary")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data) return;
        statTotal.textContent = String(data.total ?? 0);
        statHandled.textContent = String(data.handled ?? 0);
      })
      .catch(() => {});
  }

  function refreshRecent() {
    fetch("/api/public/recent")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const items = data && Array.isArray(data.items) ? data.items : [];
        if (items.length === 0) {
          recent.hidden = true;
          return;
        }
        recentList.replaceChildren();
        for (const item of items) {
          const li = document.createElement("li");
          li.className = "recent-item";
          const tag = document.createElement("span");
          tag.className = "pill cat-" + (item.category || "other");
          tag.textContent = item.categoryLabel || "已解决";
          const text = document.createElement("span");
          text.className = "recent-text";
          text.textContent = item.summary || "";
          li.append(tag, text);
          recentList.append(li);
        }
        recent.hidden = false;
      })
      .catch(() => {});
  }

  function stopAnalysisPoll() {
    clearTimeout(analysisTimer);
    analysisTimer = null;
    analysisRun += 1;
  }

  function resetReceipt() {
    stopAnalysisPoll();
    receiptTags.replaceChildren();
    receiptTags.hidden = true;
    receiptStatus.textContent = DEFAULT_RECEIPT_STATUS;
  }

  function renderReceiptTags(analysis) {
    receiptTags.replaceChildren();
    const addPill = (className, text) => {
      if (!text) return;
      const pill = document.createElement("span");
      pill.className = "pill" + (className ? " " + className : "");
      pill.textContent = text;
      receiptTags.append(pill);
    };
    addPill("cat-" + (analysis.category || "other"), analysis.categoryLabel || "已分诊");
    if (analysis.priority) addPill("pri-" + analysis.priority, analysis.priorityLabel);
    if (analysis.module) addPill("", "# " + analysis.module);
    if (analysis.summary) {
      const line = document.createElement("p");
      line.className = "receipt-summary";
      line.textContent = analysis.summary;
      receiptTags.append(line);
    }
    receiptTags.hidden = false;
  }

  // 提交后轮询分诊结果，把 AI 给出的类型/优先级/模块补到回执上
  function pollAnalysis(id) {
    stopAnalysisPoll();
    const run = analysisRun;
    const deadline = Date.now() + 20000;

    const tick = async () => {
      if (run !== analysisRun) return;
      try {
        const res = await fetch("/api/feedback/" + id + "/analysis");
        if (res.ok) {
          const data = await res.json();
          if (run !== analysisRun) return;
          if (data.status === "done" && data.analysis) {
            renderReceiptTags(data.analysis);
            receiptStatus.textContent = "AI 已完成分诊，产品团队会优先看到它。";
            return;
          }
          if (data.status === "failed") {
            receiptStatus.textContent = "AI 分析稍有延迟，系统会自动重试，产品团队也会看到它。";
            return;
          }
        }
      } catch {
        // 网络抖动时继续重试
      }
      if (Date.now() > deadline) {
        receiptStatus.textContent = "AI 还在分析，产品团队已经能看到这条反馈。";
        return;
      }
      analysisTimer = setTimeout(tick, 900);
    };

    analysisTimer = setTimeout(tick, 700);
  }

  content.addEventListener("input", () => {
    counter.textContent = content.value.length + " / 2000";
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    showMessage("", "");

    const text = content.value.trim();
    if (text === "") {
      showMessage("先写点内容再提交吧", "error");
      content.focus();
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = "提交中…";

    try {
      const response = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: text,
          contact: contact.value,
          source: source.value,
          website: website.value,
        }),
      });
      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        showMessage(data.error || "提交失败了，请稍后再试", "error");
        return;
      }

      ticketNo.textContent = "#" + (data.ticket || "0000");
      resetReceipt();
      form.hidden = true;
      receipt.hidden = false;
      refreshSummary();
      if (data.id) pollAnalysis(data.id);
    } catch (error) {
      showMessage("连不上服务器，请检查网络后再试", "error");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "提交反馈";
    }
  });

  againBtn.addEventListener("click", () => {
    resetReceipt();
    form.reset();
    counter.textContent = "0 / 2000";
    showMessage("", "");
    receipt.hidden = true;
    form.hidden = false;
    content.focus();
  });

  refreshSummary();
  refreshRecent();
})();
