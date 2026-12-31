import {test as nodeTest} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

// Browser fixtures run with npm install --no-save playwright-core and CHROMIUM_EXECUTABLE.
const {chromium} = await import("playwright-core").catch(error=>{
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
  return {};
});
const test = chromium ? nodeTest : (name, fn)=>nodeTest(name,{skip:"Install playwright-core to exercise Chrome fixtures"},fn);

const source = name=>readFileSync(new URL("../"+name,import.meta.url),"utf8");

// No requests go to WhatsApp, CRM, the extension or a real Fleet backend.
async function fixture(t, html) {
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE || undefined,
    args:["--disable-extensions"]});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844}});
  await page.route("**/*",route=>route.request().url()==="http://127.0.0.1/"
    ? route.fulfill({contentType:"text/html",body:html}) : route.abort());
  await page.goto("http://127.0.0.1/");
  return page;
}

test("WhatsApp content script accepts only a new matching checked bubble, never clicks twice",async t=>{
  const page=await fixture(t,`<div id="pane-side"></div><div id="main">
    <header><span title="Test fleet">Test fleet</span></header>
    <div id="messages"></div>
    <footer><div contenteditable="true" role="textbox" style="width:220px;height:35px"></div>
    <button aria-label="Send">Send</button></footer></div>`);
  await page.evaluate(()=>{
    window.__waRuntimeListenerInstalled=true;
    window.clicks=0;
    window.next="msg-check";
    window.post=(id,text,icon)=>{
      const row=document.createElement("div");
      row.className="message-out";
      row.dataset.id=id;
      const caption=document.createElement("span");
      caption.className="selectable-text";
      caption.textContent=text;
      const status=document.createElement("span");
      status.dataset.icon=icon;
      row.append(caption,status);
      document.querySelector("#messages").append(row);
      return row;
    };
    const editor=document.querySelector("[contenteditable]");
    document.querySelector("button").onclick=()=>{
      window.clicks++;
      post(String(clicks),editor.textContent,next);
      editor.textContent="";
    };
  });
  await page.addScriptTag({content:source("chrome-bridge/wa-receipt.js")});
  await page.addScriptTag({content:source("chrome-bridge/wa_content.js")
    .replace("window.__waApi = {","window.draftMatches = draftMatches; window.__waApi = {")
    .replace("preview ? 18000 : 10000","300")});
  const send = (request_id,message,action="send")=>page.evaluate(
    args=>window.__waApi.execSend(args),{request_id,message,group_name:"Test fleet",skip_group_open:true,action});
  const accepted=await send("one","Hello fleet");
  assert.equal(accepted.verified,true,accepted.error);
  assert.equal((await send("two","Hello fleet")).duplicateBlocked,true);
  await page.evaluate(()=>{window.next="msg-time";});
  const pending=await send("three","A pending message");
  assert.equal(pending.sendAttempted,true,pending.error);
  assert.equal(pending.ok,false);
  const draft=await send("four","Review this","stage");
  assert.ok(draft.staged,draft.error);
  const result=await page.evaluate(async stage_id=>{
    const opts={stage_id,request_id:"five",message:"Review this",expected_title:"Test fleet"};
    const stale=await __waApi.confirmStagedSend({...opts,stage_id:"expired"});
    const editor=document.querySelector("[contenteditable]");
    editor.textContent="Another draft";
    const changed=await __waApi.confirmStagedSend({...opts,request_id:"six"});
    editor.textContent=opts.message;
    window.next="msg-dblcheck";
    const verified=await __waApi.confirmStagedSend({...opts,request_id:"seven"});
    const again=await __waApi.confirmStagedSend({...opts,request_id:"eight"});
    return [stale.ok,changed.ok,verified.verified,again.duplicateBlocked,window.clicks];
  },draft.stage_id);
  assert.deepEqual(result,[false,false,true,true,3]);
  const media=await page.evaluate(()=>{
    post("old","Fleet photo","msg-check").append(document.createElement("video"));
    const receipt=fleetWaReceipt("Fleet photo",1);
    const row=post("photo","Something else","msg-check");
    const checks=[receipt()];
    row.firstChild.textContent="Fleet photo";
    checks.push(receipt());
    const icon=row.lastChild;
    row.append(document.createElement("video"));
    for (const status of ["msg-time","msg-error","msg-dblcheck-ack"]) {
      icon.dataset.icon=status;
      checks.push(receipt());
    }
    return checks;
  });
  assert.deepEqual(media,[false,false,false,false,true]);
  const guards=await page.evaluate(async()=>{
    const test={group_name:"Test fleet",message:"Same vehicle warning",skip_group_open:true};
    const wrong=await __waApi.execSend({...test,invite_code:"fake",pinned_title:"Other fleet",request_id:"wrong"});
    const first=await __waApi.execSend({...test,alert_id:"A",request_id:"A1"});
    const second=await __waApi.execSend({...test,alert_id:"B",request_id:"B1"});
    const repeated=await __waApi.execSend({...test,alert_id:"A",request_id:"A2"});
    const editor=document.createElement("div");
    editor.innerHTML='<p>Line one</p><p>Line two <img alt="🚘"/></p>';
    return [wrong.ok,first.verified,second.verified,repeated.duplicateBlocked,window.clicks,
      draftMatches(editor,"Line one\nLine two 🚘"), draftMatches(editor,"Line one Line two")];
  });
  assert.deepEqual(guards,[false,true,true,true,5,true,false]);
  const attached=await page.evaluate(async()=>{
    const footer=document.querySelector("footer [contenteditable]");
    footer.addEventListener("paste",event=>{
      if (!event.clipboardData.files.length) return;
      event.preventDefault();
      const preview=document.createElement("section");
      preview.innerHTML='<div aria-label="Caption" role="textbox" contenteditable="true" style="height:32px"></div><button aria-label="Send">Send</button>';
      document.body.append(preview);
      preview.querySelector("button").onclick=()=>{
        window.clicks++;
        post("new-photo",preview.firstChild.innerText,"msg-check").append(document.createElement("img"));
        preview.remove();
      };
    });
    const photo="data:image/png;base64,iVBORw0KGgo=";
    const payload={group_name:"Test fleet",message:"New fleet view",images:[photo],media_sig:photo,
      skip_group_open:true,action:"stage",request_id:"photo-preview"};
    const staged=await __waApi.execSend(payload);
    if (!staged.staged) return staged.error;
    const before=window.clicks;
    const result=await __waApi.confirmStagedSend({...payload,stage_id:staged.stage_id,request_id:"photo-send",action:"confirm"});
    return [before,result.verified,result.sent_with_media,window.clicks];
  });
  assert.deepEqual(attached,[5,true,1,6]);
});

