const nodemailer = require("nodemailer");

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

function smtpConfigured() {
  return Boolean(
    (process.env.SMTP_HOST || "").trim() &&
      (process.env.SMTP_USER || "").trim() &&
      (process.env.SMTP_PASS || "").trim()
  );
}

async function sendWithSmtp({ toAddr, from, subject, text, filename, imageBase64 }) {
  const host = (process.env.SMTP_HOST || "").trim();
  const port = Number(process.env.SMTP_PORT || "587");
  const user = (process.env.SMTP_USER || "").trim();
  const pass = process.env.SMTP_PASS || "";
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
  });
  await transporter.sendMail({
    from,
    to: toAddr,
    subject,
    text,
    attachments: [
      {
        filename,
        content: Buffer.from(imageBase64, "base64"),
        contentType: "image/jpeg",
      },
    ],
  });
  return "smtp";
}

async function sendWithResend({ toAddr, from, subject, text, filename, imageBase64 }) {
  const apiKey = process.env.RESEND_API_KEY || "";
  if (!apiKey) {
    throw new Error(
      "Email is not configured. Add SMTP_HOST, SMTP_USER, and SMTP_PASS in Vercel (Gmail app password), or RESEND_API_KEY."
    );
  }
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
      attachments: [{ filename, content: imageBase64 }],
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      payload?.message ||
        payload?.error ||
        "Could not send the email through the site mail service."
    );
  }
  return "resend";
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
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
  const ticketUrl = String(body.ticketUrl || "").trim();
  let filename = String(body.filename || "ticket-4x6.jpg").replace(/[^\w.\-]+/g, "-").slice(0, 80);
  if (!/\.jpe?g$/i.test(filename)) filename += ".jpg";

  const smtpUser = (process.env.SMTP_USER || "").trim();
  const from =
    (process.env.EMAIL_FROM || "").trim() ||
    (process.env.SMTP_FROM || "").trim() ||
    (smtpUser ? `We All Have So Much in Common <${smtpUser}>` : "") ||
    "We All Have So Much in Common <onboarding@resend.dev>";

  const subject = `Ticket: ${place || "Memory"}`;
  const text = [
    "Here is your 4x6 ticket",
    place ? ` for ${place}` : "",
    passenger ? ` (${passenger})` : "",
    ".",
    "",
    "The JPEG is attached.",
    ticketUrl ? `\n\nOpen the ticket online:\n${ticketUrl}` : "",
  ].join("");

  const payload = { toAddr, from, subject, text, filename, imageBase64 };

  try {
    const method = smtpConfigured()
      ? await sendWithSmtp(payload)
      : await sendWithResend(payload);
    res.status(200).json({ ok: true, email: toAddr, method });
  } catch (error) {
    res.status(500).json({ error: error?.message || "Could not send the email." });
  }
};
