import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { adminAccess } from "../lib/passcode.js";

function fixture() {
  let state = {digits:0}, version = 0;
  const store = {
    async read() { return {state:structuredClone(state), etag:version}; },
    async write(data,etag) {
      if (etag !== version) throw new Error("Conflict");
      state = structuredClone(data);
      version++;
    }
  };
  const secret = randomBytes(32).toString("hex");
  const access = (op, auth={}, passcode) => adminAccess({op,passcode},{token:"fleet-session",...auth},store,secret);
  const set = pin => access("passcode-set",{owner:true},pin);
  const unlock = pin => access("passcode-unlock",{},pin);
  return {store,access,set,unlock};
}

test("passcode settings require the owner key and a Fleet session",async()=>{
  const {access,set}=fixture();
  assert.equal((await access("passcode-status",{token:""})).status,403);
  assert.equal((await access("passcode-set",{},"0102")).status,403);
  assert.equal((await access("passcode-disable")).status,403);
  assert.equal((await access("edit")).status,403);
  for (const bad of ["",1234,"123","12345","1234567","123a"," 0000"]) assert.equal((await set(bad)).status,400);
  assert.deepEqual((await access("passcode-status")).body,{ok:true,digits:0,locked:false});
});

test("4 and 6 digit settings preserve leading zeros, and PIN sessions cannot configure access",async()=>{
  const {access,set,unlock,store}=fixture();
  for (const pin of ["0123","012345"]) {
    assert.equal((await set(pin)).status,200);
    const {state} = await store.read();
    assert.equal(state.passcode,undefined);
    assert.equal(state.hash.length,64);
    const {body}=await unlock(pin);
    const auth = {credential:body.session};
    assert.ok((await access("edit",auth)).allowed);
    assert.notEqual((await store.read()).state.session,body.session);
    assert.equal((await access("edit",{...auth,token:"another-fleet-session"})).status,403);
    assert.equal((await access("passcode-set",auth,"0000")).status,403);
    assert.equal((await access("passcode-disable",auth)).status,403);
    assert.equal((await access("passcode-lock",auth)).status,200);
    assert.equal((await access("list",auth)).status,403);
  }
});

test("five misses persist across Fleet sessions and require key-based recovery",async()=>{
  const {access,set,unlock}=fixture();
  await set("0198");
  for (let i=0;i<5;i++) {
    const result=await access("passcode-unlock",{token:"session-"+i},"0000");
    assert.equal(result.status,i===4 ? 429 : 403);
  }
  assert.equal((await unlock("0198")).status,429);
  assert.deepEqual((await access("passcode-status")).body,{ok:true,digits:4,locked:true});
  assert.ok((await access("list",{owner:true})).allowed);
  await set("012345");
  assert.equal((await unlock("012345")).status,200);
});

test("changing or disabling a passcode invalidates previous sessions, and expired sessions fail closed",async()=>{
  const {access,set,unlock,store}=fixture();
  await set("0001");
  const auth = {credential:(await unlock("0001")).body.session};
  await set("0002");
  assert.equal((await access("list",auth)).status,403);
  assert.equal((await unlock("0001")).status,403);
  auth.credential=(await unlock("0002")).body.session;
  const {state,etag}=await store.read();
  await store.write({...state,expires:Date.now()-1},etag);
  assert.equal((await access("list",auth)).status,403);
  auth.credential=(await unlock("0002")).body.session;
  assert.equal((await access("passcode-disable",{owner:true})).status,200);
  assert.equal((await access("edit",auth)).status,403);
  assert.equal((await unlock("0002")).status,409);
});

test("stale or failed conditional writes never issue a session",async()=>{
  const {unlock,set,store}=fixture();
  await set("121234");
  const results = await Promise.all([unlock("121234"),unlock("121234")]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,503]);
  store.write = async()=>{throw new Error("Unavailable");};
  assert.equal((await unlock("121234")).status,503);
});
