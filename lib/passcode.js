import { createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { get, put } from "@vercel/blob";

const derive = promisify(scrypt);
const path = "cautio/owner-passcode.json";
const limit = 5;
const sessionMs = 15 * 60 * 1000;
const storage = {
  async read() {
    const result = await get(path, { access:"private", useCache:false });
    if (!result) return { state:{digits:0} };
    if (!result.stream || !result.blob.etag) throw new Error("Missing version");
    return { state:await new Response(result.stream).json(), etag:result.blob.etag };
  },
  async write(state, etag) {
    await put(path, JSON.stringify(state), {
      access:"private", addRandomSuffix:false, contentType:"application/json",
      allowOverwrite:Boolean(etag), ...(etag ? {ifMatch:etag} : {}),
    });
  },
};

const ok = fields => ({status:200, body:{ok:true, ...fields}});
const deny = (status,error) => ({status, body:{ok:false,error}});
const locked = () => deny(429,"Passcode locked after 5 attempts. Use your admin key and reset the passcode in Settings.");
const mac = (secret, value) => createHmac("sha256", secret).update(value).digest();
const matches = (buffer, hex) => /^[a-f0-9]{64}$/.test(hex || "") && timingSafeEqual(buffer,Buffer.from(hex,"hex"));
async function hashPin(pin, salt, secret) {
  return derive(mac(secret,"fleet-pin:" + pin), Buffer.from(salt,"hex"), 32,
    {N:2**15,r:8,p:3,maxmem:64*1024*1024});
}

// Called only after verifying the Fleet sign-in. Owner authorization comes
// from the existing key check, never a flag supplied in the request body.
export async function adminAccess({op,passcode}, {owner,credential,token},
    store = storage, secret = process.env.FLEET_ADMIN_KEY_SHA256) {
  if (!token || !/^[a-f0-9]{64}$/.test(secret || "")) return deny(403,"Admin access unavailable.");
  const configuring = op === "passcode-set" || op === "passcode-disable";
  if (configuring && !owner) return deny(403,"Enter your current admin key to change settings.");
  if (owner && typeof op === "string" && !op.startsWith("passcode-")) return {allowed:true};
  const ticket = typeof credential === "string" && /^pin\.[a-f0-9]{64}$/.test(credential);
  if (!configuring && !ticket && !["passcode-status","passcode-unlock"].includes(op)) {
    return deny(403,"Enter your Fleet admin key.");
  }
  try {
    const {state,etag} = await store.read();
    if (op === "passcode-status") return ok({digits:state.digits,locked:state.failures >= limit});
    if (op === "passcode-disable") {
      await store.write({digits:0},etag);
      return ok({digits:0});
    }
    if (configuring || op === "passcode-unlock") {
      if (typeof passcode !== "string" || !/^(?:[0-9]{4}|[0-9]{6})$/.test(passcode)) {
        return deny(400,"Enter 4 or 6 digits.");
      }
      if (configuring) {
        const salt = randomBytes(16).toString("hex");
        const hash = (await hashPin(passcode,salt,secret)).toString("hex");
        await store.write({digits:passcode.length,salt,hash,failures:0},etag);
        return ok({digits:passcode.length});
      }
      if (!state.digits || state.digits !== passcode.length) return deny(409,"Passcode settings changed. Reopen Admin panel.");
      if (state.failures >= limit) return locked();
      const valid = matches(await hashPin(passcode,state.salt,secret),state.hash);
      // Both outcomes must commit against the same version. Concurrent
      // attempts cannot skip the counter or undo a reset.
      if (!valid) {
        state.failures++;
        await store.write(state,etag);
        return state.failures >= limit ? locked() : deny(403,`Incorrect passcode. ${limit-state.failures} ${limit-state.failures === 1 ? "attempt" : "attempts"} left.`);
      }
      const session = "pin." + randomBytes(32).toString("hex");
      const expires = Date.now() + sessionMs;
      await store.write({...state,failures:0,expires,session:mac(secret,session+":"+token).toString("hex")},etag);
      return ok({session,sessionMs});
    }
    if (!ticket || !(state.expires > Date.now()) || !matches(mac(secret,credential+":"+token),state.session)) {
      return deny(403,"Admin session expired. Unlock the panel again.");
    }
    if (op === "passcode-lock") {
      delete state.expires;
      delete state.session;
      await store.write(state,etag);
      return ok({});
    }
    return {allowed:true};
  } catch {
    return deny(503,"Could not verify passcode settings. Try again or use the admin key.");
  }
}
