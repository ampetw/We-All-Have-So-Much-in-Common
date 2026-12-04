function blobReady() {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

function githubConfig() {
  const token = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "").trim();
  const owner = (
    process.env.GITHUB_REPO_OWNER ||
    process.env.VERCEL_GIT_REPO_OWNER ||
    ""
  ).trim();
  const repo = (
    process.env.GITHUB_REPO_NAME ||
    process.env.VERCEL_GIT_REPO_SLUG ||
    ""
  ).trim();
  const branch = (
    process.env.GITHUB_BRANCH ||
    process.env.VERCEL_GIT_COMMIT_REF ||
    "main"
  ).trim();
  if (!token || !owner || !repo) return null;
  return { token, owner, repo, branch };
}

function storageReady() {
  return blobReady() || Boolean(githubConfig());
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

function githubHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "wahsmic-media",
  };
}

async function readMetaFromBlob(code) {
  const { list } = require("@vercel/blob");
  const { blobs } = await list({ prefix: `media/${code}/`, limit: 200 });
  const metaBlob = blobs.find((blob) => blob.pathname === `media/${code}/meta.json`);
  if (!metaBlob) return null;
  const response = await fetch(metaBlob.url, { cache: "no-store" });
  if (!response.ok) return null;
  const data = await response.json();
  return data && typeof data === "object" ? data : null;
}

async function clearBlobMedia(code) {
  const { list, del } = require("@vercel/blob");
  const { blobs } = await list({ prefix: `media/${code}/`, limit: 200 });
  await Promise.all(blobs.map((blob) => del(blob.url)));
}

async function putBlobFile(pathname, data, contentType) {
  const { put } = require("@vercel/blob");
  return put(pathname, data, {
    access: "public",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType,
    cacheControlMaxAge: 60,
  });
}

async function listGithubFolder(config, folderPath) {
  const url = `https://api.github.com/repos/${config.owner}/${config.repo}/contents/${folderPath}?ref=${encodeURIComponent(config.branch)}`;
  const response = await fetch(url, { headers: githubHeaders(config.token) });
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`GitHub list failed (${response.status})`);
  const payload = await response.json();
  return Array.isArray(payload) ? payload : payload ? [payload] : [];
}

async function readMetaFromGitHub(config, code) {
  const path = `media-data/${code}/meta.json`;
  const url = `https://api.github.com/repos/${config.owner}/${config.repo}/contents/${path}?ref=${encodeURIComponent(config.branch)}`;
  const response = await fetch(url, { headers: githubHeaders(config.token) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub media read failed (${response.status})`);
  const payload = await response.json();
  const raw = Buffer.from(payload.content || "", "base64").toString("utf8");
  const data = raw ? JSON.parse(raw) : null;
  return data && typeof data === "object" ? data : null;
}

async function deleteGithubPath(config, path, sha) {
  const api = `https://api.github.com/repos/${config.owner}/${config.repo}/contents/${path}`;
  const response = await fetch(api, {
    method: "DELETE",
    headers: {
      ...githubHeaders(config.token),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      message: `Remove ${path} [skip vercel]`,
      sha,
      branch: config.branch,
    }),
  });
  if (!response.ok && response.status !== 404) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(detail.message || `GitHub delete failed (${response.status})`);
  }
}

