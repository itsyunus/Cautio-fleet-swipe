import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { validKey, handleAdmin, runAdmin } from "../lib/admin.js";

function fixture(title, columns, rows, extra = {}) {
  const writes = [];
  const sets = { [title]: [columns.split("|"), ...rows], ...extra };
  async function api(book,path,body) {
    if (body) {
      assert.equal(path,":batchUpdate");
      writes.push(body.requests);
      return {};
    }
    if (path.startsWith("?")) return {sheets:Object.keys(sets).map((title,sheetId)=>({properties:{title,sheetId}}))};
    const ranges = new URLSearchParams(path.split("?")[1]).getAll("ranges");
    return {valueRanges:ranges.map(range=>({values:sets[range.split("'")[1]]}))};
  }
  return { writes, sets, async select(report) {
    const read = () => runAdmin(api,{report,op:"list"});
    const result = await read();
    const save = (changes, opts={}) => runAdmin(api,{report,op:"edit",...result.rows[0],reason:"Correction",changes,...opts});
    return { read, result, save };
  }};
}
const breakTable = () => fixture("Breaks","EmpId|Name|Date|StartTime|EndTime|DurationMinutes|Status",
  [["T1","Test","01/01/2026","11:55:00 pm","12:10:00 am","15","Completed"]]);

test("admin key is required independently of a session",async()=>{
  const hash = createHash("sha256").update("local-test").digest("hex");
  assert.ok(validKey("local-test",hash));
  assert.ok(!validKey("wrong",hash) && !validKey(undefined,hash) && !validKey("abc",""));
  let status;
  await handleAdmin({headers:{}},{status(n){status=n;return this;},json(){}},{});
  assert.equal(status,403);
});

test("overnight correction includes before and after values in the same transaction",async()=>{
  const f=breakTable();
  const {save}=await f.select("breaks");
  await save({EndTime:"00:20"});
  const changes=f.writes[0];
  assert.equal(changes.find(r=>r.updateCells?.start.columnIndex===5).updateCells.rows[0].values[0].userEnteredValue.stringValue,"25");
  const log=changes.at(-1).appendCells.rows[0].values.map(v=>v.userEnteredValue.stringValue);
  assert.equal(JSON.parse(log[6]).DurationMinutes,"15");
  assert.equal(JSON.parse(log[7]).DurationMinutes,"25");
  assert.equal(log[5],"Correction");
});

test("stale versions, arbitrary columns, empty reasons and unconfirmed deletes fail closed",async()=>{
  const f=breakTable(), {save}=await f.select("breaks");
  await assert.rejects(save({Name:"Other"}),/protected/);
  await assert.rejects(save({StartTime:"26:54"}),/valid time/);
  await assert.rejects(save({}, {op:"remove"}),/Confirm/);
  await assert.rejects(save({}, {op:"remove",confirm:"REMOVE",reason:""}),/reason/);
  f.sets.Breaks[1][1]="Other";
  await assert.rejects(save({}, {op:"remove",confirm:"REMOVE"}),/record changed/);
  assert.equal(f.writes.length,0);
});

test("confirmed deletion removes only one row with an archive",async()=>{
  const f=breakTable(),{save}=await f.select("breaks");
  await save({}, {op:"remove",confirm:"REMOVE"});
  assert.deepEqual(f.writes[0][0].deleteDimension.range,{sheetId:0,dimension:"ROWS",startIndex:1,endIndex:2});
  assert.ok(f.writes[0].at(-1).appendCells);
});

test("score adjustment preserves source facts and can be cleared",async()=>{
  const f=fixture("Daily_Summary","Employee|Date|EmpID|Clients_Assigned|Clients_Completed|Vehicles_Assigned|Vehicles_Checked|Alerts|Fatigue|Misaligns|Break_Minutes",
    [["Test","01/01/2026","E1","10","9","10","9","0","0","0","20"]]);
  const {result,save,read}=await f.select("scores");
  assert.equal(result.rows[0].data.Calculated,"72");
  await assert.rejects(save({Adjustment:"101"}),/whole number/);
  await save({Adjustment:"83"});
  assert.ok(f.writes[0].every(r=>!r.updateCells));
  f.sets.Fleet_Admin_Log=f.writes[0].slice(1).map(r=>r.appendCells.rows[0].values.map(v=>v.userEnteredValue.stringValue));
  assert.equal((await read()).rows[0].data["Fleet score"],"83");
  await (await f.select("scores")).save({Adjustment:""});
  const last=f.writes[1][0].appendCells.rows[0].values;
  assert.equal(JSON.parse(last[7].userEnteredValue.stringValue)["Fleet score"],"72");
});

test("assignments check valid employees, hours, clients and ownership",async()=>{
  const f=fixture("Employee_Hours","Employee|Hour|Fixed Clients|Custom Text",[["Alex","10","Acme",""]],{Credentials:[["Alex"],["Pat"]],Client_Timings:[["Acme"],["Travel"]]});
  const {save}=await f.select("staff");
  const add={op:"add",Employee:"Pat",Hour:"10"};
  await assert.rejects(save({"Fixed Clients":"Acme"},add),/owner/);
  await assert.rejects(save({"Fixed Clients":"Fake"},add),/listed/);
  await save({"Fixed Clients":"Travel"},add);
  assert.equal(f.writes[0][0].appendCells.rows[0].values[0].userEnteredValue.stringValue,"Pat");
});

test("follow-up reassignment and closure use explicit fields",async()=>{
  const f=fixture("Footage_Followup","Date|Time|IssueID|Client|Vehicle|OriginalEmployee|ForwardedTo|Status|ClosedBy|ClosedAt",
    [["01/01/2026","10:00","I1","Test","Car","Alex","Pat","Pending","",""]],{Credentials:[["Pat"],["Alex"]]});
  const {save}=await f.select("followups");
  await save({ForwardedTo:"Alex",Status:"Closed"});
  assert.deepEqual(f.writes[0].filter(r=>r.updateCells).map(r=>r.updateCells.start.columnIndex),[6,7,8,9]);
});

test("transfer updates both employee rows atomically and detects a changed destination",async()=>{
  const f=fixture("Employee_Hours","Employee|Hour|Fixed Clients|Custom Text",
    [["Pat","10","Travel",""],["Alex","10","Acme",""]],{Credentials:[["Alex"],["Pat"]],Client_Timings:[["Acme"],["Travel"]]});
  const {save}=await f.select("staff");
  const transfer={op:"transfer",client:"Acme",employee:"Pat"};
  await save({},transfer);
  const cells=f.writes[0].filter(r=>r.updateCells);
  assert.deepEqual(cells.map(r=>r.updateCells.rows[0].values[0].userEnteredValue.stringValue),["","Travel, Acme"]);
  f.sets.Employee_Hours[1][2]="";
  await assert.rejects(save({},transfer),/record changed/);
  assert.equal(f.writes.length,1);
});

test("monthly corrections reconcile the remaining total",async()=>{
  const f=fixture("Monthly_History","Employee|Label|From_Date|To_Date|Total_Clients|Total_Completed|Total_Pending|Total_Vehicles|Vehicles_Monitored",
    [["Test","April","01/04/2026","30/04/2026","10","8","2","70","60"]]);
  const {save}=await f.select("monthly");
  await assert.rejects(save({Total_Completed:"11"}),/cannot exceed/);
  await save({Total_Completed:"9"});
  assert.equal(f.writes[0][1].updateCells.rows[0].values[0].userEnteredValue.stringValue,"1");
});
