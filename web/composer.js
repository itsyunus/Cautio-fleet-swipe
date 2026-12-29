/* CC Sign-in / Sign-out (Incident Reporting) & Support Group Message Formatter */
(() => {
  const STORAGE_KEY = "fleet_swipe_msg_composer_v1";
  const SUPPORT_MENTION_PRESETS = [
    "@Anup Cautio Ground Ops",
    "@Kiran A Ops",
    "@Cautio - Ayush Pratap",
  ];

  function bold(text, useBold) {
    const clean = String(text ?? "").trim();
    if (!clean) return "";
    return useBold ? `*${clean}*` : clean;
  }

  function todayDdMmYyyy(now = new Date()) {
    const dd = String(now.getDate()).padStart(2, "0");
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const yyyy = now.getFullYear();
    return `${dd}/${mm}/${yyyy}`;
  }

  function normalizeListValue(val) {
    return String(val ?? "").replace(/\s+/g, " ").trim();
  }

  function formatVideoRequestLine(entry) {
    const custom = normalizeListValue(entry?.customLine);
    if (custom) return custom;
    const time = normalizeListValue(entry?.time);
    const date = normalizeListValue(entry?.date);
    if (!time && !date) return "";
    if (/^video\s+request\b/i.test(time)) {
      return date && !time.includes(date) ? `${time} (${date})` : time;
    }
    if (time && date) return `Video request: ${time} (${date})`;
    if (time) return `Video request: ${time}`;
    return `Video request: (${date})`;
  }

  function formatLoginMessage({ name, useBold = true }) {
    const cleanName = normalizeListValue(name) || "Name";
    return bold(`${cleanName} Signing in at CC`, useBold);
  }

  function formatLogoutMessage({
    name,
    hasFootages = false,
    incidents = [],
    vehicleSafe = "Nil",
    driverSafe = "Nil",
    passengerSafe = "Nil",
    useBold = true,
  }) {
    const cleanName = normalizeListValue(name) || "Name";
    const vSafe = normalizeListValue(vehicleSafe) || "Nil";
    const dSafe = normalizeListValue(driverSafe) || "Nil";
    const pSafe = normalizeListValue(passengerSafe) || "Nil";

    const activeRows = hasFootages
      ? (incidents || []).filter((r) =>
          normalizeListValue(r?.client) ||
          normalizeListValue(r?.vehicle) ||
          normalizeListValue(r?.time) ||
          normalizeListValue(r?.date) ||
          normalizeListValue(r?.customLine) ||
          normalizeListValue(r?.issue)
        )
      : [];

    if (!activeRows.length) {
      return [
        bold("🚨 Incident Reporting", useBold),
        `${bold("1. Client Name-", useBold)} Nil`,
        `${bold("2. Vehicle no -", useBold)} Nil`,
        `${bold("3. Date and Time of reporting -", useBold)} Nil`,
        `${bold("4. Vehicle Safe-", useBold)} ${vSafe}`,
        `${bold("5. Driver Safe -", useBold)} ${dSafe}`,
        `${bold("6. Passenger Safe -", useBold)} ${pSafe}`,
        `${bold("7. Nature of incident/issue-", useBold)} Nil`,
        "",
        bold(`${cleanName} Signing out at CC`, useBold),
      ].join("\n");
    }

    const clients = [];
    const clientSeen = new Set();
    const vehicles = [];
    const timeLines = [];
    const issues = [];

    for (const row of activeRows) {
      const c = normalizeListValue(row.client);
      if (c && !clientSeen.has(c.toLowerCase())) {
        clientSeen.add(c.toLowerCase());
        clients.push(c);
      }
      const veh = normalizeListValue(row.vehicle).toUpperCase();
      const tag = normalizeListValue(row.statusTag);
      if (veh) {
        vehicles.push(tag ? `${veh} ${bold(`(${tag})`, useBold)}` : veh);
      }
      const reqLine = formatVideoRequestLine(row);
      if (reqLine) timeLines.push(reqLine);
      const iss = normalizeListValue(row.issue);
      if (iss) issues.push(iss);
    }

    const clientVal = clients.length ? clients.join(", ") : "Nil";
    const vehicleVal = vehicles.length ? vehicles.join(", ") : "Nil";

    let dateLine = `${bold("3. Date and Time of reporting -", useBold)} Nil`;
    if (timeLines.length === 1) {
      dateLine = `${bold("3. Date and Time of reporting -", useBold)}\n${timeLines[0]}`;
    } else if (timeLines.length > 1) {
      dateLine = `${bold("3. Date and Time of reporting -", useBold)}\n${timeLines.join("\n")}`;
    }

    let issueLine = `${bold("7. Nature of incident/issue-", useBold)} Nil`;
    if (issues.length === 1) {
      issueLine = `${bold("7. Nature of incident/issue-", useBold)} ${issues[0]}`;
    } else if (issues.length > 1) {
      const numbered = issues.map((txt, idx) => `${idx + 1}. ${txt}`).join("\n");
      issueLine = `${bold("7. Nature of incident/issue-", useBold)}\n${numbered}`;
    }

    return [
      bold("🚨 Incident Reporting", useBold),
      `${bold("1. Client Name-", useBold)} ${clientVal}`,
      `${bold("2. Vehicle no -", useBold)} ${vehicleVal}`,
      dateLine,
      `${bold("4. Vehicle Safe-", useBold)} ${vSafe}`,
      `${bold("5. Driver Safe -", useBold)} ${dSafe}`,
      `${bold("6. Passenger Safe -", useBold)} ${pSafe}`,
      issueLine,
      "",
      bold(`${cleanName} Signing out at CC`, useBold),
    ].join("\n");
  }

  function formatMentionsClosing(mentions, closingText) {
    const cleanMentions = normalizeListValue(mentions);
    const cleanClosing = normalizeListValue(closingText);
    if (!cleanMentions && !cleanClosing) return "";
    if (!cleanMentions) return cleanClosing;
    if (!cleanClosing) return cleanMentions;
    return `${cleanMentions} ${cleanClosing}`;
  }

  function formatSupportMessage({
    preset = "device",
    client = "",
    vehicle = "",
    issue = "",
    incident = "",
    incidentTime = "",
    locationNote = "",
    mapLink = "",
    timings = "",
    contact = "",
    contactLabel = "Contact -",
    mentions = "@Anup Cautio Ground Ops @Kiran A Ops",
    closing = "- kindly look into this.",
    useBold = true,
  }) {
    const cleanClient = normalizeListValue(client);
    const cleanVehicle = normalizeListValue(vehicle).toUpperCase();
    const cleanIssue = normalizeListValue(issue);
    const cleanIncident = normalizeListValue(incident);
    const cleanIncTime = normalizeListValue(incidentTime);
    const cleanLoc = normalizeListValue(locationNote);
    const cleanMap = normalizeListValue(mapLink);
    const cleanTimings = normalizeListValue(timings);
    const cleanContact = normalizeListValue(contact);
    const mentionLine = formatMentionsClosing(mentions, closing);

    if (preset === "offline_parking") {
      const lines = [];
      if (cleanClient) lines.push(`${bold("Client :", useBold)} ${cleanClient}`);
      if (cleanVehicle) lines.push(`${bold("Vehicle Number :", useBold)} ${cleanVehicle}`);
      if (cleanIssue) lines.push(`${bold("Issue :", useBold)} ${cleanIssue}`);
      if (cleanContact) lines.push(`${bold("Driver no :", useBold)} ${cleanContact}`);

      const parkParts = [];
      if (cleanLoc) parkParts.push(cleanLoc);
      if (cleanMap) parkParts.push(cleanMap);
      if (cleanTimings) {
        const wrapped = /^\(.*\)$/.test(cleanTimings) ? cleanTimings : `(${cleanTimings})`;
        parkParts.push(bold(wrapped, useBold));
      }
      if (parkParts.length) {
        lines.push(`${bold("Parking and time -", useBold)} ${parkParts.join(" ")}`);
      }
      if (mentionLine) {
        if (lines.length) lines.push("");
        lines.push(mentionLine);
      }
      return lines.join("\n");
    }

    if (preset === "missing_footage_labeled") {
      const lines = [];
      if (cleanClient) lines.push(`${bold("Client :", useBold)} ${cleanClient}`);
      if (cleanVehicle) lines.push(`${bold("Vehicle Number :", useBold)} ${cleanVehicle}`);
      if (cleanIncident) lines.push(`${bold("Incident :", useBold)} ${cleanIncident}`);
      if (cleanIncTime) lines.push(`${bold("Incident Time :", useBold)} ${cleanIncTime}`);
      if (cleanIssue) lines.push(`${bold("Issue :", useBold)} ${cleanIssue}`);
      if (cleanLoc) lines.push(`${bold("Parking -", useBold)} ${cleanLoc}`);
      if (cleanContact) lines.push(`${bold("For more details-", useBold)} ${cleanContact}`);
      if (mentionLine) {
        if (lines.length) lines.push("");
        lines.push(mentionLine);
      }
      return lines.join("\n");
    }

    if (preset === "missing_footage_compact") {
      const lines = [];
      if (cleanClient) lines.push(bold(cleanClient, useBold));
      if (cleanVehicle) lines.push(bold(cleanVehicle, useBold));
      if (cleanIncident) lines.push(`${bold("Incident-", useBold)} ${cleanIncident}`);
      if (cleanIncTime) lines.push(`${bold("Footage-", useBold)} ${cleanIncTime}`);
      if (cleanContact) lines.push(`${bold("Driver no -", useBold)} ${cleanContact}`);
      if (cleanLoc) lines.push(`${bold("Location -", useBold)} ${cleanLoc}`);
      if (cleanTimings) lines.push(`${bold("Timings -", useBold)} ${cleanTimings}`);
      if (mentionLine) {
        if (lines.length) lines.push("");
        lines.push(mentionLine);
      }
      return lines.join("\n");
    }

    // Default: "device" quick support format (Kuehne Nagel / KA51AM6019 / Device getting rebooting...)
    const lines = [];
    if (cleanClient) lines.push(bold(cleanClient, useBold));
    if (cleanVehicle) lines.push(cleanVehicle);
    if (cleanIssue) lines.push(cleanIssue);
    if (cleanLoc) lines.push(cleanLoc);
    if (cleanMap) lines.push(cleanMap);
    if (cleanTimings && !cleanLoc.includes(cleanTimings)) lines.push(cleanTimings);
    if (cleanContact) {
      const lbl = normalizeListValue(contactLabel) || "Contact -";
      lines.push(`${lbl} ${cleanContact}`);
    }
    if (mentionLine) lines.push(mentionLine);
    return lines.join("\n");
  }

  const PRESET_FIELD_CONFIG = {
    device: {
      showIncident: false,
      showIncidentTime: false,
      showMapLink: false,
      showTimings: false,
      issueLabel: "Issue / Device problem",
      issuePlaceholder: "e.g. Device getting rebooting",
      locLabel: "Availability / Location note",
      locPlaceholder: "e.g. Tomorrow Vehicle will be available at Mumbai location (Bhiwandi)",
      contactLabel: "Contact number",
      closingDefault: "- kindly look into this.",
    },
    offline_parking: {
      showIncident: false,
      showIncidentTime: false,
      showMapLink: true,
      showTimings: true,
      issueLabel: "Issue",
      issuePlaceholder: "e.g. Offline issue - No lights are working",
      locLabel: "Parking date / header",
      locPlaceholder: "e.g. Today (29/12/2026) -",
      timingsLabel: "Parking location & time window",
      timingsPlaceholder: "e.g. Bangalore TR mill from 09:00 AM to 07:00 PM",
      contactLabel: "Driver no",
      closingDefault: "Kindly look into this.",
    },
    missing_footage_labeled: {
      showIncident: true,
      showIncidentTime: true,
      showMapLink: false,
      showTimings: false,
      issueLabel: "Issue",
      issuePlaceholder: "e.g. Incident footage files are missing.",
      locLabel: "Parking",
      locPlaceholder: "e.g. Madhavaram, Chennai",
      contactLabel: "For more details (Phone)",
      closingDefault: "Kindly look into this.",
    },
    missing_footage_compact: {
      showIncident: true,
      showIncidentTime: true,
      showMapLink: false,
      showTimings: true,
      issueLabel: "Extra notes (optional)",
      issuePlaceholder: "Optional notes",
      locLabel: "Location",
      locPlaceholder: "e.g. Kashmir gate Delhi.",
      timingsLabel: "Timings",
      timingsPlaceholder: "e.g. 03:00 AM - 05:00PM (30/12/2026)",
      contactLabel: "Driver no",
      closingDefault: "Kindly look into this.",
    },
  };

  function defaultState() {
    return {
      mode: "logout",
      useBold: true,
      name: "",
      hasFootages: false,
      vehicleSafe: "Nil",
      driverSafe: "Nil",
      passengerSafe: "Nil",
      incidents: [{ client: "", vehicle: "", statusTag: "SHARED", time: "", date: todayDdMmYyyy(), issue: "" }],
      supportPreset: "device",
      supClient: "",
      supVehicle: "",
      supIssue: "",
      supIncident: "",
      supIncTime: "",
      supLoc: "",
      supMap: "",
      supTimings: "",
      supContact: "",
      supMentions: "@Anup Cautio Ground Ops @Kiran A Ops",
      supClosing: "- kindly look into this.",
      waGroupCc: "",
      waGroupSupport: "",
      history: [],
    };
  }

  function createController() {
    let comp = loadSaved();
    let previewEditedManually = false;

    function loadSaved() {
      const base = defaultState();
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return base;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return base;
        return {
          ...base,
          ...parsed,
          incidents: Array.isArray(parsed.incidents) && parsed.incidents.length
            ? parsed.incidents
            : base.incidents,
          history: Array.isArray(parsed.history) ? parsed.history.slice(0, 15) : [],
        };
      } catch {
        return base;
      }
    }

    function save() {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(comp));
      } catch {}
    }

    function el(id) {
      return document.getElementById(id);
    }

    function getAppState() {
      try {
        if (typeof state !== "undefined" && state) return state;
      } catch {}
      return window.state || null;
    }

    function resolveUserFirstName() {
      const s = getAppState();
      const full = String(s?.connections?.crm?.user?.name || "").trim();
      if (!full) return "";
      return full.split(/\s+/)[0] || full;
    }

    function generatePreviewText() {
      if (comp.mode === "login") {
        return formatLoginMessage({ name: comp.name, useBold: comp.useBold });
      }
      if (comp.mode === "logout") {
        return formatLogoutMessage({
          name: comp.name,
          hasFootages: comp.hasFootages,
          incidents: comp.incidents,
          vehicleSafe: comp.vehicleSafe,
          driverSafe: comp.driverSafe,
          passengerSafe: comp.passengerSafe,
          useBold: comp.useBold,
        });
      }
      return formatSupportMessage({
        preset: comp.supportPreset,
        client: comp.supClient,
        vehicle: comp.supVehicle,
        issue: comp.supIssue,
        incident: comp.supIncident,
        incidentTime: comp.supIncTime,
        locationNote: comp.supLoc,
        mapLink: comp.supMap,
        timings: comp.supTimings,
        contact: comp.supContact,
        mentions: comp.supMentions,
        closing: comp.supClosing,
        useBold: comp.useBold,
      });
    }

    function updatePreview({ force = false } = {}) {
      const out = el("comp-preview-output");
      if (!out) return;
      if (force || !previewEditedManually) {
        out.value = generatePreviewText();
      }
      const badge = el("comp-preview-edited-tag");
      if (badge) badge.classList.toggle("hidden", !previewEditedManually);
    }

    function renderIncidentRows() {
      const wrap = el("comp-incidents-list");
      if (!wrap) return;
      wrap.innerHTML = "";
      comp.incidents.forEach((row, idx) => {
        const card = document.createElement("div");
        card.className = "comp-incident-row";
        card.innerHTML = `
          <div class="comp-incident-head">
            <span class="eyebrow">Footage / Incident #${idx + 1}</span>
            ${comp.incidents.length > 1
              ? `<button type="button" class="link-btn comp-del-row" style="color:var(--red);">Remove</button>`
              : ""}
          </div>
          <div class="comp-incident-grid">
            <div class="field">
              <label>Client Name</label>
              <input class="input input-sm comp-inc-client" list="comp-clients-datalist" placeholder="e.g. CF-Del" value="${escapeAttr(row.client || "")}" />
            </div>
            <div class="field">
              <label>Vehicle No.</label>
              <input class="input input-sm comp-inc-veh" list="client-vehicle-datalist" placeholder="e.g. HR55AW1201" value="${escapeAttr(row.vehicle || "")}" />
            </div>
            <div class="field">
              <label>Status Tag</label>
              <input class="input input-sm comp-inc-tag" list="comp-tag-datalist" placeholder="SHARED (blank for none)" value="${escapeAttr(row.statusTag ?? "")}" />
            </div>
            <div class="field">
              <label>Request Time Window</label>
              <input class="input input-sm comp-inc-time" placeholder="e.g. 10:30 AM to 10:42 AM" value="${escapeAttr(row.time || "")}" />
            </div>
            <div class="field">
              <label>Date (DD/MM/YYYY)</label>
              <input class="input input-sm comp-inc-date" placeholder="e.g. ${escapeAttr(todayDdMmYyyy())}" value="${escapeAttr(row.date || "")}" />
            </div>
            <div class="field comp-inc-issue-wrap">
              <label>Nature of Incident / Issue</label>
              <input class="input input-sm comp-inc-issue" placeholder="e.g. Vehicle hit the car" value="${escapeAttr(row.issue || "")}" />
            </div>
          </div>
        `;
        const bindField = (cls, key) => {
          const inp = card.querySelector(`.${cls}`);
          if (!inp) return;
          inp.oninput = () => {
            comp.incidents[idx][key] = inp.value;
            previewEditedManually = false;
            save();
            updatePreview();
          };
        };
        bindField("comp-inc-client", "client");
        bindField("comp-inc-veh", "vehicle");
        bindField("comp-inc-tag", "statusTag");
        bindField("comp-inc-time", "time");
        bindField("comp-inc-date", "date");
        bindField("comp-inc-issue", "issue");
        const delBtn = card.querySelector(".comp-del-row");
        if (delBtn) {
          delBtn.onclick = () => {
            comp.incidents.splice(idx, 1);
            previewEditedManually = false;
            save();
            renderIncidentRows();
            updatePreview();
          };
        }
        wrap.appendChild(card);
      });
    }

    function syncPresetVisibility() {
      const cfg = PRESET_FIELD_CONFIG[comp.supportPreset] || PRESET_FIELD_CONFIG.device;
      el("comp-sup-incident-field")?.classList.toggle("hidden", !cfg.showIncident);
      el("comp-sup-inctime-field")?.classList.toggle("hidden", !cfg.showIncidentTime);
      el("comp-sup-map-field")?.classList.toggle("hidden", !cfg.showMapLink);
      el("comp-sup-timings-field")?.classList.toggle("hidden", !cfg.showTimings);
      if (el("comp-sup-issue-lbl")) el("comp-sup-issue-lbl").textContent = cfg.issueLabel;
      if (el("comp-sup-issue")) el("comp-sup-issue").placeholder = cfg.issuePlaceholder;
      if (el("comp-sup-loc-lbl")) el("comp-sup-loc-lbl").textContent = cfg.locLabel;
      if (el("comp-sup-loc")) el("comp-sup-loc").placeholder = cfg.locPlaceholder;
      if (cfg.timingsLabel && el("comp-sup-timings-lbl")) el("comp-sup-timings-lbl").textContent = cfg.timingsLabel;
      if (cfg.timingsPlaceholder && el("comp-sup-timings")) el("comp-sup-timings").placeholder = cfg.timingsPlaceholder;
      if (el("comp-sup-contact-lbl")) el("comp-sup-contact-lbl").textContent = cfg.contactLabel;
    }

    function syncMentionsChips() {
      const cur = comp.supMentions || "";
      document.querySelectorAll("#comp-mention-chips .chip").forEach((chip) => {
        const tag = chip.dataset.mention || "";
        chip.classList.toggle("active", Boolean(tag && cur.includes(tag)));
      });
    }

    function renderHistory() {
      const wrap = el("comp-history-list");
      const emptyEl = el("comp-history-empty");
      if (!wrap) return;
      wrap.innerHTML = "";
      const items = comp.history || [];
      if (emptyEl) emptyEl.classList.toggle("hidden", items.length > 0);
      items.forEach((item) => {
        const card = document.createElement("div");
        card.className = "comp-history-card";
        card.innerHTML = `
          <div class="comp-history-meta">
            <span class="tag">${escapeHtml(item.label || item.mode)}</span>
            <span class="muted text-xs">${escapeHtml(item.at || "")}</span>
            <div style="margin-left:auto;display:flex;gap:6px;">
              <button type="button" class="btn btn-ghost btn-sm comp-hist-load">Load</button>
              <button type="button" class="btn btn-primary btn-sm comp-hist-copy">Copy</button>
            </div>
          </div>
          <pre class="outbox-pre comp-hist-pre">${escapeHtml(item.text || "")}</pre>
        `;
        card.querySelector(".comp-hist-copy").onclick = () => window.copyToClipboard?.(item.text || "");
        card.querySelector(".comp-hist-load").onclick = () => {
          const out = el("comp-preview-output");
          if (out) {
            out.value = item.text || "";
            previewEditedManually = true;
            updatePreview();
          }
        };
        wrap.appendChild(card);
      });
    }

    function renderAll() {
      if (!comp.name) {
        const crmFirst = resolveUserFirstName();
        if (crmFirst) comp.name = crmFirst;
      }

      document.querySelectorAll("[data-compmode]").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.compmode === comp.mode);
      });
      el("comp-section-cc")?.classList.toggle("hidden", comp.mode === "support");
      el("comp-section-logout-fields")?.classList.toggle("hidden", comp.mode !== "logout");
      el("comp-section-support")?.classList.toggle("hidden", comp.mode !== "support");
      el("comp-footages-wrap")?.classList.toggle("hidden", comp.mode !== "logout" || !comp.hasFootages);

      if (el("comp-bold-toggle")) el("comp-bold-toggle").checked = Boolean(comp.useBold);
      if (el("comp-cc-name")) el("comp-cc-name").value = comp.name || "";
      document.querySelectorAll("[data-compfoot]").forEach((btn) => {
        btn.classList.toggle("active", (btn.dataset.compfoot === "yes") === Boolean(comp.hasFootages));
      });
      if (el("comp-safe-vehicle")) el("comp-safe-vehicle").value = comp.vehicleSafe || "Nil";
      if (el("comp-safe-driver")) el("comp-safe-driver").value = comp.driverSafe || "Nil";
      if (el("comp-safe-passenger")) el("comp-safe-passenger").value = comp.passengerSafe || "Nil";

      document.querySelectorAll("[data-suppreset]").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.suppreset === comp.supportPreset);
      });
      if (el("comp-sup-client")) el("comp-sup-client").value = comp.supClient || "";
      if (el("comp-sup-vehicle")) el("comp-sup-vehicle").value = comp.supVehicle || "";
      if (el("comp-sup-issue")) el("comp-sup-issue").value = comp.supIssue || "";
      if (el("comp-sup-incident")) el("comp-sup-incident").value = comp.supIncident || "";
      if (el("comp-sup-inctime")) el("comp-sup-inctime").value = comp.supIncTime || "";
      if (el("comp-sup-loc")) el("comp-sup-loc").value = comp.supLoc || "";
      if (el("comp-sup-map")) el("comp-sup-map").value = comp.supMap || "";
      if (el("comp-sup-timings")) el("comp-sup-timings").value = comp.supTimings || "";
      if (el("comp-sup-contact")) el("comp-sup-contact").value = comp.supContact || "";
      if (el("comp-sup-mentions")) el("comp-sup-mentions").value = comp.supMentions || "";
      if (el("comp-sup-closing")) el("comp-sup-closing").value = comp.supClosing || "";
      if (el("comp-wa-target")) {
        el("comp-wa-target").value = comp.mode === "support" ? (comp.waGroupSupport || "") : (comp.waGroupCc || "");
      }

      syncPresetVisibility();
      syncMentionsChips();
      renderIncidentRows();
      renderHistory();
      updatePreview({ force: true });
    }

    function populateClientsDatalist() {
      const dl = el("comp-clients-datalist");
      if (!dl) return;
      const s = getAppState();
      const names = new Set();
      (s?.clients || []).forEach((c) => {
        if (c?.client) names.add(c.client);
      });
      if (s?.activeClient) names.add(s.activeClient);
      dl.innerHTML = Array.from(names)
        .sort()
        .map((n) => `<option value="${escapeAttr(n)}"></option>`)
        .join("");
    }

    function pullFromActiveContext() {
      const s = getAppState();
      if (!s) return;
      const activeClient = s.activeClient || "";
      const alerts = typeof window.getFilteredAlerts === "function" ? window.getFilteredAlerts() : (s.overview?.alerts || []);
      const curAlert = alerts[s.deckIndex] || alerts[0] || null;
      const veh = curAlert?.vehicle_number || s.overview?.live_status?.vehicles?.[0]?.plate_number || "";
      const issueTxt = curAlert?.alert_label || "";
      const locTxt = curAlert?.location && curAlert.location !== "Location unavailable" ? curAlert.location : "";
      const timeTxt = curAlert?.incident_time || "";

      if (comp.mode === "support") {
        if (activeClient) comp.supClient = activeClient;
        if (veh) comp.supVehicle = veh;
        if (issueTxt && !comp.supIssue) comp.supIssue = issueTxt;
        if (locTxt && !comp.supLoc) comp.supLoc = locTxt;
        if (timeTxt && !comp.supIncTime) comp.supIncTime = timeTxt;
      } else {
        comp.mode = "logout";
        comp.hasFootages = true;
        const first = comp.incidents[0] || { client: "", vehicle: "", statusTag: "SHARED", time: "", date: todayDdMmYyyy(), issue: "" };
        if (activeClient) first.client = activeClient;
        if (veh) first.vehicle = veh;
        if (issueTxt && !first.issue) first.issue = issueTxt;
        if (timeTxt && !first.time) first.time = timeTxt;
        if (!first.date) first.date = todayDdMmYyyy();
        comp.incidents[0] = first;
      }
      previewEditedManually = false;
      save();
      renderAll();
      window.toast?.("Filled from active Fleet Swipe context");
    }

    function recordHistory(text) {
      const clean = String(text || "").trim();
      if (!clean) return;
      const label = comp.mode === "login"
        ? "CC Sign-in"
        : comp.mode === "logout"
          ? (comp.hasFootages ? "CC Logout (Footages)" : "CC Logout (Nil)")
          : `Support (${comp.supportPreset})`;
      const at = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      const prev = comp.history || [];
      if (prev[0]?.text === clean) return;
      comp.history = [{ label, at, text: clean }, ...prev].slice(0, 15);
      save();
      renderHistory();
    }

    function openModal(initialMode = null) {
      if (initialMode && ["login", "logout", "support"].includes(initialMode)) {
        comp.mode = initialMode;
      }
      previewEditedManually = false;
      populateClientsDatalist();
      renderAll();
      const modal = el("modal-composer");
      if (!modal) return;
      modal.classList.remove("hidden");
      const closeBtn = modal.querySelector("[data-close]");
      closeBtn?.focus();
    }

    function bindEvents() {
      document.querySelectorAll("[data-compmode]").forEach((btn) => {
        btn.onclick = () => {
          comp.mode = btn.dataset.compmode || "logout";
          previewEditedManually = false;
          save();
          renderAll();
        };
      });

      document.querySelectorAll("[data-compfoot]").forEach((btn) => {
        btn.onclick = () => {
          comp.hasFootages = btn.dataset.compfoot === "yes";
          previewEditedManually = false;
          save();
          renderAll();
        };
      });

      document.querySelectorAll("[data-suppreset]").forEach((btn) => {
        btn.onclick = () => {
          const next = btn.dataset.suppreset || "device";
          const prevCfg = PRESET_FIELD_CONFIG[comp.supportPreset];
          const nextCfg = PRESET_FIELD_CONFIG[next];
          if (prevCfg && nextCfg && (!comp.supClosing || comp.supClosing === prevCfg.closingDefault)) {
            comp.supClosing = nextCfg.closingDefault;
          }
          if (next === "offline_parking" && !comp.supLoc) {
            comp.supLoc = `Today (${todayDdMmYyyy()}) -`;
          }
          comp.supportPreset = next;
          previewEditedManually = false;
          save();
          renderAll();
        };
      });

      const bindSimple = (id, key) => {
        const node = el(id);
        if (!node) return;
        node.oninput = () => {
          comp[key] = node.value;
          previewEditedManually = false;
          save();
          updatePreview();
        };
      };
      bindSimple("comp-cc-name", "name");
      bindSimple("comp-safe-vehicle", "vehicleSafe");
      bindSimple("comp-safe-driver", "driverSafe");
      bindSimple("comp-safe-passenger", "passengerSafe");
      bindSimple("comp-sup-client", "supClient");
      bindSimple("comp-sup-vehicle", "supVehicle");
      bindSimple("comp-sup-issue", "supIssue");
      bindSimple("comp-sup-incident", "supIncident");
      bindSimple("comp-sup-inctime", "supIncTime");
      bindSimple("comp-sup-loc", "supLoc");
      bindSimple("comp-sup-map", "supMap");
      bindSimple("comp-sup-timings", "supTimings");
      bindSimple("comp-sup-contact", "supContact");
      bindSimple("comp-sup-closing", "supClosing");

      if (el("comp-sup-mentions")) {
        el("comp-sup-mentions").oninput = () => {
          comp.supMentions = el("comp-sup-mentions").value;
          previewEditedManually = false;
          save();
          syncMentionsChips();
          updatePreview();
        };
      }

      document.querySelectorAll("#comp-mention-chips .chip").forEach((chip) => {
        chip.onclick = () => {
          const tag = chip.dataset.mention || "";
          if (!tag) return;
          const cur = comp.supMentions || "";
          if (cur.includes(tag)) {
            comp.supMentions = cur.split(tag).join(" ").replace(/\s+/g, " ").trim();
          } else {
            comp.supMentions = cur ? `${cur.trim()} ${tag}` : tag;
          }
          previewEditedManually = false;
          save();
          if (el("comp-sup-mentions")) el("comp-sup-mentions").value = comp.supMentions;
          syncMentionsChips();
          updatePreview();
        };
      });

      if (el("comp-bold-toggle")) {
        el("comp-bold-toggle").onchange = () => {
          comp.useBold = el("comp-bold-toggle").checked;
          previewEditedManually = false;
          save();
          updatePreview();
        };
      }

      if (el("comp-btn-add-incident")) {
        el("comp-btn-add-incident").onclick = () => {
          comp.hasFootages = true;
          comp.incidents.push({ client: "", vehicle: "", statusTag: "SHARED", time: "", date: todayDdMmYyyy(), issue: "" });
          previewEditedManually = false;
          save();
          renderAll();
        };
      }

      if (el("comp-btn-reset-nil")) {
        el("comp-btn-reset-nil").onclick = () => {
          comp.hasFootages = false;
          comp.vehicleSafe = "Nil";
          comp.driverSafe = "Nil";
          comp.passengerSafe = "Nil";
          previewEditedManually = false;
          save();
          renderAll();
        };
      }

      if (el("comp-btn-pull-context")) {
        el("comp-btn-pull-context").onclick = pullFromActiveContext;
      }

      if (el("comp-preview-output")) {
        el("comp-preview-output").oninput = () => {
          previewEditedManually = true;
          el("comp-preview-edited-tag")?.classList.remove("hidden");
        };
      }

      if (el("comp-btn-regenerate")) {
        el("comp-btn-regenerate").onclick = () => {
          previewEditedManually = false;
          updatePreview({ force: true });
        };
      }

      if (el("comp-btn-copy")) {
        el("comp-btn-copy").onclick = async () => {
          const text = el("comp-preview-output")?.value || "";
          if (!text.trim()) return;
          recordHistory(text);
          await window.copyToClipboard?.(text);
        };
      }

      if (el("comp-btn-save-log")) {
        el("comp-btn-save-log").onclick = () => {
          const text = el("comp-preview-output")?.value || "";
          if (!text.trim()) return;
          recordHistory(text);
          window.toast?.("Saved to recent message log");
        };
      }

      if (el("comp-btn-clear-history")) {
        el("comp-btn-clear-history").onclick = () => {
          comp.history = [];
          save();
          renderHistory();
        };
      }

      if (el("comp-wa-target")) {
        el("comp-wa-target").oninput = () => {
          if (comp.mode === "support") comp.waGroupSupport = el("comp-wa-target").value;
          else comp.waGroupCc = el("comp-wa-target").value;
          save();
        };
      }

      if (el("comp-btn-send-wa")) {
        el("comp-btn-send-wa").onclick = async () => {
          const text = (el("comp-preview-output")?.value || "").trim();
          const target = (el("comp-wa-target")?.value || "").trim();
          if (!text) return window.toast?.("Message is empty", "warn");
          if (!target) {
            window.toast?.("Enter exact WhatsApp group name or invite link to send directly, or use Copy Message.", "warn");
            el("comp-wa-target")?.focus();
            return;
          }
          if (typeof window.sendComposerWhatsApp !== "function") {
            return window.toast?.("WhatsApp sender unavailable — use Copy Message to paste in WhatsApp.", "warn");
          }
          const btn = el("comp-btn-send-wa");
          const prevLabel = btn.textContent;
          btn.disabled = true;
          btn.textContent = "Sending...";
          try {
            const res = await window.sendComposerWhatsApp({ target, text });
            if (res && !res.duplicateBlocked && !res.busy) {
              recordHistory(text);
            }
          } catch (err) {
            window.toast?.(err?.message || "WhatsApp send failed", "err");
          } finally {
            btn.disabled = false;
            btn.textContent = prevLabel;
          }
        };
      }
    }

    return {
      open: openModal,
      bind: bindEvents,
      refreshUser: () => {
        if (!comp.name) {
          const first = resolveUserFirstName();
          if (first) {
            comp.name = first;
            save();
          }
        }
      },
    };
  }

  function escapeAttr(str) {
    return String(str ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function escapeHtml(str) {
    return escapeAttr(str);
  }

  globalThis.FleetMessageComposer = {
    SUPPORT_MENTION_PRESETS,
    todayDdMmYyyy,
    formatVideoRequestLine,
    formatLoginMessage,
    formatLogoutMessage,
    formatSupportMessage,
    createController,
  };
})();
