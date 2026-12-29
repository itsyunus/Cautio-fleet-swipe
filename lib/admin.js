import { adminAccess } from "./passcode.js";
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { JWT } from "google-auth-library";

const LOG = "Fleet_Admin_Log";
const logHeaders = ["UTC", "Actor", "Report", "Action", "Record", "Reason", "Before", "After"];
const sheet = (title, label, columns, edit, book = "crm") =>
  ({ title, label, columns: columns.split("|"), edit, book });
const reports = {
  breaks: sheet("Breaks", "Breaks", "Name|Date|StartTime|EndTime|DurationMinutes|Status|EmpId",
    { Date:"date", StartTime:"time", EndTime:"end" }),
  staff: sheet("Employee_Hours", "Client assignments", "Employee|Hour|Fixed Clients|Custom Text",
    { "Fixed Clients":"clients", "Custom Text":"text" }),
  clients: sheet("Client_Timings", "Client timings", "Client Name|Hours", { Hours:"hours" }),
  followups: sheet("Footage_Followup", "Footage follow-ups", "IssueID|Client|Vehicle|ForwardedTo|Status|Date|Time|OriginalEmployee|ClosedBy|ClosedAt",
    { ForwardedTo:"employee", Status:"followup" }),
  scores: sheet("Daily_Summary", "Performance scores", "Employee|Date|EmpID|Clients_Assigned|Clients_Completed|Vehicles_Assigned|Vehicles_Checked|Alerts|Fatigue|Misaligns|Break_Minutes",
    { Adjustment:"score" }),
  updates: sheet("CRM_Updates", "Client updates", "Employee|Client|Date|Slot|Status|Notes|Alert_Count|Fatigue_Count|Live_Vehicles",
    { Notes:"text", Status:"required", Alert_Count:"number", Fatigue_Count:"number", Live_Vehicles:"number" }),
  daily: sheet("Daily_Summary", "Daily summaries", "Employee|Date|Clients_Assigned|Clients_Completed|Vehicles_Assigned|Vehicles_Checked|Alerts|Fatigue|Misaligns|Break_Minutes",
    { Clients_Assigned:"number", Clients_Completed:"number", Vehicles_Assigned:"number", Vehicles_Checked:"number", Alerts:"number", Fatigue:"number", Misaligns:"number", Break_Minutes:"number" }),
  monthly: sheet("Monthly_History", "Monthly summaries", "Employee|Label|From_Date|To_Date|Total_Clients|Total_Completed|Total_Pending|Total_Vehicles|Vehicles_Monitored",
    { Total_Clients:"number", Total_Completed:"number", Total_Vehicles:"number", Vehicles_Monitored:"number" }),
  notes: sheet("Client_Notes", "Client notes", "Client|Hour|Note|Status|MarkedBy|MarkedAt", { Note:"required", Status:"required" }),
  hidden: sheet("Client_Hidden", "Hidden clients", "Client|Date|Status|Reason|MarkedBy", { Status:"visibility", Reason:"required" }),
  shifts: sheet("Shift_Log", "Shift log", "Name|Date|Start_Time|End_Time|Status|Duration|Notes", { Start_Time:"time", End_Time:"end", Notes:"text" }),
  overrides: sheet("Shift_Overrides", "Shift overrides", "Name|Date|NewStart|NewEnd|EmpId", { NewStart:"hour", NewEnd:"hour" }),
  leaves: sheet("Leaves", "Leave", "Name|Date|LeaveFrom_Hour|LeaveTo_Hour|Reason|DayType|State",
    { LeaveFrom_Hour:"hour", LeaveTo_Hour:"hour", Reason:"text" }),
  calls: sheet("Offline_Calls", "Offline calls", "Employee|Client|Vehicle|Date|Time|Running Status|Remarks|Category",
    { "Running Status":"required", Remarks:"text", Category:"text" }),
  offline: sheet("Offline_Reports", "Offline reports", "Employee|Client|Date|Hour|Vehicles|Status", { Vehicles:"text", Status:"required" }),
  exclusions: sheet("Offline_Report_Exclusions", "Exclusions", "Client|Reason|Status|MarkedBy", { Reason:"required", Status:"required" }),
  issues: sheet("Issues- Realtime", "Issues", "Issue Id|Clients|Vehicle Number|Assigned To|Issue Details|Remarks (Incident Details)|JIRA ticket ID|Resolved Y/N",
    { "Assigned To":"text", "Issue Details":"required", "Remarks (Incident Details)":"text", "JIRA ticket ID":"text" }, "issues"),
  allocations: sheet("Allocations ", "Allocations", "Cust Name-City|City|Name", { Name:"required", City:"required" }, "issues"),
  vehicles: sheet("Vehicles Locations", "Vehicle locations", "Client|Vehicle Number|Location", { Location:"required" }, "issues"),
  history: sheet(LOG, "Change history", logHeaders.join("|"), {}),
  issue_history: sheet(LOG, "Fleet issue history", logHeaders.join("|"), {}, "issues"),
};
const digest = text => createHash("sha256").update(text).digest();
export function validKey(key, hash = process.env.FLEET_ADMIN_KEY_SHA256) {
  return typeof key === "string" && /^[a-f0-9]{64}$/.test(hash || "") &&
    timingSafeEqual(digest(key), Buffer.from(hash, "hex"));
}
class InputError extends Error {}
function check(condition, message) {
  if (!condition) throw new InputError(message);
}
const conflict = "The record changed. Refresh and review it again.";
const list = text => text.split(",").map(v => v.trim()).filter(Boolean);
const unique = values => [...new Set(values.filter(Boolean))].sort();
const fingerprint = value => digest(JSON.stringify(value)).toString("base64url");
const normalize = v => String(v ?? "").trim();
const timestamp = () => new Date().toLocaleString("en-GB", { timeZone:"Asia/Kolkata" }).replace(",", "");

