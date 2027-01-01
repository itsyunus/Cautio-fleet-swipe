// Shared iOS 26 / macOS 26 Tahoe Liquid Glass Engine for Fleet Swipe.
// Generates bucket-cached rounded-rect SDF bevel normal maps and per-channel RGB
// SVG displacement filters on Chromium, with graceful CSS glass fallback elsewhere.
(() => {
  const VARIANT_KEY = "fleet-liquid-glass-variant";
  const THEME_KEY = "fleet-swipe-theme";
  const REDUCED_MOTION = matchMedia("(prefers-reduced-motion: reduce)");
  const REDUCED_TRANSPARENCY = matchMedia("(prefers-reduced-transparency: reduce)");
  const HIGH_CONTRAST = matchMedia("(prefers-contrast: more)");

  const isChromium = (() => {
    const ua = navigator.userAgent || "";
    const hasChrome = /Chrome\/|Chromium\/|Edg\/|OPR\//.test(ua) && !/Firefox\//.test(ua);
    const supportsUrlBackdrop = CSS?.supports?.("backdrop-filter", "url(#a) blur(1px)") || false;
    return hasChrome && supportsUrlBackdrop;
  })();

  const normalMapCache = new Map();
  const filterCache = new Map();
  let svgDefs = null;
  let lastTriggerRect = null;
  let observer = null;
  let scrollRaf = 0;
  let pointerRaf = 0;
  let pointerX = -9999;
  let pointerY = -9999;
  let hoveredSurface = null;
  let activeVariant = "light";

  // Elements eligible for live SVG displacement refraction (never dense repeating rows).
  // #workspace-menu .island-surface stays in pure high-blur frosted mode so menu text stays razor crisp.
  const REFRACT_SELECTORS = [
    ".topbar",
    ".sidebar",
    "#admin-navigation",
    ".modal",
    ".work-dialog",
    "#key-help",
    ".gallery-focus",
    ".gallery-rail",
    ".next-review",
    ".progress-card",
    ".toast-bubble",
    "#sidebar-toggle[aria-expanded='false']",
  ].join(", ");

  // Elements receiving cursor-tracking specular sheen & subtle tilt.
  const SHEEN_SELECTORS = [
    ".topbar",
    ".sidebar",
    ".modal",
    ".work-dialog",
    ".next-review",
    ".progress-card",
    ".quick-links button",
    ".gallery-focus",
    ".gallery-rail",
    ".swipe-card",
    ".fleet-strip",
    ".alert-filter-bar",
    ".manager-panel",
    "#manager-stats > div",
    "#workspace-menu .island-surface",
  ].join(", ");

  // Grouped containers where specular glow bleeds across sibling controls.
  const PROXIMITY_GROUPS = [
    ".topbar",
    ".work-tools",
    ".break-tools",
    ".segmented",
    ".filter-pills",
    ".quick-links",
    ".island-pages",
    ".island-tools",
    ".gallery-navigation",
  ].join(", ");

  const PRESSABLE_SELECTORS =
    ".btn, .pill, .nav-tab, .chip, .tmpl-chip, .seg-btn, .filter-pill, .swipe-btn, .gallery-control, #island-toggle, #sidebar-toggle, .lg-var-btn";

  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

  function ensureSvgHost() {
    if (svgDefs) return svgDefs;
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.id = "lg-svg-filters";
    svg.setAttribute("width", "0");
    svg.setAttribute("height", "0");
    svg.setAttribute("aria-hidden", "true");
    svg.style.cssText = "position:fixed;width:0;height:0;overflow:hidden;pointer-events:none;z-index:-1";
    const defs = document.createElementNS(ns, "defs");
    svg.appendChild(defs);
    document.body.prepend(svg);
    svgDefs = defs;
    return defs;
  }

  // Exact 2D signed-distance field for a rounded rectangle centered at (0, 0).
  function roundedRectSDF(px, py, hw, hh, r) {
    const qx = Math.abs(px) - hw + r;
    const qy = Math.abs(py) - hh + r;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  }

  // Smooth bevel surface height so center stays completely flat (label sharpness)
  // while the outer rim (10-18px) bends light like a polished convex glass lip.
  function generateNormalMap(w, h, r, rim) {
    const key = `${w}x${h}_r${r}_b${rim}`;
    if (normalMapCache.has(key)) return normalMapCache.get(key);

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: false });
    if (!ctx) return "";
    const img = ctx.createImageData(w, h);
    const data = img.data;
    const hw = w * 0.5;
    const hh = h * 0.5;
    const cr = Math.min(r, hw, hh);
    const eps = 1.0;

    for (let y = 0; y < h; y++) {
      const py = y + 0.5 - hh;
      for (let x = 0; x < w; x++) {
        const px = x + 0.5 - hw;
        const idx = (y * w + x) * 4;
        const d = roundedRectSDF(px, py, hw, hh, cr);

        if (d <= -rim) {
          // Completely flat center -> neutral normal (128, 128, 255) = zero blur/warp.
          data[idx] = 128;
          data[idx + 1] = 128;
          data[idx + 2] = 255;
          data[idx + 3] = 255;
          continue;
        }

        const t = clamp(1 + d / rim, 0, 1);
        // Smooth convex profile slope accelerating gently toward the curved lip.
        const slope = Math.pow(Math.sin(t * Math.PI * 0.5), 1.55);
        const dx = roundedRectSDF(px + eps, py, hw, hh, cr) - roundedRectSDF(px - eps, py, hw, hh, cr);
        const dy = roundedRectSDF(px, py + eps, hw, hh, cr) - roundedRectSDF(px, py - eps, hw, hh, cr);
        const len = Math.hypot(dx, dy) || 1;
        const nx = (dx / len) * slope;
        const ny = (dy / len) * slope;

        data[idx] = Math.round(clamp(128 + nx * 127, 0, 255));
        data[idx + 1] = Math.round(clamp(128 + ny * 127, 0, 255));
        data[idx + 2] = 255;
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const url = canvas.toDataURL("image/png");
    normalMapCache.set(key, url);
    return url;
  }

  function bucketSize(n, step) {
    return Math.max(step, Math.round(n / step) * step);
  }

  function getFilterId(rect, radiusPx, thicknessScale = 1, boost = 1) {
    const rawW = Math.max(40, Math.round(rect.width));
    const rawH = Math.max(32, Math.round(rect.height));
    const step = Math.max(rawW, rawH) > 260 ? 64 : 24;
    const w = clamp(bucketSize(rawW, step), 48, 768);
    const h = clamp(bucketSize(rawH, step), 36, 512);
    const r = clamp(bucketSize(Math.min(radiusPx || 24, rawW / 2, rawH / 2), 4), 8, Math.min(w, h) / 2);
    const rim = clamp(Math.round(Math.min(w, h) * 0.14), 10, 18);
    const effScale = Math.round(thicknessScale * boost * 100) / 100;
    const key = `lg_${w}_${h}_${r}_${rim}_${String(effScale).replace(".", "p")}`;
    if (filterCache.has(key)) return filterCache.get(key);

    const defs = ensureSvgHost();
    const ns = "http://www.w3.org/2000/svg";
    const filter = document.createElementNS(ns, "filter");
    filter.id = key;
    filter.setAttribute("x", "0%");
    filter.setAttribute("y", "0%");
    filter.setAttribute("width", "100%");
    filter.setAttribute("height", "100%");
    filter.setAttribute("color-interpolation-filters", "sRGB");

    const mapUrl = generateNormalMap(w, h, r, rim);
    const feImg = document.createElementNS(ns, "feImage");
    feImg.setAttribute("href", mapUrl);
    feImg.setAttribute("x", "0");
    feImg.setAttribute("y", "0");
    feImg.setAttribute("width", "100%");
    feImg.setAttribute("height", "100%");
    feImg.setAttribute("preserveAspectRatio", "none");
    feImg.setAttribute("result", "normalMap");
    filter.appendChild(feImg);

    const addChannel = (channel, dispScale, matrix, resultName) => {
      const disp = document.createElementNS(ns, "feDisplacementMap");
      disp.setAttribute("in", "SourceGraphic");
      disp.setAttribute("in2", "normalMap");
      disp.setAttribute("scale", String((dispScale * effScale).toFixed(2)));
      disp.setAttribute("xChannelSelector", "R");
      disp.setAttribute("yChannelSelector", "G");
      disp.setAttribute("result", `disp_${channel}`);
      filter.appendChild(disp);

      const cm = document.createElementNS(ns, "feColorMatrix");
      cm.setAttribute("in", `disp_${channel}`);
      cm.setAttribute("type", "matrix");
      cm.setAttribute("values", matrix);
      cm.setAttribute("result", resultName);
      filter.appendChild(cm);
    };

    // Per-channel RGB chromatic dispersion (R: 28, G: 23, B: 18 scaled by thickness).
    addChannel("r", 28, "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0", "chanR");
    addChannel("g", 23, "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0", "chanG");
    addChannel("b", 18, "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0", "chanB");

    const blendRG = document.createElementNS(ns, "feBlend");
    blendRG.setAttribute("in", "chanR");
    blendRG.setAttribute("in2", "chanG");
    blendRG.setAttribute("mode", "screen");
    blendRG.setAttribute("result", "chanRG");
    filter.appendChild(blendRG);

    const blendRGB = document.createElementNS(ns, "feBlend");
    blendRGB.setAttribute("in", "chanRG");
    blendRGB.setAttribute("in2", "chanB");
    blendRGB.setAttribute("mode", "screen");
    filter.appendChild(blendRGB);

    defs.appendChild(filter);
    filterCache.set(key, key);
    return key;
  }

  function parseRgba(str) {
    const m = String(str || "").match(/rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\)/i);
    if (!m) return null;
    return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
  }

  function relLuminance({ r, g, b }) {
    const f = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  }

  function sampleBackgroundTone(el) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const x = clamp(r.left + r.width * 0.5, 4, innerWidth - 4);
    const y = clamp(r.top + r.height * 0.5, 4, innerHeight - 4);
    const stack = document.elementsFromPoint(x, y);
    let color = null;
    for (const node of stack) {
      if (node === el || el.contains(node)) continue;
      if (node.closest?.(".toast-host, #lg-debug-wrap")) continue;
      const bg = parseRgba(getComputedStyle(node).backgroundColor);
      if (bg && bg.a >= 0.35) {
        color = bg;
        break;
      }
    }
    if (!color) {
      const bodyBg = parseRgba(getComputedStyle(document.body).backgroundColor);
      color = bodyBg || { r: 241, g: 237, b: 255, a: 1 };
    }
    const lum = relLuminance(color);
    // Keep contrast >= 4.5:1 by flipping ink when the sampled backdrop flips dark/light.
    const isDark = lum < 0.34;
    const bleed = `rgba(${Math.round(color.r)}, ${Math.round(color.g)}, ${Math.round(color.b)}, ${isDark ? 0.32 : 0.22})`;
    return { lum, isDark, bleed };
  }

  function applyAdaptiveContrast(el) {
    if (!el) return;
    if (activeVariant === "light" || activeVariant === "dark") {
      el.removeAttribute("data-lg-tone");
      el.style.removeProperty("--lg-ink");
      el.style.removeProperty("--lg-ink-sub");
      const sample = sampleBackgroundTone(el);
      if (sample && el.classList.contains("topbar")) {
        el.style.setProperty("--lg-bleed", sample.bleed);
      }
      return;
    }
    // Clear / Tinted dynamically adapt ink against whatever scrolls behind them.
    const sample = sampleBackgroundTone(el);
    if (!sample) return;
    el.dataset.lgTone = sample.isDark ? "dark" : "light";
    el.style.setProperty("--lg-ink", sample.isDark ? "#f8fafc" : "#0f172a");
    el.style.setProperty("--lg-ink-sub", sample.isDark ? "#cbd5e1" : "#334155");
    el.style.setProperty("--lg-bleed", sample.bleed);
  }

  function isNestedRefract(el) {
    let p = el.parentElement;
    while (p && p !== document.body) {
      if (p.dataset?.lgRefract === "active") return true;
      p = p.parentElement;
    }
    return false;
  }

  function applyRefraction(el, boost = 1) {
    if (!el) return;
    if (REDUCED_TRANSPARENCY.matches || HIGH_CONTRAST.matches || !isChromium) {
      el.dataset.lgRefract = "fallback";
      el.style.removeProperty("--lg-refract-filter");
      return;
    }
    if (isNestedRefract(el)) {
      el.dataset.lgRefract = "nested";
      el.style.removeProperty("--lg-refract-filter");
      return;
    }
    const r = el.getBoundingClientRect();
    if (r.width < 28 || r.height < 24) return;
    const cs = getComputedStyle(el);
    const radius = parseFloat(cs.borderTopLeftRadius) || 24;
    const thickness = activeVariant === "clear" ? 1.32 : (activeVariant === "tinted" ? 1.05 : 0.94);
    const scrollBoost = el.classList.contains("topbar") ? 1 + Number(el.dataset.lgScroll || 0) * 0.24 : 1;
    const filterId = getFilterId(r, radius, thickness * scrollBoost, boost);
    el.dataset.lgRefract = "active";
    const blurPx = activeVariant === "clear" ? 3 : 6;
    const isDark = document.documentElement.dataset.theme === "dark";
    el.style.setProperty(
      "--lg-refract-filter",
      `url(#${filterId}) blur(${blurPx}px) saturate(215%) contrast(${isDark ? 1.08 : 1.05}) brightness(${isDark ? 1.08 : 1.03})`
    );
  }

  // Concentric corner radii: nested radius = max(8, outerRadius - padding).
  function applyConcentricRadii() {
    const pairs = [
      [".topbar", ".btn, .pill, .nav-tab, #island-toggle", 8],
      [".sidebar", ".search-box input, .client-item, .filter-pills", 12],
      [".segmented", ".seg-btn, .lg-capsule", 3],
      [".filter-pills", ".filter-pill, .lg-capsule", 3],
      [".modal", ".modal-body .input, .modal-foot .btn", 14],
      [".work-dialog", ".hour-option, #break-details, .work-dialog-actions .btn", 14],
    ];
    for (const [outerSel, innerSel, pad] of pairs) {
      document.querySelectorAll(outerSel).forEach((outer) => {
        const radius = parseFloat(getComputedStyle(outer).borderTopLeftRadius);
        if (!radius) return;
        const inner = Math.max(8, Math.round(radius - pad));
        outer.style.setProperty("--lg-r-inner", `${inner}px`);
        if (innerSel === ".seg-btn, .lg-capsule" || innerSel === ".filter-pill, .lg-capsule") {
          outer.style.setProperty("--lg-r-pill", `${Math.max(8, Math.round(radius - pad))}px`);
        }
      });
    }
  }

  // Sliding glass capsule inside segmented controls & filter-pill groups.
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
    const x = active.offsetLeft;
    const y = active.offsetTop;
    const w = active.offsetWidth;
    const h = active.offsetHeight;
    if (immediate || REDUCED_MOTION.matches) {
      capsule.style.transition = "none";
    } else {
      capsule.style.transition = "";
    }
    capsule.style.opacity = "1";
    capsule.style.width = `${w}px`;
    capsule.style.height = `${h}px`;
    capsule.style.transform = `translate3d(${x}px, ${y}px, 0)`;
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
      const mo = new MutationObserver(() => requestAnimationFrame(() => syncCapsule(group, false)));
      mo.observe(group, { subtree: true, attributes: true, attributeFilter: ["class", "aria-pressed"] });
    });
  }

  // Enhance range sliders and role="switch" checkboxes with jelly lens thumbs.
  function enhanceSwitchesAndSliders() {
    document.querySelectorAll('input[type="checkbox"][role="switch"], input[type="range"]').forEach((input) => {
      if (input.dataset.lgControlInit) return;
      input.dataset.lgControlInit = "1";
      input.classList.add(input.type === "range" ? "lg-range" : "lg-switch");

      let startX = 0;
      const setLens = (on, stretch = 1, dx = 0) => {
        input.dataset.lgLens = on ? "true" : "false";
        input.style.setProperty("--lg-thumb-stretch", stretch.toFixed(3));
        input.style.setProperty("--lg-thumb-dx", `${dx.toFixed(1)}px`);
      };
      input.addEventListener("pointerdown", (e) => {
        startX = e.clientX;
        setLens(true, 1.18, 0);
        try { input.setPointerCapture(e.pointerId); } catch {}
      });
      input.addEventListener("pointermove", (e) => {
        if (input.dataset.lgLens !== "true" || REDUCED_MOTION.matches) return;
        const delta = clamp(e.clientX - startX, -32, 32);
        const s = 1.16 + Math.min(Math.abs(delta) / 140, 0.22);
        setLens(true, s, delta * 0.14);
      });
      const release = () => setLens(false, 1, 0);
      input.addEventListener("pointerup", release);
      input.addEventListener("pointercancel", release);
      if (input.type === "range") {
        const updateFill = () => {
          const min = Number(input.min || 0);
          const max = Number(input.max || 100);
          const pct = max > min ? ((Number(input.value) - min) / (max - min)) * 100 : 0;
          input.style.setProperty("--lg-pct", `${clamp(pct, 0, 100).toFixed(1)}%`);
        };
        input.addEventListener("input", updateFill);
        updateFill();
      }
    });
  }

  // Record click origin so dialogs/modals morph organically out of the tapped glass button.
  function installOriginTracking() {
    document.addEventListener("pointerdown", (e) => {
      const btn = e.target.closest?.("button, [role='button'], summary, a");
      if (!btn) return;
      const r = btn.getBoundingClientRect();
      if (r.width && r.height) {
        lastTriggerRect = { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
      }
    }, true);

    const setMorphOrigin = (el) => {
      if (!el || !lastTriggerRect) return;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const ox = clamp(lastTriggerRect.cx - r.left, 20, r.width - 20);
      const oy = clamp(lastTriggerRect.cy - r.top, 20, r.height - 20);
      el.style.transformOrigin = `${ox.toFixed(0)}px ${oy.toFixed(0)}px`;
    };

    const mo = new MutationObserver((records) => {
      for (const rec of records) {
        const target = rec.target;
        if (target.tagName === "DIALOG" && target.open) {
          requestAnimationFrame(() => {
            setMorphOrigin(target);
            applyRefraction(target, 1);
            applyAdaptiveContrast(target);
          });
        } else if (target.classList?.contains("modal-backdrop") && !target.classList.contains("hidden")) {
          const modal = target.querySelector(".modal");
          if (modal) {
            requestAnimationFrame(() => {
              setMorphOrigin(modal);
              applyRefraction(modal, 1);
              applyAdaptiveContrast(modal);
            });
          }
        }
      }
    });
    mo.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open", "class"] });
  }

  // Single rAF-coalesced pointer tracker for specular sheen, gentle tilt & sibling proximity glow.
  function updatePointerVisuals() {
    pointerRaf = 0;
    if (document.documentElement.dataset.lgCalm === "true" || REDUCED_MOTION.matches) return;

    const el = document.elementFromPoint(pointerX, pointerY);
    const surface = el?.closest?.(SHEEN_SELECTORS) || null;
    if (hoveredSurface && hoveredSurface !== surface) {
      hoveredSurface.classList.remove("lg-hovered");
      hoveredSurface.style.setProperty("--lg-rx", "0deg");
      hoveredSurface.style.setProperty("--lg-ry", "0deg");
    }
    hoveredSurface = surface;
    if (surface) {
      const r = surface.getBoundingClientRect();
      if (r.width && r.height) {
        const lx = clamp(((pointerX - r.left) / r.width) * 100, 0, 100);
        const ly = clamp(((pointerY - r.top) / r.height) * 100, 0, 100);
        surface.style.setProperty("--lg-lx", `${lx.toFixed(1)}%`);
        surface.style.setProperty("--lg-ly", `${ly.toFixed(1)}%`);
        surface.classList.add("lg-hovered");

        const canTilt = surface.matches(".next-review, .progress-card, .quick-links button, #manager-stats > div");
        if (canTilt) {
          const nx = (pointerX - (r.left + r.width / 2)) / (r.width / 2);
          const ny = (pointerY - (r.top + r.height / 2)) / (r.height / 2);
          surface.style.setProperty("--lg-rx", `${(-ny * 2.1).toFixed(2)}deg`);
          surface.style.setProperty("--lg-ry", `${(nx * 2.1).toFixed(2)}deg`);
        }
      }
    }

    // Proximity glow bleeding across neighboring controls inside grouped toolbars/tab bars.
    const group = el?.closest?.(PROXIMITY_GROUPS);
    if (group) {
      const items = group.querySelectorAll(":scope > button, :scope > .pill, :scope > .btn, :scope > .seg-btn, :scope > .filter-pill");
      for (const item of items) {
        const r = item.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const dist = Math.hypot(pointerX - cx, pointerY - cy);
        const maxDist = Math.max(r.width, r.height) * 1.9 + 55;
        const prox = clamp(1 - dist / maxDist, 0, 1);
        item.style.setProperty("--lg-prox", prox.toFixed(3));
        item.style.setProperty("--lg-plx", `${clamp(((pointerX - r.left) / r.width) * 100, -40, 140).toFixed(1)}%`);
        item.style.setProperty("--lg-ply", `${clamp(((pointerY - r.top) / r.height) * 100, -40, 140).toFixed(1)}%`);
      }
    }
  }

  function installPointerAndPress() {
    document.addEventListener("pointermove", (e) => {
      pointerX = e.clientX;
      pointerY = e.clientY;
      if (!pointerRaf) pointerRaf = requestAnimationFrame(updatePointerVisuals);
    }, { passive: true });

    document.addEventListener("pointerdown", (e) => {
      const btn = e.target.closest?.(PRESSABLE_SELECTORS);
      if (!btn || btn.disabled) return;
      btn.dataset.lgPressed = "true";
      const refractHost = btn.closest("[data-lg-refract='active']");
      if (refractHost && !REDUCED_MOTION.matches) {
        applyRefraction(refractHost, 1.28);
      }
      const clear = () => {
        delete btn.dataset.lgPressed;
        if (refractHost) applyRefraction(refractHost, 1);
        window.removeEventListener("pointerup", clear);
        window.removeEventListener("pointercancel", clear);
      };
      window.addEventListener("pointerup", clear, { once: true });
      window.addEventListener("pointercancel", clear, { once: true });
    }, { passive: true });
  }

  // Scroll-edge morphing for sticky navigation chrome + adaptive backdrop sampling.
  function installScrollMorph() {
    const topbar = document.querySelector(".topbar");
    const updateScroll = (scrollTop) => {
      scrollRaf = 0;
      const depth = clamp(scrollTop / 84, 0, 1);
      document.documentElement.dataset.lgScrolled = depth > 0.08 ? "true" : "false";
      if (topbar) {
        topbar.dataset.lgScroll = depth.toFixed(2);
        topbar.style.setProperty("--lg-scroll", depth.toFixed(3));
        applyAdaptiveContrast(topbar);
        if (depth === 0 || depth >= 0.99 || Math.abs(Number(topbar.dataset.lgLastRefract || 0) - depth) > 0.25) {
          topbar.dataset.lgLastRefract = depth.toFixed(2);
          applyRefraction(topbar, 1);
        }
      }
    };

    document.addEventListener("scroll", (e) => {
      const target = e.target;
      if (!target || target === document.querySelector(".client-list")) return;
      const st = target === document ? window.scrollY : (target.scrollTop || 0);
      if (target !== document && target.classList) {
        target.dataset.lgEdgeTop = st > 4 ? "true" : "false";
        const atBottom = target.scrollHeight - target.clientHeight - st <= 4;
        target.dataset.lgEdgeBottom = atBottom ? "false" : "true";
      }
      if (!scrollRaf) scrollRaf = requestAnimationFrame(() => updateScroll(st));
    }, { passive: true, capture: true });
  }

  // Unfocused window calm state pauses shimmer & raises tint slightly.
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

  // IntersectionObserver ensures SVG displacement filters only mount on visible floating glass.
  function observeRefractTargets() {
    if (observer) observer.disconnect();
    observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const el = entry.target;
        if (entry.isIntersecting) {
          applyRefraction(el, 1);
          applyAdaptiveContrast(el);
        } else {
          el.dataset.lgRefract = "offscreen";
          el.style.removeProperty("--lg-refract-filter");
        }
      }
    }, { rootMargin: "48px" });

    document.querySelectorAll(REFRACT_SELECTORS).forEach((el) => {
      observer.observe(el);
    });
  }

  // Auto-compacting top header pill: compact at rest so content fills the screen,
  // smoothly expanding on hover, top-edge approach, keyboard focus, or open menu.
  function installTopbarAutoHide() {
    const topbar = document.querySelector(".topbar");
    const menuBtn = document.getElementById("island-toggle");
    if (!topbar) return;

    let collapseTimer = 0;
    let expanded = false;

    const menuOpen = () => menuBtn?.getAttribute("aria-expanded") === "true";

    const setExpanded = (next) => {
      if (expanded === next) return;
      expanded = next;
      topbar.dataset.lgExpanded = next ? "true" : "false";
      requestAnimationFrame(() => {
        applyRefraction(topbar, 1);
        applyAdaptiveContrast(topbar);
      });
    };

    const expand = () => {
      clearTimeout(collapseTimer);
      setExpanded(true);
    };

    const scheduleCollapse = (delay = 680) => {
      clearTimeout(collapseTimer);
      collapseTimer = setTimeout(() => {
        if (menuOpen()) return;
        if (topbar.matches(":hover") || topbar.matches(":focus-within")) return;
        setExpanded(false);
      }, delay);
    };

    topbar.dataset.lgExpanded = "false";
    topbar.addEventListener("pointerenter", expand);
    topbar.addEventListener("pointerleave", () => scheduleCollapse(680));
    topbar.addEventListener("focusin", expand);
    topbar.addEventListener("focusout", (e) => {
      if (topbar.contains(e.relatedTarget)) return;
      scheduleCollapse(500);
    });

    // Hovering near the very top edge gently summons the bar.
    document.addEventListener("pointermove", (e) => {
      if (e.clientY <= 14) expand();
      else if (expanded && e.clientY > 120 && !topbar.matches(":hover") && !menuOpen() && !topbar.matches(":focus-within")) {
        scheduleCollapse(680);
      }
    }, { passive: true });

    if (menuBtn) {
      const mo = new MutationObserver(() => {
        if (menuOpen()) {
          expand();
          requestAnimationFrame(() => {
            document.querySelectorAll("#lg-variant-group").forEach((g) => syncCapsule(g, true));
          });
        } else {
          scheduleCollapse(450);
        }
      });
      mo.observe(menuBtn, { attributes: true, attributeFilter: ["aria-expanded"] });
    }
  }

  function applyVariant(variant, persist = true) {
    const next = ["light", "dark", "clear", "tinted"].includes(variant) ? variant : "light";
    activeVariant = next;
    document.documentElement.dataset.lgVariant = next;
    if (next === "light" || next === "dark") {
      document.documentElement.dataset.theme = next;
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.content = next === "dark" ? "#10172e" : "#f1edff";
      const themeToggle = document.getElementById("theme-toggle");
      if (themeToggle) {
        themeToggle.setAttribute("aria-pressed", String(next === "dark"));
        themeToggle.title = next === "dark" ? "Switch to light mode" : "Switch to dark mode";
      }
      if (persist) {
        try { localStorage.setItem(THEME_KEY, next); } catch {}
      }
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
    document.querySelectorAll("[data-lg-refract]").forEach((el) => {
      if (el.dataset.lgRefract !== "offscreen") {
        applyRefraction(el, 1);
        applyAdaptiveContrast(el);
      }
    });
  }

  // Sync a body-level frosted glass backdrop directly behind the open Workspace popover
  // so Chromium always blurs page content behind the menu (avoiding nested-filter quirks).
  function installMenuGlassBackdrop() {
    const menuBtn = document.getElementById("island-toggle");
    const surface = document.querySelector("#workspace-menu .island-surface");
    const topbar = document.querySelector(".topbar");
    if (!menuBtn || !surface || !topbar) return;

    let glass = document.getElementById("lg-menu-glass");
    if (!glass) {
      glass = document.createElement("div");
      glass.id = "lg-menu-glass";
      glass.setAttribute("aria-hidden", "true");
      document.body.appendChild(glass);
    }

    let trackRaf = 0;
    let trackUntil = 0;
    const coverables = () => topbar.querySelectorAll(".work-tools > button, .work-tools .break-tools > button");

    const clearCovered = () => {
      coverables().forEach((el) => el.removeAttribute("data-lg-covered"));
    };

    const syncRect = () => {
      const open = menuBtn.getAttribute("aria-expanded") === "true";
      glass.dataset.open = open ? "true" : "false";
      if (!open) {
        clearCovered();
        return;
      }
      const r = surface.getBoundingClientRect();
      glass.style.top = `${r.top.toFixed(1)}px`;
      glass.style.left = `${r.left.toFixed(1)}px`;
      glass.style.width = `${r.width.toFixed(1)}px`;
      glass.style.height = `${r.height.toFixed(1)}px`;
      glass.style.borderRadius = getComputedStyle(surface).borderRadius || "28px";

      // Softly hide any topbar buttons physically overlapped by the open popover
      // so no ghosted pill or icon bleeds behind the "Workspace" heading.
      coverables().forEach((el) => {
        if (el === menuBtn || el.closest("#workspace-menu")) return;
        const br = el.getBoundingClientRect();
        const overlaps = br.width > 0 && br.right > r.left + 2 && br.left < r.right - 2 && br.bottom > r.top + 2 && br.top < r.bottom - 2;
        if (overlaps) el.dataset.lgCovered = "true";
        else el.removeAttribute("data-lg-covered");
      });
    };

    const pump = () => {
      trackRaf = 0;
      syncRect();
      if (performance.now() < trackUntil && menuBtn.getAttribute("aria-expanded") === "true") {
        trackRaf = requestAnimationFrame(pump);
      }
    };

    const kick = (ms = 480) => {
      trackUntil = Math.max(trackUntil, performance.now() + ms);
      if (!trackRaf) trackRaf = requestAnimationFrame(pump);
    };

    const mo = new MutationObserver(() => kick(520));
    mo.observe(menuBtn, { attributes: true, attributeFilter: ["aria-expanded"] });
    if (typeof ResizeObserver === "function") {
      new ResizeObserver(() => {
        if (menuBtn.getAttribute("aria-expanded") === "true") syncRect();
      }).observe(surface);
    }
    window.addEventListener("resize", () => {
      if (menuBtn.getAttribute("aria-expanded") === "true") kick(160);
    }, { passive: true });
    surface.addEventListener("transitionend", syncRect);
    syncRect();
  }

  function bindSettingsVariantSwitcher() {
    document.querySelectorAll(".lg-var-btn").forEach((btn) => {
      if (btn.dataset.lgBound) return;
      btn.dataset.lgBound = "1";
      btn.addEventListener("click", () => applyVariant(btn.dataset.variant, true));
    });
  }

  function init() {
    document.documentElement.dataset.lgEngine = isChromium ? "svg" : "css";
    let saved = null;
    try { saved = localStorage.getItem(VARIANT_KEY); } catch {}
    const initial = saved && ["light", "dark", "clear", "tinted"].includes(saved)
      ? saved
      : (document.documentElement.dataset.theme === "dark" ? "dark" : "light");

    bindSettingsVariantSwitcher();
    applyVariant(initial, false);
    applyConcentricRadii();
    initCapsules();
    enhanceSwitchesAndSliders();
    installOriginTracking();
    installPointerAndPress();
    installTopbarAutoHide();
    installMenuGlassBackdrop();
    installScrollMorph();
    installWindowAwareness();
    observeRefractTargets();

    // Re-sync capsules & refraction on resize or dynamic toast/view insertion.
    let resizeTimer = 0;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        applyConcentricRadii();
        document.querySelectorAll(".segmented, .filter-pills").forEach((g) => syncCapsule(g, true));
        document.querySelectorAll("[data-lg-refract='active']").forEach((el) => applyRefraction(el, 1));
      }, 140);
    }, { passive: true });

    const domMo = new MutationObserver(() => {
      enhanceSwitchesAndSliders();
      document.querySelectorAll(".toast-bubble:not([data-lg-refract])").forEach((el) => {
        observer?.observe(el);
        applyRefraction(el, 1);
      });
    });
    domMo.observe(document.body, { childList: true, subtree: true });

    [REDUCED_MOTION, REDUCED_TRANSPARENCY, HIGH_CONTRAST].forEach((mq) => {
      mq.addEventListener?.("change", () => {
        document.querySelectorAll("[data-lg-refract]").forEach((el) => applyRefraction(el, 1));
      });
    });

    // Keep external theme-toggle button in sync with Light/Dark glass variant (including logo text color).
    document.getElementById("theme-toggle")?.addEventListener("click", () => {
      requestAnimationFrame(() => {
        const cur = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
        if (activeVariant === "light" || activeVariant === "dark") {
          applyVariant(cur, true);
        } else {
          document.querySelectorAll("[data-lg-refract='active']").forEach((el) => {
            applyRefraction(el, 1);
            applyAdaptiveContrast(el);
          });
        }
      });
    });
  }

  window.LiquidGlass = {
    setVariant: (v) => applyVariant(v, true),
    refresh: () => {
      applyConcentricRadii();
      document.querySelectorAll(".segmented, .filter-pills").forEach((g) => syncCapsule(g, true));
      observeRefractTargets();
    },
    getStats: () => ({
      engine: document.documentElement.dataset.lgEngine,
      variant: activeVariant,
      cachedNormalMaps: normalMapCache.size,
      cachedFilters: filterCache.size,
      activeRefractors: document.querySelectorAll("[data-lg-refract='active']").length,
    }),
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
