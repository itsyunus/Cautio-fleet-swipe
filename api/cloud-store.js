// Vercel Serverless Function — Private Vercel Blob JSON store for client mappings & templates
// Uses BLOB_READ_WRITE_TOKEN (automatically injected by Vercel Blob store)

const ALLOWED_KEYS = new Set(["clients", "templates"]);
const BLOB_API = "https://blob.vercel-storage.com";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(204).end();

  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) {
    return res.status(500).json({ ok: false, error: "BLOB_READ_WRITE_TOKEN not configured" });
  }

  const key = String(req.query?.key || "clients").trim();
  if (!ALLOWED_KEYS.has(key)) {
    return res.status(400).json({ ok: false, error: "Invalid store key" });
  }
  const pathname = `cautio/${key}.json`;

  try {
    if (req.method === "GET") {
      const listResp = await fetch(`${BLOB_API}?prefix=${encodeURIComponent(pathname)}`, {
        headers: { Authorization: `Bearer ${token}`, "x-api-version": "7" },
      });
      if (!listResp.ok) {
        return res.status(listResp.status).json({ ok: false, error: `Blob list HTTP ${listResp.status}` });
      }
      const listed = await listResp.json();
      const match = (listed.blobs || []).find((b) => b.pathname === pathname) || (listed.blobs || [])[0];
      if (!match || !match.url) {
        return res.status(200).json({ ok: true, data: key === "clients" ? {} : null });
      }
      const fileResp = await fetch(match.url, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!fileResp.ok) {
        return res.status(fileResp.status).json({ ok: false, error: `Blob read HTTP ${fileResp.status}` });
      }
      const data = await fileResp.json();
      return res.status(200).json({ ok: true, data });
    }

    if (req.method === "POST") {
      const payload = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
      const data = payload?.data !== undefined ? payload.data : payload;
      const putResp = await fetch(`${BLOB_API}/${pathname}`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "x-api-version": "7",
          "x-access": "private",
          "x-add-random-suffix": "0",
          "x-allow-overwrite": "1",
          "content-type": "application/json",
        },
        body: JSON.stringify(data),
      });
      if (!putResp.ok) {
        const errText = await putResp.text().catch(() => "");
        return res.status(putResp.status).json({ ok: false, error: `Blob write HTTP ${putResp.status}: ${errText}` });
      }
      const saved = await putResp.json();
      return res.status(200).json({ ok: true, url: saved.url });
    }

    return res.status(405).json({ ok: false, error: "Method not allowed" });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err) });
  }
}
