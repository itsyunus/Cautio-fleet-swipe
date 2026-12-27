"""Run with python3 -B tests/test_wa_offline.py. Synthetic HTML, isolated profile, no network."""
from pathlib import Path
import unittest
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
WA = (ROOT / "chrome-bridge/wa_content.js").read_text()
HTML = """<style>[contenteditable]{width:200px;height:42px}</style>
<div id="side"><div id="pane-side"></div></div>
<div id="main"><header><span title="Cautio &lt;&gt; Alpha">Alpha</span></header>
<div id="history"><div data-id="false_111@g.us_old">old</div></div>
<footer><div id="composer" contenteditable="true"></div>
<button aria-label="Send" onclick="record(false)">Send</button></footer></div>
<label>Photos<input type="file" accept="image/*,video/*" onchange="preview()"></label>
<script>
window.clicks=0;
function preview(){
  document.body.insertAdjacentHTML("beforeend",'<section><button style="position:absolute;top:10px;left:400px" aria-label="Close" onclick="this.parentElement.remove()">Close</button><div id="caption" aria-label="caption" contenteditable="true"></div><button aria-label="Send" onclick="record(true)">Send</button></section>');
}
function record(media){
  clicks++;
  const input=document.querySelector(media?"#caption":"#composer");
  const value=input.innerText;
  if(media)input.parentElement.remove();else input.innerText="";
  const row=document.createElement("div");
  row.dataset.id="true_111@g.us_"+clicks;
  row.className="message-out";
  row.innerHTML='<span class="selectable-text"></span><i data-icon="msg-time"></i>'+(media?'<video></video>':'');
  row.firstChild.innerText=value;
  document.querySelector("#history").append(row);
  if(!window.noTick)setTimeout(()=>row.querySelector("i").dataset.icon="msg-check",20);
}
</script>"""
POST = dict(group_name="Cautio <> Alpha", client="Alpha", request_id="r1",
            message="Fleet test message", alert_id="a1", images=[], skip_group_open=True)


