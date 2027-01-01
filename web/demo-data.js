// Self-contained browser-side Demo Mode dataset for Fleet Swipe.
// Uses lightweight local JPEGs copied from /home/monitoring/Pictures/Screenshots
// into /static/demo-assets/cam_1..6.jpg (~98 KB total) + realistic async loading
// delays so loading states, skeleton feedback, and the WhatsApp rocket can be previewed.
(() => {
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const AUTHORS = ["Naveen", "Afzal", "Hari", "Yunus", "Priya", "Karthik", "Rohan"];
  const CAM_IMAGES = [
    "/static/demo-assets/cam_1.jpg",
    "/static/demo-assets/cam_2.jpg",
    "/static/demo-assets/cam_3.jpg",
    "/static/demo-assets/cam_4.jpg",
    "/static/demo-assets/cam_5.jpg",
    "/static/demo-assets/cam_6.jpg",
  ];
  const pad = (n) => String(n).padStart(2, "0");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function fmtDateTime(d) {
    const h24 = d.getHours();
    const ampm = h24 >= 12 ? "PM" : "AM";
    const h12 = h24 % 12 || 12;
    return `${pad(d.getDate())} ${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(-2)}, ${pad(h12)}:${pad(d.getMinutes())} ${ampm}`;
  }

  function fmtShortTime(d) {
    const h24 = d.getHours();
    const ampm = h24 >= 12 ? "pm" : "am";
    const h12 = h24 % 12 || 12;
    return `${pad(h12)}:${pad(d.getMinutes())} ${ampm}`;
  }

  function randomPastDate(minMins, maxMins) {
    const mins = minMins + Math.floor(Math.random() * Math.max(1, maxMins - minMins));
    return new Date(Date.now() - mins * 60000);
  }

  function loadImage(src) {
    return new Promise((resolve) => {
      if (typeof Image === "undefined") return resolve(null);
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawCover(ctx, img, x, y, w, h) {
    const iw = img.naturalWidth || img.width || 1;
    const ih = img.naturalHeight || img.height || 1;
    const scale = Math.max(w / iw, h / ih);
    const sw = w / scale;
    const sh = h / scale;
    const sx = (iw - sw) / 2;
    const sy = (ih - sh) / 2;
    ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
  }

  // Render a real JPEG composite via offscreen <canvas> because browsers block
  // external <image href="..."/> URLs inside <img src="data:image/svg+xml,...">.
  async function makeCompositeImage(clientName, items) {
    if (typeof document === "undefined" || !items.length) return makeCompositeSvg(clientName, items);
    try {
      const cols = items.length <= 6 ? 2 : 3;
      const rows = Math.max(1, Math.ceil(items.length / cols));
      const tw = 320, th = 180, gap = 12, padX = 18, header = 54, padB = 18;
      const W = padX * 2 + cols * tw + (cols - 1) * gap;
      const H = header + rows * th + (rows - 1) * gap + padB;
      const canvas = document.createElement("canvas");
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext("2d");
      if (!ctx) return makeCompositeSvg(clientName, items);

      const loaded = await Promise.all(items.map((it) => loadImage(it.image_url)));
      ctx.fillStyle = "#0c1522";
      ctx.fillRect(0, 0, W, H);

      ctx.fillStyle = "#f8fafc";
      ctx.font = "700 17px -apple-system, BlinkMacSystemFont, system-ui, sans-serif";
      ctx.textBaseline = "middle";
      ctx.fillText(`${clientName} — Live Snapshot View (${items.length} feeds)`, padX, 27);

      ctx.fillStyle = "#38bdf8";
      ctx.font = "500 12px ui-monospace, SFMono-Regular, monospace";
      ctx.textAlign = "right";
      ctx.fillText(fmtDateTime(new Date()), W - padX, 27);
      ctx.textAlign = "left";

      items.forEach((it, idx) => {
        const c = idx % cols;
        const r = Math.floor(idx / cols);
        const x = padX + c * (tw + gap);
        const y = header + r * (th + gap);

        ctx.save();
        roundRectPath(ctx, x, y, tw, th, 10);
        ctx.clip();
        const img = loaded[idx];
        if (img) {
          drawCover(ctx, img, x, y, tw, th);
        } else {
          ctx.fillStyle = "#162235";
          ctx.fillRect(x, y, tw, th);
        }

        const grad = ctx.createLinearGradient(0, y + th - 54, 0, y + th);
        grad.addColorStop(0, "rgba(9,13,20,0)");
        grad.addColorStop(1, "rgba(9,13,20,0.84)");
        ctx.fillStyle = grad;
        ctx.fillRect(x, y + th - 54, tw, 54);

        const chColor = /ADAS/i.test(it.channel) ? "#22c55e" : (/DMS/i.test(it.channel) ? "#38bdf8" : "#a78bfa");
        const chTag = it.channel.split(" ")[0];
        ctx.fillStyle = chColor;
        roundRectPath(ctx, x + 8, y + 8, 72, 21, 6);
        ctx.fill();
        ctx.fillStyle = "#09131c";
        ctx.font = "700 10.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(chTag, x + 44, y + 19);

        ctx.textAlign = "left";
        ctx.fillStyle = "#f8fafc";
        ctx.font = "600 13px -apple-system, BlinkMacSystemFont, system-ui, sans-serif";
        ctx.fillText(it.vehicle_number, x + 10, y + th - 15);

        ctx.textAlign = "right";
        ctx.fillStyle = "#cbd5e1";
        ctx.font = "500 11px ui-monospace, SFMono-Regular, monospace";
        ctx.fillText(it.captured_at, x + tw - 10, y + th - 15);
        ctx.textAlign = "left";
        ctx.restore();

        ctx.save();
        roundRectPath(ctx, x, y, tw, th, 10);
        ctx.strokeStyle = "rgba(148,163,184,0.28)";
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      });

      return canvas.toDataURL("image/jpeg", 0.84);
    } catch {
      return makeCompositeSvg(clientName, items);
    }
  }

  async function makeOfflineImage(clientName, offlineCount) {
    if (typeof document === "undefined") return makeOfflineSvg(clientName, offlineCount);
    try {
      const W = 520, H = 328;
      const canvas = document.createElement("canvas");
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext("2d");
      if (!ctx) return makeOfflineSvg(clientName, offlineCount);
      const img = await loadImage(CAM_IMAGES[2]);

      ctx.fillStyle = "#181f2c";
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "#ef4444";
      roundRectPath(ctx, 18, 18, 136, 24, 6);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 11px -apple-system, BlinkMacSystemFont, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("OFFLINE STATUS", 86, 30);

      ctx.textAlign = "left";
      ctx.fillStyle = "#f8fafc";
      ctx.font = "700 19px -apple-system, BlinkMacSystemFont, system-ui, sans-serif";
      ctx.fillText(clientName, 20, 72);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "500 13px -apple-system, BlinkMacSystemFont, system-ui, sans-serif";
      ctx.fillText(`${offlineCount} vehicles reporting offline · ${fmtDateTime(new Date())}`, 20, 98);

      if (img) {
        ctx.save();
        roundRectPath(ctx, 20, 120, 480, 188, 10);
        ctx.clip();
        drawCover(ctx, img, 20, 120, 480, 188);
        ctx.restore();
      }
      return canvas.toDataURL("image/jpeg", 0.84);
    } catch {
      return makeOfflineSvg(clientName, offlineCount);
    }
  }

  function makeCompositeSvg(clientName, items) {
    const esc = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const cols = items.length <= 4 ? 2 : 3;
    const rows = Math.max(1, Math.ceil(items.length / cols));
    const tw = 260, th = 152, gap = 12, padX = 18, header = 52;
    const W = padX * 2 + cols * tw + (cols - 1) * gap;
    const H = header + rows * th + (rows - 1) * gap + 18;
    const tiles = items.map((it, idx) => {
      const c = idx % cols;
      const r = Math.floor(idx / cols);
      const x = padX + c * (tw + gap);
      const y = header + r * (th + gap);
      const chColor = /ADAS/i.test(it.channel) ? "#22c55e" : (/DMS/i.test(it.channel) ? "#38bdf8" : "#a78bfa");
      return `<g transform="translate(${x},${y})">
        <clipPath id="clip_${idx}"><rect width="${tw}" height="${th}" rx="10"/></clipPath>
        <image href="${esc(it.image_url)}" width="${tw}" height="${th}" preserveAspectRatio="xMidYMid slice" clip-path="url(#clip_${idx})"/>
        <rect width="${tw}" height="${th}" rx="10" fill="none" stroke="#334155" stroke-width="1.5"/>
        <rect x="0" y="${th - 34}" width="${tw}" height="34" rx="10" fill="rgba(9,13,20,0.72)"/>
        <rect x="8" y="8" width="66" height="19" rx="5" fill="${chColor}"/>
        <text x="41" y="21" text-anchor="middle" fill="#09131c" font-family="system-ui,sans-serif" font-size="10" font-weight="700">${esc(it.channel.split(" ")[0])}</text>
        <text x="${tw - 8}" y="${th - 12}" text-anchor="end" fill="#cbd5e1" font-family="ui-monospace,monospace" font-size="10">${esc(it.captured_at)}</text>
        <text x="10" y="${th - 12}" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="12" font-weight="600">${esc(it.vehicle_number)}</text>
      </g>`;
    }).join("");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      <rect width="${W}" height="${H}" fill="#0c1522"/>
      <text x="${padX}" y="30" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="16" font-weight="700">${esc(clientName)} — Live Snapshot View (${items.length} feeds)</text>
      <text x="${W - padX}" y="30" text-anchor="end" fill="#38bdf8" font-family="ui-monospace,monospace" font-size="12">${esc(fmtDateTime(new Date()))}</text>
      ${tiles}
    </svg>`;
    return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  }

  function makeOfflineSvg(clientName, offlineCount) {
    const esc = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="520" height="320" viewBox="0 0 520 320">
      <rect width="520" height="320" rx="14" fill="#181f2c"/>
      <rect x="18" y="18" width="136" height="24" rx="6" fill="#ef4444"/>
      <text x="86" y="34" text-anchor="middle" fill="#fff" font-family="system-ui,sans-serif" font-size="11" font-weight="700">OFFLINE STATUS</text>
      <text x="20" y="74" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="18" font-weight="700">${esc(clientName)}</text>
      <text x="20" y="98" fill="#94a3b8" font-family="system-ui,sans-serif" font-size="13">${offlineCount} vehicles reporting offline · ${esc(fmtDateTime(new Date()))}</text>
      <image href="${CAM_IMAGES[2]}" x="20" y="122" width="480" height="176" preserveAspectRatio="xMidYMid slice"/>
    </svg>`;
    return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  }

  const ALERT_SPECS = [
    { type: 5, key: "phone_call", label: "Phone Call", cat: "Trip Compliance Alert", fatigue: false },
    { type: 6, key: "smoking", label: "Smoking", cat: "Driver Safety Alert", fatigue: false },
    { type: 4, key: "fatigue", label: "Fatigued Driving", cat: "Driver Safety Alert", fatigue: true },
    { type: 7, key: "distracted", label: "Distracted Driving", cat: "Driver Safety Alert", fatigue: false },
    { type: 8, key: "seatbelt", label: "No Seatbelt", cat: "Trip Compliance Alert", fatigue: false },
    { type: 11, key: "overspeed", label: "Overspeed", cat: "Speed Violation", fatigue: false },
  ];

  const LOCATIONS = [
    "NH-44 near Krishnagiri Toll Plaza, Tamil Nadu",
    "NH-53, Jalgaon Bypass, Maharashtra",
    "NH-48, Satara Expressway, Maharashtra",
    "ORR Exit 11, Hyderabad, Telangana",
    "NH-16, Ongole Highway, Andhra Pradesh",
    "NH-27, Palanpur Corridor, Gujarat",
    "NH-52, Dhule Junction, Maharashtra",
    "NH-65, Solapur Outer Ring, Maharashtra",
  ];

  const DRIVERS = ["Ramesh Patil", "M. Karthik", "Suresh Kale", "Vikram Jadhav", "Imran Shaikh", "Anil Verma", "Deepak Nair", "Unavailable"];

  const STATUS_TEMPLATES = {
    all_clear: "All clear update for {{client}} (*@Team*):\n{{live}} / {{total}} vehicles live · {{running}} running · {{idle}} idle · {{stopped}} stopped.\nAll cameras checked & aligned at {{time}}.",
    alerts_summary: "Fleet snapshot summary for {{client}} (*@Team*):\n{{live}} / {{total}} vehicles live · {{running}} running · {{idle}} idle · {{offline}} offline at {{time}}.",
    all_offline: "Offline alert for {{client}} (*@Team*):\nAll {{total}} vehicles are currently showing offline as of {{time}}. Kindly check ignition / power supply.",
  };

  function makeAlertTemplates() {
    return {
      phone_call: "Vehicle No.: {{vehicle}}\nAlert: Phone Call while driving\nSpeed: {{speed}}\nLocation: {{location}}\n{{mention}} please instruct driver not to use mobile while driving.",
      smoking: "Vehicle No.: {{vehicle}}\nAlert: Smoking detected inside cabin\nSpeed: {{speed}}\nLocation: {{location}}\n{{mention}} kindly advise driver to follow safety guidelines.",
      fatigue: "Vehicle No.: {{vehicle}}\nAlert: Driver fatigue / drowsiness detected\nSpeed: {{speed}}\nLocation: {{location}}\n{{mention}} please check with driver immediately and take a rest break.",
      distracted: "Vehicle No.: {{vehicle}}\nAlert: Distracted driving\nSpeed: {{speed}}\nLocation: {{location}}\n{{mention}} please remind driver to keep eyes on the road.",
      seatbelt: "Vehicle No.: {{vehicle}}\nAlert: Seatbelt not fastened\nSpeed: {{speed}}\nLocation: {{location}}\n{{mention}} kindly ask driver to wear seatbelt.",
      overspeed: "Vehicle No.: {{vehicle}}\nAlert: Overspeeding ({{speed}})\nLocation: {{location}}\n{{mention}} please advise driver to maintain safe speed.",
    };
  }

  let db = null;
  function buildDb() {
    const now = new Date();
    const slot = now.getHours();
    const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
    const makeVehicles = (prefix, count, liveCount, runningCount, idleCount) =>
      Array.from({ length: count }, (_, i) => {
        const plate = `${prefix}${pad(10 + ((i * 7) % 89))}${String.fromCharCode(65 + (i % 6))}${String.fromCharCode(66 + ((i * 3) % 8))}${1100 + ((i * 373) % 8800)}`;
        const state = i < runningCount ? "running" : (i < runningCount + idleCount ? "idle" : (i < liveCount ? "stopped" : "offline"));
        return {
          id: `demo-v-${prefix}-${i}`,
          plate_number: plate,
          state,
          device_id: `dev-${prefix}-${i}`,
          channels: [{ index: 1, name: "ADAS" }, { index: 2, name: "DMS" }, { index: 3, name: "Passenger" }, { index: 4, name: "Rear" }],
        };
      });

    const makeAlerts = (vehicles, count, seedOffset = 0) =>
      Array.from({ length: count }, (_, i) => {
        const spec = ALERT_SPECS[i % ALERT_SPECS.length];
        const veh = vehicles[i % Math.max(1, vehicles.length)];
        const d = i < 3 ? randomPastDate(6 + i * 14, 95) : randomPastDate(180, 3200);
        return {
          id: `demo_alt_${veh.plate_number}_${i}`,
          alert_type: spec.type,
          template_key: spec.key,
          alert_label: spec.label,
          category: spec.cat,
          vehicle_number: veh.plate_number,
          location: pick(LOCATIONS),
          incident_time: fmtDateTime(d),
          incident_ts: d.getTime(),
          speed: `${(18 + Math.random() * 58).toFixed(1)} km/hr`,
          driver_name: pick(DRIVERS),
          image_urls: [CAM_IMAGES[(i + seedOffset) % CAM_IMAGES.length]],
          video_urls: [],
          is_fatigue: spec.fatigue,
          acknowledged: false,
        };
      });

    const makeSnapshots = (vehicles, count, seedOffset = 0) => {
      const chNames = ["ADAS (Ch 1)", "DMS (Ch 2)", "Passenger (Ch 3)", "Rear (Ch 4)"];
      return Array.from({ length: count }, (_, i) => {
        const v = vehicles[i % Math.max(1, vehicles.length)];
        const chIdx = i % chNames.length;
        const d = randomPastDate(1, 25);
        return {
          id: `demo_snap_${v.plate_number}_${i}`,
          vehicle_number: v.plate_number,
          channel: chNames[chIdx],
          captured_at: `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
          image_url: CAM_IMAGES[(i + seedOffset) % CAM_IMAGES.length],
        };
      });
    };

    const defs = [
      { name: "Vinayaga Selvam Travels", org: "org-vinayaga", prefix: "TN", total: 24, live: 18, run: 11, idle: 5, alerts: 5, snaps: 6, urgency: "red", done: false, note: "Active phone call & fatigue alerts" },
      { name: "Skyline Express Logistics", org: "org-skyline", prefix: "KA", total: 32, live: 27, run: 16, idle: 7, alerts: 4, snaps: 6, urgency: "orange", done: false, note: "Night highway shift" },
      { name: "Deccan Cargo Carriers", org: "org-deccan", prefix: "TS", total: 18, live: 15, run: 9, idle: 4, alerts: 3, snaps: 6, urgency: "yellow", done: false, note: "Check smoking repeaters" },
      { name: "Vaishali Travels", org: "org-vaishali", prefix: "MH", total: 12, live: 11, run: 7, idle: 3, alerts: 0, snaps: 6, urgency: "green", done: false, note: "All Clear — Snapshot View" },
      { name: "BlueStar Freight", org: "org-bluestar", prefix: "GJ", total: 16, live: 14, run: 8, idle: 4, alerts: 0, snaps: 8, urgency: "green", done: false, note: "All Clear — 8 live feeds" },
      { name: "Narmada Bus Lines", org: "org-narmada", prefix: "MP", total: 14, live: 12, run: 6, idle: 4, alerts: 2, snaps: 4, urgency: "yellow", done: false, note: "" },
      { name: "EZY FLEET", org: "org-ezy", prefix: "DL", total: 5, live: 0, run: 0, idle: 0, alerts: 0, snaps: 0, urgency: "red", done: false, note: "All vehicles offline preview" },
      { name: "Krishna Travels Latur", org: null, prefix: "MH", total: 4, live: 4, run: 3, idle: 1, alerts: 0, snaps: 0, urgency: "orange", done: false, note: "Unmapped client — test lookup picker" },
      { name: "PSS Transport", org: "org-pss", prefix: "AP", total: 9, live: 8, run: 5, idle: 2, alerts: 1, snaps: 4, urgency: "green", done: true, note: "Reviewed earlier" },
      { name: "Kaveri Coaches", org: "org-kaveri", prefix: "TN", total: 15, live: 13, run: 9, idle: 3, alerts: 2, snaps: 6, urgency: "green", done: true, note: "All cameras aligned" },
    ];

    const clients = [];
    const orgs = [];
    const mappings = {};
    const statusByOrg = {};
    const alertsByOrg = {};
    const snapsByOrg = {};

    defs.forEach((def, idx) => {
      const updated = def.done ? randomPastDate(20, 180) : randomPastDate(5, 2800);
      const dayLabel = updated.toDateString() === now.toDateString()
        ? fmtShortTime(updated)
        : `${pad(updated.getDate())} ${MONTHS[updated.getMonth()]}`;
      const author = pick(AUTHORS);
      clients.push({
        client: def.name,
        vehicleCount: def.total,
        urgency: def.urgency,
        lastUpdated: `${dayLabel} · ${author}`,
        status: def.done ? "No Misalignment" : "",
        liveVehicles: def.done ? String(def.live) : "",
        alertCount: def.done ? String(def.alerts) : "",
        fatigue: def.done ? "No" : "",
        note: def.note,
        mapped: Boolean(def.org),
        org_id: def.org || "",
        whatsapp_group: def.org ? `${def.name} <> Cautio` : "",
      });

      if (def.org) {
        orgs.push({ id: def.org, display_name: def.name, vehicle_count: def.total });
        mappings[def.name] = {
          crm_name: def.name,
          monitoring_org_name: def.name,
          org_id: def.org,
          whatsapp_group: `${def.name} <> Cautio`,
          mention: "*@Team*",
        };
        const vehicles = makeVehicles(def.prefix, def.total, def.live, def.run, def.idle);
        statusByOrg[def.org] = {
          total: def.total,
          live: def.live,
          running: def.run,
          idle: def.idle,
          stopped: Math.max(0, def.live - def.run - def.idle),
          offline: Math.max(0, def.total - def.live),
          low_network: Math.floor(Math.random() * Math.min(3, Math.max(1, def.total - def.live + 1))),
          misaligned: Math.floor(Math.random() * 2),
          all_offline: def.live === 0,
          vehicles,
        };
        alertsByOrg[def.org] = makeAlerts(vehicles, def.alerts, idx);
        snapsByOrg[def.org] = makeSnapshots(vehicles, def.snaps, idx);
      } else {
        orgs.push({ id: "org-unmapped-krishna", display_name: "Krishna Travels (Latur)", vehicle_count: def.total });
      }
    });

    return { slot, clients, orgs, mappings, statusByOrg, alertsByOrg, snapsByOrg, outbox: [] };
  }

  function getDb() {
    if (!db) db = buildDb();
    return db;
  }

  function renderStatusTemplates(clientName, st) {
    const time = fmtShortTime(new Date()).toUpperCase();
    const fill = (tpl) => tpl
      .replaceAll("{{client}}", clientName)
      .replaceAll("{{live}}", st.live)
      .replaceAll("{{total}}", st.total)
      .replaceAll("{{running}}", st.running)
      .replaceAll("{{idle}}", st.idle)
      .replaceAll("{{stopped}}", st.stopped)
      .replaceAll("{{offline}}", st.offline)
      .replaceAll("{{time}}", time);
    return {
      all_clear: fill(STATUS_TEMPLATES.all_clear),
      alerts_summary: fill(STATUS_TEMPLATES.alerts_summary),
      all_offline: fill(STATUS_TEMPLATES.all_offline),
    };
  }

  // Trigger a lightweight shimmer bar on the active workspace during simulated latency.
  function withFakeLoading(ms, fn) {
    if (typeof window === "undefined" || ms <= 0) return fn();
    document.documentElement.dataset.lgDemoLoading = "true";
    return sleep(ms).then(() => {
      document.documentElement.dataset.lgDemoLoading = "false";
      return fn();
    });
  }

  const DEMO_PATHS = [
    "/api/clients",
    "/api/client/overview",
    "/api/client/snapshots",
    "/api/client/alert/refresh",
    "/api/mappings",
    "/api/templates",
    "/api/outbox",
    "/api/whatsapp/send",
    "/api/crm/save",
    "/api/demo/reset",
  ];

  function handles(url, opts, curDataSource) {
    if (url === "/api/settings" && opts?.body) {
      try {
        const b = JSON.parse(opts.body);
        if (b && b.data_source === "demo") return true;
      } catch {}
    }
    if (curDataSource !== "demo") return false;
    return DEMO_PATHS.some((p) => url.startsWith(p));
  }

  function handle(url, opts = {}, stateSettings = {}) {
    const d = getDb();
    const body = opts?.body ? (() => { try { return JSON.parse(opts.body); } catch { return {}; } })() : {};
    const sync = Boolean(opts?.__demoSync);

    if (url === "/api/settings" && body.data_source === "demo") {
      return { ok: true, settings: { ...stateSettings, data_source: "demo", dry_run: true } };
    }
    if (url === "/api/demo/reset") {
      db = buildDb();
      return { ok: true, reset: true };
    }
    if (url.startsWith("/api/clients")) {
      const make = () => ({ ok: true, slot: d.slot, source: "demo", clients: d.clients.map((c) => ({ ...c })) });
      return sync ? make() : withFakeLoading(480, make);
    }
    if (url.startsWith("/api/client/overview")) {
      const make = () => {
        const qs = new URLSearchParams(url.split("?")[1] || "");
        const client = qs.get("client") || "";
        const map = d.mappings[client];
        if (!map) {
          return {
            ok: true,
            client,
            needs_mapping: true,
            mapping: null,
            suggested_orgs: d.orgs.slice(0, 6),
            org_candidates: d.orgs,
            live_status: { total: 4, live: 4, running: 3, idle: 1, stopped: 0, offline: 0, low_network: 0, all_offline: false, vehicles: [] },
            alerts: [],
            alert_templates: makeAlertTemplates(),
            status_templates: STATUS_TEMPLATES,
          };
        }
        const st = d.statusByOrg[map.org_id];
        const pastHours = Number(qs.get("past_hours") || 0);
        const cutoff = pastHours > 0 ? Date.now() - pastHours * 3600000 : 0;
        const allAlerts = d.alertsByOrg[map.org_id] || [];
        const alerts = cutoff > 0 ? allAlerts.filter((a) => !a.incident_ts || a.incident_ts >= cutoff) : allAlerts;
        return {
          ok: true,
          client,
          needs_mapping: false,
          mapping: map,
          live_status: st,
          alerts,
          alert_templates: makeAlertTemplates(),
          status_templates: STATUS_TEMPLATES,
          templates_rendered: renderStatusTemplates(client, st),
        };
      };
      return sync ? make() : withFakeLoading(650, make);
    }
    if (url.startsWith("/api/client/snapshots/stop")) {
      return { ok: true, stopped: true };
    }
    if (url.startsWith("/api/client/snapshots/start")) {
      const client = body.client || "Vaishali Travels";
      return sync ? { ok: true, job_id: `demo-job-${encodeURIComponent(client)}`, status: "done" }
        : withFakeLoading(420, () => ({ ok: true, job_id: `demo-job-${encodeURIComponent(client)}`, status: "done" }));
    }
    if (url.startsWith("/api/client/snapshots/status") || url.startsWith("/api/client/snapshots")) {
      const build = async () => {
        const qs = new URLSearchParams(url.split("?")[1] || "");
        const jobClient = qs.get("job_id") ? decodeURIComponent(qs.get("job_id").replace(/^demo-job-/, "")) : "";
        const client = body.client || jobClient || "Vaishali Travels";
        const map = d.mappings[client] || d.mappings["Vaishali Travels"];
        const st = d.statusByOrg[map.org_id];
        const items = d.snapsByOrg[map.org_id] || [];
        const isOffline = body.mode === "offline" || body.mode === "offline_list";
        const compImg = isOffline
          ? await makeOfflineImage(client, st.offline)
          : await makeCompositeImage(client, items);
        return {
          ok: true,
          done: true,
          status: "done",
          counts: st,
          items,
          composite: {
            mode: isOffline ? "offline_list" : "live",
            image_url: compImg,
            loaded_count: items.length,
            total_opened: items.length,
            attempted_count: items.length,
            has_connecting: false,
            counts: st,
          },
        };
      };
      return sync ? build() : withFakeLoading(850, build);
    }
    if (url.startsWith("/api/client/alert/refresh")) {
      return sync ? { ok: true, refreshed: true } : withFakeLoading(500, () => ({ ok: true, refreshed: true }));
    }
    if (url.startsWith("/api/mappings")) {
      return { ok: true, items: Object.values(d.mappings), orgs: d.orgs };
    }
    if (url.startsWith("/api/templates")) {
      return { ok: true, alert_messages: makeAlertTemplates(), status_messages: STATUS_TEMPLATES };
    }
    if (url.startsWith("/api/outbox")) {
      return { ok: true, items: d.outbox };
    }
    if (url.startsWith("/api/whatsapp/send")) {
      const make = () => {
        d.outbox.unshift({
          id: `demo-out-${Date.now()}`,
          client: body.client || "Demo client",
          message: body.message || body.caption || "",
          time: fmtDateTime(new Date()),
          status: "simulated",
        });
        return { ok: true, dry_run: true, simulated: true, confirmed: true };
      };
      if (sync) return make();
      // Let the user preview the animated paper-rocket launch during demo send!
      const bar = document.getElementById("wa-delivery");
      const txt = document.getElementById("wa-delivery-text");
      if (bar && txt) {
        bar.classList.remove("hidden");
        bar.classList.add("needs-review");
        txt.textContent = "Waiting for WhatsApp confirmation…";
      }
      return sleep(1550).then(() => {
        const res = make();
        if (bar && txt) {
          bar.classList.remove("needs-review");
          txt.textContent = "1 WhatsApp post simulated";
        }
        return res;
      });
    }
    if (url.startsWith("/api/crm/save")) {
      const make = () => {
        const row = d.clients.find((c) => c.client === body.client);
        if (row) {
          row.status = body.status || "No Misalignment";
          row.liveVehicles = String(body.liveVehicles ?? "");
          row.alertCount = String(body.alertCount ?? "");
          row.lastUpdated = `${fmtShortTime(new Date())} · Demo`;
        }
        return { ok: true, dry_run: true, simulated: true };
      };
      return sync ? make() : withFakeLoading(520, make);
    }
    return null;
  }

  window.FleetDemo = { handles, handle, images: CAM_IMAGES, reset: () => { db = buildDb(); } };
})();
