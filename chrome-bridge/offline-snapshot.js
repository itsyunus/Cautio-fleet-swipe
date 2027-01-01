// The extension and the Playwright worker run the same self-contained function.
async function captureOfflineSnapshot({ mode, counts, organisation = "" }) {
  const clean = text => String(text || "").replace(/\s+/g, " ").trim();
  const expected = counts.offline;
  if (!Number.isInteger(expected)) throw Error("Cannot read the Offline count. Refresh Live Tracking and retry.");
  const includeLow = mode === "offline" && expected + (counts.low_network || 0) === counts.all;
  const lowCount = includeLow ? counts.low_network || 0 : 0;
  if (!expected && !lowCount) throw Error("There are no offline vehicles in this fleet.");
  const offlineOnly = mode === "offline_list" || !includeLow;
  const panel = () => {
    const anchor = document.querySelector('input[placeholder*="Search for a vehicle" i]') ||
      [...document.querySelectorAll("h1,h2,h3,h4,span,p,div")].find(el =>
        !el.children.length && /^Vehicle Status$/i.test(clean(el.textContent)));
    for (let el = anchor?.parentElement; el && el !== document.body; el = el.parentElement) {
      const text = el.innerText || "";
      if (/Vehicle Status/i.test(text) && /All\s*\d+/i.test(text) && el.clientWidth <= 600) return el;
    }
    return null;
  };
  const pill = (root, name) => [...(root?.querySelectorAll("button, [role=button], span, div") || [])]
    .find(el => new RegExp("^" + name + "\\s*\\d+$", "i").test(clean(el.innerText)));
  const scrollArea = root => {
    const candidates = [root, ...root.querySelectorAll("div,section,ul,main,[role=list]")];
    // The sidebar can sit inside the scrolling element in some layouts.
    for (let el = root.parentElement; el && el !== document.body && el.clientWidth <= 700; el = el.parentElement) {
      candidates.push(el);
    }
    return candidates.filter(el => el.clientHeight > 40 && el.scrollHeight > el.clientHeight + 1 &&
      /auto|scroll/.test(getComputedStyle(el).overflowY))
      .sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))[0];
  };

  // Wait for a lazy/virtual list to recycle its rows. A background tab may
  // never paint, so requestAnimationFrame cannot be used as a readiness gate.
  function afterChange(root, action, ms = 250) {
    return new Promise(resolve => {
      // Virtual lists often mutate unrelated nodes before their rows update.
      // Give the scroll handler time to commit its next render.
      const timer = setTimeout(resolve, ms);
      try { action?.(); } catch (error) { clearTimeout(timer); throw error; }
    });
  }
  function move(root, scroller, top) {
    return afterChange(root, () => {
      scroller.scrollTop = top;
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    }, 300);
  }

  // Some layouts show ten vehicles per page instead of a continuously
  // scrolling list. Only use explicitly labelled pagination controls.
  function pageButton(root, direction) {
    const names = direction === "next" ? /^(?:next(?:\s+page)?|go to next page|›|»|→)$/i :
      /^(?:previous(?:\s+page)?|prev|go to previous page|‹|«|←)$/i;
    return [...(root?.querySelectorAll('button,[role="button"],a') || [])].find(el => {
      const label = clean(el.getAttribute("aria-label") || el.getAttribute("title") || el.innerText);
      return names.test(label) && el.getClientRects().length && !el.disabled &&
        el.getAttribute("aria-disabled") !== "true";
    });
  }

  const statusPattern = /\b(?:Offline\s+since|Network\s+Unavailable|Low\s+network\s+since)\b|\bOffline(?=[ \t]*(?:\n|$))/i;
  const camera = /^(ADAS|DMS|Passenger|Rear|Cabin|Front|Back|Side|Left|Right|Cargo|Internal|External|Interior|Exterior|Dashcam|Ch\s*\d+|Cam\s*\d+)$/i;
  const norm = s => s.toUpperCase().replace(/[\s-]+/g, "");
  const rows = new Map();
  function readRows(root, scroller) {
    // Find the smallest badge containing the status, even for vehicles with
    // no camera controls. Save strings immediately, never recycled DOM nodes.
    const badges = [...root.querySelectorAll("div,span,p,small,li,article,section,strong")]
      .filter(el => statusPattern.test(el.textContent) &&
        ![...el.children].some(child => statusPattern.test(child.textContent)) && el.getClientRects().length);
    for (const badge of badges) {
      let card = badge;
      while (card && card !== root) {
        const text = clean(card.innerText);
        const prefix = text.split(statusPattern)[0];
        if (/Vehicle Status|In-trip|Idle since|Stopped since/i.test(prefix)) break;
        if (prefix.trim() && card.offsetWidth >= 110 && card.offsetHeight >= 35) {
          const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
          const parts = [];
          while (walker.nextNode()) {
            const node = walker.currentNode;
            if (!node.parentElement.getClientRects().length || node.parentElement.closest("svg,style,script")) continue;
            const part = clean(node.nodeValue);
            if (part && /[a-z0-9]/i.test(part) && !camera.test(part)) parts.push(part);
          }
          // Adjacent buttons can appear concatenated in innerText. Keep their
          // labels out of the offline duration and show them as separate pills.
          const fields = parts.join("\n");
          const at = fields.search(statusPattern);
          if (at < 1) break;
          const [title, org] = fields.slice(0, at).trim().split("\n");
          const plate = /^[A-Z]{2}\s+\d+\s+\w+\s+\d+$/i.test(title) ? title : title.split(/\s+/)[0];
          const key = norm(plate);
          if (!key || rows.has(key)) break;
          const status = clean(fields.slice(at));
          const low = !/^Offline/i.test(status);
          if (low && !lowCount) break;
          const channels = [...new Set([...card.querySelectorAll("button,span,[role=button]")]
            .map(el => clean(el.textContent)).filter(name => camera.test(name)))];
          const y = card.getBoundingClientRect().top - (scroller?.getBoundingClientRect().top || 0) + (scroller?.scrollTop || 0);
          rows.set(key, { plate, status, low, channels, org: org || organisation, y });
          break;
        }
        card = card.parentElement;
      }
    }
  }

  const original = panel();
  if (!original) throw Error("Cautio Vehicle Status panel is unavailable.");
  const originalScroll = scrollArea(original)?.scrollTop || 0;
  const filter = offlineOnly && pill(original, "Offline");
  const previous = original.querySelector('[aria-pressed="true"],[aria-selected="true"]');
  const restore = clean(previous?.innerText).match(/^(All|Running|Idle|Stopped|Offline|Low network)\s*\d+$/i)?.[1] || "All";
  const changed = filter && filter !== previous;
  let pagesToRestore = 0;
  try {
    if (changed) await afterChange(original, () => filter.click());
    const deadline = Date.now() + 90000;
    let lastGrowth = Date.now(), lastPosition = -1, bottomSince = 0, reset = true, rewound = false;
    let paginationStalled = false;
    while (Date.now() < deadline) {
      const root = panel();
      if (!root) {
        await afterChange(document.body, null, 350);
        continue;
      }
      const scroller = scrollArea(root);
      if (reset && scroller?.scrollTop) {
        await move(root, scroller, 0);
        reset = false;
        continue;
      }
      reset = false;
      const before = rows.size;
      readRows(root, scroller);
      if (rows.size > before) {
        lastGrowth = Date.now();
        bottomSince = 0;
      }
      const cards = [...rows.values()];
      const numOffline = cards.filter(card => !card.low).length;
      if (numOffline === expected && cards.length === expected + lowCount) {
        const current = clean(root.innerText).match(/\bOffline\s*(\d+)/i);
        if (!current || Number(current[1]) !== expected) throw Error("Offline count changed. Retry capture.");
        if (!organisation) organisation = cards.find(c => c.org)?.org || "";
        const panelPng = render(cards.sort((a, b) => a.y - b.y));
        return { ok: true, mode, counts, offline_count: numOffline, panelPng, targets: [] };
      }
      if (numOffline > expected) break;
      const end = scroller ? Math.max(0, scroller.scrollHeight - scroller.clientHeight) : 0;
      if (scroller && scroller.scrollTop + 1 < end) {
        bottomSince = 0;
        lastPosition = scroller.scrollTop;
        await move(root, scroller, Math.min(end, lastPosition + Math.max(1, Math.floor(scroller.clientHeight * 0.6))));
      } else {
        const next = pageButton(root, "next");
        if (next && !paginationStalled && (!bottomSince || Date.now() - bottomSince > 700) && pagesToRestore < expected + lowCount) {
          // Wait for the new page to render before scanning it. A disabled or
          // stale Next button must not cause an endless loop.
          const beforePage = rows.size;
          const previousPageText = root.innerText;
          next.click();
          await afterChange(root, null, 400);
          const nextScroll = scrollArea(panel() || root);
          if (nextScroll) await move(root, nextScroll, 0);
          const until = Date.now() + 2200;
          while (Date.now() < until && rows.size === beforePage) {
            await afterChange(root, null, 250);
            const newRoot = panel();
            if (newRoot) readRows(newRoot, scrollArea(newRoot));
          }
          if (rows.size > beforePage) {
            pagesToRestore++;
            lastGrowth = Date.now();
            bottomSince = 0;
            rewound = false;
            const newScroll = scrollArea(panel() || root);
            if (newScroll) await move(root, newScroll, 0);
            continue;
          }
          // No new rows appeared. Stop advancing and use the normal wait.
          if (panel()?.innerText !== previousPageText && pageButton(panel(), "previous")) pagesToRestore++;
          paginationStalled = true;
        }
        // Lazy loading can extend scrollHeight after reaching the bottom.
        // Wait for it, then continue. Rewind once if a virtual row was missed.
        if (!bottomSince) bottomSince = Date.now();
        if (Date.now() - bottomSince > 5000 && Date.now() - lastGrowth > 5000) {
          if (scroller && end > 0 && !rewound) {
            rewound = true;
            bottomSince = 0;
            await move(root, scroller, 0);
            continue;
          }
          break;
        }
        await afterChange(root, () => scroller?.dispatchEvent(new Event("scroll", { bubbles: true })), 350);
      }
    }
    const actual = [...rows.values()].filter(c => !c.low).length;
    throw Error(`Collected ${actual} of ${expected} offline vehicles. Check Live Tracking and retry to capture the complete list.`);
  } finally {
    while (pagesToRestore-- > 0) {
      const prev = pageButton(panel(), "previous");
      if (!prev) break;
      await afterChange(panel(), () => prev.click(), 400);
    }
    if (changed) pill(panel(), restore)?.click();
    const scroll = scrollArea(panel() || original);
    if (scroll) scroll.scrollTop = originalScroll;
  }

  function render(cards) {
    // Desktop Vehicle Status panel at the zoom used in the reference PNGs.
    const canvas = document.createElement("canvas");
    canvas.width = 280;
    canvas.height = 169 + cards.length * 99;
    const ctx = canvas.getContext("2d");
    const ink = "#101010", stroke = "#e3e3e3", muted = "#929399";
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.textBaseline = "middle";
    const box = (x, y, w, h, r, fill, border, shadow = false) => {
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
      ctx.fillStyle = fill;
      if (shadow) { ctx.shadowColor = "#00000020"; ctx.shadowBlur = 2; ctx.shadowOffsetY = 1; }
      ctx.fill();
      ctx.restore();
      if (border) { ctx.strokeStyle = border; ctx.stroke(); }
    };
    const font = (size, bold = false) => { ctx.font = (bold ? "bold " : "") + size + "px Arial, sans-serif"; };
    const label = (str, x, y, color = ink, align = "left") => {
      ctx.textAlign = align;
      ctx.fillStyle = color;
      ctx.fillText(str, x, y);
    };
    const width = s => Math.ceil(ctx.measureText(s).width);
    const fit = (s, max) => {
      if (width(s) <= max) return s;
      while (s && width(s + "…") > max) s = s.slice(0, -1);
      return s + "…";
    };
    font(12, true);
    label("Vehicle Status", 10, 13);
    font(12);
    label("⌃", 259, 14);
    box(10.5, 34.5, 258, 53, 5, "#fff", stroke, true);
    box(11, 61, 257, 1, 0, stroke);
    let x = 20;
    if (organisation) {
      font(9, true);
      const name = fit(organisation, 119);
      const w = width(name) + 10;
      box(16.5, 39.5, w, 16, 3, "#fff", stroke, true);
      label(name, 21, 48);
      x = 22 + w;
    }
    font(11);
    label(fit("Select Organisation", 243 - x), x, 48, muted);
    label("Search for a vehicle", 20, 75, muted);
    font(14);
    label("×", 253, 48, "#737373");

    for (const [y, filters] of [
      [100, [["All", counts.all, 48], ["Running", counts.running, 72], ["Idle", counts.idle, 54]]],
      [130, [["Stopped", counts.stopped, 73], ["Offline", expected, 63], ["Low network", counts.low_network, 93]]],
    ]) {
      let px = 10;
      for (const [name, n, base] of filters) {
        const active = name === (expected === counts.all || includeLow ? "All" : "Offline");
        const count = String(n ?? 0);
        const w = base + 5 * (count.length - 1);
        const badgeW = 14 + 5 * (count.length - 1);
        const fg = active ? "#fff" : ink;
        const bg = active ? ink : "#fff";
        box(px + 0.5, y + 0.5, w, 23, 12, bg, active ? ink : stroke, true);
        font(9, true);
        label(name, px + 8, y + 12.5, fg);
        box(px + w - badgeW - 7, y + 5, badgeW, 14, 8, fg);
        label(count, px + w - badgeW / 2 - 7, y + 12.5, bg, "center");
        px += w + 6;
      }
    }
    cards.forEach((row, i) => {
      const y = 169 + i * 99;
      box(10.5, y + 0.5, 258, 88, 6, "#fff", stroke, true);
      font(11, true);
      const plate = fit(row.plate, 210);
      label(plate, 20, y + 19);
      const left = 27 + width(plate);
      if (row.org && left < 216) {
        font(9, true);
        const org = fit(row.org, 228 - left);
        box(left, y + 10, width(org) + 14, 17, 9, "#f5f5f5");
        label(org, left + 7, y + 19);
      }
      for (const dy of [13, 17, 21]) box(248, y + dy, 2.4, 2.4, 2, ink);
      font(9, true);
      const status = fit(row.status, 200);
      box(20, y + 33, width(status) + 27, 20, 10, "#f5f5f5");
      box(28, y + 41, 4, 4, 2, "#99a1ae");
      label(status, 38, y + 43.5);
      font(9);
      let cx = 20;
      for (const channel of row.channels) {
        const w = width(channel) + 13;
        if (cx + w > 262) break;
        box(cx + 0.5, y + 59.5, w, 16, 8, "#fff", "#f0f0f0");
        label(channel, cx + w / 2, y + 68, "#888", "center");
        cx += w + 6;
      }
    });
    const png = canvas.toDataURL("image/png");
    if (!png.startsWith("data:image/png;base64,")) throw Error("Chrome could not export the full offline list.");
    return png;
  }
}