async function putGithubFile(config, path, data, contentType) {
  const api = `https://api.github.com/repos/${config.owner}/${config.repo}/contents/${path}`;
  const headers = {
    ...githubHeaders(config.token),
    "Content-Type": "application/json",
  };
  const content = Buffer.isBuffer(data) ? data.toString("base64") : Buffer.from(String(data), "utf8").toString("base64");
  let lastError = "GitHub write failed";

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const current = await fetch(`${api}?ref=${encodeURIComponent(config.branch)}`, {
      headers: githubHeaders(config.token),
    });
    let sha;
    if (current.ok) {
      const payload = await current.json();
      sha = payload.sha;
    } else if (current.status !== 404) {
      throw new Error(`GitHub lookup failed (${current.status})`);
    }
    const body = {
      message: `Update ${path} [skip vercel]`,
      content,
      branch: config.branch,
    };
    if (sha) body.sha = sha;
    const response = await fetch(api, {
      method: "PUT",
      headers,
      body: JSON.stringify(body),
    });
    if (response.ok) return { contentType };
    const detail = await response.json().catch(() => ({}));
    lastError = detail.message || `GitHub write failed (${response.status}) for ${path}`;
    // 409 = someone else updated the file; refresh SHA and retry.
    if (response.status !== 409 && response.status !== 422) {
      throw new Error(lastError);
    }
    await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
  }
  throw new Error(lastError);
}

async function clearGithubMedia(config, code) {
  const entries = await listGithubFolder(config, `media-data/${code}`);
  for (const entry of entries) {
    if (entry?.path && entry?.sha && entry.type === "file") {
      await deleteGithubPath(config, entry.path, entry.sha);
    }
  }
}

async function readMedia(code) {
  if (blobReady()) {
    try {
      const fromBlob = await readMetaFromBlob(code);
      if (fromBlob) return fromBlob;
    } catch {
      /* try GitHub */
    }
  }
  const github = githubConfig();
  if (github) {
    try {
      return await readMetaFromGitHub(github, code);
    } catch {
      return null;
    }
  }
  return null;
}

function baseName(path) {
  const parts = String(path || "").split("/");
  return parts[parts.length - 1] || "";
}

async function writeMedia(code, saved, uploads) {
  const keepNames = new Set([
    "meta.json",
    ...uploads.map((file) => file.filename).filter(Boolean),
    ...(saved.voices || []).map((item) => item.filename).filter(Boolean),
    ...(saved.files || []).map((item) => item.filename).filter(Boolean),
  ]);

  if (blobReady()) {
    for (const file of uploads) {
      const uploaded = await putBlobFile(`media/${code}/${file.filename}`, file.data, file.type);
      if (file.kind === "voice") {
        const voice = saved.voices.find((item) => item.filename === file.filename);
        if (voice) voice.url = uploaded.url;
      } else {
        const attachment = saved.files.find((item) => item.filename === file.filename);
        if (attachment) attachment.url = uploaded.url;
      }
    }
    await putBlobFile(`media/${code}/meta.json`, JSON.stringify(saved), "application/json");
    try {
      const { list, del } = require("@vercel/blob");
      const { blobs } = await list({ prefix: `media/${code}/`, limit: 200 });
      await Promise.all(
        blobs
          .filter((blob) => !keepNames.has(baseName(blob.pathname)))
          .map((blob) => del(blob.url))
      );
    } catch {
      /* orphan cleanup is best-effort */
    }
    return saved;
  }

  const github = githubConfig();
  if (!github) {
    throw new Error(
      "Media storage is not configured. Add GITHUB_TOKEN (repo Contents permission) or a Vercel Blob store."
    );
  }

  // Write binaries first, then meta, then prune. Never delete-before-write,
  // or a failed upload leaves the ticket with no media.
  for (const file of uploads) {
    await putGithubFile(github, `media-data/${code}/${file.filename}`, file.data, file.type);
  }
  await putGithubFile(
    github,
    `media-data/${code}/meta.json`,
    JSON.stringify(saved, null, 2),
    "application/json"
  );
  try {
    const entries = await listGithubFolder(github, `media-data/${code}`);
    for (const entry of entries) {
      if (entry?.type !== "file" || !entry.path || !entry.sha) continue;
      if (keepNames.has(baseName(entry.path))) continue;
      await deleteGithubPath(github, entry.path, entry.sha);
    }
  } catch {
    /* orphan cleanup is best-effort */
  }
  return saved;
}

module.exports = {
  storageReady,
  emptyMedia,
  readMedia,
  writeMedia,
};
