"""Admin posting list with a local CRM fixture. No login or sheet writes."""
import hashlib
import json
import os
import unittest
from pathlib import Path

from playwright.sync_api import sync_playwright


class AdminQueueTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_EXECUTABLE"))
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        page = self.page = self.browser.new_page()
        self.addCleanup(page.close)
        page.set_default_timeout(3000)
        self.writes = []
        self.keys = set()
        page.route("**/*", self.handle_request)
        page.goto("https://fleet.invalid/")
        page.add_script_tag(path=Path(__file__).resolve().parents[1] / "web" / "employees.js")
        page.add_script_tag(content="""
          const $ = id => document.getElementById(id);
          const escapeHtml = String, escapeAttr = String;
          const user = {empId:"A1", sid:"session"};
          const state = {connections:{crm:{user}}, settings:{data_source:"live"}, clients:[]};
          const boardSource = () => state.connections.crm.user.sid;
          const canReadHours = () => true;
          const clients = Array.from({length:26}, (_,i)=>({
            client:"Client "+(i+1), status:i%4===3?"Done":"", unclaimed:i===25, savePermit:"private"
          }));
          const current = {hour:0, shiftDate:"2026-11-03", filled:{"Client 1":{status:"Done"}},
            clients:[...clients,{client:"Extra duty",isCustom:true}]};
          const day = {date:current.shiftDate,timeline:[
            {hour:23,state:"done",clients:[{client:"Earlier",filled:true},clients[25]]},
            {hour:0,state:"current",clients:[]},
            {hour:1,state:"upcoming",clients:[]}
          ]};
          const responses = {
            "/api/auth/me":{ok:true,data:{user}},
            "/api/clients/current":{ok:true,data:current},
            "/api/dashboard/my-day":{ok:true,data:day}
          };
          const bridgeFetch = async path => structuredClone(await responses[path]);
          const fixedRows = [];
          const helpers = {currentHour:()=>0, glyph:()=>""};
          const {hourPicker} = createEmployeePage(helpers);
          const queue = createAdminClientQueue({
            ...helpers, hourLabel:String, hourPicker,
            changePosting:async params=>{
              const reply = await fetch("/api/auth",{method:"POST",body:JSON.stringify({action:"fleet_admin",...params})});
              return reply.json();
            },
            editHour:(hour,row)=>{ window.edit = [hour,row]; },
            handoff:(hour,name,valid)=>{ window.move = {hour,name,valid}; }
          });
          const show = () => queue.show({
            person:{id:"A1",name:"Test"},
            sections:{staff:{rows:fixedRows,create:true},redistribution:{create:true}},
            options:{clients:clients.map(c=>c.client),employees:["Test","Other"]}
          });
        """)

    def handle_request(self, route):
        if route.request.url == "https://fleet.invalid/":
            route.fulfill(content_type="text/html", body='<div id="employee-content"></div>')
            return
        self.assertEqual(route.request.url, "https://fleet.invalid/api/auth")
        body = route.request.post_data_json
        self.assertEqual((body["empId"], body["shiftDate"]), ("A1", "2026-11-03"))
        if body["action"] == "fleet_admin":
            data = json.dumps([body["hour"], body["client"]], separators=(",", ":"))
            key = hashlib.sha256(data.encode()).hexdigest()
            self.writes.append(body)
            if body["op"] == "remove-posting":
                self.keys.add(key)
            else:
                self.assertEqual(body["op"], "restore-posting")
                self.keys.remove(key)
        else:
            self.assertEqual(body["action"], "posting_removals")
        route.fulfill(json={"ok": True, "keys": list(self.keys)})

    def open_board(self):
        app = (Path(__file__).resolve().parents[1] / "web" / "app.js").read_text()
        self.page.add_script_tag(content="""
          const toast = () => {}, renderClientList = () => {}, hourChangeBlocked = () => false;
          const api = async (url,opts) => {
            const raw = JSON.parse(opts.body);
            return {slot:raw.hour, clients:raw.clients.filter(c=>!c.isCustom)};
          };
          Object.assign(state,{auth:{token:"test"},clientsSeq:0,slot:null,boardSource:null,
              earlierHour:false,optimisticSavedClients:new Map()});
        """ + app[app.index("async function readShiftHours()"):app.index("function bindHourPicker()")])
        self.page.evaluate("refreshClients()")
        self.page.evaluate("show()")
        self.page.wait_for_selector("[data-remove]")

    def test_remove_restore_refresh_and_cancel(self):
        p = self.page
        p.evaluate("""fixedRows.push({index:2,data:{Hour:"00","Fixed Clients":"Client 3"}});
                      day.timeline[1].clients = [clients[1]]""")
        self.open_board()
        self.assertEqual(p.locator("[data-remove]").count(), 24)  # one fixed, one unclaimed
        button = '[aria-label="Remove Client 2 for 0"]'
        p.once("dialog", lambda d: d.dismiss())
        p.click(button)
        self.assertEqual(self.writes, [])
        p.on("dialog", lambda d: d.accept())
        p.click(button)
        p.wait_for_selector(".my-exceptions summary")
        self.assertEqual(p.inner_text("[data-total]"), "25")
        self.assertEqual(p.evaluate("state.clients.length"), 25)
        self.assertFalse(p.evaluate("'0|Client 2' in state.crmSavePermits"))
        self.assertEqual(p.evaluate("readShiftHours().then(d=>d.timeline[1].clients.length)"), 0)
        p.evaluate("refreshClients()")
        self.assertEqual(p.evaluate("state.clients.length"), 25)
        p.evaluate("queue.clear(); postingCache = null; show()")
        p.wait_for_selector(".my-exceptions summary")
        p.click(".my-exceptions summary")
        p.click("[data-restore]")
        p.wait_for_selector(button)
        self.assertEqual(p.evaluate("state.clients.length"), 26)
        self.assertEqual([write["op"] for write in self.writes], ["remove-posting","restore-posting"])

    def test_earlier_last_client_and_unpublished_hour(self):
        p = self.page
        p.evaluate("""day.timeline[0].clients = [clients[1]];
            state.settings.dry_run = true; window.resetHourView = () => {}""")
        self.open_board()
        p.on("dialog", lambda d: d.accept())
        picker = '[aria-label="Posting hour"]'
        self.assertEqual(p.locator(picker + " option").count(), 24)
        p.evaluate("refreshClients({hour:23})")
        p.select_option(picker, "23")
        p.click("[data-remove]")
        p.wait_for_selector(".my-exceptions summary")
        self.assertEqual(p.evaluate("state.clients.length"), 0)
        self.assertTrue(p.evaluate("refreshClients()"))
        self.assertEqual(p.evaluate("state.clients.length"), 0)
        p.select_option(picker, "0")
        p.wait_for_selector('[aria-label="Remove Client 2 for 0"]')
        self.assertEqual(p.inner_text("[data-total]"), "26")
        p.select_option(picker, "12")
        p.select_option('[aria-label="Client to leave out"]', "Client 2")
        p.click("[data-exclude]")
        p.wait_for_selector(".my-exceptions summary")
        self.assertEqual([write["hour"] for write in self.writes], [23,12])

    def test_session_changed_before_confirmation(self):
        self.open_board()
        p = self.page
        p.evaluate("responses['/api/auth/me'].data.user = {empId:'A1',sid:'other'}")
        p.on("dialog", lambda d: d.accept())
        p.locator("[data-remove]").first.click()
        self.assertIn("could not be verified", p.inner_text("[role=status]"))
        self.assertEqual(self.writes, [])

    def test_no_removal_after_client_becomes_unclaimed(self):
        self.open_board()
        p = self.page
        p.evaluate("clients[1].unclaimed = true")
        p.on("dialog", lambda d: d.accept())
        p.click('[aria-label="Remove Client 2 for 0"]')
        self.assertIn("assignment changed", p.inner_text("[role=status]"))
        self.assertEqual(self.writes, [])

    def test_current_split_with_no_fixed_clients_and_midnight_shift(self):
        p = self.page
        p.evaluate("show()")
        p.wait_for_selector("select:visible")
        self.assertEqual(p.inner_text("[data-total]"), "26")
        self.assertEqual(p.inner_text("[data-filter=pending] b"), "19")
        self.assertEqual(p.inner_text("[data-filter=done] b"), "7")
        self.assertEqual(p.locator("[data-move]").count(), 18)
        self.assertNotIn("private", p.evaluate("JSON.stringify(adminPostingList(current))"))
        p.click("[data-hours]")
        self.assertEqual(p.locator(".person-hour").count(), 24)
        p.click(".person-hour[data-hour='23']")
        self.assertEqual(p.evaluate("edit"), [23, None])
        p.click("[data-hours]")
        p.click("[data-filter=pending]")
        p.fill("input", "Client 26")
        self.assertEqual(p.locator(".my-client").count(), 1)
        self.assertIn("Unclaimed", p.inner_text(".my-client"))
        p.select_option("select", "23")
        self.assertEqual(p.inner_text("[data-total]"), "1")
        self.assertIn("Earlier", p.inner_text(".my-client"))
        self.assertEqual(p.locator("[data-move]").count(), 0)
        p.select_option("select", "1")
        self.assertIn("has not provided", p.inner_text("[role=status]"))
        self.assertEqual(p.inner_text("[data-total]"), "")
        p.select_option("select", "0")
        self.assertEqual(p.locator(".my-client").count(), 26)
        p.locator("[data-move]").first.click()
        self.assertEqual(p.evaluate("[move.hour,move.name,move.valid()]"), [0, "Client 2", True])
        p.evaluate("""state.connections.crm.user = {sid:"other"};
                      dispatchEvent(new Event("cautio:state-updated"))""")
        self.assertFalse(p.evaluate("move.valid()"))
        self.assertEqual(p.locator(".my-client").count(), 0)

    def test_network_failure_is_distinct_from_zero(self):
        p = self.page
        p.evaluate("responses['/api/clients/current']={ok:false,status:0}; show()")
        self.assertIn("unavailable", p.inner_text("[role=status]"))
        self.assertEqual(p.inner_text("[data-total]"), "")
        p.evaluate("queue.clear(); Object.assign(state,{clients,boardSource:boardSource(),slot:0}); show()")
        self.assertIn("last posting list", p.inner_text("[role=status]"))
        self.assertEqual(p.inner_text("[data-total]"), "26")
        self.assertEqual(p.locator("[data-move]").count(), 0)
        p.evaluate("""queue.clear(); responses['/api/clients/current']={ok:true,data:{hour:0,clients:[]}};
                      show()""")
        self.assertEqual(p.inner_text("[data-total]"), "0")
        self.assertIn("No clients", p.inner_text(".my-list"))

    def test_unverified_session_and_late_response_cannot_show_clients(self):
        p = self.page
        p.evaluate("""Object.assign(state,{clients,boardSource:boardSource(),slot:0});
                      responses['/api/auth/me']={ok:true,data:{user:{empId:'A1',sid:'other'}}};
                      show()""")
        self.assertIn("Connections", p.inner_text("[role=status]"))
        self.assertEqual(p.locator(".my-client").count(), 0)
        p.evaluate("""queue.clear(); state.clients=[];
                      responses['/api/auth/me']=new Promise(resolve=>window.reply=resolve);
                      show(); queue.clear(); reply({ok:true,data:{user}})""")
        self.assertEqual(p.locator(".my-client").count(), 0)
