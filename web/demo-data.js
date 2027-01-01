// Self-contained browser-side Demo Mode dataset for Fleet Swipe.
// Activates ONLY when data_source === "demo" (or toggling Data source -> demo),
// giving realistic clients, random dates/times, alerts, camera snapshots,
// all-clear, all-offline, unmapped, and completed CRM rows with zero network calls.
(() => {
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const AUTHORS = ["Naveen", "Afzal", "Hari", "Yunus", "Priya", "Karthik", "Rohan"];
  const pad = (n) => String(n).padStart(2, "0");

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

  function makeFrameSvg({ badge, color, plate, channel, tsText, location, speed }) {
    const esc = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="760" height="440" viewBox="0 0 760 440">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#111827"/>
          <stop offset="1" stop-color="#1e293b"/>
        </linearGradient>
      </defs>
      <rect width="760" height="440" fill="url(#bg)"/>
      <g stroke="#293548" stroke-width="1">
        <path d="M0 88H760M0 176H760M0 264H760M0 352H760M126 0V440M252 0V440M380 0V440M508 0V440M634 0V440"/>
      </g>
      <rect x="38" y="60" width="684" height="316" rx="14" fill="none" stroke="#475569" stroke-width="2"/>
      <ellipse cx="380" cy="212" rx="108" ry="118" fill="none" stroke="#64748b" stroke-width="2.5"/>
      <circle cx="380" cy="176" r="46" fill="#334155" stroke="${color}" stroke-width="3"/>
      <path d="M300 326 C320 262, 440 262, 460 326" fill="none" stroke="#64748b" stroke-width="4" stroke-linecap="round"/>
      <rect x="0" y="0" width="760" height="38" fill="#090d14"/>
      <rect x="14" y="7" width="154" height="24" rx="6" fill="${color}"/>
      <text x="91" y="23" text-anchor="middle" fill="#090d14" font-family="system-ui,sans-serif" font-size="12" font-weight="700">${esc(badge)}</text>
      <text x="184" y="23" fill="#cbd5e1" font-family="ui-monospace,monospace" font-size="12">${esc(channel)} · ${esc(tsText)}</text>
      <text x="742" y="23" text-anchor="end" fill="#ef4444" font-family="ui-monospace,monospace" font-size="11" font-weight="700">● DEMO</text>
      <rect x="0" y="390" width="760" height="50" fill="#090d14"/>
      <text x="18" y="411" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="14" font-weight="600">${esc(plate)} — ${esc(speed)}</text>
      <text x="18" y="430" fill="#94a3b8" font-family="system-ui,sans-serif" font-size="12">${esc(location)}</text>
    </svg>`;
    return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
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
        <rect width="${tw}" height="${th}" rx="10" fill="#172536" stroke="#334155" stroke-width="1.5"/>
        <circle cx="${tw / 2}" cy="66" r="24" fill="${chColor}" opacity="0.22"/>
        <rect x="8" y="8" width="76" height="20" rx="5" fill="${chColor}"/>
        <text x="46" y="22" text-anchor="middle" fill="#09131c" font-family="system-ui,sans-serif" font-size="10.5" font-weight="700">${esc(it.channel.split(" ")[0])}</text>
        <text x="${tw - 8}" y="22" text-anchor="end" fill="#94a3b8" font-family="ui-monospace,monospace" font-size="10">${esc(it.captured_at)}</text>
        <text x="12" y="${th - 14}" fill="#f1f5f9" font-family="system-ui,sans-serif" font-size="13" font-weight="600">${esc(it.vehicle_number)}</text>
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

  const ALERT_SPECS = [
    { type: 5, key: "phone_call", label: "Phone Call", cat: "Trip Compliance Alert", color: "#f59e0b", fatigue: false },
    { type: 6, key: "smoking", label: "Smoking", cat: "Driver Safety Alert", color: "#ef4444", fatigue: false },
    { type: 4, key: "fatigue", label: "Fatigued Driving", cat: "Driver Safety Alert", color: "#a855f7", fatigue: true },
    { type: 7, key: "distracted", label: "Distracted Driving", cat: "Driver Safety Alert", color: "#fb923c", fatigue: false },
    { type: 8, key: "seatbelt", label: "No Seatbelt", cat: "Trip Compliance Alert", color: "#38bdf8", fatigue: false },
    { type: 11, key: "overspeed", label: "Overspeed", cat: "Speed Violation", color: "#f43f5e", fatigue: false },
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

    const makeAlerts = (vehicles, count) =>
      Array.from({ length: count }, (_, i) => {
        const spec = ALERT_SPECS[i % ALERT_SPECS.length];
        const veh = vehicles[i % Math.max(1, vehicles.length)];
        // First 3 alerts are recent (visible under default "Past 2h"); later ones span past days.
        const d = i < 3 ? randomPastDate(6 + i * 14, 95) : randomPastDate(180, 3200);
        const speed = `${(18 + Math.random() * 58).toFixed(1)} km/hr`;
        const loc = pick(LOCATIONS);
        const tsText = fmtDateTime(d);
        const frame = makeFrameSvg({
          badge: spec.label.toUpperCase(),
          color: spec.color,
          plate: veh.plate_number,
          channel: "CAM-02 DMS",
          tsText,
          location: loc,
          speed,
        });
        return {
          id: `demo_alt_${veh.plate_number}_${i}`,
          alert_type: spec.type,
          template_key: spec.key,
          alert_label: spec.label,
          category: spec.cat,
          vehicle_number: veh.plate_number,
          location: loc,
          incident_time: tsText,
          incident_ts: d.getTime(),
          speed,
          driver_name: pick(DRIVERS),
          image_urls: [frame],
          video_urls: [],
          is_fatigue: spec.fatigue,
          acknowledged: false,
        };
      });

    const makeSnapshots = (vehicles, count) => {
      const chNames = ["ADAS (Ch 1)", "DMS (Ch 2)", "Passenger (Ch 3)", "Rear (Ch 4)"];
      const colors = ["#22c55e", "#38bdf8", "#a78bfa", "#f59e0b"];
      return Array.from({ length: count }, (_, i) => {
        const v = vehicles[i % Math.max(1, vehicles.length)];
        const chIdx = i % chNames.length;
        const d = randomPastDate(1, 25);
        const ts = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
        return {
          id: `demo_snap_${v.plate_number}_${i}`,
          vehicle_number: v.plate_number,
          channel: chNames[chIdx],
          captured_at: ts,
          image_url: makeFrameSvg({
            badge: chNames[chIdx].split(" ")[0],
            color: colors[chIdx],
            plate: v.plate_number,
            channel: chNames[chIdx],
            tsText: fmtDateTime(d),
            location: pick(LOCATIONS),
            speed: v.state === "running" ? `${Math.round(35 + Math.random() * 40)} km/hr` : "0.0 km/hr",
          }),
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

    defs.forEach((def) => {
      const updated = def.done ? randomPastDate(20, 180) : randomPastDate(5, 2800);
      const dayLabel = updated.toDateString() === now.toDateString()
        ? fmtShortTime(updated)
        : `${pad(updated.getDate())} ${MONTHS[updated.getMonth()]}`;
      const author = pick(AUTHORS);
      const clientRow = {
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
      };
      clients.push(clientRow);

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
        const stopped = Math.max(0, def.live - def.run - def.idle);
        const offline = Math.max(0, def.total - def.live);
        statusByOrg[def.org] = {
          total: def.total,
          live: def.live,
          running: def.run,
          idle: def.idle,
          stopped,
          offline,
          low_network: Math.floor(Math.random() * Math.min(3, offline + 1)),
          misaligned: Math.floor(Math.random() * 2),
          all_offline: def.live === 0,
          vehicles,
        };
        alertsByOrg[def.org] = makeAlerts(vehicles, def.alerts);
        snapsByOrg[def.org] = makeSnapshots(vehicles, def.snaps);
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

    if (url === "/api/settings" && body.data_source === "demo") {
      return { ok: true, settings: { ...stateSettings, data_source: "demo", dry_run: true } };
    }
    if (url === "/api/demo/reset") {
      db = buildDb();
      return { ok: true, reset: true };
    }
    if (url.startsWith("/api/clients")) {
      return { ok: true, slot: d.slot, source: "demo", clients: d.clients.map((c) => ({ ...c })) };
    }
    if (url.startsWith("/api/client/overview")) {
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
    }
    if (url.startsWith("/api/client/snapshots/stop")) {
      return { ok: true, stopped: true };
    }
    if (url.startsWith("/api/client/snapshots/start")) {
      const client = body.client || "Vaishali Travels";
      return { ok: true, job_id: `demo-job-${encodeURIComponent(client)}`, status: "done" };
    }
    if (url.startsWith("/api/client/snapshots/status") || url.startsWith("/api/client/snapshots")) {
      const qs = new URLSearchParams(url.split("?")[1] || "");
      const jobClient = qs.get("job_id") ? decodeURIComponent(qs.get("job_id").replace(/^demo-job-/, "")) : "";
      const client = body.client || jobClient || "Vaishali Travels";
      const map = d.mappings[client] || d.mappings["Vaishali Travels"];
      const st = d.statusByOrg[map.org_id];
      const items = d.snapsByOrg[map.org_id] || [];
      const isOffline = body.mode === "offline" || body.mode === "offline_list";
      const compImg = isOffline
        ? makeFrameSvg({ badge: "OFFLINE LIST", color: "#ef4444", plate: `${client} (${st.offline} offline)`, channel: "VEHICLE STATUS", tsText: fmtDateTime(new Date()), location: "Demo Export Preview", speed: "Offline report" })
        : makeCompositeSvg(client, items);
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
    }
    if (url.startsWith("/api/client/alert/refresh")) {
      return { ok: true, refreshed: true };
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
      d.outbox.unshift({
        id: `demo-out-${Date.now()}`,
        client: body.client || "Demo client",
        message: body.message || body.caption || "",
        time: fmtDateTime(new Date()),
        status: "simulated",
      });
      return { ok: true, dry_run: true, simulated: true, confirmed: true };
    }
    if (url.startsWith("/api/crm/save")) {
      const row = d.clients.find((c) => c.client === body.client);
      if (row) {
        row.status = body.status || "No Misalignment";
        row.liveVehicles = String(body.liveVehicles ?? "");
        row.alertCount = String(body.alertCount ?? "");
        row.lastUpdated = `${fmtShortTime(new Date())} · Demo`;
      }
      return { ok: true, dry_run: true, simulated: true };
    }
    return null;
  }

  window.FleetDemo = { handles, handle, reset: () => { db = buildDb(); } };
})();
