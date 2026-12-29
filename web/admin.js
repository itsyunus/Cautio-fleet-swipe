// The owner key stays in this closure. Never use the configurable CRM proxy for admin calls.
function createFleetAdmin() {
  const work = $("admin-work"), login = $("admin-login"), dialog = $("admin-dialog");
  const form = $("admin-edit"), status = $("admin-status"), keyInput = $("admin-key");
  const fields = $("edit-fields"), reason = $("edit-reason"), warning = $("edit-warning");
  const save = $("admin-save"), remove = $("admin-remove"), search = $("admin-query");
  function labelFor(key) {
    return ({ EmpId:"Employee ID", EmpID:"Employee ID", DurationMinutes:"Minutes", StartTime:"Start time",
      EndTime:"End time", IssueID:"Issue ID", OriginalEmployee:"Original employee", ForwardedTo:"Assigned to",
      ClosedBy:"Closed by", ClosedAt:"Closed at", Hour:"Hour (IST)" })[key] || key.replaceAll("_"," ");
  }
  const icons = {
    breaks:"coffee", staff:"clients", clients:"clock", followups:"camera", scores:"active",
    updates:"layers", notes:"prompt", hidden:"off", shifts:"calendar", overrides:"tune",
    leaves:"calendar", calls:"signal", offline:"off", exclusions:"stop", issues:"bracket",
    allocations:"grid", vehicles:"truck", daily:"calendar", monthly:"signal", history:"rotate",
    issue_history:"rotate",
  };
  const help = {
    staff:"Fixed client assignments apply to a recurring hour in IST. Edit an employee’s clients or add an hour.",
    clients:"Set the active hours for each client. Use Client assignments to change the employee.",
    shifts:"Times are in IST. Only completed shifts can have their times corrected.",
    daily:"Correct daily totals from verified records. For a manual score adjustment use Performance scores.",
    monthly:"Pending clients are recalculated when total or completed clients change.",
    scores:"Calculated uses Break Manager’s daily summary formula. A Fleet score adjustment applies only here. Clear it to use the calculated score.",
    breaks:"Times are in IST. Saving the end time recalculates minutes, including breaks across midnight.",
    followups:"Reassign a handoff or change its status. Each entry represents one handoff.",
    issue_history:"Changes to issues, vehicle locations and allocations saved through Fleet Swipe.",
    history:"Changes saved in this workbook through Fleet Swipe. The before and after columns preserve the original values.",
  };
  let key = "", report = "breaks", data, editing, pending, saving = false;
  let revision = 0, timer;
  const passcodes = createAdminPasscodes({
    request:send,
    unlock(session) { key = session; load(); },
    relock:lock,
    session:() => key,
    busy:() => !work.classList.contains("hidden") || !!key,
  });
  function touch() {
    clearTimeout(timer);
    if (key) timer = setTimeout(lock, 15 * 60 * 1000);
  }
  function lock() {
    revision++;
    clearTimeout(timer);
    if (key.startsWith("pin.") && state.auth.token) send({op:"passcode-lock"}).catch(() => {});
    key = search.value = keyInput.value = status.textContent = "";
    data = null;
    report = "breaks";
    if (dialog.open) dialog.close();
    clearEditor();
    for (const id of ["admin-rows","admin-columns","admin-count","admin-navigation","admin-heading","admin-help"]) $(id).replaceChildren();
    work.classList.add("hidden");
    $("admin-lock").classList.add("hidden");
    $("admin-settings").classList.add("hidden");
    login.classList.remove("hidden");
    login.querySelector("button").disabled = false;
    passcodes.reset();
    $("admin-original").removeAttribute("href");
    $("admin-original").classList.add("hidden");
  }
  function clearEditor() {
    saving = false;
    editing = pending = null;
    fields.replaceChildren();
    reason.value = warning.textContent = $("edit-error").textContent = $("edit-summary").textContent = "";
    for (const el of form.elements) el.disabled = false;
  }
  async function send(extra, credential = key) {
    const r = await fetch("/api/auth", {
      method:"POST", cache:"no-store", redirect:"error", keepalive:extra.op === "passcode-lock",
      headers:{"Content-Type":"application/json","X-Auth-Token":state.auth.token,"X-Fleet-Admin":credential},
      body:JSON.stringify({action:"fleet_admin",report,...extra}),
    });
    const result = await r.json().catch(() => null);
    if (!r.ok || !result?.ok) {
      const err = new Error(result?.error || "Request failed. Refresh before retrying.");
      err.status = r.status;
      throw err;
    }
    return result;
  }
  function failed(err) {
    if (err.status === 401) { lockProtectedViews(false); return; }
    if (err.status === 403 || work.classList.contains("hidden")) lock();
    const target = dialog.open ? $("edit-error") : status;
    target.textContent = err.message;
  }
  function showRows() {
    const {columns,rows,menu,page,pages,total} = data;
    $("admin-heading").textContent = menu[report];
    $("admin-help").textContent = help[report] || "Review changes before saving to live records.";
    $("admin-add").classList.toggle("hidden", report !== "staff");
    $("admin-navigation").innerHTML = Object.entries(menu).map(([name,label]) =>
      `<button type="button" data-report="${escapeAttr(name)}" aria-pressed="${name === report}"><svg class="glyph" aria-hidden="true"><use href="#fs-${icons[name] || "deck"}"/></svg>${escapeHtml(label)}</button>`).join("");
    const edit = Object.keys(data.fields).length > 0;
    $("admin-columns").innerHTML = "<tr>" + (edit ? "<th>Action</th>" : "") + columns.map(k =>
      `<th>${escapeHtml(labelFor(k))}</th>`).join("") + "</tr>";
    $("admin-rows").innerHTML = rows.map(({data:r},i) => {
      const button = edit ? `<td><button class="btn btn-sm btn-ghost" data-row="${i}"><svg class="glyph" aria-hidden="true"><use href="#fs-edit"/></svg>Edit</button></td>` : "";
      return "<tr>" + button + columns.map(k => `<td>${escapeHtml(r[k] || "—")}</td>`).join("") + "</tr>";
    }).join("") || `<tr><td colspan="${columns.length + Number(edit)}">No records found.</td></tr>`;
    $("admin-count").textContent = total.toLocaleString() + " records · " + (page + 1) + " / " + pages;
    $("admin-prev").disabled = page === 0;
    $("admin-next").disabled = page + 1 >= pages;
    work.querySelector(".manager-grid").scrollTo(0,0);
    if (data.url?.startsWith("https://")) {
      $("admin-original").href = data.url;
      $("admin-original").classList.remove("hidden");
    }
    $("admin-navigation").scrollLeft = 0;
    login.classList.add("hidden");
    work.classList.remove("hidden");
    $("admin-lock").classList.remove("hidden");
    $("admin-settings").classList.remove("hidden");
    $("pin-login").classList.add("hidden");
  }
  async function load(page = 0, notice = "") {
    const token = ++revision;
    touch();
    status.textContent = notice + " Loading records…";
    login.querySelector("button").disabled = true;
    work.inert = true;
    try {
      const result = await send({ op:"list", page, query:search.value });
      if (token !== revision) return;
      data = result;
      showRows();
      status.textContent = notice;
    } catch (err) {
      if (token !== revision) return;
      if (data) report = data.report;
      failed(err);
    } finally {
      if (token === revision) {
        login.querySelector("button").disabled = false;
        work.inert = false;
      }
    }
  }

  function toTime(value) {
    const m = value.trim().match(/^(\d{1,2}):(\d\d)(?::(\d\d))?\s*(am|pm)?$/i);
    if (!m) return "";
    const h = m[4] ? +m[1] % 12 + (/pm/i.test(m[4]) ? 12 : 0) : +m[1];
    return String(h).padStart(2,"0") + ":" + m[2] + ":" + (m[3] || "00");
  }
  const choices = { visibility:["Hidden","Active"], followup:["Pending","Closed"] };
  function makeInput(name,type,value) {
    const label = document.createElement("label");
    label.textContent = ({
      Date:"Operating date (DD/MM/YYYY)", StartTime:"Start time", EndTime:"End time",
      Adjustment:"Fleet score (0–100, blank for calculated)", Hours:"Hours (0–23, comma separated)",
      "Fixed Clients":"Fixed clients (comma separated)", ForwardedTo:"Assigned to",
    })[name] || labelFor(name);
    const values = Array.isArray(type) ? type : type === "employee" ? data.options.employees : choices[type];
    const input = document.createElement(values ? "select" : ["text","required","clients"].includes(type) ? "textarea" : "input");
    input.className = "input";
    input.name = name;
    if (values) {
      if (type === "followup" && value.startsWith("Closed")) value = "Closed";
      input.append(new Option("Select…",""));
      for (const item of new Set([...values,value].filter(Boolean))) input.append(new Option(item,item));
    } else if (type === "time" || type === "end") {
      input.type = "time"; input.step = 1; value = toTime(value);
    } else if (["score","number","hour"].includes(type)) {
      input.type = "number"; input.min = 0; input.max = type === "score" ? 100 : type === "hour" ? (name === "Hour" ? 23 : 24) : 1000000;
    }
    input.required = !["text","clients","score","end","hours"].includes(type);
    input.value = value;
    input.dataset.old = input.value;
    label.append(input);
    fields.append(label);
    if (type === "clients") {
      const add = document.createElement("select");
      add.className = "input";
      add.setAttribute("aria-label","Add client to list");
      add.append(new Option("Add a client…",""));
      for (const c of data.options.clients) add.append(new Option(c,c));
      add.onchange = () => {
        input.value = [...new Set([...input.value.split(",").map(s=>s.trim()),add.value].filter(Boolean))].join(", ");
        add.value = "";
        resetReview();
      };
      fields.append(add);
    }
  }
  function resetReview() {
    pending = null;
    save.textContent = "Review changes";
    save.classList.remove("btn-danger");
    warning.textContent = "Changes are live, even when the swipe deck is in dry run.";
    $("edit-error").textContent = "";
  }
  function openEditor(row) {
    clearEditor();
    editing = row;
    const record = row?.data || {};
    $("edit-title").textContent = row ? data.menu[report] : "Add assignment";
    $("edit-summary").textContent = row ? Object.entries(record).map(([k,v]) => labelFor(k) + " · " + (v || "—")).join("\n") : "Assign a client or task to a recurring employee hour.";
    if (!row) { makeInput("Employee","employee",""); makeInput("Hour","hour",""); }
    for (const [name,type] of Object.entries(data.fields)) makeInput(name,type,record[name] ?? "");
    const assigned = (record["Fixed Clients"] || "").split(",").map(n=>n.trim()).filter(Boolean);
    if (report === "staff" && assigned.length) {
      const transfer = document.createElement("button");
      transfer.type = "button";
      transfer.className = "btn btn-ghost";
      transfer.textContent = "Transfer a client to another employee";
      transfer.onclick = () => {
        fields.replaceChildren();
        $("edit-title").textContent = "Transfer client";
        makeInput("Client",assigned,assigned[0]);
        makeInput("New employee",data.options.employees.filter(n=>n !== record.Employee),"");
        resetReview();
      };
      fields.append(transfer);
    }
    remove.classList.toggle("hidden", report !== "breaks");
    resetReview();
    dialog.showModal();
    dialog.scrollTop = 0;
  }
  function review(deleting) {
    if (!reason.reportValidity()) return;
    const changes = {}, lines = [];
    const body = { op:deleting ? "remove" : editing ? "edit" : "add", index:editing?.index,
      version:editing?.version, reason:reason.value.trim(), changes };
    if (fields.querySelector('[name="New employee"]')) {
      body.op = "transfer";
      body.client = form.elements["Client"].value;
      body.employee = form.elements["New employee"].value;
      lines.push(body.client + " · " + editing.data.Employee + " → " + body.employee + " at hour " + editing.data.Hour + " IST");
    } else if (deleting) {
      body.confirm = "REMOVE";
      lines.push("Remove this break from the live sheet? The previous record will remain in change history.");
    } else {
      for (const el of fields.querySelectorAll("[name]")) {
        if (editing && el.value === el.dataset.old) continue;
        if (!editing && ["Employee","Hour"].includes(el.name)) body[el.name] = el.value;
        else changes[el.name] = el.value;
        lines.push(labelFor(el.name) + " · " + (el.dataset.old || "—") + " → " + (el.value || "clear"));
      }
      if (!lines.length) { $("edit-error").textContent = "Change a field first."; return; }
      if (report === "breaks") {
        const start = form.elements.StartTime.valueAsNumber, end = form.elements.EndTime.valueAsNumber;
        if (Number.isFinite(start+end)) lines.push("Completed · " + Math.round(((end-start+86400000)%86400000)/60000) + " minutes" + (end<start ? " · overnight" : ""));
      }
    }
    pending = body;
    warning.textContent = lines.join("\n") + "\nThis will update live records.";
    save.textContent = deleting ? "Confirm removal" : "Save changes";
    save.classList.toggle("btn-danger",deleting);
    warning.scrollIntoView({block:"nearest"});
  }
  form.oninput = resetReview;
  remove.onclick = () => review(true);
  form.onsubmit = async event => {
    event.preventDefault();
    if (saving) return;
    if (!pending) return review(false);
    saving = true;
    const token = revision;
    for (const el of form.elements) el.disabled = true;
    try {
      await send(pending);
      if (token !== revision) return;
      dialog.close();
      load(data.page,"Saved to change history.");
    } catch (err) {
      if (token !== revision) return;
      saving = false;
      for (const el of form.elements) el.disabled = false;
      resetReview();
      failed(err);
    }
  };
  dialog.oncancel = e => { if (saving) e.preventDefault(); };
  dialog.onclose = clearEditor;
  $("admin-close").onclick = $("admin-cancel").onclick = () => dialog.close();
  login.onsubmit = e => {
    e.preventDefault();
    key = keyInput.value.trim();
    keyInput.value = "";
    load();
  };
  $("admin-lock").onclick = lock;
  $("admin-back").onclick = () => activateTab("break-manager");
  $("admin-navigation").onclick = e => {
    const button = e.target.closest("[data-report]");
    if (!button) return;
    report = button.dataset.report;
    search.value = "";
    load();
  };
  $("admin-rows").onclick = e => {
    const button = e.target.closest("[data-row]");
    if (button) openEditor(data.rows[+button.dataset.row]);
  };
  $("admin-add").onclick = () => openEditor(null);
  $("admin-search").onsubmit = e => { e.preventDefault(); load(); };
  search.onsearch = () => { if (!search.value) load(); };
  $("admin-prev").onclick = () => load(data.page-1);
  $("admin-next").onclick = () => load(data.page+1);
  $("admin-reload").onclick = () => load(data?.page || 0);
  for (const type of ["keydown","pointerdown"]) $("view-admin").addEventListener(type,touch);
  window.addEventListener("pagehide",lock);
  return {lock,enter:passcodes.enter};
}