async function appFixture(t) {
  const html=source("web/index.html").replace(/<script[\s\S]*?<\/script>/g,"");
  const page=await fixture(t,html);
  return setupApp(t,page);
}

async function setupApp(t,page) {
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  t.after(()=>assert.deepEqual(errors,[]));
  for (const name of ["styles","workspace","liquid"]) await page.addStyleTag({content:source("web/"+name+".css")});
  for (const name of ["break-manager","employees","admin","composer","wa-guard"]) await page.addScriptTag({content:source("web/"+name+".js")});
  await page.addScriptTag({content:source("web/app.js").replace(/boot\(\);\s*$/,"")});
  assert.deepEqual(errors,[]);
  await page.evaluate(()=>{
    document.body.classList.remove("site-locked");
    Object.assign(state,{activeClient:"Test fleet",clients:[{client:"Test fleet"}],slot:14,shiftDate:"test",
      overview:{live_status:{live:1},alerts:[],mapping:{whatsapp_group:"Test group"}}});
    Object.assign(state.settings,{wa_confirm_mode:false,dry_run:false});
    state.boardSource=boardSource();
    $("stage-active").classList.remove("hidden");
    $("stage-empty").classList.add("hidden");
    window.attempts=[];
    window.completed=0;
    window.crmWrites=0;
    window.postData={kind:"all_clear_snapshot",client:state.activeClient,message:"Fleet report",images:["data:image/png;base64,ABC"]};
    window.api=async path=>{
      if(path==="/api/crm/save") window.crmWrites++;
      return {ok:true};
    };
    window.refreshClients=async()=>true;
    window.dispatchWhatsAppPost=async p=>{
      window.attempts.push(p);
      if (window.failAt===attempts.length) throw Object.assign(Error("No reply"),{sendAttempted:true});
      return {ok:true,verified:true};
    };
    window.run=async post=>executeWithConfirmFlow(post,()=>{window.completed++}).catch(e=>e.message);
  });
  return page;
}

