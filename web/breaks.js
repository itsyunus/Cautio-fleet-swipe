// The CRM has Start break and Resume work. Only the CRM can stop its clock.
// Even reading break status can run the CRM's attendance checks, so only read
// on demand. The second-by-second timer below is purely local.
(() => {
  const trigger = $("break-switch");
  const panel = $("break-panel");
  const close = $("break-close");
  const message = $("break-message");
  const refresh = $("break-refresh");
  const cancel = $("break-cancel");
  const action = $("break-action");
  const confirm = $("break-confirm");
  let current, timer, busy = false, writing = false;
  let revision = 0;

  function checkAccess() {
    if (state.settings?.data_source !== "live" || state.settings.dry_run !== false) {
      throw Error("Breaks are unavailable in demo or dry run. No CRM request was made.");
    }
    if (!state.connections?.crm?.connected || state.connections.crm.via !== "chrome-bridge") {
      throw Error("Sign in to the CRM and connect the Chrome bridge to check your break.");
    }
  }

  async function request(id, path, method = "GET") {
    if (!panel.open || id !== revision) throw Error("Break check canceled.");
    checkAccess();
    const reply = await bridgeFetch(path, method);
    if (!reply?.ok || !reply.data || reply.data.error) {
      if (reply?.status === 401) throw Error("Sign back in to the CRM, then refresh.");
      throw Error(reply?.data?.error || reply?.error || "The CRM did not return a valid response.");
    }
    return reply.data;
  }

  function employeeKey(user) {
    const id = String(user?.empId ?? "").trim();
    if (!id) throw Error("Could not verify the signed-in CRM employee.");
    return JSON.stringify([id, user.sid || ""]);
  }

  async function employee(id) {
    const { user } = await request(id, "/api/auth/me");
    const key = employeeKey(user);
    if (key !== employeeKey(state.connections.crm.user)) {
      throw Error("The CRM account changed. Reconnect Fleet Swipe before continuing.");
    }
    return { key, name: user.name || String(user.empId) };
  }

  // CRM dates are DD/MM/YYYY operating days. Early hours (00–06 IST)
  // belong to the next calendar date, also on computers outside India.
  function startMillis(date, time) {
    const d = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date);
    const t = /^(\d{1,2}):([0-5]\d):([0-5]\d)\s*(am|pm)?$/i.exec(time);
    if (!d || !t || +t[1] > 23 || (t[4] && (+t[1] < 1 || +t[1] > 12))) return NaN;
    const h = t[4] ? +t[1] % 12 + (/pm/i.test(t[4]) ? 12 : 0) : +t[1];
    const day = new Date(Date.UTC(+d[3], +d[2] - 1, +d[1]));
    if (day.getUTCDate() !== +d[1] || day.getUTCMonth() !== +d[2] - 1) return NaN;
    return day.getTime() + (((h < 7 ? h + 24 : h) * 60 + +t[2] - 330) * 60 + +t[3]) * 1000;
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
    const info = on ? "Resume work stops the timer and saves this break. You can start a new break later."
      : prompt ? "An activity check is waiting on your CRM dashboard."
      : active ? "Starting a break records it against your current shift." : "Check your shift on the CRM dashboard.";
    message.textContent = note ? note + " " + info : info;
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
    writing = close.disabled = true;
    message.textContent = resume ? "Resuming work…" : "Starting your break…";
    const result = await request(id, resume ? "/api/break/end" : "/api/break/start", "POST");
    if (!result.success) throw Error("The CRM did not confirm the change.");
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
    for (const button of [action, confirm, cancel]) button.classList.add("hidden");
    refresh.classList.remove("hidden");
    refresh.disabled = true;
    message.textContent = expected ? "Verifying your account and break…" : "Checking break status…";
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
    } finally {
      if (id === revision) {
        busy = writing = close.disabled = refresh.disabled = false;
      }
    }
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
    confirm.textContent = resume ? "Confirm resume" : "Confirm break";
    for (const button of [action, refresh]) button.classList.add("hidden");
    for (const button of [cancel, confirm]) button.classList.remove("hidden");
    cancel.focus();
  });
  cancel.addEventListener("click", () => {
    for (const button of [cancel, confirm]) button.classList.add("hidden");
    refresh.classList.remove("hidden");
    display(current);
    action.focus();
  });
  confirm.addEventListener("click", () => {
    if (current && !confirm.classList.contains("hidden")) load(current);
  });
  panel.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
  });
  panel.addEventListener("cancel", event => { if (writing) event.preventDefault(); });
  close.addEventListener("click", () => { if (!writing) panel.close(); });
  panel.addEventListener("close", () => {
    if (panel.open) return;
    revision++;
    busy = false;
    current = null;
    clearInterval(timer);
  });
})();
