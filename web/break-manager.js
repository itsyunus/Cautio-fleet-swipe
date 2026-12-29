// Read-only Fleet view. The separate admin application handles all record edits.
function createBreakManager() {
  const view = $("view-break-manager");
  const report = $("manager-report");
  const frame = $("break-manager-frame");
  const link = $("break-manager-link");
  const toggle = $("manager-toggle");
  const status = $("break-manager-status");
  const refresh = $("manager-refresh");
  const search = $("manager-search");
  const date = $("manager-date");
  const sort = $("manager-sort");
  const mine = $("manager-mine");
  const team = $("manager-team");
  const more = $("manager-more");
  const picker = $("manager-picker");
  const sheet = $("manager-sheet");
  const query = $("manager-query");
  const grid = sheet.querySelector(".manager-grid");
  let page = 0, order = "", direction = 1;
  const pageSize = 40;
  let active = false;
  let revision = 0;
  let records = null;
  let personal = false;
  let limit = pageSize;

  function employeeId() {
    return String(state.connections.crm?.user?.empId ?? "").trim().toLowerCase();
  }

  // Sheet dates are day/month/year and times may use a 12-hour clock.
  function timestamp(row) {
    const [day, month, year] = row.date.split("/").map(Number);
    const parts = row.startTime.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?/i);
    if (!year) return 0;
    let hour = Number(parts?.[1] || 0);
    if (parts?.[4]) hour = hour % 12 + (parts[4].toLowerCase() === "pm" ? 12 : 0);
    return Date.UTC(year, month - 1, day, hour, Number(parts?.[2] || 0), Number(parts?.[3] || 0));
  }

  function normalize(row) {
    const item = {};
    for (const field of ["name", "empId", "date", "startTime", "endTime", "status"]) {
      item[field] = String(row[field] ?? "").trim();
    }
    item.searchText = Object.values(item).join(" ").toLowerCase();
    item.minutes = Math.max(0, parseFloat(row.duration) || 0);
    item.time = timestamp(item);
    return item;
  }

  function render(reset = true) {
    if (!records) return;
    if (reset) limit = pageSize;
    const id = employeeId();
    mine.disabled = !id;
    mine.title = id ? "" : "Connect your CRM account to see your own breaks";
    if (!id) personal = false;
    for (const button of [mine, team]) {
      const selected = (button === mine) === personal;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-pressed", String(selected));
    }
    const query = search.value.trim().toLowerCase();
    const rows = records.filter(row => (!personal || row.empId.toLowerCase() === id)
      && (!date.value || date.value === row.date) && row.searchText.includes(query));
    if (sort.value === "oldest") rows.reverse();
    if (sort.value === "longest") rows.sort((a, b) => b.minutes - a.minutes);

    const totals = new Map();
    let minutes = 0, longest = 0, running = 0, completed = 0;
    for (const row of rows) {
      minutes += row.minutes;
      longest = Math.max(longest, row.minutes);
      if (/^running$/i.test(row.status)) running++;
      if (/^completed$/i.test(row.status)) completed++;
      const key = row.empId || row.name;
      const entry = totals.get(key) || { name: row.name || key || "Unknown", minutes: 0, count: 0 };
      entry.minutes += row.minutes;
      entry.count++;
      totals.set(key, entry);
    }
    const stats = [
      ["Breaks", rows.length], ["Total time", Math.round(minutes), "min"],
      ["Average", rows.length ? +(minutes / rows.length).toFixed(1) : 0, "min"],
      ["Longest", longest, "min"], ["Completed", completed], ["Running", running],
    ];
    $("manager-stats").innerHTML = stats.map(([label, value, unit]) =>
      `<div><dt>${label}</dt><dd>${value.toLocaleString()}${unit ? " <small>min</small>" : ""}</dd></div>`).join("");
    $("manager-count").textContent = rows.length.toLocaleString();
    $("manager-rows").innerHTML = rows.slice(0, limit).map(row => {
      const tone = /^running$/i.test(row.status) ? "tag-amber" : /^completed$/i.test(row.status) ? "tag-green" : "tag-muted";
      return `<div class="manager-row">
        <div><strong>${escapeHtml(row.name || "Unknown")}</strong><small>${escapeHtml(row.empId)}</small></div>
        <div>${escapeHtml(row.date)}<small>${escapeHtml(row.startTime || "—")} – ${escapeHtml(row.endTime || "…")}</small></div>
        <span class="tag ${tone}">${escapeHtml(row.status || "Unknown")}</span>
        <strong>${row.minutes} min</strong>
      </div>`;
    }).join("") || `<p class="muted">${records.length ? "No breaks match these filters." : "No breaks recorded yet."}</p>`;
    more.classList.toggle("hidden", rows.length <= limit);

    const leaders = [...totals.values()].sort((a, b) => b.minutes - a.minutes).slice(0, 8);
    $("manager-ranking").classList.toggle("hidden", personal || !leaders.length);
    $("manager-totals").innerHTML = leaders.map(entry =>
      `<li><strong>${escapeHtml(entry.name)}</strong><span>${entry.minutes} min</span>
        <meter min="0" max="${leaders[0].minutes || 1}" value="${entry.minutes}" aria-label="Total minutes"></meter>
        <small>${entry.count} break${entry.count === 1 ? "" : "s"} · ${+(entry.minutes / entry.count).toFixed(1)} min average</small>
      </li>`).join("");
  }

  function renderSheet() {
    const columns = Object.keys(records[0] || {});
    const needle = query.value.toLowerCase().trim();
    const rows = needle ? records.filter(r => Object.values(r).some(v => String(v).toLowerCase().includes(needle))) : records.slice();
    if (order) {
      const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
      rows.sort((a, b) => direction * compare.compare(a[order], b[order]));
    }
    const pages = Math.max(1, Math.ceil(rows.length / pageSize));
    page = Math.min(page, pages - 1);
    const start = page * pageSize;
    const totals = picker.value === "overview"
      ? " · " + rows.reduce((n, row) => n + Number(row.Rows || 0), 0).toLocaleString() + " sheet rows"
      : "";
    $("manager-results").textContent = rows.length.toLocaleString() + (picker.value === "overview" ? " tabs" : " records") + totals;
    $("manager-columns").innerHTML = "<tr>" + columns.map((key, index) => {
      const sorted = key === order;
      const arrow = sorted ? (direction > 0 ? " ↑" : " ↓") : "";
      const aria = sorted ? (direction > 0 ? "ascending" : "descending") : "none";
      return `<th scope="col" aria-sort="${aria}"><button data-column="${index}">${escapeHtml(key.replaceAll("_", " "))}${arrow}</button></th>`;
    }).join("") + "</tr>";
    $("manager-cells").innerHTML = rows.slice(start, start + pageSize).map(row =>
      "<tr>" + columns.map(key => `<td>${escapeHtml(row[key] ?? "")}</td>`).join("") + "</tr>"
    ).join("") || `<tr><td colspan="${columns.length || 1}">No matching records.</td></tr>`;
    $("manager-pages").textContent = `Page ${page + 1} of ${pages}`;
    $("manager-prev").disabled = !page;
    $("manager-next").disabled = page + 1 >= pages;
    grid.scrollTop = 0;
  }

  function dashboard(open) {
    if (open) frame.src = link.href;
    else frame.removeAttribute("src");
    view.classList.toggle("show-admin", open);
    if (open) $("break-manager-title").textContent = "Cautio Admin";
    frame.classList.toggle("hidden", !open);
    report.classList.toggle("hidden", open || !records || picker.value !== "breaks");
    sheet.classList.toggle("hidden", open || !records || picker.value === "breaks");
    picker.parentElement.classList.toggle("hidden", open);
    refresh.classList.toggle("hidden", open);
    link.classList.toggle("hidden", !open);
    status.classList.toggle("hidden", open);
    toggle.textContent = open ? "Back to reports" : "Full dashboard";
    toggle.setAttribute("aria-expanded", String(open));
    $("manager-note").textContent = open ? "Changes are live · Dry run doesn’t apply" : "Live CRM records · Read only";
    view.scrollTop = 0;
  }

  async function load() {
    const request = ++revision;
    const key = picker.value;
    records = null;
    dashboard(false);
    $("break-manager-title").textContent = picker.selectedOptions[0].textContent;
    refresh.disabled = true;
    toggle.classList.add("hidden");
    status.textContent = "Loading report…";
    try {
      const result = await authFetch("break_manager", { report: key });
      if (request !== revision || !state.auth.unlocked) return;
      if (!result.url || new URL(result.url).protocol !== "https:") {
        status.textContent = "Break Manager needs an HTTPS address in the server’s BREAK_MANAGER_URL setting.";
        return;
      }
      if (picker.disabled && result.reports) {
        picker.replaceChildren();
        for (const [label, options] of Object.entries(result.reports)) {
          const group = document.createElement("optgroup");
          group.label = label;
          for (const [value, name] of Object.entries(options)) group.append(new Option(name, value));
          picker.append(group);
        }
        picker.value = key;
        picker.disabled = false;
      }
      link.href = result.url;
      toggle.classList.remove("hidden");
      if (!Array.isArray(result.records)) {
        status.textContent = "Couldn’t load this report. Refresh or open the full dashboard.";
        return;
      }
      status.textContent = "";
      if (key !== "breaks") {
        records = result.records;
        sheet.classList.remove("hidden");
        renderSheet();
        return;
      }
      records = result.records.map(normalize).sort((a, b) => b.time - a.time);
      const previous = date.value;
      const dates = new Set(records.map(row => row.date).filter(Boolean));
      date.replaceChildren(new Option("All dates", ""), ...Array.from(dates, d => new Option(d, d)));
      if (dates.has(previous)) date.value = previous;
      report.classList.remove("hidden");
      render();
    } catch (error) {
      if (request !== revision) return;
      if (error.status === 401) lockProtectedViews(false);
      else status.textContent = "Couldn’t reach Break Manager. Refresh to try again.";
    } finally {
      if (request === revision) refresh.disabled = false;
    }
  }

  function setActive(next) {
    if (active === next) return;
    active = next;
    if (active) {
      personal = Boolean(employeeId());
      load();
      return;
    }
    // Discard the iframe and any personal data, including late responses.
    revision++;
    records = null;
    dashboard(false);
    link.removeAttribute("href");
    toggle.classList.add("hidden");
    picker.value = "breaks";
    page = 0;
    order = query.value = "";
    for (const key of ["columns", "cells", "pages", "results"]) $("manager-" + key).replaceChildren();
    search.value = "";
    date.replaceChildren();
    sort.value = "newest";
    for (const key of ["rows", "totals", "count", "stats"]) $("manager-" + key).replaceChildren();
    status.textContent = "";
  }

  picker.onchange = () => {
    page = 0;
    order = query.value = "";
    grid.scrollLeft = 0;
    load();
  };
  query.oninput = () => { page = 0; renderSheet(); };
  $("manager-columns").onclick = event => {
    const button = event.target.closest("button");
    if (!button) return;
    const key = Object.keys(records[0])[button.dataset.column];
    direction = order === key ? -direction : 1;
    order = key;
    page = 0;
    renderSheet();
    $("manager-columns").querySelector('[aria-sort]:not([aria-sort="none"]) button')?.focus();
  };
  $("manager-prev").onclick = () => { page--; renderSheet(); };
  $("manager-next").onclick = () => { page++; renderSheet(); };
  toggle.onclick = () => {
    if (frame.hasAttribute("src")) load();
    else dashboard(true);
  };
  refresh.onclick = load;
  mine.onclick = () => { personal = true; render(); };
  team.onclick = () => { personal = false; render(); };
  search.oninput = date.onchange = sort.onchange = () => render();
  more.onclick = () => { limit += pageSize; render(false); };
  function updateEmployee() {
    if (active && records && picker.value === "breaks") render();
  }

  return { setActive, updateEmployee };
}
