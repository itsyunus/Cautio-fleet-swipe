import { put, list, get } from "@vercel/blob";

const ALLOWED_KEYS = new Set(["clients", "templates"]);

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  if (req.method === "OPTIONS") return res.status(204).end();

  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return res.status(500).json({ ok: false, error: "BLOB_READ_WRITE_TOKEN not configured" });
  }

  const key = String(req.query?.key || "clients").trim();
  if (!ALLOWED_KEYS.has(key)) {
    return res.status(400).json({ ok: false, error: "Invalid store key" });
  }
  const pathname = `cautio/${key}.json`;

  try {
    if (req.method === "GET") {
      const listed = await list({ prefix: pathname });
      const match = (listed.blobs || []).find((b) => b.pathname === pathname) || (listed.blobs || [])[0];
      if (!match) {
        return res.status(200).json({ ok: true, data: key === "clients" ? {} : null });
      }
      const result = await get(match.url, { access: "private" });
      if (!result || !result.stream) {
        return res.status(200).json({ ok: true, data: key === "clients" ? {} : null });
      }
      const text = await new Response(result.stream).text();
      return res.status(200).json({ ok: true, data: JSON.parse(text) });
    }

    if (req.method === "POST") {
      const payload = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
      const data = payload?.data !== undefined ? payload.data : payload;
      const blob = await put(pathname, JSON.stringify(data), {
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/json",
      });
      return res.status(200).json({ ok: true, url: blob.url });
    }

    return res.status(405).json({ ok: false, error: "Method not allowed" });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err) });
  }
}
