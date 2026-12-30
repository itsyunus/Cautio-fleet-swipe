import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { BlobPreconditionFailedError } from "@vercel/blob";
import { postingRemovals } from "../lib/posting-removals.js";
import { handleAdmin } from "../lib/admin.js";

const row = {empId:"Example-A",shiftDate:"1/2/2026",hour:0,client:" Test client "};
function fixture() {
  const files = new Map(), writes = [];
  const store = {
    async get(path,options) {
      assert.deepEqual(options,{access:"private",useCache:false});
      const data = files.get(path);
      return data ? {blob:{etag:data.etag},stream:new Response(data.value).body} : null;
    },
    async put(path,value,options) {
      assert.equal(options.access,"private");
      assert.equal(options.addRandomSuffix,false);
      assert.equal(options.allowOverwrite,Boolean(options.ifMatch));
      if (files.get(path)?.etag !== options.ifMatch) throw new BlobPreconditionFailedError();
      writes.push([path,value]);
      files.set(path,{value,etag:String(writes.length)});
    },
  };
  const call = (op,fields) => postingRemovals({...row,...fields},op,store);
  return {call,store,writes};
}

test("midnight removals match browser keys and stay within the employee, shift and hour",async()=>{
  const {call,writes} = fixture();
  const key = createHash("sha256").update('[0,"Test client"]').digest("hex");
  assert.deepEqual((await call("remove-posting")).body,{ok:true,keys:[key]});
  for (const date of ["01/02/2026","2026-02-01"]) {
    assert.deepEqual((await call("list",{shiftDate:date})).body.keys,[key]);
  }
  for (const scope of [{empId:"Example-B"},{shiftDate:"02/02/2026"}]) {
    assert.deepEqual((await call("list",scope)).body.keys,[]);
  }
  await call("remove-posting");
  assert.equal(writes.length,1);
  const late = await call("remove-posting",{hour:23});
  assert.equal(late.body.keys.length,2);
  assert.deepEqual((await call("restore-posting")).body.keys,[late.body.keys[1]]);
  await call("restore-posting");
  assert.equal(writes.length,3);
  assert.doesNotMatch(JSON.stringify(writes),/Example-A|Test client|2026/);
});

test("site reads ignore forged write operations and both mutations require admin access",async()=>{
  const {call,writes} = fixture();
  assert.deepEqual((await call(undefined,{op:"remove-posting"})).body,{ok:true,keys:[]});
  assert.equal(writes.length,0);
  const res = {status(code){this.code=code; return this;},json(body){return body;}};
  for (const op of ["remove-posting","restore-posting"]) {
    const result = await handleAdmin({headers:{}},res,{...row,op,owner:true},"fleet-session");
    assert.equal(res.code,403);
    assert.equal(result.ok,false);
  }
});

test("invalid scopes and malformed changes cannot affect another posting list",async()=>{
  const {call,writes} = fixture();
  for (const shiftDate of ["","31/02/2026","2026-13-19","2026-01-00","1/2/26",null]) {
    assert.equal((await call("list",{shiftDate})).status,400);
  }
  for (const fields of [{empId:" "},{empId:1},{hour:24},{hour:-1},{hour:"0"},{hour:1.5},{client:""},{client:null}]) {
    assert.equal((await call("remove-posting",fields)).status,400);
  }
  assert.equal(writes.length,0);
});

test("concurrent removals cannot overwrite one another or overwrite a damaged list",async()=>{
  const {call,store,writes} = fixture();
  await call("remove-posting");
  const results = await Promise.all([1,2].map(hour=>call("remove-posting",{hour})));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.equal((await call("list")).body.keys.length,2);
  store.get = async()=>({blob:{etag:"2"},stream:new Response('["broken"]').body});
  assert.equal((await call("remove-posting")).status,503);
  assert.equal(writes.length,2);
});
