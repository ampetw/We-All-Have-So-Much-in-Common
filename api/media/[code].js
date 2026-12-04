const { storageReady, emptyMedia, readMedia, writeMedia } = require("../lib/media-store");

const MAX_UPLOAD_BYTES = 3.5 * 1024 * 1024;

function safeCode(value) {
  const code = String(value || "")
    .trim()
    .toLowerCase();
  return /^[a-z0-9_-]{4,32}$/.test(code) ? code : "";
}

function suffixFor(filename, type, kind) {
  const fromName = String(filename || "")
    .toLowerCase()
    .match(/\.[a-z0-9]+$/)?.[0];
  if (fromName) return fromName;
  if (kind === "voice") {
    if ((type || "").includes("mp4")) return ".m4a";
    return ".webm";
  }
  if ((type || "").includes("png")) return ".png";
  if ((type || "").includes("webp")) return ".webp";
  if ((type || "").includes("gif")) return ".gif";
  return ".jpg";
}

function parseMultipart(buffer, boundary) {
  const fields = {};
  const files = {};
  const delimiter = Buffer.from(`--${boundary}`);
  let start = buffer.indexOf(delimiter) + delimiter.length;
  while (start < buffer.length) {
    if (buffer[start] === 45 && buffer[start + 1] === 45) break;
    if (buffer[start] === 13 && buffer[start + 1] === 10) start += 2;
    const next = buffer.indexOf(delimiter, start);
    if (next < 0) break;
    let part = buffer.slice(start, next);
    if (part.length >= 2 && part[part.length - 2] === 13 && part[part.length - 1] === 10) {
      part = part.slice(0, -2);
    }
    const headerEnd = part.indexOf("\r\n\r\n");
    if (headerEnd >= 0) {
      const header = part.slice(0, headerEnd).toString("utf8");
      const body = part.slice(headerEnd + 4);
      const nameMatch = header.match(/name="([^"]+)"/i);
      const fileMatch = header.match(/filename="([^"]*)"/i);
      const typeMatch = header.match(/Content-Type:\s*([^\r\n]+)/i);
      if (nameMatch) {
        const name = nameMatch[1];
        if (fileMatch) {
          files[name] = {
            filename: fileMatch[1] || "upload",
            type: typeMatch ? typeMatch[1].trim() : "application/octet-stream",
            data: body,
          };
        } else {
          fields[name] = body.toString("utf8");
        }
      }
    }
    start = next + delimiter.length;
  }
  return { fields, files };
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  const code = safeCode(req.query.code);
  if (!code) {
    res.status(400).json({ error: "invalid code" });
    return;
  }

  try {
    if (req.method === "GET") {
      if (!storageReady()) {
        res.status(404).json({ error: "storage unavailable" });
        return;
      }
      const saved = await readMedia(code);
      if (!saved) {
        res.status(404).json({ error: "media not found" });
        return;
      }
      res.status(200).json(saved);
      return;
    }

    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed" });
      return;
    }

    if (!storageReady()) {
      res.status(503).json({
        error:
          "Media storage is not configured. Add GITHUB_TOKEN in Vercel (repo Contents permission), then redeploy.",
      });
      return;
    }

    let raw;
    if (Buffer.isBuffer(req.body)) raw = req.body;
    else if (typeof req.body === "string") raw = Buffer.from(req.body);
    else {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      raw = Buffer.concat(chunks);
    }
    const contentType = String(req.headers["content-type"] || "");
    const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
    if (!boundaryMatch) {
      res.status(400).json({ error: "expected multipart form data" });
      return;
    }
    const boundary = boundaryMatch[1] || boundaryMatch[2];
    const parts = parseMultipart(raw, boundary);
    let meta = {};
    try {
      meta = JSON.parse(parts.fields.meta || "{}");
    } catch {
      res.status(400).json({ error: "invalid meta" });
      return;
    }

    for (const file of Object.values(parts.files)) {
      if (file?.data?.length > MAX_UPLOAD_BYTES) {
        res.status(413).json({
          error: "A media file is too large to upload. Use a shorter voice memo or a smaller image.",
        });
        return;
      }
    }

    const texts = [];
    for (const item of meta.texts || []) {
      const body = String(item.body || "").trim();
      if (!body) continue;
      texts.push({ id: String(item.id || `t${texts.length + 1}`), body });
    }

    const voiceTitles = {};
    for (const item of meta.voices || []) {
      if (item && typeof item === "object") {
        voiceTitles[String(item.id || "")] = String(item.title || "").trim().slice(0, 48);
      }
    }

    const uploads = [];
    const voices = [];
    for (const [key, file] of Object.entries(parts.files)) {
      if (!key.startsWith("voice-")) continue;
      const itemId = key.slice(6);
      const suffix = suffixFor(file.filename, file.type, "voice");
      const stored = `voice-${itemId}${suffix}`;
      uploads.push({
        kind: "voice",
        filename: stored,
        type: file.type || "audio/webm",
        data: file.data,
      });
      voices.push({
        id: itemId,
        filename: stored,
        type: file.type || "audio/webm",
        title: voiceTitles[itemId] || "",
      });
    }

    const files = [];
    for (const [key, file] of Object.entries(parts.files)) {
      if (!key.startsWith("file-")) continue;
      const itemId = key.slice(5);
      const safeName =
        String(file.filename || "file")
          .replace(/[^a-zA-Z0-9._-]+/g, "-")
          .slice(0, 80) || "file";
      const stored = `file-${itemId}-${safeName}`;
      uploads.push({
        kind: "file",
        filename: stored,
        type: file.type || "application/octet-stream",
        data: file.data,
      });
      files.push({
        id: itemId,
        filename: stored,
        name: file.filename || "attachment",
        type: file.type || "application/octet-stream",
      });
    }

    const mode = String(meta.mode || "replace");
    const existing = (await readMedia(code)) || emptyMedia(code);

    // Allow meta-only finalize that keeps already-uploaded binaries by filename.
    if (!uploads.length && mode === "replace") {
      for (const item of meta.voices || []) {
        const filename = String(item.filename || "").trim();
        if (!filename) continue;
        voices.push({
          id: String(item.id || `v${voices.length + 1}`),
          filename,
          type: item.type || "audio/webm",
          title: String(item.title || "").trim().slice(0, 48),
          ...(item.url ? { url: item.url } : {}),
        });
      }
      for (const item of meta.files || []) {
        const filename = String(item.filename || "").trim();
        if (!filename) continue;
        files.push({
          id: String(item.id || `f${files.length + 1}`),
          filename,
          name: item.name || "attachment",
          type: item.type || "application/octet-stream",
          ...(item.url ? { url: item.url } : {}),
        });
      }
    }

    let saved;
    if (mode === "merge-file") {
      const byVoice = new Map((existing.voices || []).map((item) => [item.id, item]));
      const byFile = new Map((existing.files || []).map((item) => [item.id, item]));
      for (const item of voices) byVoice.set(item.id, item);
      for (const item of files) byFile.set(item.id, item);
      saved = {
        ...existing,
        code,
        place: String(meta.place || existing.place || ""),
        passenger: String(meta.passenger || existing.passenger || ""),
        date: String(meta.date || existing.date || ""),
        memory: String(meta.memory || existing.memory || ""),
        ombreStart: String(meta.ombreStart || existing.ombreStart || "#e9ca30"),
        ombreEnd: String(meta.ombreEnd || existing.ombreEnd || "#e4451a"),
        typeColor: String(meta.typeColor || existing.typeColor || "#000000"),
        texts: texts.length ? texts : existing.texts || [],
        voices: [...byVoice.values()],
        files: [...byFile.values()],
        savedAt: Date.now(),
      };
    } else {
      saved = {
        code,
        place: String(meta.place || ""),
        passenger: String(meta.passenger || ""),
        date: String(meta.date || ""),
        memory: String(meta.memory || ""),
        ombreStart: String(meta.ombreStart || "#e9ca30"),
        ombreEnd: String(meta.ombreEnd || "#e4451a"),
        typeColor: String(meta.typeColor || "#000000"),
        texts,
        voices,
        files,
        savedAt: Date.now(),
      };
    }

    const written = await writeMedia(code, saved, uploads);
    res.status(200).json(written);
  } catch (error) {
    res.status(500).json({ error: error.message || "Media storage failed." });
  }
};

module.exports.config = {
  api: {
    bodyParser: false,
  },
};
