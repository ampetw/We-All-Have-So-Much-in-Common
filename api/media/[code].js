const { list, put, del } = require("@vercel/blob");

function storageReady() {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

function safeCode(value) {
  const code = String(value || "")
    .trim()
    .toLowerCase();
  return /^[a-z0-9_-]{4,32}$/.test(code) ? code : "";
}

function emptyMedia(code) {
  return {
    code,
    place: "",
    passenger: "",
    date: "",
    memory: "",
    ombreStart: "#e9ca30",
    ombreEnd: "#e4451a",
    typeColor: "#000000",
    texts: [],
    voices: [],
    files: [],
    savedAt: Date.now(),
  };
}

async function readMeta(code) {
  const { blobs } = await list({ prefix: `media/${code}/`, limit: 200 });
  const metaBlob = blobs.find((blob) => blob.pathname === `media/${code}/meta.json`);
  if (!metaBlob) return null;
  const response = await fetch(metaBlob.url, { cache: "no-store" });
  if (!response.ok) return null;
  const data = await response.json();
  return data && typeof data === "object" ? data : null;
}

async function clearMedia(code) {
  const { blobs } = await list({ prefix: `media/${code}/`, limit: 200 });
  await Promise.all(blobs.map((blob) => del(blob.url)));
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

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  const code = safeCode(req.query.code);
  if (!code) {
    res.status(400).json({ error: "invalid code" });
    return;
  }

  if (!storageReady()) {
    res.status(503).json({
      error:
        "Media storage is not configured yet. Add a Vercel Blob store and BLOB_READ_WRITE_TOKEN.",
    });
    return;
  }

  try {
    if (req.method === "GET") {
      const saved = (await readMeta(code)) || emptyMedia(code);
      res.status(200).json(saved);
      return;
    }

    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed" });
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

    await clearMedia(code);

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

    const voices = [];
    for (const [key, file] of Object.entries(parts.files)) {
      if (!key.startsWith("voice-")) continue;
      const itemId = key.slice(6);
      const suffix = suffixFor(file.filename, file.type, "voice");
      const stored = `voice-${itemId}${suffix}`;
      const uploaded = await put(`media/${code}/${stored}`, file.data, {
        access: "public",
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: file.type || "audio/webm",
        cacheControlMaxAge: 60,
      });
      voices.push({
        id: itemId,
        filename: stored,
        type: file.type || "audio/webm",
        title: voiceTitles[itemId] || "",
        url: uploaded.url,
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
      const uploaded = await put(`media/${code}/${stored}`, file.data, {
        access: "public",
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: file.type || "application/octet-stream",
        cacheControlMaxAge: 60,
      });
      files.push({
        id: itemId,
        filename: stored,
        name: file.filename || "attachment",
        type: file.type || "application/octet-stream",
        url: uploaded.url,
      });
    }

    const saved = {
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

    await put(`media/${code}/meta.json`, JSON.stringify(saved), {
      access: "public",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json",
      cacheControlMaxAge: 60,
    });

    res.status(200).json(saved);
  } catch (error) {
    res.status(500).json({ error: error.message || "Media storage failed." });
  }
};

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

module.exports.config = {
  api: {
    bodyParser: false,
  },
};
