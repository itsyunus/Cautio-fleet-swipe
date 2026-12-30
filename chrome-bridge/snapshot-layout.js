// Shared by the extension worker and Fleet Swipe's trim/restore controls.
globalThis.SnapshotLayout = (() => {
  // Measurements from the desktop Live Tracking captures. Keep the original
  // 16:9 image inside the player when a partial last row expands to fill it.
  function geometry(count, hasSidebar) {
    // columns, panel width, row width, top inset, gutter, height limit, bar top, bar height
    const [cols, panel, grid, top, gap, cap, barY, barH] =
      count <= 6 ? [2, 218, 816, 58, 6, 282, 10, 27] :
      count <= 8 ? [3, 222, 970, 66, 6, 282, 18, 27] :
      count === 9 ? [3, 297, 1435, 81, 14, 540, 17, 36] :
      count <= 11 ? [4, 223, 1266, 57, 6, 282, 9, 27] :
      count === 12 ? [3, 198, 1066, 52, 5, 250, 9, 24] :
      count <= 14 ? [4, 190, 1171, 42, 5, 250, 0, 23] :
      count <= 16 ? [4, 199, 1265, 54, 5, 250, 11, 24] :
      count <= 20 ? [4, 152, 864, 39, 4, 188, 7, 18] :
      [5, 205, 1455, 48, 5, 250, 5, 24];
    const compact = barH < 36;
    const sideW = hasSidebar ? panel : 0;
    const left = sideW + (compact ? gap : 11);
    const tiles = [];
    let y = top;
    for (let i = 0; i < count; i += cols) {
      const rowSize = Math.min(cols, count - i);
      const pitch = (grid + gap) / rowSize;
      const inset = !compact ? 0 : gap === 4 ? 3 : 5;
      const h = Math.min(cap, Math.round((pitch - gap - inset) * 9 / 16));
      if (gap === 5 && i && i % (3 * cols) === 0) y++;
      for (let col = 0; col < rowSize; col++) {
        const x = Math.round(col * pitch);
        tiles.push({ x: left + x, y, w: Math.round((col + 1) * pitch) - x - gap, h });
      }
      y += h + (compact ? gap : 8);
    }
    const right = !compact ? 7 : gap === 5 ? 8 : gap === 4 ? 4 : 5;
    return { compact, sideW, tiles, width: left + grid + right,
      height: y - (gap === 6 ? 1 : 0), barY, barH };
  }

  function rounded(ctx, x, y, w, h, radius) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
  }

  function box(ctx, x, y, w, h, r, fill, stroke) {
    rounded(ctx, x, y, w, h, r);
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.stroke();
    }
  }

  function label(channel) {
    const ch = String(channel || "CAM").toUpperCase();
    return /^(ADAS|DMS|CAM)$/.test(ch) ? ch : ch[0] + ch.slice(1).toLowerCase();
  }

  // Reflow the live card data at the compact zoom instead of shrinking a
  // viewport-sized screenshot. This also lets trim/restore update the pills.
  function drawPanel(ctx, panel, counts, items, sideW, height, barY) {
    ctx.save();
    const scale = sideW === 297 ? 1.5 : (sideW + 9) / 199;
    ctx.translate(Math.max(0, sideW - 190 * scale), barY);
    ctx.scale(scale, scale);
    const bottom = Math.floor((height - barY - 4) / scale);
    const ink = "#111";
    const line = "#e4e4e4";
    const gray = "#919191";
    const org = panel.organisation || "";
    const text = (value, x, y, size, color = ink, weight = 500, align = "left") => {
      ctx.font = `${weight} ${size}px Arial, sans-serif`;
      ctx.fillStyle = color;
      ctx.textAlign = align;
      ctx.fillText(value, x, y);
    };
    const fit = (str, width) => {
      if (ctx.measureText(str).width <= width) return str;
      while (str && ctx.measureText(str + "…").width > width) str = str.slice(0, -1);
      return str + "…";
    };
    text("Vehicle Status", 1, 5, 11, ink, 600);
    text("⌃", 169, 6, 10);
    box(ctx, 1.5, 23.5, 176, 52, 5, "#fff", line);
    box(ctx, 2, 47, 175, 1, 0, line);
    let cursor = 8;
    if (org) {
      ctx.font = "500 8px Arial, sans-serif";
      const name = fit(org, 115);
      const w = Math.ceil(ctx.measureText(name).width) + 10;
      box(ctx, 6.5, 27.5, w, 14, 3, "#fff", line);
      text(name, 11, 35, 8);
      cursor = 12 + w;
    }
    ctx.font = "9px Arial, sans-serif";
    text(fit("Select Organisation", 159 - cursor), cursor, 35, 9, gray);
    text("×", 165, 35, 13, gray);
    text("Search for a vehicle", 9, 60, 9, gray);

    for (const [name, value, x, y, w] of [
      ["All", counts.all ?? counts.total, 1, 87, 49], ["Running", counts.running, 55, 87, 63],
      ["Idle", counts.idle, 124, 87, 51], ["Stopped", counts.stopped, 1, 114, 65],
      ["Offline", counts.offline, 72, 114, 61], ["Low network", counts.low_network, 1, 141, 82],
    ]) {
      const active = name === "All";
      const number = String(value ?? "–");
      const badgeW = Math.max(13, 8 + number.length * 5);
      box(ctx, x + 0.5, y + 0.5, w, 20, 10, active ? ink : "#fff", active ? ink : line);
      text(name, x + 7, y + 10.5, 8, active ? "#fff" : ink, 600);
      box(ctx, x + w - badgeW - 7, y + 4, badgeW, 13, 7, active ? "#fff" : ink);
      text(number, x + w - 7 - badgeW / 2, y + 10.5, 8, active ? ink : "#fff", 600, "center");
    }

    ctx.beginPath();
    ctx.rect(0, 174, 188, Math.max(0, bottom - 174));
    ctx.clip();
    const selected = new Set(items.map(it => (it.vehicle_number || it.plate) + "__" + it.channel));
    let y = 175;
    for (const card of panel.cards) {
      if (y >= bottom) break;
      const pills = [];
      let px = 10, py = y + 53;
      ctx.font = "500 8px Arial, sans-serif";
      for (const channel of card.channels) {
        const name = label(channel);
        const w = Math.ceil(ctx.measureText(name).width) + 14;
        if (px + w > 163) { px = 10; py += 19; }
        pills.push({ name, x: px, y: py, w, active: selected.has(card.plate + "__" + channel) });
        px += w + 5;
      }
      const cardH = py + 27 - y;
      box(ctx, 1.5, y + 0.5, 166, cardH - 1, 6, "#fff", line);
      ctx.font = "bold 10px Arial, sans-serif";
      const plate = fit(card.plate, 125);
      text(plate, 10, y + 17, 10, ink, 600);
      const orgX = 16 + Math.ceil(ctx.measureText(plate).width);
      if (org && orgX < 125) {
        ctx.font = "500 8px Arial, sans-serif";
        const name = fit(org, 132 - orgX);
        box(ctx, orgX, y + 10, Math.ceil(ctx.measureText(name).width) + 10, 14, 7, "#f5f5f5");
        text(name, orgX + 5, y + 17, 8);
      }
      for (const dy of [12, 16, 20]) box(ctx, 150, y + dy, 2, 2, 1, ink);
      const running = card.isRunning;
      const inactive = /^(offline|network unavailable)/i.test(card.status);
      const stopped = /^stopped/i.test(card.status);
      const [bg, dot, fg] = inactive ? ["#f5f5f5", "#999", ink] :
        stopped ? ["#fef3c7", "#ffad00", "#994400"] :
        running ? ["#dafce6", "#00d874", "#006937"] : ["#def2fe", "#00aff4", "#00588c"];
      ctx.font = "500 8px Arial, sans-serif";
      const status = fit(card.status || (running ? "In-trip" : "Idle"), 125);
      box(ctx, 10, y + 30, Math.ceil(ctx.measureText(status).width) + 25, 18, 9, bg);
      box(ctx, 16, y + 37, 4, 4, 2, dot);
      text(status, 24, y + 39, 8, fg, 600);
      for (const p of pills) {
        box(ctx, p.x + 0.5, p.y + 0.5, p.w, 14, 7, p.active ? "#1d1d1d" : "#fff", p.active ? "#1d1d1d" : line);
        text(p.name, p.x + p.w / 2, p.y + 7.5, 8, p.active ? "#fff" : inactive ? gray : ink, 600, "center");
      }
      y += cardH + 9;
    }
    const scrollHeight = bottom - 192;
    const listHeight = Math.max(panel.cards.length, counts.all || 0) * 89;
    if (listHeight > scrollHeight && scrollHeight > 0) {
      box(ctx, 181, 187, 5, Math.max(18, Math.round(scrollHeight * scrollHeight / listHeight)), 3, "#ccc");
    }
    ctx.restore();
  }

  function badges(ctx, item, tile, compact) {
    const h = compact ? 22 : 32;
    const gap = compact ? 5 : 8;
    const y = tile.y + (compact ? 10 : 16);
    let right = tile.x + tile.w - (compact ? 11 : 13);
    ctx.textAlign = "center";
    ctx.font = (compact ? "8px" : "12px") + " Arial, sans-serif";
    for (const text of ["×", String(item.vehicle_number || item.plate || "Vehicle"), label(item.channel)]) {
      const w = text === "×" ? h : Math.ceil(ctx.measureText(text).width) + 2 * gap;
      right -= w;
      box(ctx, right, y, w, h, h / 2, "rgba(18,18,18,0.5)");
      ctx.fillStyle = "#fff";
      ctx.save();
      if (text === "×") ctx.font = (compact ? "13px" : "18px") + " Arial, sans-serif";
      ctx.fillText(text, right + w / 2, y + h / 2 + 0.5);
      ctx.restore();
      right -= gap;
    }
  }

  function clock(time) {
    return Math.floor(time / 60) + ":" + String(Math.floor(time % 60)).padStart(2, "0");
  }

  function controls(ctx, { x, y, w, h }, playback) {
    const bottom = y + h;
    const right = x + w;
    const cy = bottom - 32;
    const fade = ctx.createLinearGradient(0, bottom - 74, 0, bottom);
    [0, 0.14, 0.5, 0.86, 1].forEach((a, i) => fade.addColorStop(i / 4, `rgba(0,0,0,${a})`));
    ctx.fillStyle = fade;
    ctx.fillRect(x, bottom - 74, w, 74);
    ctx.fillStyle = ctx.strokeStyle = "#fff";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + 13, cy - 4);
    ctx.lineTo(x + 13, cy + 4);
    ctx.lineTo(x + 19, cy);
    ctx.fill();
    const elapsed = playback?.currentTime;
    const duration = playback?.duration;
    const hasTime = Number.isFinite(elapsed) && elapsed >= 0;
    const hasDuration = Number.isFinite(duration) && duration > 0;
    if (hasTime) {
      ctx.textAlign = "left";
      ctx.font = "9px Arial, sans-serif";
      ctx.fillText(clock(elapsed) + (hasDuration ? " / " + clock(duration) : ""), x + 32, cy + 0.5);
    }
    ctx.save();
    ctx.translate(right - 80, cy);
    ctx.beginPath();
    for (const [px, py] of [[-5,-2], [-3,-2], [0,-5], [0,5], [-3,2], [-5,2]]) ctx.lineTo(px, py);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, 0, 4.5, -0.95, 0.95);
    ctx.stroke();
    if (playback?.muted !== false) {
      ctx.beginPath();
      ctx.moveTo(-5, -5);
      ctx.lineTo(5, 5);
      ctx.stroke();
    }
    ctx.translate(32, 0);
    ctx.beginPath();
    for (const dx of [-1, 1]) for (const dy of [-1, 1]) {
      ctx.moveTo(dx * 1.5, dy * 4);
      ctx.lineTo(dx * 4, dy * 4);
      ctx.lineTo(dx * 4, dy * 1.5);
    }
    ctx.stroke();
    for (const py of [-3.5, 0, 3.5]) box(ctx, 31, py - 1, 2, 2, 1, "#fff");
    ctx.restore();
    box(ctx, x + 11, bottom - 16, w - 22, 3, 2, "rgba(255,255,255,.34)");
    // Live tracks have no finite duration. Never invent a seek position.
    if (hasTime && hasDuration && elapsed > 0) {
      box(ctx, x + 11, bottom - 16, (w - 22) * Math.min(1, elapsed / duration), 3, 2, "#fff");
    }
  }

  async function render(canvas, side, items, counts, channel, loadImage, panel) {
    const hasCards = !!panel?.cards?.length;
    const { compact, sideW, tiles, width, height, barY, barH } = geometry(items.length, hasCards || !!side);
    canvas.width = width;
    const sideH = side ? Math.round(side.height * sideW / side.width) : 0;
    canvas.height = compact ? height : Math.max(height, sideH);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, canvas.height);
    ctx.textBaseline = "middle";
    const c = counts || {};
    if (sideW) {
      if (hasCards) drawPanel(ctx, panel, c, items, sideW, canvas.height, barY);
      else ctx.drawImage(side, 0, 0, sideW, sideH);
      ctx.fillStyle = "#e4e4e4";
      ctx.fillRect(sideW - 1, 0, 1, canvas.height - (compact ? 16 : 0));
    }
    const barX = sideW + (compact ? 3 : 4);
    const barW = width - barX - (compact ? 5 : 0);
    box(ctx, barX, barY, barW, barH, compact ? 5 : 8, "#1d1d1d");
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.font = compact ? `600 ${Math.round(barH * 0.39)}px Arial, sans-serif` : "500 14px Arial, sans-serif";
    const title = sideW ? "Clear All Videos"
      : `Clear All Videos   ·   All: ${c.all ?? c.total ?? items.length}  Running: ${c.running ?? "?"}  Idle: ${c.idle ?? "?"}  Offline: ${c.offline ?? "?"}  (${channel || "LIVE"})`;
    ctx.fillText(title, barX + barW / 2, barY + barH / 2);

    for (const [i, item] of items.entries()) {
      const tile = tiles[i];
      const { x, y, w, h } = tile;
      const frame = await loadImage(item.image_url);
      ctx.save();
      try {
        rounded(ctx, x, y, w, h, compact ? 10 : 12);
        ctx.clip();
        const scale = Math.min(w / frame.width, h / frame.height);
        const fw = compact ? Math.min(w, 2 * Math.round(frame.width * scale / 2)) : Math.round(frame.width * scale);
        const fh = Math.round(frame.height * scale);
        ctx.drawImage(frame, x + Math.floor((w - fw) / 2), y + Math.floor((h - fh) / 2), fw, fh);
        // Controls and badges follow the same browser zoom as the sidebar.
        const zoom = compact ? barH / 23 : 1;
        ctx.translate(x, y);
        ctx.scale(zoom, zoom);
        const local = { x: 0, y: 0, w: w / zoom, h: h / zoom };
        badges(ctx, item, local, compact);
        if (compact) controls(ctx, local, item.playback);
      } finally {
        ctx.restore();
        frame.close?.();
      }
    }
    return canvas;
  }

  return { geometry, render };
})();