export function timeSeconds(value) {
  const m = value.trim().match(/^(\d{1,2}):(\d\d)(?::(\d\d))?\s*(am|pm)?$/i);
  check(m && +m[2] < 60 && +(m[3] || 0) < 60 &&
    (m[4] ? +m[1] >= 1 && +m[1] <= 12 : +m[1] < 24), "Enter a valid time.");
  const h = m[4] ? +m[1] % 12 + (/pm/i.test(m[4]) ? 12 : 0) : +m[1];
  return h * 3600 + Number(m[2]) * 60 + Number(m[3] || 0);
}
function fieldValue(type, raw, options) {
  check(typeof raw === "string" && raw.length <= 4000, "Invalid field value.");
  const v = raw.trim();
  if (type === "text" || (type === "end" && !v) || (type === "score" && !v)) return v;
  if (type === "hours") {
    const hours = v.split(/[,\s]+/).filter(Boolean);
    check(hours.every(x => /^\d{1,2}$/.test(x) && +x < 24), "Hours must be between 0 and 23.");
    return [...new Set(hours.map(Number))].sort((a,b) => a-b).join(", ");
  }
  if (type === "clients") {
    const names = list(v);
    check(names.every(n => options.clients.includes(n)), "Select clients listed in Client timings.");
    return [...new Set(names)].join(", ");
  }
  check(v, "A required field is blank.");
  if (type === "employee") check(options.employees.includes(v), "Select a roster employee.");
  if (type === "visibility") check(["Hidden","Active"].includes(v), "Invalid visibility.");
  if (type === "followup") check(["Pending","Closed"].includes(v), "Invalid status.");
  if (type === "date") {
    const [d,m,y] = v.split("/").map(Number);
    const date = new Date(Date.UTC(y,m-1,d));
    check(date.getUTCFullYear() === y && date.getUTCMonth() === m-1 && date.getUTCDate() === d &&
      /^\d{2}\/\d{2}\/20\d{2}$/.test(v), "Use a valid DD/MM/YYYY date.");
  }
  if (type === "time" || type === "end") {
    const t = timeSeconds(v);
    return new Date(t*1000).toISOString().slice(11,19);
  }
  if (["score","number","hour"].includes(type)) {
    const max = type === "score" ? 100 : type === "hour" ? 24 : 1000000;
    check(/^\d+$/.test(v) && +v <= max, "Enter a whole number from 0 to " + max + ".");
    return String(+v);
  }
  return v;
}

