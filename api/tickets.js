const { list, put } = require("@vercel/blob");

const TICKETS_PATH = "catalog/tickets.json";

function storageReady() {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

async function readTickets() {
  const { blobs } = await list({ prefix: "catalog/", limit: 100 });
  const match = blobs.find((blob) => blob.pathname === TICKETS_PATH);
  if (!match) return [];
  const response = await fetch(match.url, { cache: "no-store" });
  if (!response.ok) return [];
  const data = await response.json();
  return Array.isArray(data) ? data : [];
}

async function writeTickets(tickets) {
  await put(TICKETS_PATH, JSON.stringify(tickets), {
    access: "public",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
    cacheControlMaxAge: 60,
  });
}

function readBody(req) {
  if (req.body != null) {
    if (typeof req.body === "string") {
      return Promise.resolve(req.body ? JSON.parse(req.body) : []);
    }
    if (Buffer.isBuffer(req.body)) {
      const raw = req.body.toString("utf8");
      return Promise.resolve(raw ? JSON.parse(raw) : []);
    }
    if (typeof req.body === "object") return Promise.resolve(req.body);
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) {
        resolve([]);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (!storageReady()) {
    res.status(503).json({
      error:
        "Ticket storage is not configured yet. Add a Vercel Blob store and BLOB_READ_WRITE_TOKEN.",
    });
    return;
  }

  try {
    if (req.method === "GET") {
      res.status(200).json(await readTickets());
      return;
    }
    if (req.method === "POST") {
      const payload = await readBody(req);
      if (!Array.isArray(payload)) {
        res.status(400).json({ error: "tickets must be a list" });
        return;
      }
      await writeTickets(payload);
      res.status(200).json({ ok: true, count: payload.length });
      return;
    }
    res.status(405).json({ error: "Method not allowed" });
  } catch (error) {
    res.status(500).json({ error: error.message || "Ticket storage failed." });
  }
};