test("unknown send blocks another attempt, recapture and CRM until operator resolves",async t=>{
  const page=await appFixture(t);
  const result=await page.evaluate(async()=>{
    window.failAt=1;
    await Promise.all([run(postData),run(postData)]);
    const changed={...postData,images:["other"],message:"Fleet report 14:30"};
    await run(changed);
    openCrmReviewModal();
    await submitCrmSave();
    return [attempts.length,completed,crmWrites,$("wa-resolution").open,waGuard.status().issue?.status];
  });
  assert.deepEqual(result,[1,0,0,true,"unknown"]);
  await page.click("#wa-resolution-retry");
  assert.deepEqual(await page.evaluate(async()=>{
    const before=attempts.length;
    await run(postData);
    await run({...postData,message:"New timestamp",images:["new"]});
    const retried=attempts[1]?.retry_of===attempts[0].request_id;
    const tiny=Object.keys(localStorage).filter(k=>k.startsWith("fleet_wa_")).every(k=>!localStorage[k].includes("Fleet report")&&!localStorage[k].includes("base64"));
    state.slot=15;
    await run(postData);
    return [before,attempts.length,completed,retried,tiny];
  }),[1,3,2,true,true]);
});

test("only confirmed queue entries leave the queue, manual verification counts once",async t=>{
  const page=await appFixture(t);
  assert.deepEqual(await page.evaluate(async()=>{
    window.failAt=2;
    state.queue=["A","B","C"].map(id=>waGuard.prepare({alert_id:id,id,client:state.activeClient,message:"Same wording"}));
    openCrmReviewModal();
    await submitCrmSave();
    await submitCrmSave();
    return [attempts.length,state.postedCount,state.queue.map(q=>q.id),crmWrites];
  }),[2,1,["B","C"],0]);
  await page.click("#wa-resolution-sent");
  assert.deepEqual(await page.evaluate(async()=>{
    const after=state.postedCount;
    openCrmReviewModal();
    await submitCrmSave();
    return [after,attempts.map(p=>p.alert_id),state.postedCount,state.queue.length,crmWrites];
  }),[2,["A","B","C"],3,0,1]);
});

test("operator can resolve a second unknown attempt after reload without replaying the first",async t=>{
  const page=await appFixture(t);
  await page.evaluate(async()=>{window.failAt=1;await run(postData);});
  await page.click("#wa-resolution-retry");
  await page.evaluate(async()=>{window.failAt=2;await run(postData);});
  const latest=await page.evaluate(()=>attempts[1].request_id);
  await page.click("#wa-resolution-close");
  await page.reload();
  await setupApp(t,page);
  await page.evaluate(()=>waGuard.render());
  await page.click("#wa-delivery-check");
  await page.click("#wa-resolution-retry");
  assert.deepEqual(await page.evaluate(async()=>{
    const before=attempts.length;
    await run(postData);
    return [before,attempts.length,attempts[0].retry_of,completed];
  }),[0,1,latest,1]);
});

test("a pre-send failure, manual copy and a dry run cannot become confirmed live posts",async t=>{
  const page=await appFixture(t);
  assert.deepEqual(await page.evaluate(async()=>{
    dispatchWhatsAppPost=async()=>{throw Error("Attachment failed");};
    await run(postData);
    const status=waGuard.status().issue.status;
    state.settings.whatsapp_mode="manual";
    copyToClipboard=async()=>true;
    await run(postData);
    const staged=state.pendingWaConfirm?.stageRes.copyOnly;
    state.pendingWaConfirm=null;
    state.settings.whatsapp_mode="auto";
    state.settings.dry_run=true;
    dispatchWhatsAppPost=async()=>({ok:true,dry_run:true});
    await run(postData);
    state.settings.dry_run=false;
    return [status,staged,completed,waGuard.status().sent];
  }),["failed",true,1,0]);
});

test("an unavailable draft blocks CRM until retried or explicitly skipped",async t=>{
  const page=await appFixture(t);
  const blocked=await page.evaluate(async()=>{
    state.settings.wa_confirm_mode=true;
    state.settings.whatsapp_mode="auto";
    dispatchWhatsAppPost=async()=>{throw Error("Attachment unavailable");};
    await run(postData);
    openCrmReviewModal();
    await submitCrmSave();
    return [waGuard.status().issue?.status,$("wa-resolution").open,completed,crmWrites];
  });
  assert.deepEqual(blocked,["failed",true,0,0]);
  await page.click("#wa-resolution-skip");
  assert.deepEqual(await page.evaluate(async()=>{
    let asked=false;
    window.confirm=()=>{asked=true;return false;};
    openCrmReviewModal();
    await submitCrmSave();
    return [asked,crmWrites,completed,waGuard.status().sent];
  }),[true,0,0,0]);
});
