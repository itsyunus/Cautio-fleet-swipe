import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const background = readFileSync(new URL("../chrome-bridge/background.js",import.meta.url),"utf8");
const dispatch = background.slice(background.indexOf("let waSendInFlight = false;"),background.indexOf("async function probeCapabilities"));
const ver = JSON.parse(readFileSync(new URL("../chrome-bridge/manifest.json",import.meta.url),"utf8")).version;
function startWorker(storage,sendTabMessage,maxBytes=Infinity) {
  const env = {
    chrome:{storage:{local:{
      async get(){return structuredClone(storage);},
      async set(patch){
        if (JSON.stringify({...storage,...patch}).length > maxBytes) throw Error("QUOTA_BYTES exceeded");
        Object.assign(storage,structuredClone(patch));
      },
    }},runtime:{getManifest:()=>({version:ver})}},
    ensureInviteTitleCacheLoaded:async()=>{},
    findWhatsAppTab:async()=>({id:5,autoDiscardable:false}),
    wakeAndEnsureTabContent:async tab=>({tab,ping:{wa_ver:ver}}),
    beginSwKeepalive:()=>()=>{},
    sendTabMessage,
    extractInviteCode:()=>"",
    inviteTitleCache:{},
    sleep:async()=>{},
  };
  runInNewContext(dispatch,env);
  return env.sendWaViaTab;
}
const report = {group_name:"Example",message:"Fleet status",summary_id:"hour-14-clear",request_id:"first"};
test("unverified sends survive worker restart, only a reviewed retry releases the hold",async()=>{
  const saved={};
  let calls=0;
  const tab=async()=>{
    calls++;
    assert.ok(Object.keys(saved.cautio_wa_pending_v1).length);
    if(calls===1) throw Error("Lost reply");
    return {ok:true,verified:true};
  };
  const lost=await startWorker(saved,tab)(report);
  assert.equal(lost.sendAttempted,true);
  assert.equal(lost.timings.didRetry,false);
  const again=startWorker(saved,tab);
  const updated={...report,message:"Updated time",images:["new image"],request_id:"second"};
  const held=await again(updated);
  assert.equal(held.request_id,"first");
  assert.equal(held.sendAttempted,true);
  assert.equal((await again({...updated,retry_of:"unrelated"})).ok,false);
  assert.equal(calls,1);
  assert.equal((await again({...updated,retry_of:held.request_id})).verified,true);
  const restart=startWorker(saved,tab);
  assert.equal((await restart({...report,request_id:"third",retry_of:"second"})).duplicateBlocked,true);
  assert.equal(calls,2);
  assert.equal((await restart({...report,summary_id:"hour-15-clear",request_id:"fourth"})).ok,true);
});
test("simultaneous calls reserve once and a missing sent check cannot clear the reservation",async()=>{
  const saved={};
  let calls=0;
  const post=startWorker(saved,async()=>{calls++;return {ok:true};});
  const [first,second]=await Promise.all([post(report),post(report)]);
  assert.equal(calls,1);
  assert.equal(second.busy,true);
  assert.equal(first.sendAttempted,true);
  assert.equal(first.ok,false);
  assert.equal((await post({...report,request_id:"later"})).sendAttempted,true);
  assert.equal(calls,1);
});
test("draft preparation is separate from a verified confirm, independent alerts can share text",async()=>{
  const saved={};
  const calls=[];
  const post=startWorker(saved,async (tab,{type,payload})=>{
    calls.push(type);
    return payload.action==="stage" ? {ok:true,staged:true,stage_id:"st1"} : {ok:true,verified:true};
  });
  const alert={...report,summary_id:"",alert_id:"A"};
  assert.equal((await post({...alert,action:"stage"})).staged,true);
  const confirm={...alert,action:"confirm",stage_id:"st1",request_id:"confirm"};
  assert.equal((await post(confirm)).verified,true);
  assert.equal((await post({...confirm,request_id:"confirm2"})).duplicateBlocked,true);
  assert.equal((await post({...alert,request_id:"again"})).duplicateBlocked,true);
  assert.equal((await post({...alert,request_id:"next",alert_id:"B"})).verified,true);
  assert.deepEqual(calls,["WA_EXEC_SEND","WA_CONFIRM_SEND","WA_EXEC_SEND"]);
});
test("if the worker cannot persist an attempt, nothing is handed to WhatsApp",async()=>{
  let calls=0;
  const post=startWorker(Object.freeze({}),async()=>{calls++;});
  const result=await post(report);
  assert.equal(result.ok,false);
  assert.match(result.error,/storage/);
  assert.equal(calls,0);
});

