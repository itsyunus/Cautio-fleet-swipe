// Profile state lasts only while the owner is in Employees.
function createEmployeePage({glyph,icons,openEditor,inspectRecord,select,related,refresh,currentHour,currentEmployeeId}) {
  const root = $("employee-content");
  const titles = {staff:"Clients",breaks:"Breaks",shifts:"Shifts",followups:"Follow-ups",scores:"Performance",redistribution:"Handoffs"};
  const addLabels = {staff:"Assignment",breaks:"Break",overrides:"Override",redistribution:"Handoff"};
  const perPage = 4;
  const esc = escapeHtml;
  let data, pages, directoryQuery = "", query, date, includeOthers, overrides, pendingOnly;

  function clear() {
    root.replaceChildren();
    directoryQuery = query = date = "";
    data = pages = null;
  }
  function avatar(p,i) {
    const initials = p.name.split(/\s+/).slice(0,2).map(w=>Array.from(w)[0]).join("").toUpperCase();
    return `<span class="avatar tone-${i%3}" aria-hidden="true">${esc(initials)}</span>`;
  }
  const reload = `<button class="btn btn-sm" data-action="refresh">${glyph("rotate")} Refresh</button>`;
  const searchBox = placeholder => `<label class="crm-search">${glyph("search")}<input type="search" id="person-search" autocomplete="off" placeholder="${placeholder}" aria-label="${placeholder}"></label>`;
  function directory() {
    const needle = directoryQuery.trim().toLowerCase();
    const cards = data.people.map((p,i)=> {
      if (!(p.name+" "+p.id).toLowerCase().includes(needle)) return "";
      return `<button class="person-tile" data-person="${i}">${avatar(p,i)}
        <span><strong>${esc(p.name)}</strong><small>${esc(p.id)}</small></span>${glyph("chevron")}</button>`;
    }).filter(Boolean);
    $("person-count").textContent = cards.length;
    $("person-list").innerHTML = cards.join("") || '<p class="muted">No matching employees.</p>';
  }
  function show(next) {
    if (!next.person || next.person.id !== data?.person?.id) {
      pages = {};
      query = date = "";
      includeOthers = overrides = pendingOnly = false;
    }
    data = next;
    const p = data.person;
    if (!p) {
      directoryQuery = data.lookup ?? directoryQuery;
      const id = String(currentEmployeeId() ?? "").trim();
      const mine = data.people.findIndex(person=>person.id === id);
      const shortcut = mine >= 0 && data.people.filter(person=>person.id === id).length === 1
        ? `<button class="btn btn-sm" data-person="${mine}">My hours</button>` : "";
      root.innerHTML = `<div class="manager-panel people-directory">
        <div class="person-bar"><h3>Employees <span class="badge" id="person-count"></span></h3><div>${shortcut} ${reload}</div></div>
        <p class="muted text-sm">${esc(data.warning || "Choose an employee to manage clients, breaks, shifts, follow-ups and scores.")}</p>
        ${searchBox("Search by name or employee ID")}<div id="person-list"></div></div>`;
      $("person-search").value = directoryQuery;
      directory();
      return;
    }
    root.innerHTML = `<header class="manager-panel person-head">
      <div class="person-bar">
        <button class="link-btn" data-action="back">${glyph("chevron")} All employees</button>
        <div><button class="btn btn-sm" data-action="related">Related reports</button> ${reload}</div>
      </div>
      <div class="person-bar">
        <div class="person-id">${avatar(p,1)}<div><h3>${esc(p.name)}</h3><small>${esc(p.id)} · Times in IST</small></div></div>
        <div id="person-summary"></div>
      </div>
      <div class="person-filters">${searchBox("Search this employee’s records")}
        <input id="person-date" type="date" class="input" aria-label="Filter dated records" title="Filter dated records. Recurring assignments always show.">
        <button class="link-btn" data-action="reset">Reset</button>
      </div>
      ${data.otherIds ? `<label class="person-other"><input type="checkbox" id="person-other" ${includeOthers?"checked":""}> Show same-name records under other IDs (${data.otherIds}). Verify each ID before editing.</label>` : ""}
    </header><div id="person-sections"></div>`;
    $("person-search").value = query;
    $("person-date").value = date;
    render();
  }

  function describe(k,r) {
    const hour = n => n === "" ? "—" : n.padStart(2,"0")+":00";
    const pair = (a,b)=> (a || "—")+" – "+(b || "in progress");
    const join = (...values) => values.filter(Boolean).join(" · ");
    switch (k) {
      case "staff": return [r["Fixed Clients"] || "No fixed clients",join(hour(r.Hour)+" IST",r["Custom Text"])];
      case "breaks": return [pair(r.StartTime,r.EndTime),join(r.Date,r.EndTime ? r.DurationMinutes+" min" : r.Status)];
      case "shifts": return [pair(r.Start_Time,r.End_Time),join(r.Date,r.Duration || r.Status,r.Notes)];
      case "overrides": return [pair(hour(r.NewStart),hour(r.NewEnd)),r.Date];
      case "followups": return [join(r.Client,r.Vehicle),join(r.Date,r.Status),
        (r.OriginalEmployee || "Unassigned")+" → "+(r.ForwardedTo || "Unassigned")];
      case "scores": return [r["Fleet score"]+" / 100",join(r.Date,r.Adjustment ? "Adjusted from "+r.Calculated : "Calculated")];
      case "redistribution": return [r.Client,join(r.Date,hour(r.Hour)),r.From_Employee+" → "+r.To_Employee];
    }
  }
  function record(k,row) {
    const [title,detail,extra] = describe(k,row.data);
    const readOnly = k === "redistribution";
    return `<button class="person-record" data-record="${row.index}" data-key="${k}">
      <span><strong>${esc(title)}</strong><small>${esc(detail)}</small>${extra ? "<small>"+esc(extra)+"</small>" : ""}
      ${row.otherId ? '<small class="other-id">Different ID · '+esc(row.data.EmpID || row.data.EmpId)+'</small>' : ""}</span>
      <span>${glyph(readOnly ? "chevron" : "edit")}${readOnly ? "View" : "Edit"}</span></button>`;
  }
  function hourPicker(section) {
    if (!section.create || section.error) return "";
    const now = currentHour();
    // Search and pagination affect the records below, never slot ownership.
    const slots = Array.from({length:24},()=>[]);
    for (const row of section.rows) {
      const hour = row.data.Hour.trim();
      if (hour && slots[+hour]) slots[+hour].push(row);
    }
    const buttons = slots.map((rows,h) => {
      const time = String(h).padStart(2,"0") + ":00";
      const row = rows[0];
      const count = row?.data["Fixed Clients"].split(",").filter(s=>s.trim()).length || 0;
      const duplicate = rows.length > 1;
      const action = duplicate ? "Multiple assignments, edit the individual records below" :
        row ? "Edit " + count + (count === 1 ? " client" : " clients") : "Add assignment";
      const detail = duplicate ? "Multiple" : !row ? "+" : count || (row.data["Custom Text"] ? "Task" : "0");
      return `<button type="button" class="person-hour${row ? " assigned" : ""}"
        ${duplicate ? "disabled" : row ? 'data-key="staff" data-record="'+row.index+'"' : 'data-add="staff" data-hour="'+h+'"'}
        ${now===h ? 'aria-current="time"' : ""} aria-label="${time} IST · ${action}" title="${time} IST · ${action}">
        <strong>${time}</strong><span>${detail}</span></button>`;
    }).join("");
    return `<div class="person-hours"><div><strong>Recurring hours</strong><span>Now · ${String(now).padStart(2,"0")}:00 IST</span></div>
      <div class="person-hour-grid" role="group" aria-label="Recurring client assignments by hour in IST">${buttons}</div>
      <small>Numbers show client counts. Select + to add an hour.</small></div>`;
  }
  function card(key,filtered) {
    const k = key === "shifts" && overrides ? "overrides" : key;
    const rows = filtered[k], section = data.sections[k];
    const count = Math.ceil(rows.length/perPage);
    const page = pages[k] = Math.max(0,Math.min(count-1,pages[k] || 0));
    const records = rows.slice(page*perPage,(page+1)*perPage).map(row=>record(k,row)).join("");
    const add = key === "shifts" ? "overrides" : k;
    let controls = k === "staff" ? hourPicker(section) : "";
    if (key === "shifts") controls = `<button class="person-toggle" data-action="shifts" aria-pressed="${overrides}">${overrides ? "Show shift log" : "Show overrides ("+filtered.overrides.length+")"}</button>`;
    if (key === "followups") controls = `<button class="person-toggle" data-action="pending" aria-pressed="${pendingOnly}">Pending only</button>`;
    if (key === "scores") controls = '<small>Adjustments apply in Fleet Swipe only.</small>';
    return `<section id="person-${key}" class="manager-panel person-card" tabindex="-1">
      <div class="person-bar"><h4>${glyph(icons[k])}${k==="overrides" ? "Overrides" : titles[key]} <span class="badge">${section.error ? "—" : rows.length}</span></h4>
        ${data.sections[add].create ? `<button class="btn btn-sm" data-add="${add}">+ ${addLabels[add]}</button>` : ""}</div>
      ${controls}
      ${records || `<p class="muted text-sm">${esc(section.error || "No matching records.")}</p>`}
      ${count > 1 ? `<div class="person-pager">
        <button data-page="-1" data-key="${k}" ${!page?"disabled":""}>Previous</button>
        <span>${page+1} / ${count}</span>
        <button data-page="1" data-key="${k}" ${page+1===count?"disabled":""}>Next</button></div>` : ""}
    </section>`;
  }
  function render() {
    const needle = query.toLowerCase().trim();
    const day = date.split("-").reverse().join("/");
    const filtered = {};
    for (const [k,section] of Object.entries(data.sections)) {
      filtered[k] = section.rows.filter(({data:r,otherId})=>
        (includeOthers || !otherId) && (!day || k === "staff" || r.Date === day) &&
        (!needle || Object.values(r).some(v=>v.toLowerCase().includes(needle))));
    }
    const clients = new Set(filtered.staff.flatMap(({data:r})=>r["Fixed Clients"].split(",").map(n=>n.trim()).filter(Boolean)));
    const pending = filtered.followups.filter(({data:r})=>/^pending/i.test(r.Status));
    if (pendingOnly) filtered.followups = pending;
    const stats = [["staff","Clients",clients.size],["breaks","Breaks",filtered.breaks.length],["shifts","Shifts",filtered.shifts.length],["followups","Pending",pending.length],["scores","Score",filtered.scores[0]?.data["Fleet score"] ?? "—"]];
    $("person-summary").innerHTML = stats.map(([k,label,value])=>
      `<button data-jump="${k}" title="${k==="scores" ? "Latest matching score" : titles[k]}"><strong>${data.sections[k].error ? "—" : esc(value)}</strong>${label}</button>`).join("");
    $("person-sections").innerHTML = Object.keys(titles).map(k=>card(k,filtered)).join("");
  }
  root.oninput = e => {
    if (!data.person) { directoryQuery = e.target.value; directory(); return; }
    if (e.target.id === "person-other") includeOthers = e.target.checked;
    query = $("person-search").value;
    date = $("person-date").value;
    pages = {};
    render();
  };
  root.onclick = e => {
    const button = e.target.closest("button");
    if (!button) return;
    const {action,person,record,key,page,add,jump} = button.dataset;
    if (person !== undefined) return select(data.people[+person]);
    if (record) {
      const section = data.sections[key];
      const row = section.rows.find(r=>r.index===+record);
      if (!Object.keys(section.fields).length) return inspectRecord(row,key);
      return openEditor(row,null,section);
    }
    if (add) return openEditor(null,null,data.sections[add],button.dataset.hour);
    if (jump) {
      if (jump === "shifts" && overrides) { overrides = false; render(); }
      if (jump === "followups" && !pendingOnly) { pendingOnly = true; pages.followups = 0; render(); }
      const target = $("person-"+jump);
      target.focus({preventScroll:true});
      target.scrollIntoView({block:"start"});
      return;
    }
    if (page) pages[key] += Number(page);
    else if (action === "back") return select(null);
    else if (action === "refresh") return refresh();
    else if (action === "related") return related(data.person.name);
    else if (action === "shifts") overrides = !overrides;
    else if (action === "pending") { pendingOnly = !pendingOnly; pages.followups = 0; }
    else if (action === "reset") {
      $("person-search").value = query = "";
      $("person-date").value = date = "";
      if ($("person-other")) $("person-other").checked = includeOthers = false;
      pages = {};
      pendingOnly = false;
    }
    const cardId = button.closest(".person-card")?.id;
    render();
    if (cardId) $(cardId).focus({preventScroll:true});
  };
  return {show,clear};
}
