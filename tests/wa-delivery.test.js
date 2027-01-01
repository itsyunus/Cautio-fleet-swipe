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

test("WhatsApp dispatch returns on one click without a check mark and rejects duplicate sends",async t=>{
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
  await page.addScriptTag({content:source("chrome-bridge/wa_content.js")
    .replace("window.__waApi = {","window.draftMatches = draftMatches; window.__waApi = {")
});
  const send = (request_id,message,action="send")=>page.evaluate(
    args=>window.__waApi.execSend(args),{request_id,message,group_name:"Test fleet",skip_group_open:true,action});
  const accepted=await send("one","Hello fleet");
  assert.equal(accepted.dispatched,true,accepted.error);
  assert.equal(accepted.verified,false);
  assert.equal(accepted.request_id,"one");
  assert.equal((await send("two","Hello fleet")).duplicateBlocked,true);
  await page.evaluate(()=>{window.next="msg-time";});
  const pending=await send("three","A pending message");
  assert.equal(pending.dispatched,true,pending.error);
  assert.equal(pending.verified,false);
  assert.equal(pending.ok,true);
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
    const submitted=await __waApi.confirmStagedSend({...opts,request_id:"seven"});
    const again=await __waApi.confirmStagedSend({...opts,request_id:"eight"});
    return [stale.ok,changed.ok,submitted.dispatched,again.duplicateBlocked,window.clicks];
  },draft.stage_id);
  assert.deepEqual(result,[false,false,true,true,3]);
  await page.addScriptTag({content:source("chrome-bridge/wa-receipt.js")});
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
    return [wrong.ok,first.dispatched,second.dispatched,repeated.duplicateBlocked,window.clicks,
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
    return [before,result.dispatched,result.sent_with_media,window.clicks];
  });
  assert.deepEqual(attached,[5,true,1,6]);
});