// The same keypad is mounted either in the lock screen or in Settings.
// Only the short-lived ticket survives a successful passcode check.
function createAdminPasscodes({request,unlock,relock,session,busy}) {
  const settings = $("passcode-settings"), form = $("passcode-form"), ownerKey = $("settings-key");
  const login = $("admin-login"), mount = $("pin-login"), setup = $("pin-setup");
  const pad = $("keypad-template").content.firstElementChild.cloneNode(true);
  const buttons = pad.querySelector(".keypad");
  const note = pad.querySelector("#pin-note"), dots = pad.querySelector("#pin-dots");
  const alternate = pad.querySelector("#pin-alternate");
  let digits = 0, blocked = false, mode = "", size, value, first, waiting, expiry, generation = 0;

  for (const [i,letters] of ["","ABC","DEF","GHI","JKL","MNO","PQRS","TUV","WXYZ","", ""].entries()) {
    const digit = i === 10 ? "Backspace" : String((i+1)%10);
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-label",i === 10 ? "Delete digit" : digit);
    button.innerHTML = i === 10
      ? '<svg class="glyph" aria-hidden="true" viewBox="0 0 24 24"><path d="M9 5H21V19H9L2 12ZM12 9L18 15M18 9L12 15"/></svg>'
      : digit + "<small>" + letters + "</small>";
    button.onclick = () => input(digit);
    buttons.appendChild(button);
  }
  function paint() {
    dots.replaceChildren();
    for (let i = 0; i < size; i++) {
      const dot = document.createElement("span");
      dot.classList.toggle("filled",i < value.length);
      dots.appendChild(dot);
    }
    dots.setAttribute("aria-label",value.length + " of " + size + " digits entered");
    buttons.inert = waiting;
    alternate.disabled = waiting;
    $("settings-close").disabled = waiting;
  }
  function clear() {
    generation++;
    first = value = mode = note.textContent = "";
    waiting = false;
    pad.remove();
    mount.classList.add("hidden");
    setup.classList.add("hidden");
    form.classList.remove("hidden");
    $("settings-error").textContent = "";
    $("settings-close").disabled = false;
    $("pin-disable").disabled = $("pin-start").disabled = false;
  }
  function keypad(stage, length) {
    mode = stage;
    size = length;
    value = note.textContent = "";
    const signingIn = mode === "unlock";
    pad.querySelector("h3").textContent = signingIn ? "Enter admin passcode" :
      mode === "create" ? "Enter a new passcode" : "Confirm your passcode";
    alternate.textContent = signingIn ? "Use admin key" : "Back to settings";
    const host = signingIn ? mount : setup;
    host.appendChild(pad);
    host.classList.remove("hidden");
    if (signingIn) login.classList.add("hidden");
    else form.classList.add("hidden");
    paint();
    pad.focus({preventScroll:true});
  }
  function showLogin(preferPin = true) {
    clear();
    login.classList.remove("hidden");
    $("use-pin").classList.toggle("hidden",!digits || blocked);
    if (preferPin && digits && !blocked) keypad("unlock",digits);
    else if (blocked) $("admin-status").textContent = "Passcode locked. Unlock with your admin key to reset it in Settings.";
  }
  function reset() {
    clearTimeout(expiry);
    ownerKey.value = "";
    if (settings.open) settings.close();
    if ($("view-admin").classList.contains("hidden")) clear();
    else showLogin();
  }
  async function enter() {
    if (busy()) return;
    const current = ++generation;
    login.classList.add("hidden");
    $("admin-status").textContent = "Checking admin access…";
    try {
      const result = await request({op:"passcode-status"},"");
      if (current !== generation || busy()) return;
      digits = result.digits || 0;
      blocked = result.locked;
      $("admin-status").textContent = "";
      showLogin();
    } catch (error) {
      if (current !== generation || busy()) return;
      if (error.status === 401) lockProtectedViews(false);
      else {
        showLogin(false);
        $("admin-status").textContent = "Passcode unavailable. Use your admin key.";
      }
    }
  }
  $("use-pin").onclick = () => {
    $("admin-key").value = $("admin-status").textContent = "";
    showLogin();
  };
  alternate.onclick = () => {
    if (mode === "unlock") { showLogin(false); $("admin-key").focus(); }
    else { clear(); $("pin-start").focus(); }
  };
  document.addEventListener("keydown", event => {
    if (!mode || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented ||
        $("view-admin").classList.contains("hidden") || document.querySelector("dialog[open]:not(#passcode-settings), .modal-backdrop:not(.hidden), #island-toggle[aria-expanded=true]")) return;
    if (!/^[0-9]$/.test(event.key) && event.key !== "Backspace") return;
    event.preventDefault();
    if (!event.repeat) input(event.key);
  });
  async function input(digit) {
    if (waiting || !mode) return;
    note.textContent = "";
    value = digit === "Backspace" ? value.slice(0,-1) : value + digit;
    paint();
    if (value.length < size) return;
    if (mode === "create") {
      first = value;
      return keypad("confirm",size);
    }
    if (mode === "confirm") {
      if (first !== value) {
        first = "";
        keypad("create",size);
        note.textContent = "Passcodes didn’t match. Start again.";
        return;
      }
      return configure(false);
    }
    const current = ++generation;
    waiting = true;
    paint();
    note.textContent = "Unlocking…";
    try {
      const result = await request({op:"passcode-unlock",passcode:value},"");
      if (current !== generation) return;
      clear();
      expiry = setTimeout(relock, result.sessionMs);
      unlock(result.session);
    } catch (error) {
      if (current !== generation) return;
      value = "";
      waiting = false;
      if (error.status === 401) return lockProtectedViews(false);
      if (error.status === 429 || error.status === 409) {
        blocked = error.status === 429;
        showLogin(false);
        $("admin-status").textContent = error.message;
        return;
      }
      note.textContent = error.message;
      paint();
      pad.focus({preventScroll:true});
    }
  }
  $("admin-settings").onclick = () => {
    clear();
    ownerKey.value = "";
    ownerKey.required = session().startsWith("pin.");
    $("owner-check").classList.toggle("hidden",!ownerKey.required);
    $("pin-state").textContent = blocked ? "Passcode locked. Set a new one to restore access." :
      digits ? "A " + digits + "-digit passcode is enabled." : "Only your admin key can unlock editing.";
    form.querySelector('[value="' + (digits || 6) + '"]').checked = true;
    $("pin-start").textContent = digits ? "Change passcode" : "Set passcode";
    $("pin-disable").classList.toggle("hidden",!digits);
    settings.showModal();
  };
  function closeSettings() {
    if (waiting) return;
    clear();
    ownerKey.value = "";
    settings.close();
  }
  settings.oncancel = e => { e.preventDefault(); closeSettings(); };
  $("settings-close").onclick = closeSettings;
  form.onsubmit = event => {
    event.preventDefault();
    if (!waiting) keypad("create",Number(form.querySelector("input:checked").value));
  };
  $("pin-disable").onclick = () => {
    if (!waiting && form.reportValidity() && window.confirm("Turn off passcode access? You’ll need your admin key to unlock editing.")) configure(true);
  };
  async function configure(disable) {
    const current = ++generation;
    waiting = true;
    paint();
    note.textContent = "Saving…";
    $("pin-start").disabled = $("pin-disable").disabled = true;
    try {
      const result = await request(disable ? {op:"passcode-disable"} : {op:"passcode-set",passcode:value},
        ownerKey.required ? ownerKey.value.trim() : session());
      if (current !== generation) return;
      digits = result.digits;
      blocked = false;
      relock();
      $("admin-status").textContent = disable ? "Passcode turned off. Use your admin key." : "Passcode saved.";
    } catch (error) {
      if (current !== generation) return;
      clear();
      ownerKey.value = "";
      if (error.status === 401) lockProtectedViews(false);
      else $("settings-error").textContent = error.message;
    }
  }
  return {enter,reset};
}