test("long captions fit the compact ledger and still block duplicates after restart",async()=>{
  const storage={};
  let calls=0;
  const tab=async (id,{payload})=>{calls++;return {ok:true,dispatched:true,request_id:payload.request_id};};
  const message={group_name:"Example",message:"Long fleet update ".repeat(3000),request_id:"long"};
  assert.equal((await startWorker(storage,tab,2000)(message)).ok,true);
  assert.ok(JSON.stringify(storage).length < 2000);
  assert.equal((await startWorker(storage,tab,2000)({...message,request_id:"repeat"})).duplicateBlocked,true);
  assert.equal(calls,1);
});

test("legacy pending and sent entries remain effective after compacting",async()=>{
  const now=Date.now();
  const storage={cautio_wa_sent_ledger_v1:{"summary:example||hour-14-clear":now},
    cautio_wa_pending_v1:{"alert:example||A":{id:"old",at:now,inflight:false}}};
  let calls=0;
  const post=startWorker(storage,async()=>{calls++;return {ok:true,verified:true};});
  assert.equal((await post(report)).duplicateBlocked,true);
  assert.equal((await post({...report,summary_id:"",alert_id:"A"})).sendAttempted,true);
  assert.equal(calls,0);
  assert.equal((await post({...report,summary_id:"new",request_id:"new"})).ok,true);
  assert.ok(Object.keys(storage.cautio_wa_pending_v1).every(k=>k.startsWith("k2:")));
});

test("a genuine quota failure reports no send and never dispatches",async()=>{
  let calls=0;
  const result=await startWorker({},async()=>{calls++;},1)(report);
  assert.match(result.error,/storage is full.*No message was sent/);
  assert.equal(calls,0);
});

test("a click-only response holds the alert, vehicle and same attachment across restarts",async()=>{
  const storage={};
  let clicks=0;
  const tab=async()=>{clicks++;return {ok:true,verified:true,receipt_skipped:true};};
  const message={...report,summary_id:"",vehicle_number:"AB-01",alert_type:"speed",alert_id:"A",images:["image-1"]};
  const result=await startWorker(storage,tab)(message);
  assert.equal(result.ok,false);
  assert.equal(result.sendAttempted,true);
  const restarted=startWorker(storage,tab);
  const changed={...message,alert_id:"B",request_id:"second",message:"New caption"};
  assert.equal((await restarted({...changed,images:["other"]})).sendAttempted,true);
  assert.equal((await restarted({...changed,vehicle_number:"AB-02"})).sendAttempted,true);
  assert.equal(clicks,1);
});

test("completed Send click is recorded once across restarts without a WhatsApp check mark",async()=>{
  const saved={};
  let clicks=0;
  const tab=async (id,{payload})=>{
    clicks++;
    return {ok:true,dispatched:true,verified:false,request_id:payload.request_id};
  };
  const submitted=await startWorker(saved,tab)(report);
  assert.equal(submitted.ok,true);
  assert.equal(submitted.verified,false);
  assert.equal((await startWorker(saved,tab)({...report,request_id:"next"})).duplicateBlocked,true);
  assert.equal(clicks,1);
});
