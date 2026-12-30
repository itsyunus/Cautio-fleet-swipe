"""Admin posting list with a local CRM fixture. No login or sheet writes."""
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
        page.set_content('<div id="employee-content"></div>')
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
          const bridgeFetch = async path => responses[path];
          const helpers = {currentHour:()=>0, glyph:()=>""};
          const {hourPicker} = createEmployeePage(helpers);
          const queue = createAdminClientQueue({
            ...helpers, hourLabel:String, hourPicker,
            editHour:(hour,row)=>{ window.edit = [hour,row]; },
            handoff:(hour,name,valid)=>{ window.move = {hour,name,valid}; }
          });
          const show = () => queue.show({
            person:{id:"A1",name:"Test"},
            sections:{staff:{rows:[],create:true},redistribution:{create:true}},
            options:{clients:clients.map(c=>c.client),employees:["Test","Other"]}
          });
        """)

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
