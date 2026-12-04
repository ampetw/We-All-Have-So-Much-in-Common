const TICKETS_PATH = "media-data/tickets.json";
const BLOB_TICKETS_PATH = "catalog/tickets.json";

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

async function readTicketsFromBlob() {
  const { list } = require("@vercel/blob");
  const { blobs } = await list({ prefix: "catalog/", limit: 100 });
  const match = blobs.find((blob) => blob.pathname === BLOB_TICKETS_PATH);
  if (!match) return null;
  const response = await fetch(match.url, { cache: "no-store" });
  if (!response.ok) return null;
  const data = await response.json();
  return Array.isArray(data) ? data : null;
}

async function writeTicketsToBlob(tickets) {
  const { put } = require("@vercel/blob");
  await put(BLOB_TICKETS_PATH, JSON.stringify(tickets), {
    access: "public",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
    cacheControlMaxAge: 60,
  });
}

async function readTicketsFromGitHub(config) {
  const url = `https://api.github.com/repos/${config.owner}/${config.repo}/contents/${TICKETS_PATH}?ref=${encodeURIComponent(config.branch)}`;
  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${config.token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "wahsmic-tickets",
    },
  });
  if (response.status === 404) return [];
  if (!response.ok) {
    throw new Error(`GitHub read failed (${response.status})`);
  }
  const payload = await response.json();
  const raw = Buffer.from(payload.content || "", "base64").toString("utf8");
  const data = raw ? JSON.parse(raw) : [];
  return Array.isArray(data) ? data : [];
}

async function writeTicketsToGitHub(config, tickets) {
  const api = `https://api.github.com/repos/${config.owner}/${config.repo}/contents/${TICKETS_PATH}`;
  const headers = {
    Authorization: `Bearer ${config.token}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
    "User-Agent": "wahsmic-tickets",
  };
  const current = await fetch(`${api}?ref=${encodeURIComponent(config.branch)}`, { headers });
  let sha;
  if (current.ok) {
    const payload = await current.json();
    sha = payload.sha;
  } else if (current.status !== 404) {
    throw new Error(`GitHub lookup failed (${current.status})`);
  }
  const body = {
    message: "Update tickets catalog [skip vercel]",
    content: Buffer.from(JSON.stringify(tickets, null, 2), "utf8").toString("base64"),
    branch: config.branch,
  };
  if (sha) body.sha = sha;
  const response = await fetch(api, {
    method: "PUT",
    headers,
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(detail.message || `GitHub write failed (${response.status})`);
  }
}

async function readTickets() {
  if (blobReady()) {
    try {
      const fromBlob = await readTicketsFromBlob();
      if (Array.isArray(fromBlob)) return fromBlob;
    } catch {
      /* try GitHub next */
    }
  }
  const github = githubConfig();
  if (github) return readTicketsFromGitHub(github);
  return null;
}

function ticketFreshness(ticket) {
  return Number(ticket?.updatedAt) || Number(ticket?.id) || 0;
}

function mergeTicketCatalog(incoming, existing) {
  const byCode = new Map();
  for (const list of [existing || [], incoming || []]) {
    for (const ticket of list) {
      if (!ticket || typeof ticket !== "object") continue;
      const code = String(ticket.code || "").trim();
      if (!code) continue;
      const prev = byCode.get(code);
      if (!prev || ticketFreshness(ticket) >= ticketFreshness(prev)) {
        byCode.set(code, ticket);
      }
    }
  }
  return [...byCode.values()].sort((a, b) => (Number(a.id) || 0) - (Number(b.id) || 0));
}

async function writeTickets(tickets) {
  let existing = [];
  try {
    const current = await readTickets();
    if (Array.isArray(current)) existing = current;
  } catch {
    existing = [];
  }
  const merged = mergeTicketCatalog(tickets, existing);

  if (blobReady()) {
    await writeTicketsToBlob(merged);
    return "blob";
  }
  const github = githubConfig();
  if (github) {
    await writeTicketsToGitHub(github, merged);
    return "github";
  }
  throw new Error(
    "Ticket storage is not configured. Add GITHUB_TOKEN (repo contents access) or a Vercel Blob store."
  );
}

module.exports = {
  storageReady,
  readTickets,
  writeTickets,
};
