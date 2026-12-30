import { createHash } from "node:crypto";
import { BlobPreconditionFailedError, get, put } from "@vercel/blob";

const digest = parts => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const fail = (status,error) => ({status,body:{ok:false,error}});

// Use the CRM operating date even for hours after midnight.
function shiftDay(value) {
  if (typeof value !== "string") return;
  const text = value.trim();
  const local = /^(\d{1,2})\/(\d{1,2})\/(20\d\d)$/.exec(text);
  const day = local ? [local[3],local[2].padStart(2,"0"),local[1].padStart(2,"0")].join("-") : text;
  if (!/^20\d\d-\d\d-\d\d$/.test(day)) return;
  const date = new Date(day);
  if (Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === day) return day;
}

// Only handleAdmin supplies an operation after the owner check. The posting
// board can read the keys even if its request body includes a forged op.
export async function postingRemovals({empId,shiftDate,hour,client}, operation = "list", store = {get,put}) {
  const day = shiftDay(shiftDate);
  if (typeof empId !== "string" || !empId.trim() || empId.length > 128 || !day) {
    return fail(400,"Check the CRM employee and shift date.");
  }
  const writing = operation !== "list";
  if (writing && (!["remove-posting","restore-posting"].includes(operation) ||
      !Number.isInteger(hour) || hour < 0 || hour > 23 ||
      typeof client !== "string" || !client.trim() || client.length > 1000)) {
    return fail(400,"Choose a client and an hour from 0 to 23.");
  }
  const path = "cautio/posting-removals/" + digest([empId.trim(),day]) + ".json";
  try {
    const result = await store.get(path,{access:"private",useCache:false});
    const etag = result?.blob?.etag;
    if (result && (!result.stream || !etag)) throw new Error("Missing version");
    const keys = result ? await new Response(result.stream).json() : [];
    if (!Array.isArray(keys) || keys.some(k=>typeof k !== "string" || !/^[a-f0-9]{64}$/.test(k))) {
      throw new Error("Invalid removal data");
    }
    if (writing) {
      const key = digest([hour,client.trim()]);
      const remove = operation === "remove-posting";
      if (keys.includes(key) !== remove) {
        if (remove) keys.push(key);
        else keys.splice(keys.indexOf(key),1);
        await store.put(path,JSON.stringify(keys),{
          access:"private", addRandomSuffix:false, contentType:"application/json",
          allowOverwrite:Boolean(etag), ...(etag ? {ifMatch:etag} : {}),
        });
      }
    }
    return {status:200,body:{ok:true,keys}};
  } catch (e) {
    if (e instanceof BlobPreconditionFailedError) return fail(409,"The list changed. Refresh My clients and try again.");
    return fail(503,writing ? "Could not confirm the change. Refresh My clients before retrying." :
      "Could not load removed clients. Refresh and try again.");
  }
}
