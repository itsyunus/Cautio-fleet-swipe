// Real background dispatcher in an isolated VM with stubbed Chrome APIs.
const fs = require("node:fs"), vm = require("node:vm"), assert = require("node:assert/strict");
const root = __dirname + "/../chrome-bridge/";
const src = fs.readFileSync(root+"background.js","utf8").split("async function probeCapabilities")[0];
const version = JSON.parse(fs.readFileSync(root+"manifest.json")).version;
const tab = {id:8,url:"https://web.whatsapp.com/",status:"complete",active:false};
let calls = 0, focused = false, response = {ok:true, verified:true, resolved_title:"Alpha"};
const saved = {};
const store = {async get(){return saved}, async set(obj){Object.assign(saved,obj)}, async remove(key){delete saved[key]}};
const chrome = {runtime:{getManifest:()=>({version})}, storage:{local:store,session:store},
 windows:{getLastFocused:async()=>({}),update:()=>{focused=true}},
 tabs:{query:async()=>[tab], get:async()=>tab, update:async(_,opts)=>{if(opts.active) focused=true},
 sendMessage(id,msg,cb){
   assert.equal(id,8);
   if(msg.type==="WA_CHECK_STATUS")return cb({wa_ver:version,connected:true});
   if(msg.type==="WA_DISCARD_STAGE") return cb({ok:true,cancelled:true});
   calls++; cb(response);
 }}};
function boot(){
 const ctx=vm.createContext({chrome, importScripts(){},setTimeout,clearTimeout,setInterval,clearInterval});
 vm.runInContext(src,ctx);
 return ctx.sendWaViaTab;
}
(async()=>{
 const send=boot();
 const post={group_name:"Alpha",message:"test",request_id:"r",alert_id:"a"};
 const results=await Promise.all([send(post),send({...post,request_id:"r2"})]);
 assert(results[0].verified && results[1].busy);
 assert((await boot()({...post,request_id:"retry",message:"different"})).duplicateBlocked);
 assert.equal(calls,1);
 response=null;
 const lost={...post,request_id:"timeout",alert_id:"b",message:"second"};
 assert((await send(lost)).sendAttempted);
 assert((await boot()({...lost,request_id:"late"})).duplicateBlocked);
 assert.equal(calls,2);
 response={ok:true,staged:true,stage_id:"s"};
 assert((await send({action:"stage",group_name:"Beta",message:"draft"})).staged);
 assert((await send({action:"cancel",stage_id:"s"})).cancelled);
 assert.equal(calls,3);
 assert(!focused);
 console.log("Passed concurrent send, restart, lost reply, stage, cancel, background focus checks");
})().catch(e=>{console.error(e);process.exitCode=1});
