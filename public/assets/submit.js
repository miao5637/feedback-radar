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
  const againBtn = document.getElementById("again-btn");
  const statTotal = document.getElementById("stat-total");
  const statHandled = document.getElementById("stat-handled");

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
      form.hidden = true;
      receipt.hidden = false;
      refreshSummary();
    } catch (error) {
      showMessage("连不上服务器，请检查网络后再试", "error");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "提交反馈";
    }
  });

  againBtn.addEventListener("click", () => {
    form.reset();
    counter.textContent = "0 / 2000";
    showMessage("", "");
    receipt.hidden = true;
    form.hidden = false;
    content.focus();
  });

  refreshSummary();
})();
