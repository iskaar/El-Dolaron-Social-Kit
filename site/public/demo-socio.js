(() => {
  const protoBar = document.querySelector("[data-prototype-only]");
  const memberCard = document.getElementById("member-card");
  const faceFront = document.getElementById("card-face-front");
  const faceBack = document.getElementById("card-face-back");
  const guestBenefitsBtn = document.getElementById("guest-benefits-toggle");
  const topHighlight = document.getElementById("top-highlight");
  const saldoChip = document.getElementById("saldo-chip");
  const cardUnder = document.getElementById("card-under");
  const accAuth = document.getElementById("acc-pane-auth");
  const accGuest = document.getElementById("acc-pane-guest");
  const sheetDol = document.getElementById("sheet-dolarones");
  const sheetSlot = document.getElementById("sheet-card-slot");
  const sheetDetail = document.getElementById("sheet-detail");
  const cashCodeEl = document.getElementById("cash-code");
  const cashTimerEl = document.getElementById("cash-timer");
  const toastEl = document.getElementById("toast");

  if (!memberCard || !faceFront || !faceBack || !topHighlight || !saldoChip) return;

  if (protoBar) protoBar.hidden = false;

  let cardRole = "guest";
  let secondsLeft = 300;
  let timerId = 0;
  let toastTimer = 0;

  function showDemoToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 2400);
  }

  function formatMMSS(sec) {
    const s = Math.max(0, sec);
    const mm = String(Math.floor(s / 60)).padStart(2, "0");
    const ss = String(s % 60).padStart(2, "0");
    return `${mm}:${ss} min`;
  }

  function paintTimers() {
    const text = secondsLeft > 0 ? formatMMSS(secondsLeft) : "00:00 min";
    if (cashTimerEl) cashTimerEl.textContent = text;
    if (sheetSlot) {
      const cloneTimer = sheetSlot.querySelector(".pass-code-line span");
      if (cloneTimer) cloneTimer.textContent = text;
    }
  }

  function ensureCountdown() {
    if (timerId) return;
    timerId = setInterval(() => {
      if (cardRole === "guest") return;
      if (secondsLeft > 0) secondsLeft -= 1;
      paintTimers();
    }, 1000);
  }

  function regenerateCode() {
    const n1 = Math.floor(100 + Math.random() * 900);
    const n2 = Math.floor(100 + Math.random() * 900);
    const code = `DOL-${n1}-${n2}`;
    secondsLeft = 300;
    if (cashCodeEl) cashCodeEl.textContent = code;
    paintTimers();
    if (sheetDol && sheetDol.open) renderSheetCard();
    showDemoToast("Nuevo código generado para caja (demo)");
  }

  function cleanClone(node) {
    const c = node.cloneNode(true);
    c.removeAttribute("id");
    c.querySelectorAll("[id]").forEach((n) => n.removeAttribute("id"));
    c.querySelectorAll("[inert]").forEach((n) => n.removeAttribute("inert"));
    c.removeAttribute("inert");
    return c;
  }

  function renderSheetCard() {
    if (!sheetSlot || !sheetDetail) return;
    const face = cleanClone(faceBack);
    const btnMov = face.querySelector("[data-card-saldo-btn]");
    if (btnMov) btnMov.hidden = true;
    sheetSlot.replaceChildren(face);
    document.dispatchEvent(new CustomEvent("dolaron:bind-sheen", { detail: { node: face } }));
    if (accAuth) {
      const pane = cleanClone(accAuth);
      pane.hidden = false;
      sheetDetail.replaceChildren(pane);
    }
    paintTimers();
  }

  function setCardRole(role) {
    cardRole = role;
    const isReturning = role === "returning";
    const flipped = role === "member";
    if (!isReturning && topHighlight.hidden) {
      topHighlight.hidden = false;
      void memberCard.offsetWidth;
    }
    memberCard.classList.toggle("is-flipped", flipped);
    topHighlight.hidden = isReturning;
    faceFront.inert = role !== "guest";
    faceBack.inert = !flipped;
    if (guestBenefitsBtn) guestBenefitsBtn.hidden = role !== "guest";
    if (cardUnder) cardUnder.hidden = role !== "guest";
    saldoChip.hidden = role === "guest";
    if (accAuth) accAuth.hidden = role === "guest";
    if (accGuest) accGuest.hidden = role !== "guest";

    document.querySelectorAll("[data-card-role]").forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset.cardRole === role));
    });

    if (role === "guest") {
      document.dispatchEvent(new CustomEvent("dolaron:set-accordion", { detail: { open: false } }));
    } else {
      ensureCountdown();
      paintTimers();
    }
    if (isReturning && sheetDol && sheetDol.open) renderSheetCard();
  }

  document.querySelectorAll("[data-card-role]").forEach((btn) => {
    btn.addEventListener("click", () => setCardRole(btn.dataset.cardRole));
  });

  saldoChip.addEventListener("click", () => {
    renderSheetCard();
    if (sheetDol && typeof sheetDol.showModal === "function" && !sheetDol.open) {
      sheetDol.showModal();
    }
  });

  if (sheetDol) {
    sheetDol.addEventListener("close", () => {
      if (!saldoChip.hidden) saldoChip.focus({ preventScroll: true });
    });
  }

  document.addEventListener("click", (ev) => {
    if (ev.target && ev.target.closest && ev.target.closest("[data-regen]")) {
      regenerateCode();
    }
  });

  document.addEventListener("dolaron:demo-login", (ev) => {
    ev.preventDefault();
    setCardRole("member");
    document.dispatchEvent(new CustomEvent("dolaron:set-accordion", { detail: { open: true } }));
    showDemoToast("Socio simulado activo (demo)");
  });

  setCardRole("guest");
})();