// Break Manager's daily summary calculation. Manual scores never overwrite source metrics.
export function score(r) {
  const n = k => Math.max(0, parseInt(r[k],10) || 0);
  const points = (a,b) => n(a) ? 40*Math.min(1,n(b)/n(a)) : 40;
  const raw = points("Clients_Assigned","Clients_Completed") + points("Vehicles_Assigned","Vehicles_Checked")
    + Math.min(20,n("Alerts")*.4) - n("Fatigue")*.5 - n("Misaligns")*.2 - Math.max(0,n("Break_Minutes")-60)*.15;
  return String(Math.min(100,Math.max(0,Math.round(raw))));
}

const cells = values => ({ values: values.map(v => ({ userEnteredValue: { stringValue: String(v) } })) });
function append(sheetId, values) {
  return { appendCells:{ sheetId, rows:[cells(values)], fields:"userEnteredValue" } };
}
function cell(sheetId, row, col, value) {
  check(col >= 0 && row >= 2, "Field not found. Refresh the report.");
  return { updateCells:{ start:{sheetId,rowIndex:row-1,columnIndex:col}, rows:[cells([value])], fields:"userEnteredValue" } };
}

let client;
export function sheetsApi(account) {
  client ||= new JWT({ email:account.email, key:account.key, scopes:["https://www.googleapis.com/auth/spreadsheets"] });
  return async (book, path, body) => {
    const { data } = await client.request({
      url:"https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(account[book]) + path,
      method:body ? "POST" : "GET", data:body, retry:false, timeout:18000,
    });
    return data;
  };
}

async function snapshot(api, report, writing) {
  const spec = reports[report];
  const { book, title } = spec;
  const needIds = writing || title === LOG || report === "scores";
  const ids = new Map();
  if (needIds) {
    const meta = await api(book, "?fields=sheets.properties(sheetId,title)");
    for (const s of meta.sheets) ids.set(s.properties.title, s.properties.sheetId);
  }
  const exists = !needIds || ids.has(title);
  check(exists || title === LOG, "This report is unavailable.");
  const ranges = {};
  if (exists) ranges.rows = "'" + title + "'!A:" + (title === LOG ? "H" : report === "updates" ? "L" : report === "issues" ? "R" : "Z");
  if (ids.has(LOG) && report === "scores") ranges.log = "'" + LOG + "'!A:H";
  if (["staff","followups"].includes(report)) ranges.names = "'Credentials'!B2:B";
  if (report === "staff") ranges.clients = "'Client_Timings'!A2:A";
  const tables = {};
  if (Object.keys(ranges).length) {
    const params = new URLSearchParams();
    for (const range of Object.values(ranges)) params.append("ranges", range);
    const data = await api(book, "/values:batchGet?" + params);
    Object.keys(ranges).forEach((k,i) => { tables[k] = data.valueRanges[i].values || []; });
  }
  const [heading = [], ...raw] = tables.rows || [];
  const headers = heading.map(normalize);
  if (exists) check(spec.columns.every(k => headers.indexOf(k) >= 0 && headers.indexOf(k) === headers.lastIndexOf(k)),
    "The column layout changed. Check this sheet before editing.");
  const overrides = new Map();
  for (const r of tables.log || []) if (r[2] === "scores") overrides.set(r[4], JSON.parse(r[7]).Adjustment);
  const records = [];
  const indexes = spec.columns.map(k => headers.indexOf(k));
  raw.forEach((row,i) => {
    if (!row.some(Boolean)) return;
    const data = Object.fromEntries(spec.columns.map((k,j) => [k, String(row[indexes[j]] ?? "")]));
    if (report === "scores") {
      data.Calculated = score(data);
      data.Adjustment = overrides.get(scoreId(data)) ?? "";
      data["Fleet score"] = data.Adjustment || data.Calculated;
    }
    records.push({ index:i+2, data, version:fingerprint([row,data.Adjustment]) });
  });
  // An assignment can affect a second employee. Detect changes to either side.
  if (report === "staff") {
    const version = fingerprint(raw);
    for (const r of records) r.version = fingerprint([version,r.index]);
  }
  const options = {
    employees:unique((tables.names || []).map(r => normalize(r[0]))),
    clients:unique((tables.clients || []).map(r => normalize(r[0]))),
  };
  return { report, spec, records, ids, id:ids.get(title), options, headers };
}

