// Monochromatic Liquid Glass interactive notifications with damped spring physics.
// Exposes window.showLiquidToast(msg, type, durationMs) with safe text rendering.
(() => {
  const MAX_TOASTS = 5;
  const DISMISS_X = 135;
  const DISMISS_Y = 110;
  const reducedMotionQuery = typeof matchMedia === "function"
    ? matchMedia("(prefers-reduced-motion: reduce)")
    : { matches: false };

  function makeIconSvg(kind) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 20 20");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.9");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");

    const add = (tag, attrs) => {
      const node = document.createElementNS(ns, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
      svg.appendChild(node);
    };

    if (kind === "err") {
      add("path", { d: "M6.2 6.2l7.6 7.6M13.8 6.2l-7.6 7.6" });
    } else if (kind === "warn") {
      add("path", { d: "M10 4.6l6.2 10.8H3.8L10 4.6z" });
      add("path", { d: "M10 8.5v3.2" });
      add("circle", { cx: "10", cy: "13.7", r: "0.45", fill: "currentColor", stroke: "none" });
    } else {
      add("path", { d: "M4.8 10.4l3.5 3.4 6.9-7.2" });
    }
    return svg;
  }

  function dampAxis(val, limit = 150) {
    if (!val) return 0;
    const sign = Math.sign(val);
    const abs = Math.abs(val);
    return sign * (abs * limit) / (abs + limit * 0.92);
  }

  function formatLabel(kind) {
    if (kind === "err") return "Error";
    if (kind === "warn") return "Notice";
    return "Done";
  }

  function buildRadii(dx, dy, base = 24) {
    const mag = Math.hypot(dx, dy);
    if (mag < 0.5) return `${base}px`;
    const nx = dx / mag;
    const ny = dy / mag;
    const pull = Math.min(mag * 0.24, 15);
    const pinch = Math.min(mag * 0.12, 7);
    const clampR = (v) => `${Math.max(12, Math.min(40, Math.round(v * 10) / 10))}px`;
    // Morph corners slightly so the bubble elongates like a soft droplet toward the pointer.
    const tl = base + (-nx - ny) * (pull * 0.5) - (nx + ny) * pinch * 0.18;
    const tr = base + (nx - ny) * (pull * 0.5) + (nx - ny) * pinch * 0.12;
    const br = base + (nx + ny) * (pull * 0.5) + (nx + ny) * pinch * 0.12;
    const bl = base + (-nx + ny) * (pull * 0.5) - (nx - ny) * pinch * 0.18;
    return `${clampR(tl)} ${clampR(tr)} ${clampR(br)} ${clampR(bl)}`;
  }

  function showLiquidToast(msg, type = "ok", durationMs = null) {
    const host = document.getElementById("toast-host");
    if (!host) return null;

    const kind = type === "err" ? "err" : type === "warn" ? "warn" : "ok";
    const wait = durationMs ?? (kind === "err" ? 7500 : kind === "warn" ? 5000 : 3800);
    const noMotion = !!reducedMotionQuery.matches;

    const el = document.createElement("div");
    el.className = `toast toast-glass-item${kind === "ok" ? "" : ` ${kind}`}`;
    el.dataset.kind = kind;
    el.setAttribute("role", kind === "err" ? "alert" : "status");
    el.setAttribute("aria-live", kind === "err" ? "assertive" : "polite");
    el.tabIndex = 0;

    // Bubble layer receives directional liquid stretch; text layer floats cleanly above.
    const bubble = document.createElement("div");
    bubble.className = "toast-bubble";
    bubble.setAttribute("aria-hidden", "true");

    const progress = document.createElement("span");
    progress.className = "toast-progress";
    progress.setAttribute("aria-hidden", "true");
    bubble.appendChild(progress);

    const content = document.createElement("div");
    content.className = "toast-content";

    const badge = document.createElement("span");
    badge.className = "toast-badge";
    badge.setAttribute("aria-hidden", "true");
    badge.appendChild(makeIconSvg(kind));

    const body = document.createElement("div");
    body.className = "toast-body";

    const label = document.createElement("span");
    label.className = "toast-label";
    label.textContent = formatLabel(kind);

    const text = document.createElement("span");
    text.className = "toast-msg";
    text.textContent = String(msg ?? "");

    body.append(label, text);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "toast-close";
    closeBtn.setAttribute("aria-label", "Dismiss notification");
    closeBtn.innerHTML = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6"/></svg>`;

    content.append(badge, body, closeBtn);
    el.append(bubble, content);

    // Enforce calm cap on concurrent notifications.
    const existing = Array.from(host.querySelectorAll(".toast-glass-item:not(.is-leaving)"));
    while (existing.length >= MAX_TOASTS) {
      const oldest = existing.shift();
      oldest?.__liquidDismiss?.(true);
    }

    host.appendChild(el);

    // Spring physics state (offset + stretch + specular light)
    const state = {
      x: 0, y: 0, vx: 0, vy: 0,
      tx: 0, ty: 0,
      // Axis-aligned liquid squash & stretch keeps the pill hugging its content during diagonal drags.
      sx: 1, sy: 1, vsx: 0, vsy: 0, tSx: 1, tSy: 1,
      hover: false,
      dragging: false,
      focused: false,
      dismissed: false,
      raf: 0,
      lastTs: 0,
      remaining: wait,
      timerId: 0,
      timerStartedAt: 0,
      pointerId: null,
      startX: 0,
      startY: 0,
      rawDx: 0,
      rawDy: 0,
      lx: 50,
      ly: 22,
    };

    const applyVisuals = () => {
      if (state.dismissed) return;
      const lift = state.dragging ? 1.012 : (state.hover ? 1.008 : 1);

      if (noMotion) {
        bubble.style.transform = `translate3d(${state.x.toFixed(2)}px, ${state.y.toFixed(2)}px, 0)`;
        content.style.transform = `translate3d(${state.x.toFixed(2)}px, ${state.y.toFixed(2)}px, 0)`;
      } else {
        bubble.style.transform =
          `translate3d(${state.x.toFixed(2)}px, ${state.y.toFixed(2)}px, 0) ` +
          `scale(${(state.sx * lift).toFixed(4)}, ${(state.sy * lift).toFixed(4)})`;
        content.style.transform =
          `translate3d(${(state.x * 0.95).toFixed(2)}px, ${(state.y * 0.95).toFixed(2)}px, 0) ` +
          `scale(${(1 + (lift - 1) * 0.35).toFixed(4)})`;
        bubble.style.borderRadius = buildRadii(state.x, state.y, 24);
      }

      el.style.setProperty("--lx", `${state.lx.toFixed(1)}%`);
      el.style.setProperty("--ly", `${state.ly.toFixed(1)}%`);
      const sheen = state.dragging ? 0.92 : (state.hover ? 0.72 : 0.36);
      el.style.setProperty("--sheen-opacity", String(sheen));
      const pullRatio = Math.min(1, Math.hypot(state.rawDx, state.rawDy) / DISMISS_X);
      el.style.setProperty("--pull", pullRatio.toFixed(3));
    };

    const tick = (ts) => {
      state.raf = 0;
      if (state.dismissed) return;
      const dt = state.lastTs ? Math.min(0.032, (ts - state.lastTs) / 1000) : 0.016;
      state.lastTs = ts;

      if (state.dragging || noMotion) {
        const k = noMotion ? 1 : 0.42;
        state.x += (state.tx - state.x) * k;
        state.y += (state.ty - state.y) * k;
        state.sx += (state.tSx - state.sx) * (noMotion ? 1 : 0.34);
        state.sy += (state.tSy - state.sy) * (noMotion ? 1 : 0.34);
        state.vx = 0;
        state.vy = 0;
        state.vsx = 0;
        state.vsy = 0;
      } else {
        // Damped harmonic spring gives an organic liquid snap-back wobble on release.
        const stiffness = state.hover ? 260 : 320;
        const damping = state.hover ? 21 : 19;
        state.vx += ((state.tx - state.x) * stiffness - state.vx * damping) * dt;
        state.vy += ((state.ty - state.y) * stiffness - state.vy * damping) * dt;
        state.vsx += ((state.tSx - state.sx) * 340 - state.vsx * 18) * dt;
        state.vsy += ((state.tSy - state.sy) * 340 - state.vsy * 18) * dt;
        state.x += state.vx * dt;
        state.y += state.vy * dt;
        state.sx += state.vsx * dt;
        state.sy += state.vsy * dt;
      }

      applyVisuals();

      const settled =
        Math.abs(state.tx - state.x) < 0.08 &&
        Math.abs(state.ty - state.y) < 0.08 &&
        Math.abs(state.vx) < 0.15 &&
        Math.abs(state.vy) < 0.15 &&
        Math.abs(state.tSx - state.sx) < 0.002 &&
        Math.abs(state.tSy - state.sy) < 0.002 &&
        Math.abs(state.vsx) < 0.01 &&
        Math.abs(state.vsy) < 0.01;

      if (!settled || state.dragging) {
        state.raf = requestAnimationFrame(tick);
      } else {
        state.x = state.tx;
        state.y = state.ty;
        state.sx = state.tSx;
        state.sy = state.tSy;
        state.lastTs = 0;
        applyVisuals();
      }
    };

    const wake = () => {
      if (!state.raf && !state.dismissed) {
        state.raf = requestAnimationFrame(tick);
      }
    };

    const setProgressWidth = (ratio) => {
      progress.style.transform = `scaleX(${Math.max(0, Math.min(1, ratio)).toFixed(4)})`;
    };

    const pauseTimer = () => {
      if (state.timerId) {
        clearTimeout(state.timerId);
        state.timerId = 0;
        state.remaining = Math.max(0, state.remaining - (Date.now() - state.timerStartedAt));
      }
      el.classList.add("is-paused");
      progress.style.transition = "none";
      setProgressWidth(wait > 0 ? state.remaining / wait : 0);
    };

    const startTimer = () => {
      if (state.dismissed || state.hover || state.dragging || state.focused || wait <= 0) return;
      if (state.timerId) clearTimeout(state.timerId);
      if (state.remaining <= 20) return dismiss(false);
      state.timerStartedAt = Date.now();
      el.classList.remove("is-paused");
      progress.style.transition = "none";
      setProgressWidth(state.remaining / wait);
      // Force layout once so the transition animates smoothly from the paused ratio to 0.
      void progress.offsetWidth;
      progress.style.transition = `transform ${state.remaining}ms linear`;
      setProgressWidth(0);
      state.timerId = setTimeout(() => dismiss(false), state.remaining);
    };

    const dismiss = (immediate = false, flingX = null, flingY = null) => {
      if (state.dismissed) return;
      state.dismissed = true;
      if (state.timerId) clearTimeout(state.timerId);
      if (state.raf) cancelAnimationFrame(state.raf);
      el.classList.add("is-leaving");
      if (immediate || noMotion) {
        el.remove();
        return;
      }
      const outX = flingX ?? state.x;
      const outY = flingY ?? (state.y + 10);
      el.style.transition = "opacity 240ms cubic-bezier(.32,.04,.26,1), max-height 280ms ease 60ms, margin 280ms ease 60ms";
      bubble.style.transition = "transform 280ms cubic-bezier(.22,.85,.32,1), border-radius 240ms ease";
      content.style.transition = "transform 260ms cubic-bezier(.22,.85,.32,1)";
      bubble.style.transform = `translate3d(${outX}px, ${outY}px, 0) scale(0.92)`;
      content.style.transform = `translate3d(${outX * 0.92}px, ${outY * 0.92}px, 0) scale(0.94)`;
      el.style.opacity = "0";
      setTimeout(() => el.remove(), 340);
    };

    el.__liquidDismiss = dismiss;

    const updateSpecularFromPoint = (clientX, clientY) => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      state.lx = Math.max(0, Math.min(100, ((clientX - r.left) / r.width) * 100));
      state.ly = Math.max(0, Math.min(100, ((clientY - r.top) / r.height) * 100));
    };

    closeBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      dismiss(false, 22, 0);
    });

    el.addEventListener("pointerenter", (e) => {
      if (state.dismissed) return;
      state.hover = true;
      el.classList.add("is-hovered");
      updateSpecularFromPoint(e.clientX, e.clientY);
      pauseTimer();
      wake();
    });

    el.addEventListener("pointermove", (e) => {
      if (state.dismissed) return;
      updateSpecularFromPoint(e.clientX, e.clientY);

      if (state.dragging && state.pointerId === e.pointerId) {
        const rawDx = e.clientX - state.startX;
        const rawDy = e.clientY - state.startY;
        state.rawDx = rawDx;
        state.rawDy = rawDy;
        state.tx = dampAxis(rawDx, 130);
        state.ty = dampAxis(rawDy, 90);
        const ax = Math.abs(state.tx);
        const ay = Math.abs(state.ty);
        state.tSx = 1 + Math.min(ax / 380, 0.12) - Math.min(ay / 640, 0.045);
        state.tSy = 1 + Math.min(ay / 220, 0.18) - Math.min(ax / 760, 0.055);
        wake();
        return;
      }

      if (state.hover && !noMotion) {
        const r = el.getBoundingClientRect();
        const nx = r.width ? (e.clientX - (r.left + r.width / 2)) / (r.width / 2) : 0;
        const ny = r.height ? (e.clientY - (r.top + r.height / 2)) / (r.height / 2) : 0;
        state.tx = nx * 5.5;
        state.ty = ny * 4.5;
        state.tSx = 1 + Math.min(Math.abs(nx) * 0.024, 0.024) - Math.abs(ny) * 0.008;
        state.tSy = 1 + Math.min(Math.abs(ny) * 0.032, 0.032) - Math.abs(nx) * 0.008;
        wake();
      }
    });

    el.addEventListener("pointerleave", () => {
      if (state.dragging || state.dismissed) return;
      state.hover = false;
      el.classList.remove("is-hovered");
      state.tx = 0;
      state.ty = 0;
      state.tSx = 1;
      state.tSy = 1;
      state.lx = 50;
      state.ly = 22;
      startTimer();
      wake();
    });

    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || state.dismissed || e.target.closest(".toast-close")) return;
      state.dragging = true;
      state.pointerId = e.pointerId;
      state.startX = e.clientX;
      state.startY = e.clientY;
      state.rawDx = 0;
      state.rawDy = 0;
      el.classList.add("is-dragging");
      pauseTimer();
      try { el.setPointerCapture(e.pointerId); } catch {}
      updateSpecularFromPoint(e.clientX, e.clientY);
      wake();
    });

    const endDrag = (e) => {
      if (!state.dragging || (state.pointerId !== null && e.pointerId !== state.pointerId)) return;
      state.dragging = false;
      el.classList.remove("is-dragging");
      try {
        if (state.pointerId !== null && el.hasPointerCapture?.(state.pointerId)) {
          el.releasePointerCapture(state.pointerId);
        }
      } catch {}
      const rawDx = state.rawDx;
      const rawDy = state.rawDy;
      state.pointerId = null;
      state.rawDx = 0;
      state.rawDy = 0;

      if (Math.abs(rawDx) > DISMISS_X || Math.abs(rawDy) > DISMISS_Y) {
        const fx = Math.abs(rawDx) > DISMISS_X ? Math.sign(rawDx) * 260 : rawDx * 1.1;
        const fy = Math.abs(rawDy) > DISMISS_Y ? Math.sign(rawDy) * 160 : rawDy * 0.9;
        dismiss(false, fx, fy);
        return;
      }

      // Spring snap-back with subtle elastic overshoot
      state.tx = 0;
      state.ty = 0;
      state.tSx = 1;
      state.tSy = 1;
      if (!state.hover) startTimer();
      wake();
    };

    el.addEventListener("pointerup", endDrag);
    el.addEventListener("pointercancel", endDrag);

    el.addEventListener("focusin", () => {
      if (!el.matches?.(":focus-visible")) return;
      state.focused = true;
      pauseTimer();
    });
    el.addEventListener("focusout", (e) => {
      if (el.contains(e.relatedTarget)) return;
      if (!state.focused) return;
      state.focused = false;
      startTimer();
    });
    el.addEventListener("keydown", (e) => {
      if (e.key === "Escape") dismiss(false, 22, 0);
    });

    // Smooth entry pop & start auto-dismiss countdown
    applyVisuals();
    requestAnimationFrame(() => {
      if (state.dismissed) return;
      el.classList.add("is-visible");
      startTimer();
    });

    return el;
  }

  window.showLiquidToast = showLiquidToast;
})();
