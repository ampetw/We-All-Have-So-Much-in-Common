const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validEmail(value) {
  const address = String(value || "").trim();
  return EMAIL_RE.test(address) ? address : "";
}

function readBody(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    return Promise.resolve(req.body);
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) {
        resolve({});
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
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const apiKey = process.env.RESEND_API_KEY || "";
  if (!apiKey) {
    res.status(500).json({
      error:
        "Email is not configured on this site yet. Add RESEND_API_KEY in the Vercel project settings.",
    });
    return;
  }

  let body;
  try {
    body = await readBody(req);
  } catch {
    res.status(400).json({ error: "Invalid email request." });
    return;
  }

  const toAddr = validEmail(body.email);
  if (!toAddr) {
    res.status(400).json({ error: "Enter a valid email address." });
    return;
  }

  const imageBase64 = String(body.imageBase64 || "").replace(/^data:image\/jpeg;base64,/, "");
  if (!imageBase64) {
    res.status(400).json({ error: "Missing ticket image." });
    return;
  }

  const place = String(body.place || "").trim();
  const passenger = String(body.passenger || "").trim();
  let filename = String(body.filename || "ticket-4x6.jpg").replace(/[^\w.\-]+/g, "-").slice(0, 80);
  if (!/\.jpe?g$/i.test(filename)) filename += ".jpg";

  const from =
    process.env.EMAIL_FROM ||
    "We All Have So Much in Common <onboarding@resend.dev>";
  const subject = `Ticket: ${place || "Memory"}`;
  const text = [
    "Here is your 4x6 ticket",
    place ? ` for ${place}` : "",
    passenger ? ` (${passenger})` : "",
    ".",
    "",
    "The JPEG is attached.",
  ].join("");

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [toAddr],
        subject,
        text,
        attachments: [
          {
            filename,
            content: imageBase64,
          },
        ],
      }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message =
        payload?.message ||
        payload?.error ||
        "Could not send the email through the site mail service.";
      res.status(response.status >= 400 ? response.status : 500).json({ error: message });
      return;
    }
    res.status(200).json({ ok: true, email: toAddr, method: "resend", id: payload?.id || "" });
  } catch (error) {
    res.status(500).json({ error: error?.message || "Could not send the email." });
  }
};