class Offline(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(headless=True, args=["--disable-background-networking"])

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.ctx = self.browser.new_context(offline=True, service_workers="block")
        self.addCleanup(self.ctx.close)
        self.ctx.route("**/*", lambda route: route.fulfill(content_type="text/html", body=HTML)
                       if route.request.url == "https://offline.invalid/" else route.abort())
        self.page = self.ctx.new_page()
        self.page.goto("https://offline.invalid/")
        self.js = self.page.evaluate
        self.js(WA)

    def send(self, **kwargs):
        return self.js("p=>__waApi.execSend(p)", {**POST, **kwargs})

    def stage(self, media=False):
        extra = dict(images=["data:image/png;base64,YWJj"], media_sig="image1") if media else {}
        res = self.send(action="stage", **extra)
        self.assertTrue(res.get("staged"), res)
        return {**POST, **extra, "stage_id": res["stage_id"], "expected_title":POST["group_name"], "request_id":"r2"}

    def confirm(self, params):
        return self.js("p=>__waApi.confirmStagedSend(p)", params)

    def test_verified_once(self):
        result = self.send()
        self.assertTrue(result.get("verified"), result)
        self.assertTrue(self.send(request_id="r2", message="Changed")["duplicateBlocked"])
        self.assertEqual(self.js("clicks"), 1)

    def test_media_confirm_once(self):
        post = self.stage(True)
        result = self.confirm(post)
        self.assertTrue(result.get("verified"), result)
        self.assertFalse(self.confirm(dict(post, request_id="r3"))["ok"])
        self.assertEqual(self.js("clicks"), 1)

    def test_cancel_text(self):
        post = self.stage()
        result = self.js("p=>__waApi.discardStagedPreview(p)", post)
        self.assertTrue(result.get("cancelled"), result)
        self.assertFalse(self.confirm(post)["ok"])
        self.assertEqual(self.js("composer.innerText.trim()"), "")
        self.assertEqual(self.js("clicks"), 0)

    def test_cancel_media(self):
        post = self.stage(True)
        self.assertTrue(self.js("p=>__waApi.discardStagedPreview(p)", post)["cancelled"])
        self.assertEqual(self.js("document.querySelector('section')"), None)
        self.assertFalse(self.confirm(post)["ok"])
        self.assertEqual(self.js("clicks"), 0)

    def test_wrong_stage_and_edited_draft(self):
        post = self.stage()
        self.assertFalse(self.confirm(dict(post,stage_id="wrong"))["ok"])
        self.js("composer.innerText='other'")
        self.assertFalse(self.confirm(post)["ok"])
        self.assertEqual(self.js("clicks"), 0)

    def test_group_switch_same_title(self):
        post = self.stage()
        self.js("document.querySelector('[data-id]').dataset.id='false_222@g.us_other'")
        self.assertFalse(self.confirm(post)["ok"])
        self.assertEqual(self.js("clicks"), 0)

    def test_partial_and_private(self):
        self.assertFalse(self.send(group_name="Cautio <> Beta")["ok"])
        self.js("document.querySelector('[data-id]').dataset.id='false_22@c.us_old'")
        self.assertFalse(self.send(request_id="private")["ok"])
        self.assertEqual(self.js("clicks"), 0)

    def test_missing_receipt(self):
        self.js("window.noTick=true")
        result = self.send()
        self.assertTrue(result.get("sendAttempted"), result)
        self.assertFalse(result["ok"])
        self.assertFalse(self.send(request_id="r3")["ok"])
        self.assertEqual(self.js("clicks"), 1)

    LINK = "https://chat.whatsapp.com/ExampleCode1234"

    def invite(self, **opts):
        params = dict(group_link=self.LINK, group_name="Old client name", via_invite_url=True)
        return self.send(**{**params, **opts})

    def test_invite_preview_alias_and_confirmation(self):
        self.js("""document.body.insertAdjacentHTML("beforeend",
          '<div role="dialog"><h2>Cautio &lt;&gt; Alpha</h2><button onclick="this.parentElement.remove()">View group</button></div>')""")
        staged = self.invite(action="stage")
        self.assertTrue(staged.get("staged"), staged)
        self.assertEqual(self.js("clicks"), 0)
        params = dict(POST, request_id="r2", group_link=self.LINK, group_name="Old client name",
                      stage_id=staged["stage_id"], expected_title=staged["resolved_title"])
        self.assertFalse(self.confirm(dict(params,group_link=self.LINK+"x"))["ok"])
        result = self.confirm(params)
        self.assertTrue(result.get("invite_verified"),result)
        self.assertTrue(self.invite(request_id="r3", via_invite_url=False)["duplicateBlocked"])
        self.assertEqual(self.js("clicks"),1)

    def test_stale_chat_not_authorized_by_link(self):
        result = self.invite()
        self.assertFalse(result["ok"])
        self.assertEqual(self.js("clicks"),0)

    def test_new_document_invite_redirect(self):
        self.js("""performance.getEntriesByType=()=>[{name:'https://web.whatsapp.com/accept?code=ExampleCode1234'}]""")
        result = self.invite(previous_chat=dict(title="Other", id="222@g.us"))
        self.assertTrue(result.get("invite_verified"), result)
        self.assertEqual(self.js("clicks"),1)

    def test_pinned_group_rename(self):
        self.js("localStorage.setItem('cautio.group.v1:ExampleCode1234','111@g.us')")
        fast = self.js("""__waApi.tryOpenCachedChat({invite_code:'ExampleCode1234',group_name:'Old client name'})""")
        self.assertTrue(fast["opened"])
        result = self.invite(via_invite_url=False)
        self.assertTrue(result.get("verified"),result)
        self.assertEqual(result["resolved_title"],POST["group_name"])

    def test_duplicate_after_rename_without_alert_id(self):
        self.js("localStorage.setItem('cautio.group.v1:ExampleCode1234','111@g.us')")
        first = self.invite(via_invite_url=False, alert_id=None, message="Short")
        self.assertTrue(first["ok"], first)
        self.js("document.querySelector('header span').title='Renamed'")
        again = self.invite(via_invite_url=False, request_id="r2", alert_id=None, message="Short")
        self.assertTrue(again.get("duplicateBlocked"), again)
        self.assertEqual(self.js("clicks"),1)

    def test_different_client_cannot_reuse_invite(self):
        self.js("localStorage.setItem('cautio.group.v1:ExampleCode1234','111@g.us')")
        self.js("localStorage.setItem('cautio.invite.client:ExampleCode1234','Other')")
        self.assertFalse(self.invite(via_invite_url=False)["ok"])
        self.assertEqual(self.js("clicks"),0)

    def test_invalid_link_stops(self):
        self.js("""document.body.insertAdjacentHTML('beforeend','<div role="dialog">Invite link expired</div>')""")
        result = self.invite()
        self.assertFalse(result["ok"])
        self.assertNotIn("invite_review", result)
        self.assertEqual(self.js("clicks"),0)

    def test_alternate_message_id_and_receipt(self):
        self.js("""() => {
          const row=document.querySelector('[data-id]');
          row.dataset.messageId=row.dataset.id;delete row.dataset.id;
          const original=record;
          window.record=m=>{original(m);const out=document.querySelector('.message-out');
            out.dataset.msgId=out.dataset.id;delete out.dataset.id};
        }""")
        result=self.send()
        self.assertTrue(result.get("verified"),result)

    def test_group_metadata_without_history(self):
        self.js("""document.querySelector('[data-id]').remove();document.querySelector('header').dataset.chatId='111@g.us'""")
        result=self.send()
        self.assertTrue(result.get("verified"),result)

    def test_conflicting_group_metadata(self):
        self.js("document.querySelector('header').dataset.chatId='222@g.us'")
        self.assertFalse(self.send()["ok"])
        self.assertEqual(self.js("clicks"),0)

    def test_link_receipt_does_not_require_configured_title(self):
        self.load_ui()
        self.js("""() => {
          window.prompt=()=>{throw Error("unexpected prompt")};
          checkReceipt({verified:true,invite_verified:true,resolved_title:"Actual"},
            {whatsapp_group:"Other",whatsapp_link:"https://chat.whatsapp.com/ExampleCode1234"});
        }""")

    def hidden_id_chat(self):
        self.js("""() => {
          document.querySelector('[data-id]').remove();
          document.querySelector('header span').title="Example  <> Cautio : Command Centre";
          composer.setAttribute("aria-label","Type a message to group Example  <> Cautio : Command Centre");
          document.querySelector('#pane-side').innerHTML='<div role="row"><span title="Example&nbsp;&nbsp;&lt;&gt; Cautio : Command Centre">Example</span></div>';
          const original=record;
          window.record=m=>{original(m);delete document.querySelector('.message-out').dataset.id};
        }""")
        return dict(group_name="Example  <> Cautio : Command Centre", client="Example",
                    images=["data:image/png;base64,YWJj"], media_sig="status")

    def test_hidden_id_group_media(self):
        post=self.hidden_id_chat()
        sent=self.send(**post)
        self.assertTrue(sent.get("verified"),sent)
        self.assertEqual(self.js("clicks"),1)
        self.assertFalse(self.js("Object.keys(localStorage).some(k=>k.startsWith('cautio.group.'))"))

    def test_hidden_id_chat_replaced(self):
        post=self.hidden_id_chat()
        staged=self.send(**post,action="stage")
        self.assertTrue(staged.get("staged"), staged)
        self.js("document.querySelector('header').replaceWith(document.querySelector('header').cloneNode(true))")
        self.assertFalse(self.confirm({**POST,**post,"expected_title":post["group_name"],
                                      "stage_id":staged["stage_id"],"request_id":"r2"})["ok"])
        self.assertEqual(self.js("clicks"),0)

    def test_hidden_id_private_composer(self):
        post=self.hidden_id_chat()
        self.js("composer.setAttribute('aria-label','Type a message to Example')")
        result=self.send(**post)
        self.assertFalse(result["ok"])
        self.assertNotIn("invite_review",result)
        self.assertEqual(self.js("clicks"),0)

    def test_hidden_id_cannot_override_conflict(self):
        post=self.hidden_id_chat()
        self.js("document.querySelector('header').dataset.jid='999@c.us'")
        result=self.send(**post)
        self.assertFalse(result["ok"])
        self.assertNotIn("invite_review",result)
        self.assertEqual(self.js("clicks"),0)

    def load_ui(self):
        self.page.set_content((ROOT / "web/index.html").read_text().split("<script src=")[0])
        app = (ROOT / "web/app.js").read_text().rsplit("boot();",1)[0]
        self.page.add_script_tag(content=app)
        self.js("""() => {
          bindUI(); window.trace=[];
          Object.assign(state,{activeClient:"Alpha",overviewClient:"Alpha",bridgeAvailable:true,
            bridgeVersion:REQUIRED_BRIDGE_VERSION, chromeOnly:true,overview:{mapping:{crm_name:"Alpha",whatsapp_group:"Alpha"}}});
          Object.assign(state.settings,{dry_run:false,wa_confirm_mode:false,whatsapp_mode:"auto"});
          api=async()=>({ok:true}); reportWaTrace=()=>{}; refreshOutboxCount=async()=>{};
          bridgeCall=async (type,opts)=>{
            trace.push([type,opts.payload.group_name]);
            if(type==="CAUTIO_BRIDGE_WA_DISCARD") return {ok:true,cancelled:true};
            if(opts.payload.action==="stage") return {ok:true,stage_id:"s",staged:true,resolved_title:"Alpha"};
            return {ok:true,verified:true,resolved_title:opts.payload.group_name};
          };
        }""")

    def test_enter_on_cancel(self):
        self.load_ui()
        self.js("""async () => {
          state.settings.wa_confirm_mode=true;
          await executeWithConfirmFlow({client:"Alpha",message:"Test"},()=>{throw Error("unexpected")});
          document.querySelector('#btn-wa-confirm-cancel').focus();
        }""")
        self.page.keyboard.press("Enter")
        self.assertEqual(self.js("trace.map(t=>t[0])"),["CAUTIO_BRIDGE_WA_SEND","CAUTIO_BRIDGE_WA_DISCARD"])

    def test_queue_partial(self):
        self.load_ui()
        self.js("""async () => {
          const destination=freezeDestination("Alpha");
          state.queue=[1,2,3].map(id=>({id:"q"+id,client:"Alpha",destination,message:"M"+id,alert_id:id}));
          state.overview.mapping.whatsapp_group="Beta";
          const original=bridgeCall;
          bridgeCall=async(...args)=>{const r=await original(...args);if(trace.length===2) throw Error("Timeout");return r};
          try{await flushWhatsAppQueue(state.queue)}catch(e){window.failure=e.message}
        }""")
        self.assertEqual(self.js("failure"),"Timeout")
        self.assertEqual(self.js("state.queue.map(q=>q.id)"),["q2","q3"])
        self.assertEqual(self.js("trace.map(t=>t[1])"),["Alpha","Alpha"])

    def test_switch_during_send(self):
        self.load_ui()
        self.js("""async () => {
          shouldUseChromeWaBridge=async()=>{state.activeClient="Beta";state.overview.mapping.whatsapp_group="Beta";return true};
          await executeWithConfirmFlow({client:"Alpha", message:"One"},async()=>{});
        }""")
        self.assertEqual(self.js("trace"),[["CAUTIO_BRIDGE_WA_SEND","Alpha"]])

    def test_ambiguous_titles(self):
        self.js("""document.querySelector('#pane-side').innerHTML='<div role="row"><span title="Cautio &lt;&gt; Alpha">A</span></div>'.repeat(2)""")
        self.assertFalse(self.send()["ok"])
        self.assertEqual(self.js("clicks"),0)

    def test_cached_wrong_group(self):
        self.js("localStorage.setItem('cautio.group.v1:123456789','other@g.us')")
        self.assertFalse(self.send(group_link="https://chat.whatsapp.com/123456789")["ok"])
        self.assertEqual(self.js("clicks"),0)

    def test_chat_switch_before_click(self):
        self.js("""composer.addEventListener('input',()=>document.querySelector('header span').title="Cautio <> Beta")""")
        self.assertFalse(self.send()["ok"])
        self.assertEqual(self.js("clicks"),0)

    def test_video(self):
        result=self.send(images=["data:video/mp4;base64,YWJj"],media_sig="clip")
        self.assertTrue(result.get("verified"),result)
        self.assertEqual(self.js("clicks"),1)

    def test_queue_cancel(self):
        self.load_ui()
        self.js("""() => {
          const destination=freezeDestination("Alpha");
          state.settings.wa_confirm_mode=true;
          state.queue=[1,2].map(id=>({id:"q"+id,client:"Alpha",destination,message:"M"+id,alert_id:id}));
          window.done=flushWhatsAppQueue(state.queue).catch(e=>e.message);
        }""")
        self.page.locator("#btn-wa-confirm-cancel").click(timeout=2000)
        self.assertIn("Queue stopped",self.js("done"))
        self.assertEqual(self.js("state.queue.map(q=>q.id)"),["q2"])
        self.assertEqual(self.js("trace.map(t=>t[0])"),["CAUTIO_BRIDGE_WA_SEND","CAUTIO_BRIDGE_WA_DISCARD"])

    def test_no_second_send_while_confirming(self):
        self.load_ui()
        self.js("""async () => {
          state.settings.wa_confirm_mode=true;
          await executeWithConfirmFlow({client:"Alpha",message:"Test"},()=>{});
          const original=bridgeCall;
          bridgeCall=async(...args)=>{const response=await original(...args);await new Promise(resolve=>window.finish=resolve);return response};
          document.querySelector("#btn-wa-confirm-send").click();
          document.querySelector("#btn-wa-confirm-cancel").click();
          document.querySelector("#btn-wa-confirm-send").click();
        }""")
        self.assertTrue(self.js("document.querySelector('#btn-wa-confirm-cancel').disabled"))
        self.js("finish()")
        self.assertEqual(self.js("trace.length"),2)
        self.assertTrue(self.js("document.querySelector('#modal-wa-confirm').classList.contains('hidden')"))

    def test_ui_cancel(self):
        self.page.set_content((ROOT / "web/index.html").read_text().split("<script src=")[0])
        app = (ROOT / "web/app.js").read_text().rsplit("boot();",1)[0]
        self.page.add_script_tag(content=app)
        self.js("""() => {
          bindUI(); window.trace=[];
          bridgeCall=async (type,opts)=>{trace.push([type,opts.payload.stage_id]);return {ok:true,cancelled:true}};
          openWaConfirmModal({client:'Alpha',destination:{whatsapp_group:'Alpha'},images:[],message:'hello'},
            {stage_id:'test',resolved_title:'Alpha',route:'direct'},()=>{throw Error('unexpected')});
          document.querySelector('#btn-wa-confirm-cancel').click();
        }""")
        self.assertEqual(self.js("trace"), [["CAUTIO_BRIDGE_WA_DISCARD","test"]])
        self.assertTrue(self.js("document.querySelector('#modal-wa-confirm').classList.contains('hidden')"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
