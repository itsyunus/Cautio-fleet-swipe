import { readManagerReport } from "../lib/manager.js";
import crypto from "node:crypto";
import { put, list, get } from "@vercel/blob";

const AUTH_BLOB_PATH = "cautio/auth.json";
const ISSUER = "Cautio Fleet Swipe";
const ACCOUNT = "Admin";
const TOKEN_TTL_SECONDS = 12 * 3600;
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

function base32Decode(str) {
  const clean = String(str || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function buildOtpAuthUri(secret) {
  const label = encodeURIComponent(`${ISSUER}:${ACCOUNT}`);
  const iss = encodeURIComponent(ISSUER);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${iss}&algorithm=SHA1&digits=6&period=30`;
}

function formatSecret(secret) {
  return String(secret || "").replace(/(.{4})/g, "$1 ").trim();
}

function verifyTotp(secret, code) {
  const clean = String(code || "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean) || !secret) return false;
  const key = base32Decode(secret);
  if (!key.length) return false;
  const step = Math.floor(Date.now() / 1000 / 30);
  const codeBuf = Buffer.from(clean, "utf8");
  for (const offset of [-1, 0, 1]) {
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step + offset), 0);
    const hmac = crypto.createHmac("sha1", key).update(counter).digest();
    const pos = hmac[hmac.length - 1] & 0x0f;
    const bin = ((hmac[pos] & 0x7f) << 24) | (hmac[pos + 1] << 16) | (hmac[pos + 2] << 8) | hmac[pos + 3];
    const expected = String(bin % 1000000).padStart(6, "0");
    if (crypto.timingSafeEqual(Buffer.from(expected, "utf8"), codeBuf)) return true;
  }
  return false;
}

function issueToken(signingKey, tokenVersion) {
  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
  const nonce = crypto.randomBytes(8).toString("hex");
  const payload = `${exp}.${tokenVersion}.${nonce}`;
  const sig = crypto.createHmac("sha256", signingKey).update(payload).digest("hex");
  return `${payload}.${sig}`;
}

function verifyToken(authState, token) {
  if (!authState?.configured || !authState?.signingKey || !token) return false;
  const parts = String(token).split(".");
  if (parts.length !== 4) return false;
  const [expStr, verStr, nonce, sig] = parts;
  if (!/^\d+$/.test(expStr) || !/^\d+$/.test(verStr) || !nonce || !sig) return false;
  if (Number(expStr) <= Math.floor(Date.now() / 1000)) return false;
  if (Number(verStr) !== Number(authState.tokenVersion || 1)) return false;
  const payload = `${expStr}.${verStr}.${nonce}`;
  const expected = crypto.createHmac("sha256", authState.signingKey).update(payload).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(sig, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function deriveCredKey(authState) {
  const envPart = process.env.BLOB_READ_WRITE_TOKEN || "";
  return crypto.createHash("sha256").update(`${envPart}:${authState.signingKey}`).digest();
}

function encryptCredentials(credsObj, authState) {
  const key = deriveCredKey(authState);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plain = JSON.stringify(credsObj || {});
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    data: enc.toString("base64"),
  };
}

function decryptCredentials(authState) {
  const empty = { crm: { empId: "", password: "" }, cautio: { username: "", password: "" } };
  const enc = authState?.encryptedCreds;
  if (!enc || !enc.iv || !enc.tag || !enc.data || !authState?.signingKey) return empty;
  try {
    const key = deriveCredKey(authState);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(enc.iv, "base64"));
    decipher.setAuthTag(Buffer.from(enc.tag, "base64"));
    const dec = Buffer.concat([
      decipher.update(Buffer.from(enc.data, "base64")),
      decipher.final(),
    ]).toString("utf8");
    const parsed = JSON.parse(dec) || {};
    return {
      crm: {
        empId: String(parsed?.crm?.empId || "").trim(),
        password: String(parsed?.crm?.password || ""),
      },
      cautio: {
        username: String(parsed?.cautio?.username || "").trim(),
        password: String(parsed?.cautio?.password || ""),
      },
    };
  } catch {
    return empty;
  }
}

function maskCredentials(creds) {
  const crmId = String(creds?.crm?.empId || "").trim();
  const crmPass = String(creds?.crm?.password || "");
  const cautioUser = String(creds?.cautio?.username || "").trim();
  const cautioPass = String(creds?.cautio?.password || "");
  return {
    crm: {
      configured: Boolean(crmId && crmPass),
      empId: crmId,
      source: crmId && crmPass ? "saved" : "none",
    },
    cautio: {
      configured: Boolean(cautioUser && cautioPass),
      username: cautioUser,
      source: cautioUser && cautioPass ? "saved" : "none",
    },
  };
}

function defaultAuthState() {
  return {
    configured: false,
    secret: "",
    pendingSecret: "",
    resetExpires: 0,
    signingKey: "",
    tokenVersion: 1,
    encryptedCreds: null,
    fails: 0,
    lockedUntil: 0,
    createdAt: "",
    updatedAt: "",
  };
}

async function readAuthState() {
  const listed = await list({ prefix: AUTH_BLOB_PATH });
  const match = (listed.blobs || []).find((b) => b.pathname === AUTH_BLOB_PATH) || (listed.blobs || [])[0];
  if (!match) return defaultAuthState();
  const result = await get(match.url, { access: "private" });
  if (!result || !result.stream) return defaultAuthState();
  const text = await new Response(result.stream).text();
  return { ...defaultAuthState(), ...(JSON.parse(text) || {}) };
}

async function writeAuthState(authState) {
  await put(AUTH_BLOB_PATH, JSON.stringify(authState), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  });
}

async function recordFailure(authState) {
  const now = Math.floor(Date.now() / 1000);
  authState.fails = Number(authState.fails || 0) + 1;
  if (authState.fails >= 5) {
    authState.lockedUntil = now + 30;
    authState.fails = 0;
  }
  authState.updatedAt = new Date().toISOString();
  await writeAuthState(authState);
}

function checkRateLimit(authState) {
  const now = Math.floor(Date.now() / 1000);
  if (Number(authState.lockedUntil || 0) > now) {
    const wait = Number(authState.lockedUntil) - now;
    return `Too many incorrect codes. Try again in ${wait}s.`;
  }
  return "";
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Auth-Token");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  if (req.method === "OPTIONS") return res.status(204).end();

  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return res.status(500).json({ ok: false, error: "BLOB_READ_WRITE_TOKEN not configured" });
  }

  try {
    const body = req.method === "POST"
      ? (typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {}))
      : {};
    const action = req.method === "GET"
      ? String(req.query?.action || "status").trim()
      : String(body.action || "status").trim();
    const token = String(req.headers["x-auth-token"] || body.token || req.query?.token || "").trim();

    const authState = await readAuthState();

    if (req.method === "GET" || action === "status") {
      return res.status(200).json({
        ok: true,
        configured: Boolean(authState.configured),
        unlocked: verifyToken(authState, token),
      });
    }

    if (req.method !== "POST") {
      return res.status(405).json({ ok: false, error: "Method not allowed" });
    }

    if (action === "setup_start") {
      if (authState.configured) {
        return res.status(403).json({
          ok: false,
          error: "Authenticator is already configured. Verify your current code to re-pair.",
        });
      }
      if (!authState.pendingSecret || body.regenerate) {
        authState.pendingSecret = generateTotpSecret();
        authState.updatedAt = new Date().toISOString();
        await writeAuthState(authState);
      }
      return res.status(200).json({
        ok: true,
        configured: false,
        otpauth_uri: buildOtpAuthUri(authState.pendingSecret),
        secret_formatted: formatSecret(authState.pendingSecret),
        issuer: ISSUER,
        account: ACCOUNT,
      });
    }

    if (action === "reset_start") {
      const limitErr = checkRateLimit(authState);
      if (limitErr) return res.status(429).json({ ok: false, error: limitErr });
      if (!authState.configured) {
        if (!authState.pendingSecret || body.regenerate) {
          authState.pendingSecret = generateTotpSecret();
          authState.updatedAt = new Date().toISOString();
          await writeAuthState(authState);
        }
        return res.status(200).json({
          ok: true,
          configured: false,
          otpauth_uri: buildOtpAuthUri(authState.pendingSecret),
          secret_formatted: formatSecret(authState.pendingSecret),
          issuer: ISSUER,
          account: ACCOUNT,
        });
      }
      if (!verifyTotp(authState.secret, body.code)) {
        await recordFailure(authState);
        return res.status(401).json({ ok: false, error: "Current 6-digit code is incorrect." });
      }
      authState.fails = 0;
      authState.lockedUntil = 0;
      authState.pendingSecret = generateTotpSecret();
      authState.resetExpires = Math.floor(Date.now() / 1000) + 600;
      authState.updatedAt = new Date().toISOString();
      await writeAuthState(authState);
      return res.status(200).json({
        ok: true,
        configured: true,
        otpauth_uri: buildOtpAuthUri(authState.pendingSecret),
        secret_formatted: formatSecret(authState.pendingSecret),
        issuer: ISSUER,
        account: ACCOUNT,
      });
    }

    if (action === "setup_verify") {
      const limitErr = checkRateLimit(authState);
      if (limitErr) return res.status(429).json({ ok: false, error: limitErr });
      const now = Math.floor(Date.now() / 1000);
      const resetAllowed = authState.pendingSecret && Number(authState.resetExpires || 0) >= now;
      if (authState.configured && !resetAllowed) {
        return res.status(403).json({
          ok: false,
          error: "Authenticator re-pairing expired or not authorized. Verify your current code first.",
        });
      }
      if (!authState.pendingSecret) {
        return res.status(400).json({ ok: false, error: "No setup key generated yet. Start setup again." });
      }
      if (!verifyTotp(authState.pendingSecret, body.code)) {
        await recordFailure(authState);
        return res.status(400).json({
          ok: false,
          error: "Invalid 6-digit code. Check your authenticator app and system clock.",
        });
      }
      const existingCreds = decryptCredentials(authState);
      authState.secret = authState.pendingSecret;
      authState.pendingSecret = "";
      authState.resetExpires = 0;
      authState.configured = true;
      authState.fails = 0;
      authState.lockedUntil = 0;
      if (!authState.signingKey) authState.signingKey = crypto.randomBytes(32).toString("hex");
      // Re-encrypt existing creds if signingKey was just created
      if (existingCreds.crm.empId || existingCreds.cautio.username) {
        authState.encryptedCreds = encryptCredentials(existingCreds, authState);
      }
      authState.tokenVersion = Number(authState.tokenVersion || 0) + 1;
      if (!authState.createdAt) authState.createdAt = new Date().toISOString();
      authState.updatedAt = new Date().toISOString();
      await writeAuthState(authState);
      const sessionToken = issueToken(authState.signingKey, authState.tokenVersion);
      return res.status(200).json({
        ok: true,
        configured: true,
        unlocked: true,
        token: sessionToken,
      });
    }

    if (action === "verify") {
      const limitErr = checkRateLimit(authState);
      if (limitErr) return res.status(429).json({ ok: false, error: limitErr });
      if (!authState.configured || !authState.secret) {
        return res.status(400).json({ ok: false, error: "Authenticator app is not set up yet." });
      }
      if (!verifyTotp(authState.secret, body.code)) {
        await recordFailure(authState);
        return res.status(401).json({ ok: false, error: "Invalid 6-digit code. Try again." });
      }
      if (authState.fails || authState.lockedUntil || !authState.signingKey) {
        authState.fails = 0;
        authState.lockedUntil = 0;
        if (!authState.signingKey) authState.signingKey = crypto.randomBytes(32).toString("hex");
        authState.updatedAt = new Date().toISOString();
        await writeAuthState(authState);
      }
      const sessionToken = issueToken(authState.signingKey, authState.tokenVersion || 1);
      return res.status(200).json({
        ok: true,
        configured: true,
        unlocked: true,
        token: sessionToken,
      });
    }

    if (["fleet_admin", "posting_removals", "break_manager", "credentials_get", "credentials_save", "credentials_resolve"].includes(action)) {
      if (!verifyToken(authState, token)) {
        return res.status(401).json({ ok: false, auth_required: true, error: "Sign in with your authenticator app first." });
      }
      if (action === "fleet_admin") {
        const { handleAdmin } = await import("../lib/admin.js");
        return await handleAdmin(req, res, body, token);
      }
      if (action === "posting_removals") {
        const { postingRemovals } = await import("../lib/posting-removals.js");
        const result = await postingRemovals(body);
        return res.status(result.status).json(result.body);
      }
      if (action === "break_manager") {
        return res.status(200).json(await readManagerReport(body.report ?? "breaks"));
      }
      if (action === "credentials_get") {
        return res.status(200).json({ ok: true, ...maskCredentials(decryptCredentials(authState)) });
      }
      if (action === "credentials_resolve") {
        return res.status(200).json({ ok: true, ...decryptCredentials(authState) });
      }
      const cur = decryptCredentials(authState);
      const next = {
        crm: { ...cur.crm },
        cautio: { ...cur.cautio },
      };
      if (body.clearCrm) {
        next.crm = { empId: "", password: "" };
      } else if (body.crm && typeof body.crm === "object") {
        if (body.crm.empId !== undefined) next.crm.empId = String(body.crm.empId || "").trim();
        if (body.crm.password) next.crm.password = String(body.crm.password);
      }
      if (body.clearCautio) {
        next.cautio = { username: "", password: "" };
      } else if (body.cautio && typeof body.cautio === "object") {
        if (body.cautio.username !== undefined) next.cautio.username = String(body.cautio.username || "").trim();
        if (body.cautio.password) next.cautio.password = String(body.cautio.password);
      }
      authState.encryptedCreds = encryptCredentials(next, authState);
      authState.updatedAt = new Date().toISOString();
      await writeAuthState(authState);
      return res.status(200).json({ ok: true, ...maskCredentials(next) });
    }

    return res.status(400).json({ ok: false, error: `Unknown auth action: ${action}` });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err) });
  }
}