function scoreId(row) { return JSON.stringify([row.EmpID || row.Employee,row.Date]); }
function validateAssignment(records, target, changes) {
  const names = list(changes["Fixed Clients"] ?? target.data["Fixed Clients"]);
  for (const other of records) {
    if (other === target || +other.data.Hour !== +target.data.Hour) continue;
    check(other.data.Employee !== target.data.Employee, "This employee already has a row for that hour.");
    check(!list(other.data["Fixed Clients"]).some(n=>names.includes(n)),
      "A client already has an owner at this hour. Remove that assignment first.");
  }
}

export function prepare(snap, body) {
  const {spec,records,report,options,headers,id} = snap;
  const reason = normalize(body.reason);
  check(reason.length >= 3 && reason.length <= 500, "Enter a reason (3–500 characters).");
  check(spec.title !== LOG, "History is read only.");
  const requests = [];
  const now = new Date().toISOString();
  let before = {}, after = {}, target;
  if (body.op === "add") {
    check(report === "staff", "Only assignments can be added here.");
    const { Employee, Hour } = body;
    check(options.employees.includes(Employee) && /^([0-9]|1[0-9]|2[0-3])$/.test(String(Hour)), "Choose an employee and hour.");
    after = { Employee, Hour:String(Hour), "Fixed Clients":fieldValue("clients",body.changes?.["Fixed Clients"],options),
      "Custom Text":fieldValue("text",body.changes?.["Custom Text"] || "", options) };
    check(after["Fixed Clients"] || after["Custom Text"], "Choose a client or enter a custom task.");
    validateAssignment(records,{data:after},after);
    target = Employee + " · " + Hour;
    requests.push(append(id,headers.map(k => after[k] ?? "")));
  } else {
    const row = records.find(r => r.index === body.index);
    check(row && row.version === body.version, conflict);
    before = row.data;
    target = String(row.index);
    if (body.op === "transfer") {
      const { client, employee } = body;
      check(report === "staff" && options.employees.includes(employee) && before.Employee !== employee,
        "Choose a different roster employee.");
      const names = list(before["Fixed Clients"]);
      check(names.includes(client) && options.clients.includes(client), "Select an assigned client.");
      const matches = records.filter(r => r.data.Employee === employee && +r.data.Hour === +before.Hour);
      check(matches.length <= 1, "Resolve duplicate destination hours first.");
      const destination = matches[0];
      const original = destination?.data || {Employee:employee, Hour:before.Hour, "Custom Text":"", "Fixed Clients":""};
      const received = {...original,"Fixed Clients":[...list(original["Fixed Clients"]),client].join(", ")};
      check(!records.some(r => r !== row && +r.data.Hour === +before.Hour &&
        list(r.data["Fixed Clients"]).includes(client)), "Another employee already has this assignment.");
      const source = {...before,"Fixed Clients":names.filter(n=>n !== client).join(", ")};
      const col = headers.indexOf("Fixed Clients");
      requests.push(cell(id,row.index,col,source["Fixed Clients"]));
      if (destination) requests.push(cell(id,destination.index,col,received["Fixed Clients"]));
      else requests.push(append(id,headers.map(k=>received[k] ?? "")));
      before = {source:before,destination:original};
      after = {source,destination:received};
      target = client + " · hour " + source.Hour;
    } else if (body.op === "remove") {
      check(report === "breaks" && body.confirm === "REMOVE", "Confirm removal of this break.");
      requests.push({deleteDimension:{ range:{sheetId:id,dimension:"ROWS",startIndex:row.index-1,endIndex:row.index} }});
    } else {
      check(body.op === "edit" && body.changes && typeof body.changes === "object", "Invalid edit.");
      const changes = {};
      for (const [k,v] of Object.entries(body.changes)) {
        check(Object.hasOwn(spec.edit,k), "This field is protected.");
        const value = fieldValue(spec.edit[k],v,options);
        if (value !== before[k]) changes[k] = value;
      }
      check(Object.keys(changes).length, "No changes to save.");
      if (report === "staff") validateAssignment(records,row,changes);
      if (report === "breaks") {
        const start = timeSeconds(changes.StartTime ?? before.StartTime);
        const end = changes.EndTime ?? before.EndTime;
        if (end) {
          const duration = (timeSeconds(end)-start+86400)%86400;
          changes.DurationMinutes = String(Math.round(duration/60));
          changes.Status = "Completed";
        } else check(!before.EndTime, "A completed break must have an end time.");
      }
      if (report === "shifts" && ("Start_Time" in changes || "End_Time" in changes)) {
        const start = timeSeconds(changes.Start_Time ?? before.Start_Time);
        const end = changes.End_Time ?? before.End_Time;
        check(end && before.End_Time, "Use the CRM to open or close a shift. Only finished shifts can be corrected here.");
        const minutes = Math.floor(((timeSeconds(end)-start+86400)%86400)/60);
        changes.Duration = Math.floor(minutes/60) + "h " + minutes%60 + "m";
      }
      if (report === "monthly" && ("Total_Clients" in changes || "Total_Completed" in changes)) {
        const remaining = Number(changes.Total_Clients ?? before.Total_Clients) - Number(changes.Total_Completed ?? before.Total_Completed);
        check(Number.isInteger(remaining) && remaining >= 0, "Completed clients cannot exceed the total.");
        changes.Total_Pending = String(remaining);
      }
      if (report === "followups" && changes.Status) {
        const closed = changes.Status === "Closed";
        changes.Status = closed ? "Closed — " + reason : "Pending";
        changes.ClosedBy = closed ? "Fleet Admin" : "";
        changes.ClosedAt = closed ? timestamp() : "";
      }
      if (report === "scores") {
        check(before.Date && (before.EmpID || before.Employee), "Missing employee or date.");
        target = scoreId(before);
      } else {
        for (const [k,v] of Object.entries(changes)) requests.push(cell(id,row.index,headers.indexOf(k),v));
      }
      after = {...before,...changes};
      if (report === "scores") after["Fleet score"] = after.Adjustment || after.Calculated;
    }
  }
  // Archive the original row and reason in the same Sheets transaction as the write.
  let logId = snap.ids.get(LOG);
  if (logId == null) {
    do { logId = randomInt(1,2147483647); } while ([...snap.ids.values()].includes(logId));
    requests.push({addSheet:{properties:{title:LOG,sheetId:logId,gridProperties:{rowCount:100,columnCount:8}}}});
    requests.push(append(logId,logHeaders));
  }
  requests.push(append(logId,[now,"Fleet owner",report,body.op,target,reason,JSON.stringify(before),JSON.stringify(after)]));
  return requests;
}

