// CRM break controls + client-side Break Freeze (runs entirely in Fleet Swipe
// via the Chrome bridge, without modifying the CRM website).
// When Break Freeze is enabled and the user is inactive > 5 minutes, it ends
// any active break and repeatedly re-pushes the user's most recent CRM client
// update with a harmless notes toggle so the CRM updates its work timestamp.
(() => {
  const trigger = $("break-switch");
  const topFreezeBtn = $("break-freeze-toggle");
  const topFreezeLabel = $("break-freeze-label");
  const panel = $("break-panel");
  const close = $("break-close");
  const openManager = $("open-break-manager");
  const message = $("break-message");
  const refresh = $("break-refresh");
  const cancel = $("break-cancel");
  const pushNowBtn = $("break-push-now");
  const freezeBtn = $("break-freeze");
  const action = $("break-action");
  const confirmBtn = $("break-confirm");
  const freezeBox = $("break-freeze-box");
  const freezeStateEl = $("break-freeze-state");
  const freezeIdleEl = $("break-freeze-idle");
  const freezeInfoEl = $("break-freeze-info");
  const freezeLastEl = $("break-freeze-last");

  const STORAGE_KEY = "fleet_swipe_break_freeze_v1";
  const IDLE_PUSH_THRESHOLD_MS = 5 * 60 * 1000;
  const REPEAT_PUSH_INTERVAL_MS = 5 * 60 * 1000;
  const HEARTBEAT_INTERVAL_MS = 150 * 1000;
  const WORK_STALE_SAFETY_MS = 8.5 * 60 * 1000;
  const TICK_INTERVAL_MS = 15 * 1000;

  let current = null;
  let timer = null;
  let busy = false;
  let writing = false;
  let revision = 0;

  let keepAliveInFlight = false;
  let pendingWakeCheck = false;
  let lastUserInputAt = Date.now();
  let lastHeartbeatAt = 0;
  let lastCrmWorkAt = 0;
  let lastNoTargetCheckAt = 0;
  let tickWorker = null;
  let tickWorkerUrl = null;
  let fallbackTickTimer = null;
  let uiTimer = null;
  let lastBridgeWarnAt = 0;

  let freezeState = loadFreezeState();

  function defaultFreezeState() {
    return {
      enabled: false,
      empId: "",
      empKey: "",
      lastPushAt: 0,
      lastPushedClient: "",
      lastPushedHour: null,
      lastPushedAtText: "",
      pushCount: 0,
      breaksStoppedCount: 0,
      lastError: "",
      lastNote: "",
    };
  }

  function syncEmployeeIdentity() {
    const curId = String(state.connections?.crm?.user?.empId ?? "").trim();
    if (!curId) return;
    if (freezeState.empId && freezeState.empId !== curId) {
      freezeState = defaultFreezeState();
      freezeState.empId = curId;
      saveFreezeState();
      stopBackgroundTick();
    } else if (!freezeState.empId) {
      freezeState.empId = curId;
      saveFreezeState();
    }
  }

  function loadFreezeState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultFreezeState();
      const parsed = JSON.parse(raw);
      return { ...defaultFreezeState(), ...(parsed && typeof parsed === "object" ? parsed : {}) };
    } catch {
      return defaultFreezeState();
    }
  }

  function saveFreezeState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(freezeState));
    } catch {}
  }

  function canAccessReason() {
    if (state.settings?.data_source !== "live") {
      return "Switch to Live data to use CRM breaks and Break Freeze.";
    }
    if (state.settings?.dry_run !== false) {
      return "Turn off Dry run (enable Live writes) to talk to the CRM.";
    }
    if (!state.connections?.crm?.connected || state.connections.crm.via !== "chrome-bridge") {
      return "Sign in to the CRM and connect the Chrome bridge first.";
    }
    return null;
  }

  function checkAccess() {
    const reason = canAccessReason();
    if (reason) throw Error(reason);
  }

  async function crmBridge(path, method = "GET", body = null) {
    checkAccess();
    const reply = await bridgeFetch(path, method, body);
    if (!reply?.ok || !reply.data || reply.data.error) {
      if (reply?.status === 401) throw Error("Sign back in to the CRM, then refresh.");
      const err = Error(reply?.data?.error || reply?.error || "The CRM did not return a valid response.");
      err.status = reply?.status || 0;
      err.data = reply?.data || null;
      throw err;
    }
    return reply.data;
  }

  async function request(id, path, method = "GET", body = null) {
    if (!panel.open || id !== revision) throw Error("Break check canceled.");
    return crmBridge(path, method, body);
  }

  function employeeKey(user) {
    const id = String(user?.empId ?? "").trim();
    if (!id) throw Error("Could not verify the signed-in CRM employee.");
    return JSON.stringify([id, user.sid || ""]);
  }

  async function verifyEmployee(scopeCheck = null) {
    const { user } = await crmBridge("/api/auth/me");
    if (scopeCheck) scopeCheck();
    const key = employeeKey(user);
    if (key !== employeeKey(state.connections.crm.user)) {
      throw Error("The CRM account changed. Reconnect Fleet Swipe before continuing.");
    }
    return { key, name: user.name || String(user.empId) };
  }

  async function employee(id) {
    return verifyEmployee(() => {
      if (!panel.open || id !== revision) throw Error("Break check canceled.");
    });
  }

  // CRM dates are DD/MM/YYYY operating days. Early hours (00–06 IST)
  // belong to the next calendar date, also on computers outside India.
  function startMillis(date, time) {
    const d = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(date || "").trim());
    const t = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?\s*(am|pm)?$/i.exec(String(time || "").trim());
    if (!d || !t || +t[1] > 23 || (t[4] && (+t[1] < 1 || +t[1] > 12))) return NaN;
    const h = t[4] ? +t[1] % 12 + (/pm/i.test(t[4]) ? 12 : 0) : +t[1];
    const sec = t[3] ? +t[3] : 0;
    const day = new Date(Date.UTC(+d[3], +d[2] - 1, +d[1]));
    if (day.getUTCDate() !== +d[1] || day.getUTCMonth() !== +d[2] - 1) return NaN;
    return day.getTime() + (((h < 7 ? h + 24 : h) * 60 + +t[2] - 330) * 60 + sec) * 1000;
  }

  function formatMmSs(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hrs > 0) return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }

  function formatSlotShort(hour) {
    if (!Number.isInteger(hour)) return "";
    const h12 = hour % 12 === 0 ? 12 : hour % 12;
    const ap = hour >= 12 ? "PM" : "AM";
    return `${h12}:00 ${ap}`;
  }

  function makeRequestId() {
    try {
      if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    } catch {}
    return `ka_${Date.now()}_${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 6)}`;
  }

  // CRM's /api/crm/update skips updating the row timestamp when all fields match
  // the existing row byte-for-byte. Toggling a trailing space on `notes` keeps
  // every metric untouched while ensuring rowMatchesSave() is false so updatedAt moves.
  function nextKeepAliveNotes(raw) {
    const text = String(raw ?? "");
    if (text === "") return " ";
    if (/\s$/.test(text)) return text.replace(/\s+$/, "");
    return text + " ";
  }

  // Safety fallback if Google Sheets ever trims trailing whitespace on read.
  function fallbackKeepAliveNotes(raw) {
    const trimmed = String(raw ?? "").trimEnd();
    if (trimmed === "·") return "";
    if (trimmed.endsWith(" ·")) return trimmed.slice(0, -2).trimEnd();
    if (trimmed.endsWith("·")) return trimmed.slice(0, -1).trimEnd();
    return trimmed ? `${trimmed} ·` : "·";
  }

  function selectLastFilledClient(myDay, avoidMatch = null) {
    const timeline = Array.isArray(myDay?.timeline) ? myDay.timeline : [];
    const shiftDate = myDay?.date || "";
    const candidates = [];

    timeline.forEach((entry, tIdx) => {
      if (!entry || entry.isOnLeave || entry.isCustom || !Number.isInteger(entry.hour)) return;
      for (const c of entry.clients || []) {
        if (!c || c.isCustom) continue;
        const status = String(c.status || "").trim();
        if (!status && !c.filled) continue;
        const updatedAt = String(c.updatedAt || "").trim();
        const ms = updatedAt ? startMillis(shiftDate, updatedAt) : NaN;
        candidates.push({
          client: String(c.client || "").trim(),
          hour: entry.hour,
          status,
          liveVehicles: c.liveVehicles ?? "0",
          misalignVehicles: c.misalignVehicles ?? "",
          alertCount: c.alertCount ?? "0",
          fatigue: String(c.fatigue || "No").trim().toLowerCase() === "yes" ? "Yes" : "No",
          fatigueCount: c.fatigueCount ?? "",
          notes: c.notes ?? "",
          updatedAt,
          updatedAtMs: Number.isFinite(ms) ? ms : 0,
          savePermit: c.savePermit || null,
          isCurrentHour: entry.state === "current",
          order: tIdx,
        });
      }
    });

    const valid = candidates.filter((c) => c.client && c.status);
    if (!valid.length) return null;

    valid.sort((a, b) => {
      if (b.updatedAtMs !== a.updatedAtMs) return b.updatedAtMs - a.updatedAtMs;
      if (a.isCurrentHour !== b.isCurrentHour) return a.isCurrentHour ? -1 : 1;
      return b.order - a.order;
    });

    if (avoidMatch && valid.length > 1) {
      const alt = valid.find((c) => !(c.client === avoidMatch.client && c.hour === avoidMatch.hour));
      if (alt) return alt;
    }
    return valid[0];
  }

  function currentOpenReviewTarget() {
    const modal = $("modal-crm-review");
    if (!modal || modal.classList.contains("hidden") || !state.reviewContext) return null;
    return { client: state.reviewContext.client, hour: state.reviewContext.hour };
  }

  function syncPermitsFromSave(target, savePermit) {
    if (!savePermit || !target) return;
    if (state.crmSavePermits) {
      state.crmSavePermits[`${target.hour}|${target.client}`] = savePermit;
    }
    if (state.reviewContext &&
        state.reviewContext.client === target.client &&
        state.reviewContext.hour === target.hour) {
      state.reviewContext.permit = savePermit;
    }
  }

  async function postCrmRepush(target, notesVal, permitOverride = null) {
    const permit = permitOverride || target.savePermit;
    const body = {
      client: target.client,
      slot: target.hour,
      liveVehicles: String(target.liveVehicles ?? "0").trim() || "0",
      status: target.status,
      misalignVehicles: String(target.misalignVehicles ?? "").trim(),
      alertCount: String(target.alertCount ?? "0").trim() || "0",
      fatigue: target.fatigue === "Yes" ? "Yes" : "No",
      fatigueCount: target.fatigue === "Yes" ? String(target.fatigueCount ?? "").trim() : "",
      notes: String(notesVal ?? ""),
      ...(permit?.token ? {
        requestId: makeRequestId(),
        saveToken: permit.token,
        recordVersion: permit.recordVersion,
      } : {}),
    };
    const reply = await bridgeFetch("/api/crm/update", "POST", body);
    return reply;
  }

  async function answerActivityPromptIfDue(status, idleMs) {
    if (!status?.workPrompt?.due) return false;
    const answer = (Array.isArray(status.activityAnswers) && status.activityAnswers[0]) || "Footage request checking";
    const quietMinutes = status.workPrompt.quietMinutes ?? Math.max(1, Math.round(idleMs / 60000));
    await crmBridge("/api/break/activity-check", "POST", { answer, quietMinutes });
    return true;
  }

  async function stopActiveBreakIfNeeded() {
    const res = await crmBridge("/api/break/end", "POST");
    if (!res?.success) throw Error("CRM did not confirm ending the active break.");
    freezeState.breaksStoppedCount = (freezeState.breaksStoppedCount || 0) + 1;
    saveFreezeState();
    return res;
  }

  async function withKeepAliveLock(fn) {
    if (keepAliveInFlight) return { busy: true };
    keepAliveInFlight = true;
    try {
      if (navigator.locks?.request) {
        return await navigator.locks.request("fleet-swipe-crm-keepalive", { ifAvailable: true }, async (lock) => {
          if (!lock) return { lockedElsewhere: true };
          return fn();
        });
      }
      return await fn();
    } finally {
      keepAliveInFlight = false;
    }
  }

  async function runKeepAliveCycle({ forcePush = false, reason = "idle_5m", syncOnly = false } = {}) {
    return withKeepAliveLock(async () => {
      checkAccess();
      const user = await verifyEmployee();
      freezeState.empId = String(state.connections?.crm?.user?.empId ?? "").trim();
      freezeState.empKey = user.key;

      const [shift, status] = await Promise.all([
        crmBridge("/api/shift/status"),
        crmBridge("/api/break/status?activeAgoMs=0"),
      ]);
      lastHeartbeatAt = Date.now();

      if (shift.status !== "active") {
        freezeState.enabled = false;
        freezeState.lastError = "";
        freezeState.lastNote = shift.status === "ended"
          ? "Shift ended in CRM — break freeze turned off."
          : "Shift has not started in CRM — start shift first.";
        saveFreezeState();
        stopBackgroundTick();
        renderFreezeUI();
        return { ok: false, shiftStatus: shift.status, reason: freezeState.lastNote };
      }

      let stoppedBreak = false;
      if (status.onBreak) {
        await stopActiveBreakIfNeeded();
        stoppedBreak = true;
      }

      const idleMs = Math.max(0, Date.now() - lastUserInputAt);
      if (status.workPrompt?.due) {
        await answerActivityPromptIfDue(status, idleMs).catch(() => {});
      }

      const myDay = await crmBridge("/api/dashboard/my-day");
      const target = selectLastFilledClient(myDay, currentOpenReviewTarget());

      if (target) {
        if (target.updatedAtMs > 0) {
          lastCrmWorkAt = Math.max(lastCrmWorkAt, target.updatedAtMs);
        }
        if (!freezeState.lastPushedClient) {
          freezeState.lastPushedClient = target.client;
          freezeState.lastPushedHour = target.hour;
          freezeState.lastPushedAtText = target.updatedAt;
        }
      }

      if (syncOnly) {
        freezeState.lastError = "";
        freezeState.lastNote = stoppedBreak
          ? "Active break stopped. Break freeze is monitoring."
          : target
            ? `Monitoring · will auto-push ${target.client} (${formatSlotShort(target.hour)}) if inactive > 5m.`
            : "Monitoring · heartbeat active (update 1 client to enable auto-repush).";
        saveFreezeState();
        renderFreezeUI();
        return { ok: true, stoppedBreak, target };
      }

      if (!target) {
        lastNoTargetCheckAt = Date.now();
        // User hasn't updated any client yet today. If approaching 10m idle and possibly
        // on Break_Watchlist, record an activity check as safety net so no auto-break opens.
        if (forcePush || idleMs >= 7.5 * 60 * 1000) {
          const answer = (Array.isArray(status.activityAnswers) && status.activityAnswers[0]) || "Footage request checking";
          await crmBridge("/api/break/activity-check", "POST", {
            answer,
            quietMinutes: Math.max(1, Math.round(idleMs / 60000)),
          });
          freezeState.lastPushAt = Date.now();
          freezeState.lastError = "";
          freezeState.lastNote = "No client updated yet — sent CRM activity keep-alive.";
          saveFreezeState();
          renderFreezeUI();
          return { ok: true, stoppedBreak, activityFallback: true };
        }
        freezeState.lastError = "";
        freezeState.lastNote = "No client updated yet today — CRM heartbeat kept alive.";
        saveFreezeState();
        renderFreezeUI();
        return { ok: true, stoppedBreak, noTarget: true };
      }

      const crmWorkAgeMs = target.updatedAtMs > 0 ? Math.max(0, Date.now() - target.updatedAtMs) : Infinity;
      if (!forcePush && reason === "idle_5m" && crmWorkAgeMs < IDLE_PUSH_THRESHOLD_MS) {
        freezeState.lastError = "";
        freezeState.lastNote = `CRM already updated recently (${target.client} at ${target.updatedAt}) — waiting until 5m quiet.`;
        saveFreezeState();
        renderFreezeUI();
        return { ok: true, stoppedBreak, skippedRecentWork: true, target };
      }

      let activeTarget = target;
      let reply = await postCrmRepush(activeTarget, nextKeepAliveNotes(activeTarget.notes));
      if (!reply?.ok && reply?.status === 409 && reply?.data?.refreshRequired) {
        const refreshedDay = await crmBridge("/api/dashboard/my-day");
        const refreshedTarget = selectLastFilledClient(refreshedDay, currentOpenReviewTarget());
        if (refreshedTarget) {
          activeTarget = refreshedTarget;
          reply = await postCrmRepush(activeTarget, nextKeepAliveNotes(activeTarget.notes));
        }
      }

      if (!reply?.ok || !reply?.data?.success) {
        throw Error(reply?.data?.error || reply?.error || `CRM update failed (${reply?.status || 0})`);
      }

      let finalData = reply.data;
      if (finalData.unchanged) {
        const fallbackNotes = fallbackKeepAliveNotes(activeTarget.notes);
        const retryReply = await postCrmRepush(activeTarget, fallbackNotes, finalData.savePermit || activeTarget.savePermit);
        if (!retryReply?.ok || !retryReply?.data?.success) {
          throw Error(retryReply?.data?.error || retryReply?.error || "CRM re-push fallback failed.");
        }
        finalData = retryReply.data;
        if (finalData.unchanged) {
          throw Error("CRM returned unchanged=true on re-push; timestamp did not advance.");
        }
      }

      syncPermitsFromSave(activeTarget, finalData.savePermit);
      const nowMs = Date.now();
      lastCrmWorkAt = nowMs;
      freezeState.lastPushAt = nowMs;
      freezeState.lastPushedClient = activeTarget.client;
      freezeState.lastPushedHour = activeTarget.hour;
      freezeState.lastPushedAtText = finalData.updatedAt || "";
      freezeState.pushCount = (freezeState.pushCount || 0) + 1;
      freezeState.lastError = "";
      freezeState.lastNote = `${stoppedBreak ? "Stopped active break & pushed" : "Pushed"} ${activeTarget.client} (${formatSlotShort(activeTarget.hour)}) at ${finalData.updatedAt || "now"}.`;
      saveFreezeState();
      renderFreezeUI();
      return { ok: true, stoppedBreak, target: activeTarget, updatedAt: finalData.updatedAt };
    });
  }

  async function runLightweightHeartbeat() {
    return withKeepAliveLock(async () => {
      checkAccess();
      await verifyEmployee();
      const [shift, status] = await Promise.all([
        crmBridge("/api/shift/status"),
        crmBridge("/api/break/status?activeAgoMs=0"),
      ]);
      lastHeartbeatAt = Date.now();

      if (shift.status !== "active") {
        freezeState.enabled = false;
        freezeState.lastNote = shift.status === "ended"
          ? "Shift ended in CRM — break freeze turned off."
          : "Shift not active in CRM — break freeze paused.";
        saveFreezeState();
        stopBackgroundTick();
        renderFreezeUI();
        return;
      }

      if (status.onBreak) {
        await stopActiveBreakIfNeeded();
        freezeState.lastNote = "Stopped active CRM break automatically.";
      }
      if (status.workPrompt?.due) {
        await answerActivityPromptIfDue(status, Date.now() - lastUserInputAt).catch(() => {});
      }
      freezeState.lastError = "";
      saveFreezeState();
      renderFreezeUI();
    });
  }

  async function evaluateKeepAliveTick(fromWake = false) {
    const latest = loadFreezeState();
    if (latest.lastPushAt > freezeState.lastPushAt) {
      freezeState.lastPushAt = latest.lastPushAt;
      freezeState.lastPushedClient = latest.lastPushedClient;
      freezeState.lastPushedHour = latest.lastPushedHour;
      freezeState.lastPushedAtText = latest.lastPushedAtText;
      freezeState.pushCount = Math.max(freezeState.pushCount || 0, latest.pushCount || 0);
    }
    if (!freezeState.enabled) return;
    if (canAccessReason() || state.crmSaving) {
      renderFreezeUI();
      return;
    }
    if (keepAliveInFlight) {
      if (fromWake) pendingWakeCheck = true;
      return;
    }

    const now = Date.now();
    const idleMs = now - lastUserInputAt;
    const sinceLastPush = now - (freezeState.lastPushAt || 0);
    const sinceLastCrmWork = now - Math.max(lastCrmWorkAt || 0, freezeState.lastPushAt || 0);
    const sinceLastHeartbeat = now - lastHeartbeatAt;
    const sinceNoTarget = now - lastNoTargetCheckAt;

    try {
      if (idleMs >= IDLE_PUSH_THRESHOLD_MS && sinceLastPush >= REPEAT_PUSH_INTERVAL_MS &&
          (lastCrmWorkAt > 0 || idleMs >= 7.5 * 60 * 1000 || sinceNoTarget >= 120000)) {
        const res = await runKeepAliveCycle({ forcePush: false, reason: "idle_5m" });
        if (res?.ok && !res.busy && !res.lockedElsewhere && !res.skippedRecentWork && panel.open) {
          load();
        }
      } else if (sinceLastCrmWork >= WORK_STALE_SAFETY_MS && sinceLastPush >= REPEAT_PUSH_INTERVAL_MS &&
                 (lastCrmWorkAt > 0 || sinceNoTarget >= 120000)) {
        const res = await runKeepAliveCycle({ forcePush: false, reason: "work_stale" });
        if (res?.ok && !res.busy && !res.lockedElsewhere && panel.open) {
          load();
        }
      } else if (sinceLastHeartbeat >= HEARTBEAT_INTERVAL_MS) {
        await runLightweightHeartbeat();
      }
    } catch (err) {
      freezeState.lastError = err.message || "CRM keep-alive check failed.";
      saveFreezeState();
      renderFreezeUI();
      if (/account changed|Sign back in/i.test(freezeState.lastError) && Date.now() - lastBridgeWarnAt > 60000) {
        lastBridgeWarnAt = Date.now();
        if (typeof toast === "function") toast(freezeState.lastError, "warn");
      }
    } finally {
      if (pendingWakeCheck) {
        pendingWakeCheck = false;
        setTimeout(() => { evaluateKeepAliveTick(false); }, 30);
      }
    }
  }

  function startBackgroundTick() {
    if (!tickWorker && typeof Worker === "function" && typeof Blob === "function") {
      try {
        const code = `setInterval(() => postMessage("tick"), ${TICK_INTERVAL_MS});`;
        tickWorkerUrl = URL.createObjectURL(new Blob([code], { type: "application/javascript" }));
        tickWorker = new Worker(tickWorkerUrl);
        tickWorker.onmessage = () => { evaluateKeepAliveTick(); };
      } catch {
        tickWorker = null;
      }
    }
    if (!fallbackTickTimer) {
      fallbackTickTimer = setInterval(() => { evaluateKeepAliveTick(); }, TICK_INTERVAL_MS);
    }
    if (!uiTimer) {
      uiTimer = setInterval(() => { renderFreezeUI(); }, 1000);
    }
  }

  function stopBackgroundTick() {
    if (tickWorker) {
      try { tickWorker.terminate(); } catch {}
      tickWorker = null;
    }
    if (tickWorkerUrl) {
      try { URL.revokeObjectURL(tickWorkerUrl); } catch {}
      tickWorkerUrl = null;
    }
    if (fallbackTickTimer) {
      clearInterval(fallbackTickTimer);
      fallbackTickTimer = null;
    }
    if (uiTimer) {
      clearInterval(uiTimer);
      uiTimer = null;
    }
  }

  function renderFreezeUI() {
    const reason = canAccessReason();
    const enabled = !!freezeState.enabled;
    const paused = enabled && !!reason;
    const idleMs = Math.max(0, Date.now() - lastUserInputAt);
    const overThreshold = idleMs >= IDLE_PUSH_THRESHOLD_MS;

    if (topFreezeBtn && topFreezeLabel) {
      topFreezeBtn.setAttribute("aria-pressed", String(enabled));
      topFreezeBtn.classList.toggle("paused", paused);
      if (!enabled) {
        topFreezeLabel.textContent = "Freeze break";
        topFreezeBtn.title = "Stop active CRM break and auto-repush your last client update every 5 min while inactive";
      } else if (paused) {
        topFreezeLabel.textContent = "Freeze paused";
        topFreezeBtn.title = reason;
      } else if (overThreshold) {
        topFreezeLabel.textContent = "Freeze ON · Auto-push";
        topFreezeBtn.title = freezeState.lastNote || "Inactive > 5 min — auto-repushing last CRM update every 5 min";
      } else {
        topFreezeLabel.textContent = `Freeze ON · ${formatMmSs(idleMs)}`;
        topFreezeBtn.title = `Active · auto-pushes after 5m idle (${formatMmSs(IDLE_PUSH_THRESHOLD_MS - idleMs)} left)`;
      }
    }

    if (freezeBox) {
      freezeBox.classList.toggle("active", enabled && !paused);
    }
    if (freezeStateEl) {
      freezeStateEl.textContent = !enabled
        ? "Break freeze off"
        : paused
          ? "Break freeze paused"
          : overThreshold
            ? "Break freeze ON · Auto-pushing (>5m idle)"
            : "Break freeze ON · Monitoring";
    }
    if (freezeIdleEl) {
      freezeIdleEl.className = `tag ${!enabled ? "tag-muted" : paused ? "tag-amber" : "tag-green"}`;
      if (!enabled) {
        freezeIdleEl.textContent = `Idle ${formatMmSs(idleMs)}`;
      } else if (overThreshold) {
        const untilNext = Math.max(0, REPEAT_PUSH_INTERVAL_MS - (Date.now() - (freezeState.lastPushAt || 0)));
        freezeIdleEl.textContent = `Idle ${formatMmSs(idleMs)} · next ${formatMmSs(untilNext)}`;
      } else {
        freezeIdleEl.textContent = `Idle ${formatMmSs(idleMs)} / 05:00`;
      }
    }
    if (freezeInfoEl) {
      freezeInfoEl.textContent = paused
        ? reason
        : freezeState.lastError
          ? `Warning: ${freezeState.lastError}`
          : freezeState.lastNote || "When ON, stops any active break and automatically re-pushes your last CRM client update every 5 minutes while you are inactive.";
    }
    if (freezeLastEl) {
      const parts = [];
      if (freezeState.lastPushedClient) {
        const slotTxt = Number.isInteger(freezeState.lastPushedHour) ? ` (${formatSlotShort(freezeState.lastPushedHour)})` : "";
        parts.push(`Last client: ${freezeState.lastPushedClient}${slotTxt}`);
      }
      if (freezeState.lastPushedAtText) parts.push(`CRM time: ${freezeState.lastPushedAtText}`);
      if (freezeState.pushCount) parts.push(`Auto-pushes: ${freezeState.pushCount}`);
      if (freezeState.breaksStoppedCount) parts.push(`Breaks stopped: ${freezeState.breaksStoppedCount}`);
      freezeLastEl.textContent = parts.join(" · ");
    }

    const inDialogConfirm = panel.open && (busy || !confirmBtn.classList.contains("hidden"));
    if (freezeBtn) {
      freezeBtn.textContent = enabled ? "Stop freeze" : (current?.status?.onBreak ? "Stop break & freeze" : "Freeze breaks");
      freezeBtn.classList.toggle("hidden", inDialogConfirm || !!reason || (current && current.shift?.status !== "active" && !current.status?.onBreak && !enabled));
    }
    if (pushNowBtn) {
      pushNowBtn.classList.toggle("hidden", inDialogConfirm || !!reason || (current && current.shift?.status !== "active" && !current.status?.onBreak));
    }
  }

  async function toggleFreeze(source = "topbar") {
    const turningOn = !freezeState.enabled;
    if (turningOn) {
      const reason = canAccessReason();
      if (reason) {
        if (typeof toast === "function") toast(reason, "warn");
        if (panel.open) message.textContent = reason;
        return;
      }
      lastUserInputAt = Date.now();
      freezeState.enabled = true;
      freezeState.lastError = "";
      freezeState.lastNote = "Activating break freeze and checking CRM…";
      saveFreezeState();
      startBackgroundTick();
      renderFreezeUI();
      try {
        const res = await runKeepAliveCycle({ syncOnly: true });
        if (res?.ok) {
          if (typeof toast === "function") {
            toast(res.stoppedBreak
              ? "Active CRM break stopped! Break freeze is ON."
              : "Break freeze ON — will re-push your last update if inactive > 5 min.");
          }
          if (panel.open) load();
        } else if (res?.reason && typeof toast === "function") {
          toast(res.reason, "warn");
        }
      } catch (err) {
        freezeState.lastError = err.message || "Could not verify CRM status.";
        saveFreezeState();
        renderFreezeUI();
        if (typeof toast === "function") toast(freezeState.lastError, "err");
      }
    } else {
      freezeState.enabled = false;
      freezeState.lastError = "";
      freezeState.lastNote = "Break freeze turned off.";
      saveFreezeState();
      stopBackgroundTick();
      renderFreezeUI();
      if (typeof toast === "function") toast("Break freeze turned OFF");
      if (panel.open && current) display(current);
    }
    if (source === "panel" && panel.open) renderFreezeUI();
  }

  async function readStatus(id) {
    // Checking break status runs the CRM's inactivity policy. Verify the account first.
    const user = await employee(id);
    const [shift, status] = await Promise.all([
      request(id, "/api/shift/status"), request(id, "/api/break/status")
    ]);
    if (!["active", "ended", "not_started"].includes(shift.status) ||
        typeof status.onBreak !== "boolean" || !Number.isFinite(status.totalMinutesToday)) {
      throw Error("Unable to verify your shift and break. Check the CRM dashboard.");
    }
    const started = status.onBreak ? startMillis(status.startDate, status.startTime) : null;
    if (status.onBreak && !Number.isFinite(started)) throw Error("Check the break start time in the CRM.");
    const prompt = !!status.workPrompt?.due;
    const key = JSON.stringify([user.key, shift.status, shift.shiftDate, shift.startTime, started, prompt]);
    return { key, user, shift, status, started, prompt };
  }

  function tick() {
    const seconds = Math.max(0, Math.floor((Date.now() - current.started) / 1000));
    const parts = [Math.floor(seconds / 60) % 60, seconds % 60];
    if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600));
    $("break-clock").textContent = parts.map(n => String(n).padStart(2, "0")).join(":");
  }

  function display(snapshot, note = "") {
    current = snapshot;
    const { user, shift, status, prompt } = snapshot;
    const active = shift.status === "active";
    const on = status.onBreak;
    $("break-employee").textContent = user.name;
    $("break-state").textContent = on ? (status.isAuto ? "Automatic break" : "On break")
      : active ? "Working" : shift.status === "ended" ? "Shift ended" : "Shift not started";
    $("break-clock").textContent = "";
    $("break-start").textContent = on ? "Started at " + status.startTime + " IST" : "";
    clearInterval(timer);
    if (on) {
      tick();
      timer = setInterval(tick, 1000);
    }
    $("break-total").textContent = "Shift break total at last check · " + status.totalMinutesToday + " min";
    $("break-details").classList.remove("hidden");
    action.textContent = on ? "Resume work" : "Start break";
    action.classList.toggle("hidden", !on && (!active || prompt));
    const info = on ? "Resume work stops the timer and saves this break — or click Stop break & freeze to keep the clock from restarting while idle."
      : prompt ? "An activity check is waiting on your CRM dashboard."
      : active ? "Starting a break records it against your current shift." : "Check your shift on the CRM dashboard.";
    message.textContent = note ? note + " " + info : info;
    renderFreezeUI();
  }

  async function verifyAndApply(id, expected) {
    const snapshot = await readStatus(id);
    if (id !== revision || !panel.open) return;
    if (!expected) return display(snapshot);
    if (expected.key !== snapshot.key) {
      return display(snapshot, "The shift or break changed. Review the latest status before continuing.");
    }
    const identity = await employee(id);
    if (identity.key !== expected.user.key) throw Error("The CRM account changed. Refresh before continuing.");
    if (id !== revision || !panel.open) return;
    const resume = expected.status.onBreak;
    writing = close.disabled = openManager.disabled = true;
    message.textContent = resume ? "Resuming work…" : "Starting your break…";
    const result = await request(id, resume ? "/api/break/end" : "/api/break/start", "POST");
    if (!result.success) throw Error("The CRM did not confirm the change.");
    if (!resume && freezeState.enabled) {
      freezeState.enabled = false;
      freezeState.lastNote = "Manual break started — break freeze turned off.";
      saveFreezeState();
      stopBackgroundTick();
      renderFreezeUI();
    }
    const updated = await readStatus(id);
    if (updated.user.key !== expected.user.key || updated.status.onBreak === resume) {
      throw Error("The CRM returned an unexpected break status.");
    }
    display(updated, resume ? "Break ended." : "Break confirmed.");
  }

  async function load(expected = null) {
    if (busy || !panel.open) return;
    busy = true;
    const id = ++revision;
    current = null;
    clearInterval(timer);
    $("break-details").classList.add("hidden");
    for (const button of [action, freezeBtn, pushNowBtn, confirmBtn, cancel]) {
      if (button) button.classList.add("hidden");
    }
    refresh.classList.remove("hidden");
    refresh.disabled = true;
    message.textContent = expected ? "Verifying your account and break…" : "Checking break status…";
    renderFreezeUI();
    try {
      // Keep verification and write together so two tabs cannot both act on
      // the same snapshot. Never queue a later action if a tab already owns it.
      if (expected && navigator.locks) {
        await navigator.locks.request("fleet-swipe-crm-break", { ifAvailable: true }, lock => {
          if (!lock) throw Error("A break change is in progress in another tab. Refresh shortly.");
          return verifyAndApply(id, expected);
        });
      } else {
        await verifyAndApply(id, expected);
      }
    } catch (error) {
      if (id !== revision) return;
      message.textContent = writing
        ? "Could not verify the result. Check the CRM or refresh before trying again. " + error.message
        : error.message;
      renderFreezeUI();
    } finally {
      if (id === revision) {
        busy = writing = close.disabled = openManager.disabled = refresh.disabled = false;
        renderFreezeUI();
      }
    }
  }

  // Track genuine user activity in Fleet Swipe (throttled to 1s).
  let lastInputEventAt = 0;
  const onUserInput = (ev) => {
    if (ev && ev.isTrusted === false) return;
    const now = Date.now();
    if (now - lastInputEventAt < 1000) return;
    lastInputEventAt = now;
    lastUserInputAt = now;
  };
  for (const evt of ["mousemove", "mousedown", "keydown", "wheel", "scroll", "touchstart", "pointerdown"]) {
    window.addEventListener(evt, onUserInput, { passive: true });
  }

  window.addEventListener("cautio:crm-saved", () => {
    const now = Date.now();
    lastUserInputAt = now;
    lastCrmWorkAt = now;
    renderFreezeUI();
  });

  window.addEventListener("cautio:state-updated", () => {
    syncEmployeeIdentity();
    if (freezeState.enabled && !canAccessReason()) {
      startBackgroundTick();
      evaluateKeepAliveTick();
    }
    renderFreezeUI();
  });

  window.addEventListener("storage", (ev) => {
    if (ev.key !== STORAGE_KEY) return;
    freezeState = loadFreezeState();
    if (freezeState.enabled && !canAccessReason()) startBackgroundTick();
    else if (!freezeState.enabled) stopBackgroundTick();
    renderFreezeUI();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && freezeState.enabled) {
      evaluateKeepAliveTick(true);
      renderFreezeUI();
    }
  });

  if (topFreezeBtn) {
    topFreezeBtn.addEventListener("click", () => toggleFreeze("topbar"));
  }
  if (freezeBtn) {
    freezeBtn.addEventListener("click", () => toggleFreeze("panel"));
  }
  if (pushNowBtn) {
    pushNowBtn.addEventListener("click", async () => {
      if (keepAliveInFlight) return;
      pushNowBtn.disabled = true;
      const prevTxt = pushNowBtn.textContent;
      pushNowBtn.textContent = "Pushing…";
      try {
        const res = await runKeepAliveCycle({ forcePush: true, reason: "manual" });
        if (res?.ok) {
          if (typeof toast === "function") {
            toast(res.target
              ? `Pushed ${res.target.client} (${formatSlotShort(res.target.hour)}) at ${res.updatedAt || "now"}`
              : (res.activityFallback ? "Sent CRM activity keep-alive!" : "Checked CRM status."));
          }
          if (panel.open) load();
        } else if (res?.reason && typeof toast === "function") {
          toast(res.reason, "warn");
        }
      } catch (err) {
        if (typeof toast === "function") toast(err.message || "Push failed", "err");
        if (panel.open) message.textContent = err.message || "Push failed";
      } finally {
        pushNowBtn.disabled = false;
        pushNowBtn.textContent = prevTxt;
        renderFreezeUI();
      }
    });
  }

  trigger.addEventListener("click", () => {
    if (panel.open) return;
    panel.showModal();
    load();
  });
  refresh.addEventListener("click", () => load());
  action.addEventListener("click", () => {
    if (!current || busy || action.classList.contains("hidden")) return;
    const resume = current.status.onBreak;
    message.textContent = (resume ? "End this break and save its elapsed time in " : "Record a new break in ")
      + "the live CRM for " + current.user.name + "?";
    confirmBtn.textContent = resume ? "Confirm resume" : "Confirm break";
    for (const button of [action, freezeBtn, pushNowBtn, refresh]) {
      if (button) button.classList.add("hidden");
    }
    for (const button of [cancel, confirmBtn]) button.classList.remove("hidden");
    cancel.focus();
  });
  cancel.addEventListener("click", () => {
    for (const button of [cancel, confirmBtn]) button.classList.add("hidden");
    refresh.classList.remove("hidden");
    display(current);
    action.focus();
  });
  confirmBtn.addEventListener("click", () => {
    if (current && !confirmBtn.classList.contains("hidden")) load(current);
  });
  panel.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
  });
  panel.addEventListener("cancel", event => { if (writing) event.preventDefault(); });
  close.addEventListener("click", () => { if (!writing) panel.close(); });
  openManager.addEventListener("click", () => {
    panel.close();
    activateTab("break-manager");
  });
  panel.addEventListener("close", () => {
    if (panel.open) return;
    revision++;
    busy = false;
    current = null;
    clearInterval(timer);
  });

  if (freezeState.enabled) {
    startBackgroundTick();
  }
  renderFreezeUI();
})();
