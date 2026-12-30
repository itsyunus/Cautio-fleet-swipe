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
  return { api, writes, sets, async select(report) {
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

test("filters and numeric sorting apply before pagination across the whole sheet",async()=>{
  const f=fixture("Client_Timings","Client Name|Hours",Array.from({length:88},(_,i)=>["Fleet "+i,"10"]));
  const list=opts=>runAdmin(f.api,{report:"clients",op:"list",...opts});
  const sorted=await list({sort:"Client Name",page:1});
  assert.equal(sorted.rows[0].data["Client Name"],"Fleet 40");
  assert.equal(sorted.facets["Client Name"].length,88);
  const filtered=await list({filters:{"Client Name":"Fleet 8"},query:"10"});
  assert.equal(filtered.total,1);
  await assert.rejects(list({filters:{secret:"x"}}),/Invalid filter/);
  assert.equal(f.writes.length,0);
});

test("bulk location changes validate all rows and archive each change in one commit",async()=>{
  const f=fixture("Vehicles Locations","Client|Vehicle Number|Location",[["Acme","A","NW"],["Acme","B","SW"]]);
  const {result}=await f.select("vehicles");
  const change=opts=>runAdmin(f.api,{op:"bulk",report:"vehicles",selection:result.rows,changes:{Location:"HQ"},reason:"Office move",...opts});
  await assert.rejects(change({selection:[result.rows[0],result.rows[0]]}),/different records/);
  await assert.rejects(change({changes:{Client:"Tamper"}}),/bulk field/);
  await assert.rejects(change({selection:[result.rows[0],{...result.rows[1],version:"older"}]}),/changed/);
  assert.equal(f.writes.length,0);
  await change();
  assert.equal(f.writes.length,1);
  const requests=f.writes[0];
  assert.equal(requests.filter(r=>r.updateCells).length,2);
  assert.equal(requests.filter(r=>r.addSheet).length,1);
  const logs=requests.filter(r=>r.appendCells).slice(1);
  assert.equal(logs.length,2);
  for (const row of logs) {
    const [,actor,report,,index,why,before,after]=row.appendCells.rows[0].values.map(v=>v.userEnteredValue.stringValue);
    assert.equal(actor,"Fleet owner");
    assert.equal(report,"vehicles");
    assert.equal(why,"Office move");
    assert.ok(index);
    assert.notEqual(JSON.parse(before).Location,"HQ");
    assert.equal(JSON.parse(after).Location,"HQ");
  }
});

test("completed break creation derives ID and duration, rejects stale or ambiguous identities",async()=>{
  const f=breakTable();
  f.sets.Credentials=[["EmpID","Name"],["T1","Test"]];
  const changes={Name:"Test",Date:"02/01/2026",StartTime:"23:55",EndTime:"00:06"};
  const add=overrides=>runAdmin(f.api,{report:"breaks",op:"add",reason:"Approved correction",changes:{...changes,...overrides}});
  await assert.rejects(add({EmpId:"manual"}),/Unsupported/);
  await assert.rejects(add({Date:"01/01/2026"}),/already exists/);
  await add({});
  const values=f.writes[0][0].appendCells.rows[0].values.map(v=>v.userEnteredValue.stringValue);
  assert.deepEqual(values,["T1","Test","02/01/2026","23:55:00","00:06:00","11","Completed"]);
  f.sets.Credentials.push(["T2","Test"]);
  await assert.rejects(add({}),/unique roster/);
});

test("client records and handoffs validate ownership fields and preserve attribution",async()=>{
  const extra={Client_Timings:[["Demo"]],Credentials:[["Alex"],["Sam"]]};
  const f=fixture("Client_Notes","Client|Hour|Note|MarkedBy|MarkedAt|Status",[],extra);
  const add=changes=>runAdmin(f.api,{report:"notes",op:"add",changes,reason:"New task"});
  const note={Client:"Demo",Hour:"All",Note:"Review calls"};
  await assert.rejects(add({...note,MarkedBy:"fake"}),/Unsupported/);
  await assert.rejects(add({...note,Client:"Other"}),/existing client/);
  await add(note);
  const cells=f.writes[0][0].appendCells.rows[0].values;
  assert.equal(cells[3].userEnteredValue.stringValue,"Fleet Admin");
  const g=fixture("Redistribution_Log","Date|Time|From_Employee|To_Employee|Client|Hour|Reason",[],extra);
  const handoff=to=>runAdmin(g.api,{report:"redistribution",op:"add",reason:"Cover shift",changes:{
    Client:"Demo",Hour:"9",From_Employee:"Alex",To_Employee:to}});
  await assert.rejects(handoff("Alex"),/different/);
  await handoff("Sam");
  assert.deepEqual(g.writes[0][0].appendCells.rows[0].values.slice(2).map(v=>v.userEnteredValue.stringValue),["Alex","Sam","Demo","9","Cover shift"]);
});

test("location, schedule and client creation use validated columns and reject duplicates",async()=>{
  const examples=[
    ["clients","Client_Timings","Client Name|Hours",{"Client Name":"North",Hours:"12, 9, 9"}],
    ["hidden","Client_Hidden","Date|Client|Reason|MarkedBy|MarkedAt|Status",{Client:"North"}],
    ["exclusions","Offline_Report_Exclusions","Client|Reason|MarkedBy|MarkedAt|Status",{Client:"North"}],
    ["allocations","Allocations ","Cust Name-City|City|Name",{"Cust Name-City":"North-City",City:"City",Name:"Alex"}],
    ["vehicles","Vehicles Locations","Client|Vehicle Number|Location|Manual|Manual",{Client:"North","Vehicle Number":"A1",Location:"Depot"}],
    ["overrides","Shift_Overrides","Date|EmpId|Name|NewStart|NewEnd|UsedEarlyStart|UsedOT|UpdatedAt",{Date:"01/01/2026",Name:"Alex",NewStart:"8",NewEnd:"16"}],
  ];
  for(const [report,tab,header,changes] of examples){
    const f=fixture(tab,header,[],{Credentials:[["EmpID","Name"],["A1","Alex"]],...(report==="clients"?{}:{Client_Timings:[["North"]]})});
    const create=()=>runAdmin(f.api,{report,op:"add",changes,reason:"Confirmed request"});
    await create();
    const row=f.writes[0][0].appendCells.rows[0].values.map(c=>c.userEnteredValue.stringValue);
    if(report==="clients")assert.equal(row[1],"9, 12");
    if(report==="overrides")assert.equal(row[1],"A1");
    f.sets[tab].push(row);
    await assert.rejects(create());
    assert.equal(f.writes.length,1);
  }
});

test("issue resolution is validated and timestamped and history stays read-only",async()=>{
  const cols="Issue Id|Clients|Vehicle Number|Assigned To|Issue Details|Remarks (Incident Details)|JIRA ticket ID|Resolved Y/N|Incident Type|Location|Timestamp Issues Resolved|Footage Non-Delivery Reason";
  const f=fixture("Issues- Realtime",cols,[["I1","North","V","Sam","Footage","","","N"]]);
  const {save}=await f.select("issues");
  await assert.rejects(save({"Resolved Y/N":"maybe"}),/Y or N/);
  await save({"Resolved Y/N":"Y"});
  const edits=f.writes[0].filter(r=>r.updateCells);
  assert.deepEqual(edits.map(r=>r.updateCells.start.columnIndex),[7,10]);
  assert.ok(edits[1].updateCells.rows[0].values[0].userEnteredValue.stringValue);
  await assert.rejects(runAdmin(f.api,{report:"history",op:"add",reason:"Invalid",changes:{}}),/read only/);
});

const profileRequest = (person={id:"T1"}) => ({op:"list",report:"employees",person});
function team() {
  const f=breakTable();
  Object.assign(f.sets,{
    Credentials:[["EmpID","Name"],["T1","Test"],["T2","Pat"]],
    Employee_Hours:[["Employee","Hour","Fixed Clients","Custom Text"],["Pat","10","North",""],["Test","10","South",""]],
    Client_Timings:[["Client Name","Hours"],["North","10"],["South","10"]],
    Shift_Log:[["EmpID","Name","Date","Start_Time","End_Time","Duration","Status","Notes"],
      ["T1","Test","01/01/2026","10:00","18:00","8h 0m","Completed",""]],
    Shift_Overrides:[["Date","EmpId","Name","NewStart","NewEnd","UpdatedAt"],["02/01/2026","T1","Test","9","17",""]],
    Footage_Followup:[["Date","Time","IssueID","Client","Vehicle","OriginalEmployee","ForwardedTo","Status","ClosedBy","ClosedAt"],
      ["01/01/2026","10:00","I1","North","Car","Pat","Test","Pending","",""],
      ["31/12/2025","12:00","I2","South","Van","Test","Pat","Closed","",""],
      ["30/12/2025","12:00","I3","South","Van","Tester","Pat","Pending","",""]],
    Daily_Summary:[["Date","EmpID","Employee","Clients_Assigned","Clients_Completed","Vehicles_Assigned","Vehicles_Checked","Alerts","Fatigue","Misaligns","Break_Minutes"],
      ["01/01/2026","T1","Test","1","1","10","10","1","0","0","15"]],
    Fleet_Admin_Log:[["UTC","Actor","Report","Action","Record","Reason","Before","After"],
      ["","","scores","edit",JSON.stringify(["T1","01/01/2026"]),"","{}",'{"Adjustment":"88"}']],
    Redistribution_Log:[["Date","Time","From_Employee","To_Employee","Client","Hour","Reason"],
      ["01/01/2026","10:00","Pat","Test","North","10","Cover"]],
  });
  return f;
}

test("directory requests only ID and name and cannot be used for writes",async()=>{
  const f=team();
  const paths=[];
  const directory=await runAdmin((book,path)=>{
    paths.push(path);
    return f.api(book,path);
  },profileRequest(null));
  assert.equal(paths.length,1);
  assert.deepEqual(new URLSearchParams(paths[0].split("?")[1]).getAll("ranges"),["'Credentials'!A1:B"]);
  assert.deepEqual(directory.people,[{id:"T2",name:"Pat"},{id:"T1",name:"Test"}]);
  assert.ok(!directory.sections);
  await assert.rejects(runAdmin(f.api,{report:"employees",op:"edit"}),/Unknown report/);
  assert.equal(f.writes.length,0);
});

test("My clients loads the schedule and handoff schema without unrelated employee history",async()=>{
  const f=team(), ranges=[];
  const profile=await runAdmin(f.api,profileRequest());
  const {sections}=await runAdmin(async(book,path)=>{
    const result=await f.api(book,path);
    if (result.valueRanges) {
      ranges.push(...new URLSearchParams(path.split("?")[1]).getAll("ranges"));
      result.valueRanges.forEach((range,i)=>{
        if (ranges[i].endsWith("!A1:Z1")) range.values=range.values.slice(0,1);
      });
    }
    return result;
  },{...profileRequest(),scheduleOnly:true});
  assert.deepEqual(ranges,["'Credentials'!A1:B","'Client_Timings'!A2:A","'Employee_Hours'!A:Z","'Redistribution_Log'!A1:Z1"]);
  assert.deepEqual(Object.keys(sections),["staff","redistribution"]);
  assert.deepEqual(sections.staff,profile.sections.staff);
  assert.ok(sections.redistribution.create);
  assert.deepEqual(sections.redistribution.rows,[]);
  assert.equal(f.writes.length,0);
});

test("profile retains all matching rows, isolates other IDs and handles both sides of follow-ups",async()=>{
  const f=team(), calls=[];
  const row=f.sets.Breaks[1];
  f.sets.Breaks.push(["T2","Test",...row.slice(2)],["old","Test",...row.slice(2)],[""," test ",...row.slice(2)]);
  for (let i=0;i<42;i++) f.sets.Breaks.push(["T1","Former name",...row.slice(2)]);
  const {sections,otherIds}=await runAdmin((book,path)=>{
    calls.push(path);
    return f.api(book,path);
  },profileRequest({name:" TEST "}));
  assert.equal(calls.length,2);
  assert.equal(sections.breaks.rows.length,45);
  assert.equal(otherIds,1);
  assert.equal(sections.breaks.rows.find(r=>r.otherId).data.EmpId,"old");
  assert.ok(!sections.breaks.rows.some(r=>r.data.EmpId==="T2"));
  assert.deepEqual(sections.followups.rows.map(r=>r.data.IssueID),["I1","I2"]);
  assert.equal(sections.scores.rows[0].data["Fleet score"],"88");
  assert.equal(sections.redistribution.rows.length,1);
  assert.equal(sections.staff.rows[0].index,3);
});

test("ambiguous names require ID and missing sections leave the other editors intact",async()=>{
  const f=team();
  f.sets.Credentials.push(["T3"," test "]);
  delete f.sets.Shift_Log;
  for (const person of [{name:"Test"},{id:"missing",name:"Test"}]) {
    const result=await runAdmin(f.api,profileRequest(person));
    assert.ok(result.warning && !result.sections);
  }
  const {sections}=await runAdmin(f.api,profileRequest());
  assert.match(sections.staff.error,/no employee ID/);
  assert.match(sections.shifts.error,/unavailable/);
  assert.equal(sections.breaks.rows.length,1);
  assert.equal(sections.breaks.create,undefined);
  assert.equal(sections.scores.rows.length,1);
});

test("employee edits use original row versions and audited writers for every section",async()=>{
  const f=team();
  const {sections}=await runAdmin(f.api,profileRequest());
  const edit=(report,changes)=>runAdmin(f.api,{op:"edit",report,changes,
    ...sections[report].rows[0],reason:"Approved correction"});
  for (const [report,changes] of Object.entries({
    staff:{"Custom Text":"Review"},breaks:{EndTime:"00:30"},shifts:{End_Time:"19:00"},
    overrides:{NewEnd:"18"},followups:{Status:"Closed"},scores:{Adjustment:"93"},
  })) {
    await edit(report,changes);
    const log=f.writes.at(-1).at(-1).appendCells.rows[0].values.map(v=>v.userEnteredValue.stringValue);
    assert.equal(log[2],report);
    assert.equal(log[5],"Approved correction");
    assert.notEqual(log[6],log[7]);
  }
  f.sets.Employee_Hours[1][3]="Changed by another employee";
  await assert.rejects(edit("staff",{"Fixed Clients":""}),/record changed/);
  assert.equal(f.writes.length,6);
});

test("one employee's midnight assignment can be deleted from the profile with an audit record",async()=>{
  const f = team();
  f.sets.Employee_Hours.push(["Test","00","North","Review alerts"],["Pat","0","South",""]);
  const {sections} = await runAdmin(f.api,profileRequest({id:"T1"}));
  const row = sections.staff.rows.find(r=>r.data.Hour==="00");
  const request = {report:"staff",op:"remove",index:row.index,version:row.version,
    Employee:"Test",Hour:"00",confirm:"REMOVE_HOUR",reason:"Schedule change"};
  for (const changes of [{confirm:"REMOVE"},{confirm:""},{Employee:"Pat"},{Hour:"10"},{reason:""},{index:5}]) {
    await assert.rejects(runAdmin(f.api,{...request,...changes}),/Confirm|reason|record changed/);
  }
  assert.equal(f.writes.length,0);
  await runAdmin(f.api,request);
  const [del,archive] = f.writes[0];
  assert.equal(f.writes[0].length,2);
  assert.deepEqual(del.deleteDimension.range,{
    sheetId:Object.keys(f.sets).indexOf("Employee_Hours"),dimension:"ROWS",startIndex:3,endIndex:4,
  });
  const log = archive.appendCells.rows[0].values.map(v=>v.userEnteredValue.stringValue);
  assert.deepEqual(log.slice(2,6),["staff","remove","Test · 00:00 IST","Schedule change"]);
  assert.deepEqual(JSON.parse(log[6]),row.data);
  f.sets.Employee_Hours[3][2] = "South";
  await assert.rejects(runAdmin(f.api,request),/record changed/);
  assert.equal(f.writes.length,1);
});

test("all hours accept client edits, retaining the slot and custom task when the last client is removed",async()=>{
  const f = fixture("Employee_Hours","Employee|Hour|Fixed Clients|Custom Text",
    Array.from({length:24},(_,h)=>["Test",String(h).padStart(2,"0"),"North","Task"]),
    {Credentials:[["Test"]],Client_Timings:[["North"],["South"]]});
  for (let h=0;h<24;h++) {
    const {rows} = await runAdmin(f.api,{op:"list",report:"staff",filters:{Hour:String(h)}});
    assert.equal(rows.length,1);
    const {index,version} = rows[0];
    const clients = h%2 ? "North, South" : "";
    await runAdmin(f.api,{op:"edit",report:"staff",index,version,changes:{"Fixed Clients":clients},reason:"Client change"});
    const changes = f.writes.at(-1);
    const updates = changes.filter(r=>r.updateCells);
    assert.equal(updates.length,1);
    assert.deepEqual(updates[0].updateCells.start,{sheetId:0,rowIndex:h+1,columnIndex:2});
    const after = JSON.parse(changes.at(-1).appendCells.rows[0].values[7].userEnteredValue.stringValue);
    assert.equal(after["Fixed Clients"],clients);
    assert.equal(after["Custom Text"],"Task");
    assert.equal(changes.some(r=>r.deleteDimension),false);
  }
});

test("adding a late assignment and deleting an hour are confined to Employee_Hours",async()=>{
  const f=fixture("Employee_Hours","Employee|Hour|Fixed Clients|Custom Text",[["Test","0","North",""]],
    {Credentials:[["Test"]],Client_Timings:[["North"]]});
  const {save}=await f.select("staff");
  await save({"Fixed Clients":"North"},{op:"add",Employee:"Test",Hour:"23"});
  const added = f.writes[0][0].appendCells.rows[0].values.map(v=>v.userEnteredValue.stringValue);
  assert.deepEqual(added,["Test","23","North",""]);
  await assert.rejects(save({"Fixed Clients":"North"},{op:"add",Employee:"Test",Hour:"24"}),/hour/i);
  const other = await (breakTable()).select("breaks");
  await assert.rejects(other.save({},{op:"remove",confirm:"REMOVE_HOUR"}),/Confirm/);
});