test("media Send stays with the current caption across WhatsApp preview layouts",async t=>{
  const page=await fixture(t,`<div id="pane-side"></div><div id="main">
    <header><span title="Test fleet">Test fleet</span></header>
    <div id="messages"></div>
    <footer><div contenteditable="true" role="textbox" style="height:28px"></div>
    <button aria-label="Send" id="draft">Send draft</button></footer></div>`);
  await page.evaluate(()=>{window.__waRuntimeListenerInstalled=true;});
  await page.addScriptTag({content:source("chrome-bridge/wa_content.js")
    .replace("function waitForFn(fn, timeoutMs = 8000) {",
      "function waitForFn(fn, timeoutMs = 8000) { timeoutMs=Math.min(timeoutMs,350);")});
  const results=await page.evaluate(async()=>{
    const footer=document.querySelector("footer");
    let wrongClicks=0, clicks=0;
    document.querySelector("#draft").onclick=()=>wrongClicks++;
    const photo="data:image/png;base64,iVBORw0KGgo=";
    const layouts=[
      ['<button aria-label="Send"><span data-icon="send">➤</span></button>',"footer"],
      ['<div aria-label="Send"><button><span data-icon="send">➤</span></button></div>',"wrapper"],
      ['<div role="button" tabindex="0"><span aria-hidden="true" data-icon="wds-ic-send-filled-refreshed">➤</span></div>',"icon"],
      ['<button title="Send (Enter)" disabled>➤</button>',"delayed"],
      ['<div tabindex="0"><svg width="20" height="20"><title>Send</title></svg></div>',"svg"],
      ['<div role="button" aria-label="Send (1)">➤</div>',"staged"],
      ['<button data-testid="media-send-button">➤</button>',"second-dialog"],
      ['<button aria-label="Send">➤</button><button aria-label="Send">➤</button>',"ambiguous"],
      ['<button aria-label="Send" disabled>➤</button>',"disabled"],
      ['<button aria-label="Send payment" data-icon="send-payment">➤</button>',"unrelated"],
      ['<button aria-label="Send" style="visibility:hidden">➤</button>',"hidden"],
      ['<button aria-label="Send">➤</button>',"no-receipt"],
    ];
    const outcomes=[];
    for (const [markup,kind] of layouts) {
      const id="preview-"+kind;
      const message="Photo for "+kind;
      const preview=document.createElement("section");
      preview.setAttribute("role","dialog");
      preview.innerHTML='<div aria-label="Add a caption" role="textbox" contenteditable="true" style="height:30px"></div>'+markup;
      const other=document.createElement("div");
      other.setAttribute("role","dialog");
      other.innerHTML='<button aria-label="Send">Unrelated</button>';
      other.onclick=()=>wrongClicks++;
      footer.querySelector("[contenteditable]").addEventListener("paste",event=>{
        event.preventDefault();
        (kind==="footer" ? footer : document.body).append(preview);
        if (kind==="second-dialog") document.body.append(other);
        if (kind==="delayed") setTimeout(()=>{preview.querySelector("button").disabled=false;},120);
      },{once:true});
      preview.onclick=e=>{
        if (!e.target.closest('button,[role=button],[tabindex="0"]')) return;
        clicks++;
        if (kind!=="no-receipt") {
          const row=document.createElement("div");
          row.className="message-out";
          row.dataset.id=id;
          row.innerHTML='<span class="selectable-text"></span><img><span data-icon="msg-check"></span>';
          row.firstChild.textContent=preview.firstChild.innerText;
          document.querySelector("#messages").append(row);
        }
        preview.remove();
      };
      const before=clicks;
      const payload={request_id:id,message,group_name:"Test fleet",images:[photo],media_sig:id,
        skip_group_open:true,alert_id:id,action:kind==="staged"?"stage":"send"};
      let res=await __waApi.execSend(payload);
      if (kind==="staged" && res.staged && res.send_button_found && clicks===before) {
        res=await __waApi.confirmStagedSend({...payload,action:"confirm",stage_id:res.stage_id,request_id:id+"-confirm"});
      }
      outcomes.push([kind,clicks-before,!!res.dispatched,!!res.sendAttempted,res.error]);
      preview.remove();
      other.remove();
    }
    return {outcomes,wrongClicks};
  });
  assert.equal(results.wrongClicks,0);
  for (const [kind,clicks,dispatched,attempted,error] of results.outcomes) {
    const blocked=["ambiguous","disabled","unrelated","hidden"].includes(kind);
    assert.deepEqual([clicks,dispatched,attempted],[blocked?0:1,!blocked,false],kind+": "+error);
  }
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
  assert.equal(await page.isVisible("#wa-resolution"),false);
  await page.click("#wa-delivery-check");
  await page.click("#wa-resolution-retry");
  await page.evaluate(async()=>{window.failAt=2;await run(postData);});
  const latest=await page.evaluate(()=>attempts[1].request_id);
  assert.equal(await page.isVisible("#wa-resolution"),false);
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

test("a skipped receipt never shows the success animation or advances CRM",async t=>{
  const page=await appFixture(t);
  await page.addScriptTag({content:source("web/liquid-glass.js")});
  const stateAfter=await page.evaluate(async()=>{
    const rocket=$("lg-wa-rocket");
    dispatchWhatsAppPost=async()=>{
      await new Promise(resolve=>setTimeout(resolve,10));
      window.launchState=rocket.dataset.state;
      return {ok:true,verified:true,receipt_skipped:true};
    };
    await run(postData);
    openCrmReviewModal();
    await submitCrmSave();
    return [window.launchState,rocket.dataset.state,waGuard.status().issue?.status,crmWrites,completed];
  });
  assert.deepEqual(stateAfter,["launching","idle","unknown",0,0]);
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

test("receipt follows an outgoing ID through pending, re-render and checkmark variants", async t => {
  const page = await fixture(t, '<div id="main"></div>');
  await page.addScriptTag({content:source("chrome-bridge/wa-receipt.js")});
  const results = await page.evaluate(() => {
    const main = document.getElementById("main");
    function bubble(id, icon) {
      const row = document.createElement("div");
      row.dataset.id = id;
      row.innerHTML = '<div data-testid="msg-container"><img src="data:,photo">' +
        '<span data-testid="media-caption"><strong>@TEAM</strong><br>Report <img class="emoji" alt="⚠"></span>' +
        '<span data-testid="msg-meta">9:45 PM<span data-icon="' + icon + '"></span></span></div>';
      main.append(row);
      return row;
    }
    const old = bubble("true_123@g.us_OLD", "msg-check");
    const check = fleetWaReceipt("*@TEAM*\nReport ⚠️", 1);
    old.replaceWith(old.cloneNode(true));
    bubble("false_123@g.us_INBOUND", "msg-check");
    const answers = [check()];
    const current = bubble("true_123@g.us_NEW", "wds-ic-clock");
    answers.push(check());
    const mark = current.querySelector("[data-icon]");
    for (const icon of ["wds-ic-checkmark-single","wds-ic-checkmark-double","wds-ic-checkmark-double-filled","msg-check"]) {
      mark.dataset.icon = icon;
      answers.push(check());
    }
    current.querySelector('[data-testid="msg-meta"]').insertAdjacentHTML("beforeend",'<span data-icon="msg-error"></span>');
    answers.push(check());
    current.remove();
    const quoted = bubble("true_123@g.us_QUOTED", "msg-check");
    quoted.firstChild.dataset.testid = "quoted-message";
    answers.push(check());
    return answers;
  });
  assert.deepEqual(results, [false,false,true,true,true,true,false,false]);
});

test("a late media receipt does not cause a second dispatch", async t => {
  const page = await fixture(t, `<div id="pane-side"></div><div id="main">
    <header><span title="Test fleet">Test fleet</span></header>
    <div id="messages"></div><footer><div contenteditable="true" role="textbox" style="height:35px"></div>
    <button aria-label="Send">Send</button></footer></div>`);
  await page.evaluate(() => { window.__waRuntimeListenerInstalled = true; });
  await page.addScriptTag({content:source("chrome-bridge/wa_content.js")});
  const answer = await page.evaluate(async () => {
    let clicks = 0;
    document.querySelector("footer [contenteditable]").onpaste = e => {
      if (!e.clipboardData.files.length) return;
      e.preventDefault();
      const p = document.createElement("section");
      p.innerHTML = '<div aria-label="Caption" role="textbox" contenteditable="true" style="height:32px"></div><button aria-label="Send">Send</button>';
      document.body.append(p);
      p.lastChild.onclick = () => {
        clicks++;
        const row = document.createElement("div");
        row.dataset.id = "true_987@g.us_FRESH";
        row.innerHTML = '<div class="message-out"><img><span class="selectable-text"></span></div>' +
          '<span data-testid="msg-meta"><span data-icon="msg-time"></span></span>';
        row.querySelector(".selectable-text").textContent = p.firstChild.innerText;
        document.querySelector("#messages").append(row);
        p.remove();
        setTimeout(() => { row.lastChild.innerHTML = "<svg><title>wds-ic-checkmark</title></svg>"; }, 40);
      };
    };
    const request = {group_name:"Test fleet",skip_group_open:true,request_id:"report",message:"Fleet report",
      images:["data:image/png;base64,iVBORw0KGgo="]};
    const result = await __waApi.execSend(request);
    const duplicate = await __waApi.execSend({...request,request_id:"next"});
    return [result.dispatched, clicks, duplicate.duplicateBlocked];
  });
  assert.deepEqual(answer,[true,1,true]);
});

test("only a new checked outgoing caption counts, not a timestamp, selection or quote", async t => {
  const page = await fixture(t, '<div id="main"></div>');
  await page.addScriptTag({content:source("chrome-bridge/wa-receipt.js")});
  const results = await page.evaluate(() => {
    const main = document.getElementById("main");
    const check = fleetWaReceipt("Fleet update", 1);
    main.innerHTML = '<div class="message-out" data-id="true_123@g.us_NEW">' +
      '<span class="selectable-text">Fleet update</span><img>' +
      '<span data-testid="msg-time">09:41</span>' +
      '<span data-testid="quoted-message"><span data-icon="msg-check"></span></span>' +
      '<button><span data-icon="wds-ic-checkmark"></span></button></div>';
    const answers = [check()];
    const status = document.createElement("span");
    main.firstChild.append(status);
    status.dataset.icon = "msg-time";
    answers.push(check(),check.pending);
    status.dataset.icon = "msg-check";
    answers.push(check());
    status.dataset.icon = "msg-error";
    answers.push(check(),check.pending);
    return answers;
  });
  assert.deepEqual(results,[false,false,true,true,false,false]);
});

test("submitted posts finish without a review dialog, clear the queue once and allow CRM",async t=>{
  const page=await appFixture(t);
  await page.addScriptTag({content:source("web/liquid-glass.js")});
  assert.deepEqual(await page.evaluate(async()=>{
    dispatchWhatsAppPost=async p=>{
      attempts.push(p);
      return {ok:true,dispatched:true,verified:false,request_id:p.request_id};
    };
    await run(postData);
    await run(postData);
    const rocket = $("lg-wa-rocket").dataset.state;
    state.queue=[waGuard.prepare({alert_id:"A",client:state.activeClient,message:"Alert A"})];
    await flushWhatsAppQueue(state.queue);
    openCrmReviewModal();
    await submitCrmSave();
    return [completed,attempts.length,rocket,$("wa-resolution").open,state.queue.length,crmWrites];
  }),[1,2,"sent",false,0,1]);
});

test("a missing or mismatched dispatch response holds the post without an automatic popup",async t=>{
  const page=await appFixture(t);
  assert.deepEqual(await page.evaluate(async()=>{
    dispatchWhatsAppPost=async()=>({ok:true,dispatched:true,verified:false,request_id:"another"});
    await run(postData);
    return [completed,waGuard.status().issue.status,$("wa-resolution").open,$("wa-delivery-check").classList.contains("hidden")];
  }),[0,"unknown",false,false]);
});
