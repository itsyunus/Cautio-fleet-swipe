// Lightweight 60fps Liquid Drop engine for Fleet Swipe.
// Pure GPU-composited droplet styling in liquid-glass.css; JS only manages:
// - Light / Dark / Clear / Tinted variant persistence & #theme-toggle sync
// - Sliding capsule indicators inside segmented / filter-pill controls
// - Stable topbar hover/menu-open state (zero button teleporting)
// - One-shot frosted backdrop placement behind the open Workspace popover
// - Unfocused window calm state
(() => {
  const VARIANT_KEY = "fleet-liquid-glass-variant";
  const THEME_KEY = "fleet-swipe-theme";
  const VALID_VARIANTS = ["light", "dark", "clear", "tinted"];
  const REDUCED_MOTION = matchMedia("(prefers-reduced-motion: reduce)");

  let activeVariant = "light";

  function syncCapsule(group, immediate = false) {
    if (!group) return;
    let capsule = group.querySelector(":scope > .lg-capsule");
    if (!capsule) {
      capsule = document.createElement("span");
      capsule.className = "lg-capsule";
      capsule.setAttribute("aria-hidden", "true");
      group.prepend(capsule);
    }
    const active = group.querySelector(".seg-btn.active, .filter-pill.active, [aria-pressed='true'].seg-btn");
    if (!active || active.offsetWidth === 0) {
      capsule.style.opacity = "0";
      return;
    }
    capsule.style.transition = (immediate || REDUCED_MOTION.matches) ? "none" : "";
    capsule.style.opacity = "1";
    capsule.style.width = `${active.offsetWidth}px`;
    capsule.style.height = `${active.offsetHeight}px`;
    capsule.style.transform = `translate3d(${active.offsetLeft}px, ${active.offsetTop}px, 0)`;
  }

  function initCapsules() {
    const ro = typeof ResizeObserver === "function"
      ? new ResizeObserver((entries) => {
          for (const e of entries) syncCapsule(e.target, true);
        })
      : null;

    document.querySelectorAll(".segmented, .filter-pills").forEach((group) => {
      syncCapsule(group, true);
      ro?.observe(group);
      group.addEventListener("click", () => {
        requestAnimationFrame(() => syncCapsule(group, false));
      });
    });
  }

  // Featherweight 60fps cursor specular tracking: caches rect once on pointerenter,
  // updates ONLY --lg-lx / --lg-ly on the single hovered droplet inside one rAF.
  const DROP_SURFACES = [
    ".topbar",
    ".sidebar",
    "#workspace-menu .island-surface",
    ".next-review",
    ".progress-card",
    ".quick-links button",
    "#sidebar-toggle[aria-expanded='false']",
    ".fleet-strip",
    ".alert-filter-bar",
    ".swipe-card",
    ".toast-bubble",
    ".modal",
    ".work-dialog",
  ].join(", ");

  function installCursorGlint() {
    if (REDUCED_MOTION.matches) return;
    let activeEl = null;
    let cachedRect = null;
    let raf = 0;
    let lastX = 0;
    let lastY = 0;

    const flush = () => {
      raf = 0;
      if (!activeEl || !cachedRect || !cachedRect.width || !cachedRect.height) return;
      const lx = Math.max(0, Math.min(100, ((lastX - cachedRect.left) / cachedRect.width) * 100));
      const ly = Math.max(0, Math.min(100, ((lastY - cachedRect.top) / cachedRect.height) * 100));
      activeEl.style.setProperty("--lg-lx", `${lx.toFixed(1)}%`);
      activeEl.style.setProperty("--lg-ly", `${ly.toFixed(1)}%`);
    };

    const setActive = (el, x, y) => {
      if (activeEl && activeEl !== el) {
        activeEl.classList.remove("lg-hot");
      }
      activeEl = el;
      if (!el) {
        cachedRect = null;
        return;
      }
      cachedRect = el.getBoundingClientRect();
      el.classList.add("lg-hot");
      lastX = x;
      lastY = y;
      flush();
    };

    document.addEventListener("pointerover", (e) => {
      if (document.documentElement.dataset.lgCalm === "true") return;
      const hit = e.target.closest?.(DROP_SURFACES) || null;
      if (hit !== activeEl) setActive(hit, e.clientX, e.clientY);
    }, { passive: true });

    document.addEventListener("pointermove", (e) => {
      if (!activeEl || !cachedRect) return;
      lastX = e.clientX;
      lastY = e.clientY;
      if (!raf) raf = requestAnimationFrame(flush);
    }, { passive: true });

    document.addEventListener("pointerleave", () => setActive(null, 0, 0), { passive: true });
    window.addEventListener("scroll", () => {
      if (activeEl) cachedRect = activeEl.getBoundingClientRect();
    }, { passive: true, capture: true });
    window.addEventListener("resize", () => {
      if (activeEl) cachedRect = activeEl.getBoundingClientRect();
    }, { passive: true });
  }

  function installWindowAwareness() {
    const sync = () => {
      const calm = document.hidden || !document.hasFocus();
      document.documentElement.dataset.lgCalm = calm ? "true" : "false";
    };
    window.addEventListener("blur", sync);
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    sync();
  }

  // Keep topbar gently elevated while hovered/open without jumping width or moving buttons.
  // Also place a single body-level frosted blur layer directly behind the open Workspace popover
  // so Chromium blurs page cards smoothly at zero per-frame JS cost.
  function installMenuGlassAndBarState() {
    const topbar = document.querySelector(".topbar");
    const menuBtn = document.getElementById("island-toggle");
    const sheet = document.getElementById("tool-sheet");
    const surface = document.querySelector("#workspace-menu .island-surface");
    if (!topbar || !menuBtn || !sheet || !surface) return;

    let glass = document.getElementById("lg-menu-glass");
    if (!glass) {
      glass = document.createElement("div");
      glass.id = "lg-menu-glass";
      glass.setAttribute("aria-hidden", "true");
      document.body.appendChild(glass);
    }

    const coverables = () => topbar.querySelectorAll(".work-tools > button, .work-tools .break-tools > button");
    const clearCovered = () => coverables().forEach((el) => el.removeAttribute("data-lg-covered"));

    const syncMenuGlass = () => {
      const open = menuBtn.getAttribute("aria-expanded") === "true";
      topbar.dataset.lgExpanded = open ? "true" : "false";
      if (!open) {
        glass.dataset.open = "false";
        clearCovered();
        return;
      }

      // Compute final popover geometry once from trigger + sheet (no continuous rAF loop).
      const tr = menuBtn.getBoundingClientRect();
      const targetW = sheet.offsetWidth || Math.min(364, window.innerWidth - 28);
      const targetH = Math.max(sheet.offsetHeight || 0, tr.height);
      const left = Math.max(10, tr.right - targetW);
      const top = Math.max(6, tr.top);

      glass.style.top = `${top.toFixed(1)}px`;
      glass.style.left = `${left.toFixed(1)}px`;
      glass.style.width = `${targetW.toFixed(1)}px`;
      glass.style.height = `${targetH.toFixed(1)}px`;
      glass.dataset.open = "true";

      coverables().forEach((el) => {
        if (el === menuBtn || el.closest("#workspace-menu")) return;
        const br = el.getBoundingClientRect();
        const overlaps = br.width > 0 && br.right > left + 2 && br.left < tr.right - 2 && br.bottom > top + 2 && br.top < top + targetH - 2;
        if (overlaps) el.dataset.lgCovered = "true";
        else el.removeAttribute("data-lg-covered");
      });

      requestAnimationFrame(() => {
        document.querySelectorAll("#lg-variant-group").forEach((g) => syncCapsule(g, true));
      });
    };

    const mo = new MutationObserver(() => syncMenuGlass());
    mo.observe(menuBtn, { attributes: true, attributeFilter: ["aria-expanded"] });

    // Refine height once font/layout settles after open transition ends.
    surface.addEventListener("transitionend", () => {
      if (menuBtn.getAttribute("aria-expanded") !== "true") return;
      const r = surface.getBoundingClientRect();
      if (r.width > 80 && r.height > 80) {
        glass.style.top = `${r.top.toFixed(1)}px`;
        glass.style.left = `${r.left.toFixed(1)}px`;
        glass.style.width = `${r.width.toFixed(1)}px`;
        glass.style.height = `${r.height.toFixed(1)}px`;
      }
    });

    window.addEventListener("resize", () => {
      if (menuBtn.getAttribute("aria-expanded") === "true") syncMenuGlass();
    }, { passive: true });

    let collapseTimer = 0;
    const setExpanded = (next) => {
      clearTimeout(collapseTimer);
      topbar.dataset.lgExpanded = next ? "true" : "false";
    };
    const scheduleCollapse = (delay = 360) => {
      clearTimeout(collapseTimer);
      collapseTimer = setTimeout(() => {
        if (menuBtn.getAttribute("aria-expanded") === "true") return;
        if (topbar.matches(":hover") || topbar.matches(":focus-within")) return;
        topbar.dataset.lgExpanded = "false";
      }, delay);
    };

    topbar.addEventListener("pointerenter", () => setExpanded(true));
    topbar.addEventListener("pointerleave", () => scheduleCollapse(360));
    topbar.addEventListener("focusin", () => setExpanded(true));
    topbar.addEventListener("focusout", (e) => {
      if (topbar.contains(e.relatedTarget)) return;
      scheduleCollapse(280);
    });
    document.addEventListener("pointermove", (e) => {
      if (e.clientY <= 12) setExpanded(true);
      else if (topbar.dataset.lgExpanded === "true" && e.clientY > 90 && !topbar.matches(":hover") && menuBtn.getAttribute("aria-expanded") !== "true") {
        scheduleCollapse(360);
      }
    }, { passive: true });

    syncMenuGlass();
  }

  function applyVariant(variant, persist = true) {
    const next = VALID_VARIANTS.includes(variant) ? variant : "light";
    activeVariant = next;
    document.documentElement.dataset.lgVariant = next;

    if (next === "light" || next === "dark") {
      document.documentElement.dataset.theme = next;
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.content = next === "dark" ? "#10172e" : "#f1edff";
      if (persist) {
        try { localStorage.setItem(THEME_KEY, next); } catch {}
      }
    }
    const isDark = document.documentElement.dataset.theme === "dark";
    const themeToggle = document.getElementById("theme-toggle");
    if (themeToggle) {
      themeToggle.setAttribute("aria-pressed", String(isDark));
      themeToggle.title = isDark ? "Switch to light mode" : "Switch to dark mode";
    }
    if (persist) {
      try { localStorage.setItem(VARIANT_KEY, next); } catch {}
    }

    document.querySelectorAll(".lg-var-btn").forEach((b) => {
      const isActive = b.dataset.variant === next;
      b.classList.toggle("active", isActive);
      b.setAttribute("aria-pressed", String(isActive));
    });
    const grp = document.getElementById("lg-variant-group");
    if (grp) requestAnimationFrame(() => syncCapsule(grp, false));
  }

  // Move "Alert filters" button into Snapshot preview header beside Open gallery,
  // keeping existing click listeners intact.
  function installSnapshotFilterPlacement() {
    const btn = document.getElementById("btn-show-alerts-filters");
    const heading = document.querySelector("#snapshot-composite-wrap .preview-heading");
    const galleryBtn = document.getElementById("open-gallery");
    if (!btn || !heading || btn.closest(".preview-heading")) return;

    let wrap = heading.querySelector(".lg-preview-actions");
    if (!wrap) {
      wrap = document.createElement("div");
      wrap.className = "lg-preview-actions";
      heading.appendChild(wrap);
    }
    wrap.appendChild(btn);
    if (galleryBtn) wrap.appendChild(galleryBtn);
  }

  // Hover-expanding right-edge Filters rail (matches left Live vertical rail).
  function installFilterDismiss() {
    const filters = document.getElementById("alert-types");
    const bar = document.querySelector(".alert-filter-bar");
    if (!filters || !bar) return;

    let hoverCloseTimer = 0;
    bar.addEventListener("pointerenter", () => {
      if (window.innerWidth > 960) {
        clearTimeout(hoverCloseTimer);
        filters.open = true;
      }
    });
    bar.addEventListener("pointerleave", () => {
      if (window.innerWidth > 960) {
        clearTimeout(hoverCloseTimer);
        hoverCloseTimer = setTimeout(() => {
          if (!bar.matches(":hover") && !bar.contains(document.activeElement)) {
            filters.open = false;
          }
        }, 260);
      }
    });
    document.addEventListener("pointerdown", (e) => {
      if (filters.open && !bar.contains(e.target)) {
        filters.open = false;
      }
    });
  }

  // Collapsible bottom-left vehicle status capsule (persists state across reloads).
  const FLEET_COLLAPSE_KEY = "fleet-strip-collapsed";
  function installCollapsibleFleetStrip() {
    const strip = document.getElementById("fleet-strip");
    if (!strip || strip.querySelector(".lg-fleet-toggle")) return;

    let collapsed = true;
    try {
      const saved = localStorage.getItem(FLEET_COLLAPSE_KEY);
      if (saved === "false") collapsed = false;
    } catch {}

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "lg-fleet-toggle";
    btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
    strip.appendChild(btn);

    const apply = (next, persist = true) => {
      collapsed = next;
      strip.dataset.lgCollapsed = next ? "true" : "false";
      btn.setAttribute("aria-expanded", String(!next));
      btn.setAttribute("aria-label", next ? "Expand vehicle status" : "Collapse vehicle status");
      btn.title = next ? "Show all vehicle counts" : "Collapse vehicle status";
      if (persist) {
        try { localStorage.setItem(FLEET_COLLAPSE_KEY, String(next)); } catch {}
      }
    };

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      apply(!collapsed, true);
    });
    // Clicking anywhere on the compact pill expands it smoothly.
    strip.addEventListener("click", () => {
      if (collapsed) apply(false, true);
    });

    apply(collapsed, false);
  }

  // Keep WhatsApp group badge keyboard-focusable with full accessible label.
  function installWaBadgeAccessibility() {
    const badge = document.getElementById("active-client-wa-badge");
    if (!badge) return;
    badge.setAttribute("tabindex", "0");
    badge.setAttribute("role", "note");
    const sync = () => {
      const txt = (badge.textContent || "").trim();
      badge.title = txt;
      badge.setAttribute("aria-label", txt || "WhatsApp group");
    };
    new MutationObserver(sync).observe(badge, { childList: true, characterData: true, subtree: true });
    sync();
  }

  // Non-blocking bigger animated paper-rocket launcher for WhatsApp sending / confirmation.
  function installWaRocket() {
    const waBar = document.getElementById("wa-delivery");
    const sendBtn = document.getElementById("btn-wa-confirm-send");
    if (!waBar || document.getElementById("lg-wa-rocket")) return;

    const rocket = document.createElement("div");
    rocket.id = "lg-wa-rocket";
    rocket.setAttribute("role", "status");
    rocket.setAttribute("aria-live", "polite");
    rocket.dataset.state = "idle";
    rocket.innerHTML = `
      <div class="lg-rocket-stage" aria-hidden="true">
        <svg class="lg-rocket-svg" viewBox="0 0 48 48" fill="none">
          <path class="lg-rocket-trail" d="M6 40 C12 34, 15 30, 21 26" stroke="#22c55e" stroke-width="2.6" stroke-linecap="round" opacity=".85"/>
          <g class="lg-rocket-plane">
            <path d="M41 7 L19 20 L25 23 L41 7 Z" fill="#22c55e"/>
            <path d="M41 7 L28 29 L25 23 L41 7 Z" fill="#16a34a"/>
            <path d="M25 23 L22 33 L28 29 L25 23 Z" fill="#15803d"/>
          </g>
          <g class="lg-rocket-check">
            <circle cx="24" cy="24" r="14" fill="#22c55e" opacity=".18"/>
            <path d="M17 24.5 L22 29.5 L31.5 19" stroke="#16a34a" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/>
          </g>
        </svg>
      </div>
      <div class="lg-rocket-copy">
        <strong id="lg-rocket-title">Launching to WhatsApp…</strong>
        <span id="lg-rocket-sub">You can keep working while we confirm</span>
      </div>
      <button type="button" class="lg-rocket-dismiss" aria-label="Hide launch status" title="Dismiss">×</button>
    `;
    document.body.appendChild(rocket);

    let dismissed = false;
    let hideTimer = 0;
    let wasLaunching = false;
    const titleEl = rocket.querySelector("#lg-rocket-title");
    const subEl = rocket.querySelector("#lg-rocket-sub");

    rocket.querySelector(".lg-rocket-dismiss").addEventListener("click", () => {
      dismissed = true;
      rocket.dataset.state = "idle";
    });

    const sync = () => {
      const textEl = document.getElementById("wa-delivery-text");
      const barTxt = (textEl?.textContent || "").trim();
      const btnTxt = (sendBtn?.textContent || "").trim();
      const launching = (!waBar.classList.contains("hidden") && /waiting for whatsapp/i.test(barTxt)) || /waiting/i.test(btnTxt);

      if (launching) {
        clearTimeout(hideTimer);
        if (!wasLaunching) dismissed = false;
        wasLaunching = true;
        if (!dismissed) {
          titleEl.textContent = "Launching to WhatsApp…";
          subEl.textContent = "Checking in background — dismiss anytime";
          rocket.dataset.state = "launching";
        }
        return;
      }

      if (wasLaunching) {
        wasLaunching = false;
        if (/confirmed|simulated/i.test(barTxt) && !dismissed) {
          titleEl.textContent = "Sent to WhatsApp";
          subEl.textContent = barTxt;
          rocket.dataset.state = "sent";
          hideTimer = setTimeout(() => { rocket.dataset.state = "idle"; }, 1400);
        } else {
          rocket.dataset.state = "idle";
        }
      }
    };

    const obs = new MutationObserver(sync);
    obs.observe(waBar, { attributes: true, attributeFilter: ["class"], childList: true, subtree: true, characterData: true });
    if (sendBtn) obs.observe(sendBtn, { childList: true, subtree: true, characterData: true });
    sync();
  }

  function bindSettingsVariantSwitcher() {
    document.querySelectorAll(".lg-var-btn").forEach((btn) => {
      if (btn.dataset.lgBound) return;
      btn.dataset.lgBound = "1";
      btn.addEventListener("click", () => applyVariant(btn.dataset.variant, true));
    });
  }

  function init() {
    document.documentElement.dataset.lgEngine = "gpu-droplet";
    let saved = null;
    try { saved = localStorage.getItem(VARIANT_KEY); } catch {}
    const initial = saved && VALID_VARIANTS.includes(saved)
      ? saved
      : (document.documentElement.dataset.theme === "dark" ? "dark" : "light");

    bindSettingsVariantSwitcher();
    applyVariant(initial, false);
    initCapsules();
    installMenuGlassAndBarState();
    installSnapshotFilterPlacement();
    installFilterDismiss();
    installCollapsibleFleetStrip();
    installWaBadgeAccessibility();
    installWaRocket();
    installCursorGlint();
    installWindowAwareness();

    document.getElementById("theme-toggle")?.addEventListener("click", () => {
      requestAnimationFrame(() => {
        const cur = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
        if (activeVariant === "light" || activeVariant === "dark") {
          applyVariant(cur, true);
        }
      });
    });
  }

  window.LiquidGlass = {
    setVariant: (v) => applyVariant(v, true),
    refresh: () => {
      document.querySelectorAll(".segmented, .filter-pills").forEach((g) => syncCapsule(g, true));
    },
    getStats: () => ({
      engine: document.documentElement.dataset.lgEngine,
      variant: activeVariant,
      svgFilters: document.querySelectorAll("#lg-svg-filters filter").length,
      bodyObservers: 0,
    }),
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
