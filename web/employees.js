// Profile state lasts only while the owner is in Employees.
function createEmployeePage({glyph,icons,openEditor,inspectRecord,select,related,refresh,currentHour,currentEmployeeId}) {
  const root = $("employee-content");
  const titles = {staff:"Fixed hours",breaks:"Breaks",shifts:"Shifts",followups:"Follow-ups",scores:"Performance",redistribution:"Handoffs"};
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
      <small>Counts show fixed clients only. Select + to add an hour.</small></div>`;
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
    const stats = [["staff","Fixed clients",clients.size],["breaks","Breaks",filtered.breaks.length],["shifts","Shifts",filtered.shifts.length],["followups","Pending",pending.length],["scores","Score",filtered.scores[0]?.data["Fleet score"] ?? "—"]];
    $("person-summary").innerHTML = stats.map(([k,label,value])=>
      `<button data-jump="${k}" title="${k==="scores" ? "Latest matching score" : titles[k]}"><strong>${data.sections[k].error ? "—" : esc(value)}</strong>${label}</button>`).join("");
    $("person-sections").innerHTML = Object.keys(titles).map(k=>card(k,filtered)).join("");
  }
  root.oninput = e => {
    if (!data || e.target.closest(".my-clients")) return;
    if (!data.person) { directoryQuery = e.target.value; directory(); return; }
    if (e.target.id === "person-other") includeOthers = e.target.checked;
    query = $("person-search").value;
    date = $("person-date").value;
    pages = {};
    render();
  };
  root.onclick = e => {
    const button = e.target.closest("button");
    if (!button || !data || button.closest(".my-clients")) return;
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
  return {show,clear,hourPicker};
}

// Count the same rows as Fleet Swipe, including completed and unclaimed
// entries. Never copy the CRM's save permits into an admin record.
function adminPostingList(payload, historical = false) {
  const hour = payload?.hour ?? payload?.slot;
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Array.isArray(payload?.clients)) return null;
  const clients = payload.clients.filter(c=>c?.client && !c.isCustom && !(historical && c.unclaimed)).map(c=>({
    name:String(c.client),
    done:!!(payload.filled?.[c.client]?.status || c.status || (historical && c.filled)),
    unclaimed:!!c.unclaimed,
  }));
  return {hour, clients, date:payload.shiftDate || ""};
}

function createAdminClientQueue({currentHour,hourLabel,hourPicker,glyph,refresh,openSchedule,editHour,handoff}) {
  let generation = 0, dispose;
  function clear() {
    generation++;
    dispose?.();
    dispose = null;
  }

  function show(data, compact = false) {
    const token = ++generation;
    const source = boardSource();
    const account = state.connections.crm?.user;
    const id = String(account?.empId ?? "").trim();
    const matched = !!id && id === data.person?.id;
    const staff = matched && data.sections?.staff;
    const handoffs = matched && data.sections?.redistribution;
    const startHour = currentHour();
    const live = state.settings.data_source === "live";
    const box = document.createElement("section");
    box.className = "manager-panel my-clients";
    const title = compact ? "My posting list" : "My clients";
    box.innerHTML = `<div class="person-bar">
      <div><h3>${title} <span class="badge" data-total></span></h3><small data-user></small></div>
      <div class="my-actions"><select class="input" aria-label="Posting hour" hidden></select>
      <button type="button" class="btn btn-sm" data-refresh>${compact ? "View my clients" : glyph("rotate")+" Refresh"}</button></div></div>
      <p class="muted text-sm" role="status">Loading the posting list…</p>
      <div data-body></div>`;
    const one = selector => box.querySelector(selector);
    const message = one('[role="status"]'), picker = one("select"), body = one("[data-body]");
    const name = account?.name || (matched && data.person.name) || id;
    one("[data-user]").textContent = name || "Fleet Swipe";
    one("[data-refresh]").onclick = refresh;
    const root = $("employee-content");
    if (compact) root.querySelector(".person-head").after(box);
    else root.replaceChildren(box);
    const valid = () => token === generation && box.isConnected && source === boardSource() && currentHour() === startHour;
    function unavailable(text) {
      one("[data-total]").textContent = "";
      message.textContent = text;
      body.replaceChildren();
      if (!compact) {
        const button = document.createElement("button");
        button.className = "btn btn-sm";
        button.type = "button";
        button.textContent = matched ? "Manage recurring hours" : "Employees";
        button.onclick = openSchedule;
        body.append(button);
      }
    }
    function invalidate() {
      if (token !== generation || valid()) return;
      clear();
      one("[data-total]").textContent = one("[data-user]").textContent = "";
      picker.hidden = true;
      body.replaceChildren();
      message.textContent = "The CRM account or hour changed. Refresh to load the new list.";
    }
    const timer = setInterval(invalidate, 15000);
    window.addEventListener("cautio:state-updated",invalidate);
    dispose = () => {
      clearInterval(timer);
      window.removeEventListener("cautio:state-updated",invalidate);
    };

    let selected, current, entries = new Map(), filter = "all", search = "", verified = false;
    function render() {
      if (!valid()) return invalidate();
      const entry = entries.get(selected);
      const now = selected === current.hour;
      const rows = entry?.clients;
      const total = rows?.length;
      const pending = rows?.filter(c=>!c.done).length;
      one("[data-total]").textContent = total ?? "";
      const slot = hourLabel(selected);
      const labels = [name, now ? "Current hour" : "Shift hour", slot, current.date].filter(Boolean);
      one("[data-user]").textContent = labels.join(" · ");
      message.textContent = entry?.notice || "";
      if (compact) {
        body.textContent = pending+" pending · "+(total-pending)+" done";
        return;
      }
      const rules = staff?.rows?.filter(row=>row.data.Hour.trim() && +row.data.Hour === selected) || [];
      const fixed = new Set(rules.flatMap(row=>row.data["Fixed Clients"].split(",").map(n=>n.trim()).filter(Boolean)));
      const canEdit = staff?.create && rules.length <= 1;
      const canHandoff = verified && now && handoffs?.create && data.options.employees.length > 1;
      body.innerHTML = `<div class="my-tools">
        <div class="my-filters" role="group" aria-label="Filter clients">${rows ? [
          ["all","All",total],["pending","Pending",pending],["done","Done",total-pending],
        ].map(([key,label,n])=>`<button type="button" data-filter="${key}" aria-pressed="${key===filter}">${label} <b>${n}</b></button>`).join("") : ""}</div>
        ${rows ? `<label class="crm-search">${glyph("search")}<input type="search" placeholder="Find a client" aria-label="Find a client" autocomplete="off"></label>` : ""}
        </div><div class="my-list"></div>
        <div class="my-rules"><div><strong>Recurring schedule</strong>
          <small>Fixed clients repeat at this hour. CRM may assign additional clients.</small></div>
          <div class="my-actions">${canEdit ? '<button type="button" class="btn btn-sm" data-edit>Edit fixed clients</button>' : ""}
          <button type="button" class="btn btn-sm" data-hours>${staff?.create ? "All 24 hours" : "Employees"}</button></div></div>`;
      const hours = one("[data-hours]");
      hours.onclick = openSchedule;
      if (staff?.create) {
        hours.setAttribute("aria-expanded","false");
        hours.onclick = () => {
          if (!valid()) return invalidate();
          const grid = one(".person-hours");
          hours.setAttribute("aria-expanded",String(!grid));
          if (grid) return grid.remove();
          body.insertAdjacentHTML("beforeend",hourPicker(staff));
          const panel = one(".person-hours");
          panel.onclick = event => {
            const button = event.target.closest("button");
            if (!button || button.disabled) return;
            if (!valid()) return invalidate();
            const row = staff.rows.find(r=>r.index===Number(button.dataset.record));
            editHour(Number(row?.data.Hour ?? button.dataset.hour),row || null);
          };
          panel.scrollIntoView({block:"nearest"});
        };
      }
      if (canEdit) one("[data-edit]").onclick = () => {
        if (!valid()) return invalidate();
        editHour(selected,rules[0] || null);
      };
      if (!rows) return;
      const list = one(".my-list");
      function showClients() {
        const needle = search.trim().toLowerCase();
        const clients = rows.map((c,i)=>({...c,i})).filter(c=>
          (!needle || c.name.toLowerCase().includes(needle)) && (filter === "all" || (filter === "done") === c.done));
        list.innerHTML = clients.map(c=>{
          const move = canHandoff && !c.unclaimed && !c.done && data.options.clients.includes(c.name);
          return `<div class="my-client">
            <div><strong>${escapeHtml(c.name)}</strong>
            ${c.unclaimed ? "<small>Unclaimed</small>" : fixed.has(c.name) ? "<small>Fixed</small>" : ""}</div>
            <span class="tag ${c.done ? "tag-green" : "tag-amber"}">${c.done?"Done":"Pending"}</span>
            ${move ? `<button type="button" class="link-btn" data-move="${c.i}" aria-label="Hand off ${escapeAttr(c.name)}">Hand off</button>` : ""}
          </div>`;
        }).join("") || '<p class="muted text-sm">'+(rows.length ? "No matching clients." : "No clients in this posting list.")+'</p>';
      }
      const input = one("input");
      input.value = search;
      input.oninput = () => { search = input.value; showClients(); };
      one(".my-filters").onclick = e => {
        const button = e.target.closest("[data-filter]");
        if (!button) return;
        filter = button.dataset.filter;
        for (const el of box.querySelectorAll("[data-filter]")) el.setAttribute("aria-pressed",String(el === button));
        showClients();
      };
      list.onclick = e => {
        const button = e.target.closest("[data-move]");
        if (!button || !canHandoff) return;
        if (!valid()) return invalidate();
        handoff(selected,rows[+button.dataset.move].name,valid);
      };
      showClients();
    }

    function showCurrent(list,notice = "") {
      current = list;
      selected = current.hour;
      entries.set(selected,{...list, notice});
      render();
    }
    function showDay(day) {
      if (!valid() || compact || !Array.isArray(day?.timeline) ||
          (current.date && day.date !== current.date)) return;
      for (const e of day.timeline) {
        if (!Number.isInteger(e.hour) || e.hour < 0 || e.hour > 23 || e.hour === current.hour || e.state === "current") continue;
        const list = adminPostingList(e,true);
        const notice = e.isOnLeave ? "On leave." : e.isCustom ? "Other duty." :
          !list || (e.state === "upcoming" && !list.clients.length) ? "CRM has not provided a client list for this hour." : "";
        entries.set(e.hour,notice ? {notice} : list);
      }
      if (entries.size < 2) return;
      picker.replaceChildren(new Option("Now · "+hourLabel(current.hour),current.hour));
      for (const h of entries.keys()) if (h !== current.hour) picker.append(new Option(hourLabel(h),h));
      picker.hidden = false;
      picker.onchange = () => { selected = Number(picker.value); filter = "all"; search = ""; render(); };
    }
    async function load() {
      const cached = live && !state.earlierHour && !state.hourStale && state.boardSource === source &&
        state.slot === startHour && state.clients.length ? adminPostingList(state) : null;
      if (cached) showCurrent(cached,"Showing the posting list while CRM refreshes…");
      try {
        let list;
        if (canReadHours()) {
          const [me,result] = await Promise.all([bridgeFetch("/api/auth/me"),bridgeFetch("/api/clients/current")]);
          if (!valid()) return invalidate();
          const user = me?.data?.user;
          if (me?.status === 0 || me?.status >= 500) throw Error("Unavailable");
          if (!me?.ok || !id || String(user?.empId) !== id || (account.sid && account.sid !== user.sid)) {
            return unavailable("Check the CRM account in Connections, then refresh My clients.");
          }
          if (result?.status === 401 || result?.status === 403 || result?.data?.reason === "expired") {
            return unavailable("Sign in to the CRM in Connections, then refresh My clients.");
          }
          if (result?.ok && !result.data?.reason) list = adminPostingList(result.data);
          verified = matched;
        } else if (live) {
          const result = await api("/api/clients");
          if (result?.ok !== false && result?.source !== "demo") list = adminPostingList(result);
        }
        if (!valid()) return invalidate();
        if (!list) throw Error("Unavailable");
        showCurrent(list);
        if (canReadHours() && !compact) {
          const day = await bridgeFetch("/api/dashboard/my-day").catch(()=>null);
          if (day?.ok) showDay(day.data);
        }
      } catch {
        if (!valid()) return invalidate();
        if (cached) message.textContent = "CRM refresh failed. Showing the last posting list for this hour.";
        else unavailable("Client list unavailable. Check your live CRM connection and refresh.");
      }
    }
    load();
  }
  return {show,clear};
}