export async function runAdmin(api, body) {
  const report = body.report;
  check(typeof report === "string" && Object.hasOwn(reports,report), "Unknown report.");
  check(["list","edit","remove","add","transfer"].includes(body.op), "Unknown action.");
  const snap = await snapshot(api,report,body.op !== "list");
  if (body.op === "list") {
    const query = normalize(body.query).toLowerCase();
    const rows = snap.records.filter(r=>!query || Object.values(r.data).some(v=>v.toLowerCase().includes(query))).reverse();
    const pages = Math.max(1,Math.ceil(rows.length/40));
    const page = Math.max(0,Math.min(pages-1,parseInt(body.page,10)||0));
    const columns = report === "scores" ? ["Employee","Date","Fleet score","Calculated","Adjustment","EmpID"] : snap.spec.columns;
    return { ok:true, report, url:process.env.BREAK_MANAGER_URL, rows:rows.slice(page*40,page*40+40), total:rows.length, page, pages, columns,
      options:snap.options, fields:snap.spec.edit,
      menu:Object.fromEntries(Object.entries(reports).map(([key,s])=>[key,s.label])) };
  }
  const requests = prepare(snap,body);
  await api(snap.spec.book,":batchUpdate",{requests});
  return {ok:true};
}

export async function handleAdmin(req,res,body,token) {
  const credential = req.headers["x-fleet-admin"];
  const access = await adminAccess(body, {owner:validKey(credential), credential, token});
  if (!access.allowed) return res.status(access.status).json(access.body);
  try {
    const account = JSON.parse(process.env.FLEET_SHEETS_ACCOUNT);
    return res.status(200).json(await runAdmin(sheetsApi(account),body));
  } catch (e) {
    if (e.response?.status === 429) return res.status(429).json({error:"Sheets is busy. Wait a minute, then refresh."});
    if (e instanceof InputError) return res.status(409).json({error:e.message});
    return res.status(502).json({error:body.op === "list" ? "Could not read this report from Sheets." :
      "Save could not be confirmed. Check the report and history before retrying."});
  }
}
