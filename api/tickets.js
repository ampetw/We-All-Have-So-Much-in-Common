const { storageReady, readTickets, writeTickets } = require("./lib/ticket-store");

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

  try {
    if (req.method === "GET") {
      if (!storageReady()) {
        res.status(404).json({ error: "storage unavailable" });
        return;
      }
      const tickets = await readTickets();
      res.status(200).json(Array.isArray(tickets) ? tickets : []);
      return;
    }

    if (req.method === "POST") {
      if (!storageReady()) {
        res.status(503).json({
          error:
            "Ticket storage is not configured. Add GITHUB_TOKEN in Vercel (repo Contents permission), then redeploy.",
        });
        return;
      }
      const payload = await readBody(req);
      if (!Array.isArray(payload)) {
        res.status(400).json({ error: "tickets must be a list" });
        return;
      }
      const method = await writeTickets(payload);
      res.status(200).json({ ok: true, count: payload.length, method });
      return;
    }

    res.status(405).json({ error: "Method not allowed" });
  } catch (error) {
    res.status(500).json({ error: error.message || "Ticket storage failed." });
  }
};
