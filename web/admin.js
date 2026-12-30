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
    mine:"clients", employees:"clients", breaks:"coffee", staff:"clients", clients:"clock", followups:"camera", scores:"active",
    updates:"layers", notes:"prompt", hidden:"off", shifts:"calendar", overrides:"tune",
    leaves:"calendar", calls:"signal", offline:"off", exclusions:"stop", issues:"bracket",
    allocations:"grid", vehicles:"truck", daily:"calendar", monthly:"signal", history:"rotate",
    issue_history:"rotate", redistribution:"arrow",
  };
  const help = {
    staff:"These are recurring rules. Open My clients for the posting list, including automatically assigned clients.",
    clients:"Set the active hours for each client. Use Fixed hours to change ownership.",
    shifts:"Times are in IST. Only completed shifts can have their times corrected.",
    daily:"Correct daily totals from verified records. For a manual score adjustment use Performance scores.",
    monthly:"Pending clients are recalculated when total or completed clients change.",
    scores:"Calculated uses Break Manager’s daily summary formula. A Fleet score adjustment applies only here. Clear it to use the calculated score.",
    breaks:"Edit a time to recalculate the duration. All times are in IST, including overnight breaks.",
    redistribution:"Record a handoff for today in IST. Recurring assignments stay unchanged.",
    hidden:"Hide a client or set an existing record to Active to restore visibility.",
    issues:"Assign issues, update incident details or set resolution. A Y records the resolution time.",
    vehicles:"Add vehicle locations or select multiple rows to update a location together.",
    calls:"Update call remarks, categories and running status.",
    allocations:"Add a customer and city or change the assigned employee.",
    notes:"Create a client note for a particular hour or the whole day.",
    followups:"Reassign a handoff or change its status. Each entry represents one handoff.",
    issue_history:"Changes to issues, vehicle locations and allocations saved through Fleet Swipe.",
    history:"Changes saved in this workbook through Fleet Swipe. The before and after columns preserve the original values.",
  };
  let key = "", report = "mine", data, editing, pending, saving = false;
  let revision = 0, timer, editingReport, requestedPerson, handoffValid;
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
    data = requestedPerson = null;
    queue.clear();
    employees.clear();
    $("view-admin").scrollTop = 0;
    report = "mine";
    if (dialog.open) dialog.close();
    if (viewDialog.open) viewDialog.close();
    if (infoDialog.open) infoDialog.close();
    sectionSearch.value = sort = "";
    sectionPicker.replaceChildren();
    filters = {};
    desc = false;
    selected.clear();
    for (const id of ["crm-total","crm-filters","crm-info-body","crm-info-title","edit-actor"]) $(id).replaceChildren();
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
    $("edit-actor").textContent = "";
    handoffValid = null;
    saving = false;
    bulkRows = [];
    editingReport = report;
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
    if (dialog.open) dialog.scrollTop = dialog.scrollHeight;
  }
  const groups = {
    "Clients & hours":["employees","staff","clients","redistribution"],
    "People & shifts":["breaks","shifts","overrides","leaves"],
    "Client work":["updates","notes","followups","hidden"],
    "Offline vehicles":["calls","offline","exclusions"],
    "Fleet & issues":["issues","allocations","vehicles"],
    "Performance":["daily","monthly","scores"],
    "History":["history","issue_history"],
  };
  const preferenceKey = "fleet-admin-views";
  let preferences = {};
  try { preferences = JSON.parse(localStorage.getItem(preferenceKey)) || {}; } catch {}
  let sort = "", desc = false, filters = {}, bulkRows = [];
  const selected = new Set();
  const sectionSearch = $("section-search");
  const sectionPicker = document.createElement("select");
  sectionPicker.className = "input crm-section-picker";
  sectionPicker.setAttribute("aria-label","Admin section");
  sectionPicker.onchange = () => switchSection(sectionPicker.value);
  $("crm-sections").prepend(sectionPicker);
  const viewDialog = $("crm-view"), infoDialog = $("crm-info");
  const glyph = id => '<svg class="glyph" aria-hidden="true"><use href="#fs-' + id + '"/></svg>';
  const auditText = () => "Saved as Fleet owner in Fleet_Admin_Log. Google Sheets receives the edit from " +
    (data.writer || "the configured service account") + ".";
  function showNavigation() {
    const needle = sectionSearch.value.trim().toLowerCase();
    const pins = (preferences.pins || []).filter(name=>name !== "mine" && data.menu[name]);
    const nav = $("admin-navigation");
    const matches = (name,group) => data.menu[name] &&
      (group+" "+data.menu[name]+(name === "staff" ? " client assignments recurring" : "")).toLowerCase().includes(needle);
    const link = name => `<button type="button" data-report="${escapeAttr(name)}" aria-pressed="${name===report}">${glyph(icons[name] || "deck")}${escapeHtml(data.menu[name])}</button>`;
    sectionPicker.replaceChildren(new Option(data.menu.mine,"mine"));
    const sections = Object.entries({Pinned:pins,...groups}).map(([group,names])=>{
      const links = names.filter(name=>data.menu[name] && (group==="Pinned" || !pins.includes(name)));
      if (!links.length) return "";
      const options = document.createElement("optgroup");
      options.label = group;
      for (const name of links) options.append(new Option(data.menu[name],name));
      sectionPicker.append(options);
      const visible = links.filter(name=>matches(name,group));
      if (!visible.length) return "";
      const open = needle || group==="Pinned" || visible.includes(report) || (report==="mine" && group==="Clients & hours");
      return `<details class="crm-group" ${open?"open":""}><summary>${group}</summary>${visible.map(link).join("")}</details>`;
    });
    sectionPicker.value = report;
    nav.innerHTML = ((matches("mine","my assigned clients posting queue") ? link("mine") : "") +
      sections.join("")) || '<p class="muted text-sm">No matching sections</p>';
  }
  sectionSearch.oninput = showNavigation;
  function switchSection(name, query = "", person = null) {
    if (!name || !data.menu[name]) return;
    report = name;
    sort = sectionSearch.value = "";
    search.value = query;
    filters = {};
    desc = false;
    load(0,"",person);
  }
  const currentHour = () => Number(new Intl.DateTimeFormat("en-GB", {
    timeZone:"Asia/Kolkata",hour:"2-digit",hourCycle:"h23",
  }).format(new Date()));
  const hourLabel = h => String(h).trim().padStart(2,"0") + ":00 IST";
  const employees = createEmployeePage({
    glyph, icons, openEditor, inspectRecord, currentHour,
    currentEmployeeId:() => state.connections?.crm?.user?.empId,
    select:person=>switchSection("employees","",person),
    related:name=>relatedRecords("employee",name),
    refresh:()=>load(0,"",data.person),
  });
  const queue = createAdminClientQueue({
    currentHour, hourLabel, glyph,
    hourPicker:employees.hourPicker,
    refresh:()=>switchSection("mine"),
    openSchedule:()=>switchSection("employees","",data.person),
    async changePosting(params) {
      try { return await send(params); }
      catch (err) {
        if (err.status === 401 || err.status === 403) failed(err);
        throw err;
      }
    },
    editHour:(hour,row)=>openEditor(row, null, data.sections.staff, String(hour)),
    handoff:(hour,client,valid)=>{
      openEditor(null, null, data.sections.redistribution, String(hour), client);
      handoffValid = valid;
    },
  });
  sectionSearch.onkeydown = e => {
    if (e.key === "Enter") switchSection($("admin-navigation").querySelector("[data-report]")?.dataset.report);
  };
  function showFilters() {
    const bar = $("crm-filters");
    bar.replaceChildren();
    const facets = {...data.facets};
    if (report === "staff") {
      const now = String(currentHour());
      facets.Hour = Array.from({length:24},(_,h)=>String(h));
      const current = document.createElement("button");
      current.type = "button";
      current.className = "btn btn-sm";
      current.textContent = "Current hour · " + hourLabel(now);
      current.setAttribute("aria-pressed",String(filters.Hour === now));
      current.onclick = () => {
        if (filters.Hour === now) delete filters.Hour;
        else filters.Hour = now;
        load();
      };
      bar.append(current);
    }
    for (const [k,list] of Object.entries(facets)) {
      const control = document.createElement("select");
      control.className = "input input-sm";
      control.setAttribute("aria-label","Filter by "+labelFor(k));
      control.append(new Option(labelFor(k),""));
      for (const v of new Set([...list,filters[k]].filter(Boolean))) {
        control.append(new Option(report === "staff" && k === "Hour" ? hourLabel(v) : v,v));
      }
      control.value = filters[k] || "";
      control.classList.toggle("applied",!!control.value);
      control.onchange = () => {
        if (control.value) filters[k] = control.value;
        else delete filters[k];
        load();
      };
      bar.append(control);
    }
    const order = document.createElement("select");
    order.className = "input input-sm mobile-sort";
    order.setAttribute("aria-label","Sort records");
    order.append(new Option("Sort by",""));
    for (const k of data.columns) {
      order.append(new Option(labelFor(k)+" ↑","+"+k),new Option(labelFor(k)+" ↓","-"+k));
    }
    order.value = sort ? (desc ? "-" : "+")+sort : "";
    order.onchange = () => {
      desc = order.value.startsWith("-");
      sort = order.value.slice(1);
      load();
    };
    bar.append(order);
    if (Object.keys(filters).length || search.value || sort) {
      const reset = document.createElement("button");
      reset.className = "link-btn";
      reset.textContent = "Reset";
      reset.onclick = () => switchSection(report);
      bar.append(reset);
    }
  }
  function updateSelection() {
    $("crm-selection").classList.toggle("hidden",!selected.size);
    $("crm-selected").textContent = selected.size + " selected";
    $("crm-bulk").disabled = selected.size < 2;
    for (const el of $("admin-rows").querySelectorAll("[data-select]")) {
      el.checked = selected.has(+el.dataset.select);
      el.disabled = !el.checked && selected.size >= 20;
      el.closest("tr").classList.toggle("selected",el.checked);
    }
  }
  $("admin-rows").onchange = e => {
    if (!e.target.matches("[data-select]")) return;
    const index = +e.target.dataset.select;
    if (e.target.checked) selected.add(index);
    else selected.delete(index);
    updateSelection();
  };
  $("crm-unselect").onclick = () => { selected.clear(); updateSelection(); };
  $("admin-columns").onclick = e => {
    const cell = e.target.closest("[data-sort]");
    if (!cell) return;
    desc = sort === cell.dataset.sort ? !desc : false;
    sort = cell.dataset.sort;
    load();
  };
  $("crm-clear").onclick = () => { search.value = ""; search.focus(); load(); };
  // Only carry the chosen display text to the next report. No names or
  // record details are stored in view preferences.
  const related = {
    employee:["Name","Employee","ForwardedTo","OriginalEmployee","Assigned To","From_Employee","To_Employee"],
    client:["Client","Client Name","Clients","Cust Name-City"],
    vehicle:["Vehicle Number","Vehicle"],
  };
  const destinations = {
    employee:["staff","breaks","shifts","overrides","leaves","followups","scores","updates","daily","monthly","calls","offline","issues","allocations","redistribution"],
    client:["clients","staff","notes","hidden","updates","followups","calls","offline","issues","vehicles","allocations","exclusions","redistribution"],
    vehicle:["vehicles","issues","calls","followups","offline"],
  };
  function relatedRecords(kind,value) {
    details(value,[["Find related records","Choose a section to search for this "+kind+"."]]);
    const links = document.createElement("div");
    links.className = "crm-related";
    for (const name of destinations[kind]) {
      if (!data.menu[name] || name === report) continue;
      const b = document.createElement("button");
      b.className = "btn btn-sm";
      b.innerHTML = glyph(icons[name] || "deck")+escapeHtml(data.menu[name]);
      b.onclick = () => { infoDialog.close(); switchSection(name,value); };
      links.append(b);
    }
    $("crm-info-body").append(links);
  }
  function renderValue(k,value) {
    const text = escapeHtml(value || "—");
    if (!value || !["Status","State","Resolved Y/N"].includes(k)) return text;
    const tone = /^(completed|closed|active|y)\b/i.test(value) ? "tag-green" :
      /^(pending|running|hidden|n)\b/i.test(value) ? "tag-amber" : "tag-muted";
    return '<span class="tag '+tone+'">'+text+'</span>';
  }
  function showTable() {
    const {rows,menu,page,pages,total} = data;
    const columns = data.columns.filter(k=>!preferences.hidden?.[report]?.includes(k));
    if (!columns.length) columns.push(...data.columns);
    $("admin-heading").textContent = menu[report];
    $("crm-total").textContent = total.toLocaleString() + (total < data.count ? " of " + data.count.toLocaleString() : "");
    $("admin-help").textContent = help[report] || "Select a field to edit it or open a record to see all its details.";
    $("admin-add").classList.toggle("hidden", !data.create && report !== "staff");
    $("admin-add").textContent = data.create?.[0] || "Add assignment";
    showFilters();
    const editable = !!Object.keys(data.fields).length;
    const multi = data.bulk?.length;
    work.classList.toggle("compact",!!preferences.compact);
    $("admin-columns").innerHTML = "<tr><th>Action</th>" + columns.map(k =>
      `<th aria-sort="${sort === k ? desc ? "descending" : "ascending" : "none"}"><button data-sort="${escapeAttr(k)}">${escapeHtml(labelFor(k))} ${sort===k ? desc?"↓":"↑":"↕"}</button></th>`).join("") + "</tr>";
    $("admin-rows").innerHTML = rows.map(({data:r},i) => {
      const box = multi ? `<input type="checkbox" data-select="${i}" aria-label="Select row ${i+1}">` : "";
      const action = `<td><div>${box}<button class="btn btn-sm" data-row="${i}">${editable ? glyph("edit")+"Edit" : "View"}</button></div></td>`;
      return "<tr>" + action + columns.map(k => {
        const td = '<td data-label="'+escapeAttr(labelFor(k))+'">';
        if (["Before","After"].includes(k)) return td+'<button class="link-btn" data-row="'+i+'">View changes</button></td>';
        const field = report === "scores" && k === "Fleet score" ? "Adjustment" : k;
        const content = renderValue(k,r[k]);
        const kind = Object.keys(related).find(name=>related[name].includes(k));
        if (kind && r[k] && (kind === "employee" || !Object.hasOwn(data.fields,field))) {
          return td+`<button class="crm-lookup" data-lookup="${kind}" data-index="${i}" data-column="${escapeAttr(k)}" title="${kind === "employee" ? "Open employee" : "Find related records"}">${content}</button></td>`;
        }
        return Object.hasOwn(data.fields,field) ?
          td+`<button class="crm-cell" data-row="${i}" data-field="${escapeAttr(field)}" title="Edit ${escapeAttr(labelFor(field))}">${content}</button></td>` :
          td+content+"</td>";
      }).join("") + "</tr>";
    }).join("") || `<tr><td colspan="${columns.length+1}">No matching records.</td></tr>`;
    updateSelection();
    $("admin-count").textContent = (total ? page*40+1 : 0) + "–" + (page*40+rows.length) + " of " + total.toLocaleString();
    $("admin-prev").disabled = page === 0;
    $("admin-next").disabled = page + 1 >= pages;
    work.querySelector(".manager-grid").scrollTo(0,0);
  }
  function showRows() {
    showNavigation();
    selected.clear();
    const people = report === "employees" || report === "mine";
    $("admin-content").classList.toggle("hidden",people);
    $("employee-content").classList.toggle("hidden",!people);
    queue.clear();
    if (report === "employees") {
      employees.show(data);
      if (data.person?.id && data.person.id === String(state.connections?.crm?.user?.empId ?? "")) {
        queue.show(data, true);
      }
    } else {
      employees.clear();
      if (report === "mine") queue.show(data);
      else showTable();
    }
    if (data.url?.startsWith("https://")) {
      $("admin-original").href = data.url;
      $("admin-original").classList.remove("hidden");
    }
    login.classList.add("hidden");
    work.classList.remove("hidden");
    $("admin-lock").classList.remove("hidden");
    $("admin-settings").classList.remove("hidden");
    $("pin-login").classList.add("hidden");
    const active = $("admin-navigation").querySelector('[aria-pressed="true"]');
    if (active) {
      const nav = $("admin-navigation");
      const rect = active.getBoundingClientRect(), bounds = nav.getBoundingClientRect();
      if (rect.left < bounds.left || rect.right > bounds.right) nav.scrollLeft += rect.left-bounds.left;
      if (rect.top < bounds.top || rect.bottom > bounds.bottom) nav.scrollTop += rect.top-bounds.top-32;
    }
  }
  for (const d of [viewDialog, infoDialog]) d.querySelector("[data-dismiss]").onclick = () => d.close();
  $("crm-customize").onclick = () => {
    const select = $("crm-start");
    select.replaceChildren();
    for (const [k,v] of Object.entries(data.menu)) select.append(new Option(v,k));
    select.value = preferences.start || "mine";
    $("crm-compact").checked = !!preferences.compact;
    $("crm-pin").checked = !!preferences.pins?.includes(report);
    $("crm-columns").innerHTML = data.columns.map(k=>
      `<label><input type="checkbox" value="${escapeAttr(k)}" ${preferences.hidden?.[report]?.includes(k)?"":"checked"}> ${escapeHtml(labelFor(k))}</label>`).join("");
    viewDialog.showModal();
  };
  $("crm-reset-columns").onclick = () => $("crm-columns").querySelectorAll("input").forEach(el=>el.checked=true);
  $("crm-preferences").onsubmit = e => {
    e.preventDefault();
    const hidden = [...$("crm-columns").querySelectorAll("input:not(:checked)")].map(el=>el.value);
    if (hidden.length === data.columns.length) return toast("Keep at least one visible column.","warn");
    const pins = new Set(preferences.pins || []);
    if ($("crm-pin").checked) pins.add(report); else pins.delete(report);
    preferences = {start:$("crm-start").value,compact:$("crm-compact").checked,pins:[...pins],
      hidden:{...preferences.hidden,[report]:hidden}};
    try { localStorage.setItem(preferenceKey,JSON.stringify(preferences)); } catch { toast("View applies to this visit only.","warn"); }
    viewDialog.close();
    showRows();
  };
  function details(title,lines) {
    $("crm-info-title").textContent = title;
    const container = $("crm-info-body");
    container.replaceChildren();
    for (const [label,value] of lines) {
      const part = document.createElement("div");
      const heading = document.createElement("strong");
      heading.textContent = label;
      part.append(heading,document.createTextNode(value || "—"));
      container.append(part);
    }
    infoDialog.showModal();
  }
  $("crm-audit").onclick = () => details("Who can see my edits?",[
    ["Fleet Swipe",auditText()],["Change history","Anyone with access to the workbook log can see the time, reason and values before and after each edit. The shared sign-in doesn’t verify a personal email."],
    ["Review edits","Use Change history for CRM records and Fleet issue history for the issue tracker."]]);
  function inspectRecord(row,section = report) {
    const {Before,After,...summary} = row.data;
    const lines = Object.entries(summary).map(([k,v])=>[labelFor(k),v]);
    if (Before || After) {
      try {
        const before = JSON.parse(Before || "{}"), after = JSON.parse(After || "{}");
        for (const k of new Set([...Object.keys(before),...Object.keys(after)])) {
          const show = v=>typeof v === "object" ? JSON.stringify(v,null,2) : v || "—";
          if (show(before[k]) !== show(after[k])) lines.push([labelFor(k),show(before[k])+" → "+show(after[k])]);
        }
      } catch { lines.push(["Before",Before],["After",After]); }
    }
    details(data.menu[section],lines);
  }
  async function load(page = 0, notice = "", person = requestedPerson) {
    if (requestedPerson || (person && report !== "mine")) report = "employees";
    else if (!data && Object.values(groups).flat().includes(preferences.start)) report = preferences.start;
    const token = ++revision;
    touch();
    status.textContent = notice + " Loading records…";
    login.querySelector("button").disabled = true;
    work.inert = true;
    try {
      const mine = report === "mine";
      const id = state.connections?.crm?.user?.empId;
      const result = await send({ op:"list", report:mine ? "employees" : report, scheduleOnly:mine,
        person:mine ? (id ? {id} : null) : person, page, query:search.value, filters, sort, desc });
      if (token !== revision) return;
      if (mine) result.report = "mine";
      result.menu = {mine:"My clients",...result.menu,staff:"Fixed hours",clients:"Client timings",redistribution:"Handoffs"};

      requestedPerson = null;
      const changed = data?.report !== result.report || data?.person?.id !== result.person?.id;
      if (changed) $("view-admin").scrollTop = 0;
      data = result;
      data.view = {sort,desc,filters:{...filters},query:search.value};
      showRows();
      status.textContent = notice;
      if (changed && report === "employees" && data.person && matchMedia("(max-width: 650px)").matches) {
        $("employee-content").scrollIntoView({block:"start"});
      }
      if (notice && data.person) toast(notice,"ok",1600);
    } catch (err) {
      if (token !== revision) return;
      if (data) {
        report = data.report;
        ({sort,desc,filters} = data.view);
        search.value = data.view.query;
        showNavigation();
        if (report !== "employees" && report !== "mine") showFilters();
      } else if (preferences.start && err.status !== 403 && err.status !== 401) {
        delete preferences.start;
      }
      failed(err);
      if (data?.person) toast(notice + " " + err.message,"err");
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
  const choices = { resolution:["Y","N"], visibility:["Hidden","Active"], followup:["Pending","Closed"] };
  function makeInput(name,type,value) {
    const label = document.createElement("label");
    label.textContent = ({
      Date:"Operating date (DD/MM/YYYY)", StartTime:"Start time", EndTime:"End time",
      Adjustment:"Fleet score (0–100, blank for calculated)", Hours:"Hours (0–23, comma separated)",
      "Fixed Clients":"Fixed clients (comma separated)", ForwardedTo:"Assigned to",
    })[name] || labelFor(name);
    const hours = Array.from({length:24},(_,i)=>String(i));
    const values = type === "client" ? data.options.clients : type === "noteHour" ? ["All",...hours] : type === "slot" ? hours : Array.isArray(type) ? type : type === "employee" ? data.options.employees : choices[type];
    const input = document.createElement(values ? "select" : ["text","required","clients"].includes(type) ? "textarea" : "input");
    input.className = "input";
    input.name = name;
    if (values) {
      if (type === "followup" && value.startsWith("Closed")) value = "Closed";
      input.append(new Option("Select…",""));
      for (const item of new Set([...values,value].filter(Boolean))) {
        input.append(new Option(editingReport === "staff" && name === "Hour" ? hourLabel(item) : item,item));
      }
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
    if (type === "score") {
      const slider = document.createElement("input");
      slider.type = "range";
      slider.className = "crm-slider";
      slider.setAttribute("aria-label","Adjust Fleet score");
      slider.value = input.value || editing.data.Calculated || 0;
      slider.oninput = () => { input.value = slider.value; };
      input.oninput = () => { slider.value = input.value || editing.data.Calculated || 0; };
      const reset = document.createElement("button");
      reset.type = "button";
      reset.className = "link-btn";
      reset.textContent = "Restore calculated score";
      reset.onclick = () => { input.value = ""; input.oninput(); resetReview(); };
      fields.append(slider,reset);
    }
    if (type === "hours") {
      const grid = document.createElement("div");
      grid.className = "crm-hours";
      const sync = () => {
        const chosen = new Set(input.value.split(/[,\s]+/).filter(Boolean).map(Number));
        [...grid.children].forEach((b,i)=>b.setAttribute("aria-pressed",String(chosen.has(i))));
      };
      for (const hour of hours) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = hour.padStart(2,"0");
        b.onclick = () => {
          b.setAttribute("aria-pressed",String(b.getAttribute("aria-pressed")!=="true"));
          input.value = [...grid.querySelectorAll('[aria-pressed=true]')].map(btn=>Number(btn.textContent)).join(", ");
          resetReview();
        };
        grid.appendChild(b);
      }
      input.oninput = sync;
      sync();
      fields.append(grid);
    }
    if (type === "clients") {
      const chips = document.createElement("div");
      chips.className = "crm-client-list";
      const add = document.createElement("select");
      add.className = "input";
      add.setAttribute("aria-label","Add client to list");
      const clients = () => input.value.split(",").map(v=>v.trim()).filter(Boolean);
      function renderClients() {
        chips.replaceChildren();
        const names = clients();
        add.replaceChildren(new Option("Add a client…",""));
        for (const c of data.options.clients) if (!names.includes(c)) add.append(new Option(c,c));
        names.forEach((client,i)=>{
          const chip = document.createElement("button");
          chip.type = "button";
          chip.textContent = client + " ×";
          chip.setAttribute("aria-label","Remove " + client);
          chip.onclick = () => {
            input.value = clients().filter((_,j)=>j!==i).join(", ");
            renderClients();
            resetReview();
          };
          chips.append(chip);
        });
      }
      input.oninput = renderClients;
      renderClients();
      add.onchange = () => {
        input.value = [...new Set([...clients(),add.value].filter(Boolean))].join(", ");
        add.value = "";
        renderClients();
        resetReview();
      };
      const manual = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "Edit as a comma-separated list";
      manual.className = "assignment-manual";
      manual.append(summary,label);
      fields.append(add,chips,manual);
    }
  }
  function resetReview() {
    pending = null;
    $("edit-actor").textContent = auditText();
    if (editingReport === "staff") {
      const transfer = fields.querySelector('[name="New employee"]');
      remove.classList.toggle("hidden", !editing || !!transfer);
      if (!editing && !bulkRows.length) {
        const hour = form.elements.namedItem("Hour")?.value;
        $("edit-title").textContent = hour ? "Add hour · " + hourLabel(hour) : "Add assignment";
      }
    }
    save.textContent = "Review changes";
    save.classList.remove("btn-danger");
    warning.textContent = "Changes are live, even when the swipe deck is in dry run.";
    $("edit-error").textContent = "";
  }
  $("crm-bulk").onclick = () => {
    clearEditor();
    bulkRows = [...selected].map(i=>data.rows[i]);
    $("edit-title").textContent = "Edit " + bulkRows.length + " records";
    $("edit-summary").textContent = "Choose one field. Review each changed row before saving.";
    const chooser = document.createElement("select");
    chooser.className = "input";
    chooser.setAttribute("aria-label","Field to update");
    for (const k of data.bulk) chooser.append(new Option(labelFor(k),k));
    chooser.onchange = () => {
      fields.replaceChildren(chooser);
      makeInput(chooser.value,data.fields[chooser.value],"");
      resetReview();
    };
    chooser.onchange();
    remove.classList.add("hidden");
    dialog.showModal();
  };
  function openEditor(row,focusField,section = data,chosenHour,client) {
    clearEditor();
    editingReport = section.report;
    editing = row;
    const record = row?.data || {};
    const staff = editingReport === "staff";
    const hour = staff ? (record.Hour ?? chosenHour ?? filters.Hour ?? "") : "";
    $("edit-title").textContent = row ? data.menu[editingReport] : section.create?.[0] || "Add assignment";
    if (staff && row) $("edit-title").textContent = "Edit hour · " + hourLabel(hour);
    $("edit-summary").textContent = row ? Object.entries(record).map(([k,v]) => labelFor(k) + " · " + (v || "—")).join("\n") : help[editingReport] || "Create a record in " + data.menu[editingReport] + ".";
    const schema = row ? section.fields : section.create?.[1] || {Employee:"employee",Hour:"slot",...section.fields};
    for (const [name,type] of Object.entries(schema)) {
      const owner = !row && data.person && ["Name","Employee","From_Employee"].includes(name);
      if (editingReport === "shifts" && !record.End_Time && name !== "Notes") continue;
      let value = owner ? data.person.name : record[name] ?? "";
      if (!row && staff && name === "Hour") value = hour;
      if (!row && staff && name === "Employee" && !owner) value = filters.Employee || "";
      const handoff = editingReport === "redistribution" && client;
      if (handoff && name === "Hour") value = chosenHour;
      if (handoff && name === "Client") value = client;
      const choices = handoff && name === "To_Employee" ? data.options.employees.filter(n=>n!==data.person.name) : type;
      makeInput(name,owner || (handoff && ["Hour","Client"].includes(name)) ? [value] : choices,value);
    }
    const assigned = (record["Fixed Clients"] || "").split(",").map(n=>n.trim()).filter(Boolean);
    if (editingReport === "staff" && assigned.length) {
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
    remove.textContent = staff ? "Delete hour" : "Remove break";
    remove.classList.toggle("hidden", !row || (!staff && editingReport !== "breaks"));
    resetReview();
    dialog.showModal();
    dialog.scrollTop = 0;
    if (focusField === "Fixed Clients") fields.querySelector('select[aria-label="Add client to list"]')?.focus();
    else if (focusField) form.elements.namedItem(focusField)?.focus();
  }
  function review(deleting) {
    if (!reason.reportValidity()) return;
    if (reason.value.trim().length < 3) {
      $("edit-error").textContent = "Enter a reason of at least three characters.";
      reason.focus();
      return;
    }
    const changes = {}, lines = [];
    const body = { report:editingReport, op:deleting ? "remove" : editing ? "edit" : "add", index:editing?.index,
      version:editing?.version, reason:reason.value.trim(), changes };
    if (bulkRows.length) {
      body.op = "bulk";
      const field = fields.querySelector("[name]");
      const value = field.value.trim();
      if (!value) { $("edit-error").textContent = "Enter a value for this group."; return; }
      changes[field.name] = value;
      body.selection = [];
      for (const row of bulkRows) {
        const old = row.data[field.name];
        if (old === value || (editingReport === "followups" && value === "Closed" && old?.startsWith("Closed"))) continue;
        body.selection.push({index:row.index,version:row.version});
        lines.push("Row " + row.index + " · " + Object.values(row.data).slice(0,3).join(" · ") + "\n" + labelFor(field.name) + " · " + (old || "—") + " → " + value);
      }
      if (body.selection.length < 2) {
        $("edit-error").textContent = "Fewer than two records would change. Use Edit for a single row.";
        return;
      }
      lines.unshift("Update " + body.selection.length + " records");
      if (changes["Resolved Y/N"]) lines.push(changes["Resolved Y/N"] === "Y" ? "Resolution times will be set to the current time." : "Resolution times will be cleared.");
    } else if (deleting && editingReport === "staff") {
      const r = editing.data;
      body.confirm = "REMOVE_HOUR";
      body.Employee = r.Employee;
      body.Hour = r.Hour;
      lines.push("Delete the recurring " + hourLabel(r.Hour) + " assignment for " + r.Employee + "?",
        "Clients · " + (r["Fixed Clients"] || "None"),
        "Custom task · " + (r["Custom Text"] || "None"),
        "Only this employee’s hour will be deleted. The original assignment stays in change history.");
    } else if (fields.querySelector('[name="New employee"]')) {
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
        if (!editing && editingReport === "staff" && ["Employee","Hour"].includes(el.name)) body[el.name] = el.value;
        else changes[el.name] = el.value;
        lines.push(labelFor(el.name) + " · " + (el.dataset.old || "—") + " → " + (el.value || "clear"));
      }
      if (!lines.length) { $("edit-error").textContent = "Change a field first."; return; }
      if (editingReport === "issues" && changes["Resolved Y/N"]) {
        lines.push(changes["Resolved Y/N"] === "Y" ? "Resolution time will be set to the current time." : "Resolution time will be cleared.");
      }
      if (editingReport === "breaks") {
        const start = form.elements.StartTime.valueAsNumber, end = form.elements.EndTime.valueAsNumber;
        if (Number.isFinite(start+end)) lines.push("Completed · " + Math.round(((end-start+86400000)%86400000)/60000) + " minutes" + (end<start ? " · overnight" : ""));
      }
    }
    pending = body;
    if (deleting && editingReport === "staff") remove.classList.add("hidden");
    warning.textContent = lines.join("\n") + "\nThis will update live records.";
    save.textContent = deleting ? (editingReport === "staff" ? "Confirm delete hour" : "Confirm removal") : "Save changes";
    save.classList.toggle("btn-danger",deleting);
    dialog.scrollTop = dialog.scrollHeight;
    warning.scrollTop = 0;
  }
  form.oninput = resetReview;
  remove.onclick = () => review(true);
  form.onsubmit = async event => {
    event.preventDefault();
    if (saving) return;
    if (handoffValid && !handoffValid()) {
      $("edit-error").textContent = "The account or hour changed. Cancel and refresh My clients before handing off.";
      return;
    }
    if (!pending) return review(false);
    saving = true;
    const token = revision;
    for (const el of form.elements) el.disabled = true;
    try {
      const update = pending;
      await send(update);
      if (token !== revision) return;
      dialog.close();
      load(data.page,"Saved to change history.",data.person);
      const changedHour = update.Hour ?? editing?.data.Hour;
      if (["staff","redistribution"].includes(update.report) && Number(changedHour ?? update.changes?.Hour) === state.slot &&
          !state.earlierHour && !state.activeClient && !hourChangeBlocked()) {
        refreshClients({silent:true});
      }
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
    switchSection(button.dataset.report);
  };
  $("admin-rows").onclick = e => {
    const lookup = e.target.closest("[data-lookup]")?.dataset;
    if (lookup) {
      const r = data.rows[+lookup.index].data;
      if (lookup.lookup === "employee") return switchSection("employees","",{id:r.EmpID || r.EmpId,name:r[lookup.column]});
      return relatedRecords(lookup.lookup,r[lookup.column]);
    }
    const button = e.target.closest("[data-row]");
    if (!button) return;
    const row = data.rows[+button.dataset.row];
    if (Object.keys(data.fields).length) openEditor(row,button.dataset.field);
    else inspectRecord(row);
  };
  $("admin-add").onclick = () => openEditor(null);
  $("admin-search").onsubmit = e => { e.preventDefault(); load(); };
  search.onsearch = () => { if (!search.value) load(); };
  $("admin-prev").onclick = () => load(data.page-1);
  $("admin-next").onclick = () => load(data.page+1);
  $("admin-reload").onclick = () => load(data?.page || 0);
  for (const type of ["keydown","pointerdown"]) $("view-admin").addEventListener(type,touch);
  window.addEventListener("pagehide",lock);
  function openPerson(person) {
    requestedPerson = person;
    activateTab("admin");
  }
  return {lock,enter:passcodes.enter,openPerson};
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
