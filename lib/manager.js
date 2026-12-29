import reports from "../config/manager-reports.json" with { type: "json" };

const tables = Object.assign({}, ...Object.values(reports));
const privateColumn = /password|passwd|secret|token|api.?key|private.?key|session|cookie|authorization|^_/i;

function selectReport(key, data) {
  if (key === "breaks") {
    return data.map(({ empId, name, date, startTime, endTime, duration, status }) =>
      ({ empId, name, date, startTime, endTime, duration, status }));
  }
  if (key === "overview") {
    return [...data.crmTabs, ...data.issueTabs].map(({ name, rows }, index) =>
      ({ Sheet: index < data.crmTabs.length ? "CRM" : "Issues", Tab: name, Rows: rows }));
  }
  if (key === "clients") {
    return data.clients.map(c => ({
      Client: c.name, Status: c.isHidden ? "Hidden" : "Active", Hours: c.hoursRaw,
      Notes: c.notes.length, Reassignments: c.redistributions.length,
    }));
  }
  const headers = data.headers.filter(h => h && !privateColumn.test(h));
  return data.data.map(row => Object.fromEntries(headers.map(h => [h, row[h] ?? ""])));
}

// Called only after Fleet authentication. Never accept an upstream URL or method from the client.
export async function readManagerReport(key) {
  const url = process.env.BREAK_MANAGER_URL?.trim() || "";
  const result = { ok: true, configured: url.startsWith("https://"), reports, records: null };
  if (!url.startsWith("https://") || typeof key !== "string" || !Object.hasOwn(tables, key)) return result;
  const path = ["overview", "clients", "breaks"].includes(key) ? "/api/" + key : "/api/tab/" + key;
  try {
    const response = await fetch(new URL(path, url), {
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(14000),
    });
    if (response.ok) result.records = selectReport(key, await response.json());
  } catch {
    // Distinguish an unavailable report from an empty report.
  }
  return result;
}
