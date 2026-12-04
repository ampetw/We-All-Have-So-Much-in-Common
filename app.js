const STORAGE_KEY = "wahsmic-tickets-v4";

const DEFAULT_OMBRE = {
  start: "#e9ca30",
  end: "#e4451a",
};

const DEFAULT_TYPE_COLOR = "#000000";

const views = {
  home: document.getElementById("home"),
  new: document.getElementById("new"),
  community: document.getElementById("community"),
  ticket: document.getElementById("ticket-view"),
  memory: document.getElementById("memory"),
  design: document.getElementById("design"),
  email: document.getElementById("email"),
};

const form = document.getElementById("ticket-form");
const preview = document.getElementById("ticket-preview");
const grid = document.getElementById("ticket-grid");
const ticketFull = document.getElementById("ticket-full");
const communityPrev = document.querySelector("[data-community-prev]");
const communityNext = document.querySelector("[data-community-next]");
const COMMUNITY_PAGE_SIZE = 2;
let communityPage = 0;
let communityAnimating = false;
const editorQr = document.getElementById("editor-qr");
const addMediaLink = document.getElementById("add-media");
const memoryView = document.getElementById("memory");
const qrPixels = new WeakMap();

const placeStub = document.getElementById("place-stub");
const placeMain = document.getElementById("place-main");
const dateStub = document.getElementById("date-stub");
const dateMain = document.getElementById("date-main");
const passengerStub = document.getElementById("passenger-stub");
const passengerMain = document.getElementById("passenger-main");
const DATE_KEYS = ["mm", "dd", "year"];
const DATE_MAX = { mm: 2, dd: 2, year: 4 };

function makeCode() {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return [...bytes].map((byte) => alphabet[byte % alphabet.length]).join("");
}

function siteRoot() {
  const base = document.querySelector("base");
  if (base) {
    return new URL(base.getAttribute("href") || "/", location.origin).href.replace(/\/$/, "");
  }
  // Project GitHub Pages live under /RepoName — origin alone is not enough.
  if (/\.github\.io$/i.test(location.hostname)) {
    const parts = location.pathname.split("/").filter(Boolean);
    if (parts.length) return `${location.origin}/${parts[0]}`.replace(/\/$/, "");
  }
  return location.origin.replace(/\/$/, "");
}

let shareOrigin = siteRoot();
let apiBase = "";
let apiAvailable = false;
let storageAvailable = false;
let apiReady = null;

const SHARE_STORE_KEY = "wahsmic-shares-v1";
const QR_SHARE_MAX = 400;

function readShareStore() {
  try {
    return JSON.parse(localStorage.getItem(SHARE_STORE_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

function writeShareStore(store) {
  try {
    localStorage.setItem(SHARE_STORE_KEY, JSON.stringify(store));
  } catch {
    /* quota or private mode */
  }
}

function bytesToBase64Url(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const pad = padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
  const binary = atob(padded + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function encodeSharePayload(record) {
  // Keep QR payloads uncompressed so iPhone Safari can always decode them.
  const json = JSON.stringify(record);
  return bytesToBase64Url(new TextEncoder().encode(json));
}

async function decodeSharePayload(encoded) {
  if (!encoded) return null;
  try {
    const bytes = base64UrlToBytes(encoded);
    let jsonBytes = bytes;
    if (typeof DecompressionStream === "function") {
      try {
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        const unzipped = new Uint8Array(await new Response(stream).arrayBuffer());
        const asText = new TextDecoder().decode(unzipped);
        JSON.parse(asText);
        jsonBytes = unzipped;
      } catch {
        jsonBytes = bytes;
      }
    }
    const json = new TextDecoder().decode(jsonBytes);
    const data = JSON.parse(json);
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

function buildQrShareRecord(ticket, items = []) {
  const texts = items
    .filter((item) => item.kind === "text" && String(item.body || "").trim())
    .slice(0, 1)
    .map((item) => ({
      id: item.id,
      body: String(item.body || "").trim().slice(0, 80),
    }));
  return {
    code: ticket.code,
    place: String(ticket.place || "").slice(0, 24),
    passenger: String(ticket.passenger || "").slice(0, 24),
    date: String(ticket.date || "").slice(0, 12),
    typeColor: ticket.typeColor || DEFAULT_TYPE_COLOR,
    texts,
    files: [],
    voices: [],
  };
}

async function cacheShareRecord(ticket, items = []) {
  if (!ticket?.code) return "";
  let record = buildQrShareRecord(ticket, items);
  let encoded = await encodeSharePayload(record);
  while (encoded.length > QR_SHARE_MAX && record.texts.length) {
    const texts = record.texts.slice();
    const last = texts[texts.length - 1];
    if (last.body.length > 24) last.body = `${last.body.slice(0, Math.floor(last.body.length / 2))}…`;
    else texts.pop();
    record = { ...record, texts };
    encoded = await encodeSharePayload(record);
  }
  if (encoded.length > QR_SHARE_MAX) {
    record = {
      code: ticket.code,
      place: String(ticket.place || "").slice(0, 24),
      passenger: String(ticket.passenger || "").slice(0, 24),
      date: String(ticket.date || "").slice(0, 12),
      texts: [],
      files: [],
      voices: [],
    };
    encoded = await encodeSharePayload(record);
  }
  if (encoded.length > QR_SHARE_MAX) encoded = "";
  const store = readShareStore();
  store[ticket.code] = { encoded, record };
  writeShareStore(store);
  try {
    if (encoded) sessionStorage.setItem(`wahsmic-share-${ticket.code}`, encoded);
    else sessionStorage.removeItem(`wahsmic-share-${ticket.code}`);
  } catch {
    /* ignore */
  }
  return encoded;
}

function rememberedShareEncoded(code) {
  try {
    const fromSession = sessionStorage.getItem(`wahsmic-share-${code}`);
    if (fromSession && fromSession.length <= QR_SHARE_MAX) return fromSession;
  } catch {
    /* ignore */
  }
  const encoded = readShareStore()[code]?.encoded || "";
  return encoded.length && encoded.length <= QR_SHARE_MAX ? encoded : "";
}

const PUBLIC_SITE = "https://ampetw.github.io/We-All-Have-So-Much-in-Common";
const MEDIA_REPO = "ampetw/We-All-Have-So-Much-in-Common";
const MEDIA_BRANCH = "main";
const MEDIA_RAW_ROOT = `https://raw.githubusercontent.com/${MEDIA_REPO}/${MEDIA_BRANCH}`;

function isLocalHostName(hostname) {
  const host = String(hostname || "").toLowerCase();
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "0.0.0.0" ||
    host.endsWith(".local")
  );
}

function publicTicketOrigin() {
  const candidates = [shareOrigin, siteRoot(), PUBLIC_SITE];
  for (const value of candidates) {
    const root = String(value || "").replace(/\/$/, "");
    if (!root) continue;
    try {
      if (!isLocalHostName(new URL(root).hostname)) return root;
    } catch {
      /* ignore bad origin */
    }
  }
  return PUBLIC_SITE.replace(/\/$/, "");
}

function ticketLink(code) {
  // Always use the public GitHub Pages site so phones never hit Vercel login.
  // Ticket fields load from media-data/tickets.json after scan.
  return `${PUBLIC_SITE.replace(/\/$/, "")}/?m=${encodeURIComponent(code)}`;
}

let openedFromQr = false;
let pendingQrFields = null;

function absorbTicketQuery() {
  const params = new URLSearchParams(location.search);
  const code = params.get("m");
  if (!code) return;
  const share = params.get("s");
  if (share) {
    try {
      sessionStorage.setItem(`wahsmic-share-${code}`, share);
    } catch {
      /* ignore */
    }
  }
  const fields = {
    code,
    place: String(params.get("p") || "").trim(),
    passenger: String(params.get("n") || "").trim(),
    date: String(params.get("d") || "").trim(),
  };
  if (fields.place || fields.passenger || fields.date) {
    pendingQrFields = fields;
    try {
      sessionStorage.setItem(`wahsmic-fields-${code}`, JSON.stringify(fields));
    } catch {
      /* ignore */
    }
  }
  openedFromQr = true;
  const edit = params.get("edit") === "1" ? "/edit" : "";
  let path = location.pathname.replace(/index\.html$/i, "");
  if (!path.endsWith("/")) path += "/";
  history.replaceState(null, "", `${path}#/m/${encodeURIComponent(code)}${edit}`);
}

function readPendingQrFields(code) {
  if (pendingQrFields?.code === code) return pendingQrFields;
  try {
    const raw = sessionStorage.getItem(`wahsmic-fields-${code}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return {
      code,
      place: String(parsed.place || "").trim(),
      passenger: String(parsed.passenger || "").trim(),
      date: String(parsed.date || "").trim(),
    };
  } catch {
    return null;
  }
}

function ensureApi(force = false) {
  if (apiReady && !force) return apiReady;
  if (force) {
    apiReady = null;
    apiAvailable = false;
    storageAvailable = false;
  }
  apiReady = (async () => {
    const bases = [""];
    for (const base of bases) {
      try {
        const response = await fetch(`${base}/api/origin`, { cache: "no-store" });
        if (!response.ok) continue;
        const data = await response.json();
        if (!data?.origin) continue;
        apiBase = base;
        apiAvailable = true;
        storageAvailable = Boolean(data.storage);
        shareOrigin = String(data.origin).replace(/\/$/, "");
        return;
      } catch {
        /* this page is not being served by the ticket server */
      }
    }
    apiAvailable = false;
    storageAvailable = false;
  })();
  return apiReady;
}

async function apiUrl(path) {
  await ensureApi();
  return `${apiBase}${path}`;
}

async function loadShareOrigin() {
  await ensureApi();
}

function loadTickets() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeTicket);
  } catch {
    return [];
  }
}

async function readTicketsBackup() {
  try {
    const db = await openMediaDb();
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction("tickets", "readonly").objectStore("tickets").get("__catalog__");
        request.onsuccess = () => {
          const value = request.result;
          resolve(Array.isArray(value) ? value.map(normalizeTicket) : []);
        };
        request.onerror = () => reject(request.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

async function writeTicketsBackup(tickets) {
  try {
    const db = await openMediaDb();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction("tickets", "readwrite");
        tx.objectStore("tickets").put(tickets, "__catalog__");
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  } catch {
    /* private mode / quota */
  }
}

function normalizeTicket(ticket, index) {
  return {
    id: ticket.id || index + 1,
    place: ticket.place || ticket.destination || "",
    date: ticket.date || ticket.createdAt || "",
    passenger: ticket.passenger || ticket.name || "",
    memory: ticket.memory || "",
    ombreStart: ticket.ombreStart || DEFAULT_OMBRE.start,
    ombreEnd: ticket.ombreEnd || DEFAULT_OMBRE.end,
    typeColor: ticket.typeColor || DEFAULT_TYPE_COLOR,
    code: ticket.code || makeCode(),
    design: cleanDesign(ticket.design),
    designMode: ticket.designMode === "symbol" ? "symbol" : "pattern",
    updatedAt: Number(ticket.updatedAt) || 0,
  };
}

function ticketFreshness(ticket) {
  return Number(ticket?.updatedAt) || Number(ticket?.id) || 0;
}

function mergeTicketLists(local, remote) {
  const byCode = new Map();
  [...(remote || []), ...(local || [])].forEach((ticket, index) => {
    const normalized = normalizeTicket(ticket, index);
    if (!normalized.code) return;
    const prev = byCode.get(normalized.code);
    if (!prev || ticketFreshness(normalized) >= ticketFreshness(prev)) {
      byCode.set(normalized.code, normalized);
    }
  });
  return [...byCode.values()].sort((a, b) => (a.id || 0) - (b.id || 0));
}

async function fetchRemoteTickets() {
  await ensureApi();
  if (apiAvailable) {
    try {
      const response = await fetch(await apiUrl("/api/tickets"), { cache: "no-store" });
      if (response.ok) {
        const data = await response.json();
        if (Array.isArray(data)) return data;
      }
    } catch {
      /* fall through to the published file */
    }
  }
  const catalogUrls = [
    `${MEDIA_RAW_ROOT}/media-data/tickets.json`,
    `${PUBLIC_SITE.replace(/\/$/, "")}/media-data/tickets.json`,
    `${siteRoot()}/media-data/tickets.json`,
  ];
  for (const url of [...new Set(catalogUrls)]) {
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) continue;
      const data = await response.json();
      if (Array.isArray(data)) return data;
    } catch {
      /* try the next host */
    }
  }
  return null;
}

async function publishTickets(tickets) {
  await ensureApi();
  if (!apiAvailable || !storageAvailable) return false;
  try {
    const response = await fetch(await apiUrl("/api/tickets"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(tickets),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      console.warn("Ticket publish failed:", payload.error || response.status);
      return false;
    }
    return true;
  } catch (error) {
    console.warn("Ticket publish failed:", error);
    return false;
  }
}

async function saveTickets(tickets) {
  const normalized = tickets.map((ticket, index) => normalizeTicket(ticket, index));
  // Merge with the latest server catalog before writing so one browser
  // doesn't wipe tickets saved from another device.
  let toSave = normalized;
  let remote = null;
  try {
    remote = await fetchRemoteTickets();
    if (Array.isArray(remote)) toSave = mergeTicketLists(normalized, remote);
  } catch {
    remote = null;
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(toSave));
  await writeTicketsBackup(toSave);
  await ensureApi();
  if (apiAvailable && storageAvailable && !Array.isArray(remote)) {
    // Refuse to publish a partial local list when the live catalog is unreachable.
    console.warn("Ticket publish skipped: could not load the live catalog for merge.");
    return false;
  }
  const published = await publishTickets(toSave);
  return published;
}

async function syncTicketsCatalog() {
  const remote = await fetchRemoteTickets();
  const local = mergeTicketLists(loadTickets(), await readTicketsBackup());

  // Read-only merge on load. Publishing here used to overwrite newly saved
  // tickets when a phone opened the site before the catalog caught up.
  if (Array.isArray(remote)) {
    const merged = mergeTicketLists(local, remote);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
    await writeTicketsBackup(merged);
    return merged;
  }

  localStorage.setItem(STORAGE_KEY, JSON.stringify(local));
  await writeTicketsBackup(local);
  return local;
}

async function persistTicketUpdate(code, fields) {
  if (!code) return false;
  const tickets = loadTickets();
  const index = tickets.findIndex((ticket) => ticket.code === code || ticket.id === editingId);
  if (index < 0) return false;
  tickets[index] = normalizeTicket({
    ...tickets[index],
    ...fields,
    code: tickets[index].code || code,
    updatedAt: Date.now(),
  });
  await saveTickets(tickets);
  return true;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function hexToRgb(hex) {
  const value = hex.replace("#", "").trim();
  const full =
    value.length === 3
      ? value
          .split("")
          .map((ch) => ch + ch)
          .join("")
      : value;
  const n = parseInt(full, 16);
  return {
    r: (n >> 16) & 255,
    g: (n >> 8) & 255,
    b: n & 255,
  };
}


function syncTicket() {
  preview.style.setProperty("--ombre-start", DEFAULT_OMBRE.start);
  preview.style.setProperty("--ombre-end", DEFAULT_OMBRE.end);
  preview.style.setProperty("--type-color", DEFAULT_TYPE_COLOR);
  const holder = editorQr?.querySelector("[data-qr]");
  if (holder && qrPixels.has(holder)) tintQr(holder, DEFAULT_TYPE_COLOR);
}

function tintQr(holder, color) {
  const cached = qrPixels.get(holder);
  if (!cached) return;
  const { r, g, b } = hexToRgb(color || DEFAULT_TYPE_COLOR);
  const src = cached.pixels.data;
  const ctx = cached.canvas.getContext("2d");
  const out = ctx.createImageData(cached.pixels.width, cached.pixels.height);
  const dest = out.data;
  for (let i = 0; i < src.length; i += 4) {
    if (src[i] < 140) {
      dest[i] = r;
      dest[i + 1] = g;
      dest[i + 2] = b;
      dest[i + 3] = 255;
    } else {
      // Keep quiet-zone / light modules opaque white so cameras can lock on.
      dest[i] = 255;
      dest[i + 1] = 255;
      dest[i + 2] = 255;
      dest[i + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
}

function buildQrCanvas(url) {
  if (typeof QRCode === "undefined" || !url) return null;
  const mount = document.createElement("div");
  try {
    new QRCode(mount, {
      text: url,
      width: 200,
      height: 200,
      colorDark: "#000000",
      colorLight: "#ffffff",
      correctLevel: QRCode.CorrectLevel.M,
    });
  } catch {
    return null;
  }
  return mount.querySelector("canvas");
}

function paintQr(holder, url, color) {
  if (!holder || typeof QRCode === "undefined") return;
  const cached = qrPixels.get(holder);
  if (!cached || cached.url !== url) {
    holder.innerHTML = "";
    let source = buildQrCanvas(url);
    let usedUrl = url;
    if (!source) {
      // Fall back to a shorter code-only link if the full URL won't encode.
      const codeMatch = String(url || "").match(/[?&]m=([^&]+)/);
      const code = codeMatch ? decodeURIComponent(codeMatch[1]) : "";
      if (code) {
        usedUrl = `${PUBLIC_SITE.replace(/\/$/, "")}/?m=${encodeURIComponent(code)}`;
        source = buildQrCanvas(usedUrl);
      }
    }
    if (!source) return;
    const canvas = document.createElement("canvas");
    canvas.width = source.width;
    canvas.height = source.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(source, 0, 0);
    qrPixels.set(holder, {
      url: usedUrl,
      canvas,
      pixels: ctx.getImageData(0, 0, canvas.width, canvas.height),
    });
    holder.appendChild(canvas);
  }
  tintQr(holder, color || DEFAULT_TYPE_COLOR);
}

function snapshotEditor() {
  return {
    code: editorCode,
    place: placeStub.value.trim().toUpperCase(),
    date: getDateValue(),
    passenger: passengerStub.value.trim().toUpperCase(),
    memory: "",
    ombreStart: DEFAULT_OMBRE.start,
    ombreEnd: DEFAULT_OMBRE.end,
    typeColor: DEFAULT_TYPE_COLOR,
    design: cleanDesign(draftDesign),
    designMode: draftDesignMode,
  };
}

const EDITOR_DRAFT_KEY = "wahsmic-editor-draft-v1";

function clearEditorDraftStore() {
  try {
    localStorage.removeItem(EDITOR_DRAFT_KEY);
  } catch {
    /* private mode */
  }
  try {
    if (editorCode) localStorage.removeItem(`wahsmic-draft-${editorCode}`);
  } catch {
    /* private mode */
  }
}

function editorHasDraft() {
  return Boolean(
    placeStub.value.trim() ||
      passengerStub.value.trim() ||
      getDateValue() ||
      draftDesign.length ||
      draftItems.length
  );
}

function stashEditorDraft() {
  try {
    localStorage.setItem(
      EDITOR_DRAFT_KEY,
      JSON.stringify({
        editingId,
        editor: snapshotEditor(),
        texts: draftItems
          .filter((item) => item.kind === "text")
          .map((item) => ({ id: item.id, body: item.body || "" })),
      })
    );
  } catch {
    /* private mode */
  }
  try {
    if (editorCode) {
      localStorage.setItem(`wahsmic-draft-${editorCode}`, JSON.stringify(snapshotEditor()));
    }
  } catch {
    /* private mode */
  }
  window.clearTimeout(draftSaveTimer);
  // Keep drafts local only. Publishing on every keystroke can wipe remote
  // media when blobs are not ready yet (or race with Save Ticket).
  if (draftItems.length && editorCode) {
    const ticket = snapshotEditor();
    collectDraftTextBodies();
    const texts = draftItems.filter((item) => item.kind === "text" && String(item.body || "").trim());
    const voices = draftItems.filter((item) => item.kind === "voice");
    const files = draftItems.filter((item) => item.kind === "file");
    storeMediaLocally(editorCode, ticket, texts, voices, files).catch(() => {});
  }
}

async function restoreEditorDraft() {
  let data = null;
  try {
    data = JSON.parse(localStorage.getItem(EDITOR_DRAFT_KEY) || "null");
  } catch {
    return false;
  }
  if (!data?.editor?.code) return false;
  const token = ++editorLoadToken;
  suppressDraftSave = true;
  stopDraftVoice();
  editingId = data.editingId || null;
  editorCode = data.editor.code;
  placeStub.value = data.editor.place || "";
  placeMain.value = placeStub.value;
  passengerStub.value = data.editor.passenger || "";
  passengerMain.value = passengerStub.value;
  writeDateValues(splitDateDigits(data.editor.date || ""));
  draftDesign = cleanDesign(data.editor.design);
  draftDesignMode = data.editor.designMode === "symbol" ? "symbol" : "pattern";
  designShapes = draftDesign.map((shape) => cloneDesignShape(shape));
  selectedShapeId = designShapes[0]?.id || null;
  setDesignMode(draftDesignMode);
  setEditorChrome(Boolean(editingId));
  refreshEditorQr();
  syncTicket();
  renderEditorPattern();
  draftItems = [];
  renderScanPreview();
  suppressDraftSave = false;
  const saved = await fetchSavedMedia(editorCode);
  if (token !== editorLoadToken) return false;
  const savedItems = itemsFromSaved(saved);
  await Promise.all(savedItems.map((item) => (item.kind === "text" ? null : fileBlob(item))));
  if (token !== editorLoadToken) return false;
  const textMeta = Array.isArray(data.texts) ? data.texts : [];
  const nonText = savedItems.filter((item) => item.kind !== "text");
  const texts =
    textMeta.length > 0
      ? textMeta.map((item) => ({ kind: "text", id: item.id || itemId("t"), body: item.body || "" }))
      : savedItems.filter((item) => item.kind === "text");
  draftItems = [...texts, ...nonText];
  suppressDraftSave = true;
  renderScanPreview();
  suppressDraftSave = false;
  return true;
}

function bindAddMedia() {
  if (!addMediaLink) return;
  addMediaLink.addEventListener("click", () => {
    try {
      localStorage.setItem(`wahsmic-draft-${editorCode}`, JSON.stringify(snapshotEditor()));
    } catch {
      /* private mode */
    }
  });
}

async function refreshEditorQr() {
  try {
    await cacheShareRecord(snapshotEditor(), draftItems);
  } catch {
    /* keep the previous share payload if caching fails */
  }
  const url = ticketLink(editorCode);
  if (editorQr) editorQr.href = url;
  if (addMediaLink) addMediaLink.href = `#/m/${editorCode}/edit`;
  if (editorQr) editorQr.dataset.url = url;
  paintQr(editorQr?.querySelector("[data-qr]"), url, DEFAULT_TYPE_COLOR);
}

const memoryEls = {
  back: document.querySelector("[data-memory-back]"),
  title: document.querySelector("[data-memory-title]"),
  date: document.querySelector("[data-memory-date]"),
  passenger: document.querySelector("[data-memory-passenger]"),
  addText: document.querySelector("[data-add-text]"),
  addVoice: document.querySelector("[data-add-voice]"),
  addFile: document.querySelector("[data-add-file]"),
  fileInput: document.querySelector("[data-file-input]"),
  status: document.querySelector("[data-memory-status]"),
  list: document.querySelector("[data-memory-list]"),
  empty: document.querySelector("[data-memory-empty]"),
  save: document.querySelector("[data-memory-save]"),
};

let currentMemoryCode = "";
let memoryEditable = false;
let memoryItems = [];
let activeStream = null;
let activeRecorder = null;
let objectUrls = [];

function itemId(prefix) {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function forgetObjectUrls() {
  objectUrls.forEach((url) => URL.revokeObjectURL(url));
  objectUrls = [];
}

function useObjectUrl(blob) {
  const url = URL.createObjectURL(blob);
  objectUrls.push(url);
  return url;
}

function setMemoryStatus(message) {
  memoryEls.status.hidden = !message;
  memoryEls.status.textContent = message || "";
}

function setVoiceButton(recording) {
  memoryEls.addVoice.textContent = recording ? "stop recording" : "add voice memo";
  memoryEls.addVoice.classList.toggle("is-recording", recording);
}

function stopActiveMedia() {
  if (activeRecorder && activeRecorder.state !== "inactive") {
    try {
      activeRecorder.stop();
    } catch {
      /* already stopped */
    }
  }
  activeRecorder = null;
  if (activeStream) {
    activeStream.getTracks().forEach((track) => track.stop());
    activeStream = null;
  }
  setVoiceButton(false);
}

function findTicketByCode(code) {
  const saved = loadTickets().find((ticket) => ticket.code === code);
  if (saved) return saved;
  try {
    const draft = localStorage.getItem(`wahsmic-draft-${code}`);
    return draft ? JSON.parse(draft) : null;
  } catch {
    return null;
  }
}

function upsertTicketLocally(ticket) {
  if (!ticket?.code) return;
  const tickets = loadTickets();
  const index = tickets.findIndex((item) => item.code === ticket.code);
  const next = normalizeTicket({
    ...(index >= 0 ? tickets[index] : {}),
    ...ticket,
    code: ticket.code,
    updatedAt: Math.max(Number(ticket.updatedAt) || 0, Date.now()),
  });
  if (index >= 0) tickets[index] = next;
  else tickets.push(next);
  saveTickets(tickets);
  return next;
}

async function hydrateTicketFromShare(code) {
  if (!code) return null;
  const existing = findTicketByCode(code);
  const queued = readPendingQrFields(code);
  const shared = await readShareMedia(code);
  const place = existing?.place || queued?.place || shared?.place || "";
  const passenger = existing?.passenger || queued?.passenger || shared?.passenger || "";
  const date = existing?.date || queued?.date || shared?.date || "";
  if (!(place || passenger || date)) return existing || null;
  if (pendingQrFields?.code === code) pendingQrFields = null;
  return upsertTicketLocally({
    ...(existing || {}),
    code,
    place,
    passenger,
    date,
    typeColor: existing?.typeColor || shared?.typeColor || DEFAULT_TYPE_COLOR,
    ombreStart: existing?.ombreStart || shared?.ombreStart || DEFAULT_OMBRE.start,
    ombreEnd: existing?.ombreEnd || shared?.ombreEnd || DEFAULT_OMBRE.end,
  });
}

function mediaSrc(code, filename) {
  if (!code || !filename) return "";
  // API-committed binaries are reliably served from raw.githubusercontent.com.
  // GitHub Pages often 403s those media files even when meta.json exists.
  return `${MEDIA_RAW_ROOT}/media-data/${encodeURIComponent(code)}/${encodeURIComponent(filename)}`;
}

function mediaSrcFallbacks(code, filename) {
  if (!code || !filename) return [];
  const encoded = `${encodeURIComponent(code)}/${encodeURIComponent(filename)}`;
  return [
    `${MEDIA_RAW_ROOT}/media-data/${encoded}`,
    `${PUBLIC_SITE.replace(/\/$/, "")}/media-data/${encoded}`,
  ];
}

function normalizeAudioType(type, filename = "") {
  const value = String(type || "").toLowerCase();
  const name = String(filename || "").toLowerCase();
  if (
    value.includes("mp4") ||
    value.includes("m4a") ||
    value.includes("aac") ||
    value.includes("mp4a") ||
    name.endsWith(".m4a") ||
    name.endsWith(".mp4") ||
    name.endsWith(".aac")
  ) {
    return "audio/mp4";
  }
  if (value.includes("mpeg") || value.includes("mp3") || name.endsWith(".mp3")) return "audio/mpeg";
  if (value.includes("wav") || name.endsWith(".wav")) return "audio/wav";
  if (value.includes("ogg") || name.endsWith(".ogg")) return "audio/ogg";
  if (value.includes("webm") || name.endsWith(".webm")) return "audio/webm";
  return String(type || "").trim();
}

function audioExtensionFor(type, filename = "") {
  const normalized = normalizeAudioType(type, filename);
  if (normalized === "audio/mp4") return ".m4a";
  if (normalized === "audio/mpeg") return ".mp3";
  if (normalized === "audio/wav") return ".wav";
  if (normalized === "audio/ogg") return ".ogg";
  if (normalized === "audio/webm") return ".webm";
  const match = String(filename || "").toLowerCase().match(/\.[a-z0-9]+$/);
  return match ? match[0] : ".wav";
}

function isPhoneFriendlyAudio(type, filename = "") {
  const normalized = normalizeAudioType(type, filename);
  return normalized === "audio/mp4" || normalized === "audio/mpeg" || normalized === "audio/wav";
}

function audioBufferToWavBlob(buffer, sampleRate = 22050) {
  const channel = buffer.numberOfChannels > 0 ? buffer.getChannelData(0) : new Float32Array(0);
  const ratio = buffer.sampleRate / sampleRate;
  const length = Math.max(1, Math.floor(channel.length / ratio));
  const samples = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const index = Math.min(channel.length - 1, Math.floor(i * ratio));
    samples[i] = channel[index] || 0;
  }
  const bytesPerSample = 2;
  const dataSize = samples.length * bytesPerSample;
  const out = new ArrayBuffer(44 + dataSize);
  const view = new DataView(out);
  const writeString = (offset, text) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 8 * bytesPerSample, true);
  writeString(36, "data");
  view.setUint32(40, dataSize, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    offset += 2;
  }
  return new Blob([out], { type: "audio/wav" });
}

async function ensurePlayableAudio(blob, filename = "") {
  if (!blob) return null;
  const originalType = blob.type || "";
  if (isPhoneFriendlyAudio(originalType, filename)) {
    const type = normalizeAudioType(originalType, filename);
    return {
      blob,
      type,
      ext: audioExtensionFor(type, filename),
      name: filename || `voice${audioExtensionFor(type, filename)}`,
    };
  }
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) throw new Error("no audio context");
    const ctx = new AudioCtx();
    try {
      const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
      const wav = audioBufferToWavBlob(decoded, 16000);
      return {
        blob: wav,
        type: "audio/wav",
        ext: ".wav",
        name: `${String(filename || "voice").replace(/\.[^.]+$/, "") || "voice"}.wav`,
      };
    } finally {
      await ctx.close().catch(() => {});
    }
  } catch {
    const type = normalizeAudioType(originalType, filename) || "audio/webm";
    return {
      blob,
      type,
      ext: audioExtensionFor(type, filename),
      name: filename || `voice${audioExtensionFor(type, filename)}`,
    };
  }
}

async function prepareVoiceItem(item) {
  const raw = (await fileBlob(item)) || item.blob;
  if (!raw) return item;
  const playable = await ensurePlayableAudio(raw, item.name || item.src || "");
  if (!playable) return item;
  item.blob = playable.blob;
  item.type = playable.type;
  item.name = playable.name;
  if (!item.src || item.src.startsWith("blob:")) {
    item.src = useObjectUrl(playable.blob);
  }
  return item;
}

async function fetchStaticMedia(code) {
  const urls = [
    `${MEDIA_RAW_ROOT}/media-data/${encodeURIComponent(code)}/meta.json`,
    `${PUBLIC_SITE.replace(/\/$/, "")}/media-data/${encodeURIComponent(code)}/meta.json`,
    `${siteRoot()}/media-data/${encodeURIComponent(code)}/meta.json`,
  ];
  for (const url of [...new Set(urls)]) {
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) continue;
      const data = await response.json();
      if (data && typeof data === "object") return data;
    } catch {
      /* try the next host */
    }
  }
  return null;
}

function emptyMedia(code) {
  return {
    code,
    place: "",
    passenger: "",
    date: "",
    memory: "",
    ombreStart: DEFAULT_OMBRE.start,
    ombreEnd: DEFAULT_OMBRE.end,
    typeColor: DEFAULT_TYPE_COLOR,
    texts: [],
    voices: [],
    files: [],
  };
}

function openMediaDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("wahsmic-media", 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains("tickets")) {
        request.result.createObjectStore("tickets");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readLocalMedia(code) {
  const db = await openMediaDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction("tickets", "readonly").objectStore("tickets").get(code);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

async function writeLocalMedia(record) {
  const db = await openMediaDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction("tickets", "readwrite");
      tx.objectStore("tickets").put(record, record.code);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function storeMediaLocally(code, ticket, texts, voices, files) {
  const voiceRecords = [];
  for (const item of voices) {
    const blob = await fileBlob(item);
    if (!blob) continue;
    voiceRecords.push({
      id: item.id,
      title: String(item.title || "").trim(),
      type: blob.type || item.type || "audio/webm",
      name: item.name || "",
      blob,
    });
  }
  const fileRecords = [];
  for (const item of files) {
    const blob = await fileBlob(item);
    if (!blob) continue;
    fileRecords.push({
      id: item.id,
      name: item.name || "image",
      type: blob.type || item.type || "",
      blob,
    });
  }
  await writeLocalMedia({
    code,
    place: ticket.place || "",
    passenger: ticket.passenger || "",
    date: ticket.date || "",
    memory: ticket.memory || "",
    ombreStart: ticket.ombreStart || DEFAULT_OMBRE.start,
    ombreEnd: ticket.ombreEnd || DEFAULT_OMBRE.end,
    typeColor: ticket.typeColor || DEFAULT_TYPE_COLOR,
    texts: texts.map((item) => ({ id: item.id, body: String(item.body || "").trim() })),
    voices: voiceRecords,
    files: fileRecords,
    savedAt: Date.now(),
  });
}

async function readShareMedia(code) {
  const encoded = rememberedShareEncoded(code);
  if (!encoded) return null;
  const cached = readShareStore()[code]?.record;
  const record = cached || (await decodeSharePayload(encoded));
  if (!record) return null;
  if (!cached) {
    const store = readShareStore();
    store[code] = { encoded, record };
    writeShareStore(store);
  }
  return {
    ...emptyMedia(code),
    ...record,
    code,
    texts: record.texts || [],
    voices: record.voices || [],
    files: (record.files || []).map((file) => ({
      id: file.id,
      name: file.name || "image",
      type: file.type || "image/jpeg",
      dataUrl: file.dataUrl || "",
    })),
  };
}

function mergeMediaRecords(base, extra) {
  if (!extra) return base || emptyMedia("");
  if (!base) return extra;
  return {
    code: base.code || extra.code || "",
    place: base.place || extra.place || "",
    passenger: base.passenger || extra.passenger || "",
    date: base.date || extra.date || "",
    memory: base.memory || extra.memory || "",
    ombreStart: base.ombreStart || extra.ombreStart || DEFAULT_OMBRE.start,
    ombreEnd: base.ombreEnd || extra.ombreEnd || DEFAULT_OMBRE.end,
    typeColor: base.typeColor || extra.typeColor || DEFAULT_TYPE_COLOR,
    texts: base.texts?.length ? base.texts : extra.texts || [],
    voices: base.voices?.length ? base.voices : extra.voices || [],
    files: base.files?.length ? base.files : extra.files || [],
  };
}

async function fetchSavedMedia(code) {
  await ensureApi();
  let published = null;
  let remote = null;
  let local = null;
  let shared = null;
  try {
    published = await fetchStaticMedia(code);
  } catch {
    /* published media-data folder missing on this host */
  }
  if (apiAvailable) {
    try {
      const response = await fetch(await apiUrl(`/api/media/${encodeURIComponent(code)}`));
      if (response.ok) remote = await response.json();
    } catch {
      /* use the copy saved in this browser */
    }
  }
  try {
    local = await readLocalMedia(code);
  } catch {
    /* nothing stored in this browser */
  }
  try {
    shared = await readShareMedia(code);
  } catch {
    /* share payload missing or invalid */
  }
  // Metadata can come from any layer. Prefer published/remote media lists so
  // phone QR scans don't get stuck on an empty local/share shell.
  let saved = emptyMedia(code);
  for (const layer of [shared, local, remote, published]) {
    if (!layer) continue;
    saved = {
      ...saved,
      code: layer.code || saved.code || code,
      place: layer.place || saved.place || "",
      passenger: layer.passenger || saved.passenger || "",
      date: layer.date || saved.date || "",
      memory: layer.memory || saved.memory || "",
      ombreStart: layer.ombreStart || saved.ombreStart || DEFAULT_OMBRE.start,
      ombreEnd: layer.ombreEnd || saved.ombreEnd || DEFAULT_OMBRE.end,
      typeColor: layer.typeColor || saved.typeColor || DEFAULT_TYPE_COLOR,
    };
  }
  const mergeMediaList = (key) => {
    const byId = new Map();
    // published/remote first so QR phones pick filenames that exist in the repo
    for (const layer of [published, remote, local, shared]) {
      for (const item of layer?.[key] || []) {
        if (!item || typeof item !== "object") continue;
        const id = String(item.id || item.filename || item.name || "");
        if (!id) continue;
        const prev = byId.get(id);
        if (!prev) {
          byId.set(id, { ...item });
          continue;
        }
        byId.set(id, {
          ...prev,
          ...item,
          blob: item.blob || prev.blob || null,
          url: item.url || prev.url || "",
          dataUrl: item.dataUrl || prev.dataUrl || "",
          filename: item.filename || prev.filename || "",
        });
      }
    }
    return [...byId.values()];
  };
  saved.texts = mergeMediaList("texts");
  saved.voices = mergeMediaList("voices");
  saved.files = mergeMediaList("files");
  return saved;
}

function itemsFromSaved(saved) {
  const items = [];
  (saved.texts || []).forEach((text) => {
    items.push({ kind: "text", id: text.id || itemId("t"), body: text.body || "" });
  });
  (saved.voices || []).forEach((voice) => {
    items.push({
      kind: "voice",
      id: voice.id || itemId("v"),
      src: voice.url || (voice.filename ? mediaSrc(saved.code, voice.filename) : ""),
      type: normalizeAudioType(voice.type, voice.filename || voice.name),
      title: voice.title || "",
      name: voice.name || voice.filename || "",
      filename: voice.filename || "",
      blob: voice.blob || null,
    });
  });
  (saved.files || []).forEach((file) => {
    items.push({
      kind: "file",
      id: file.id || itemId("f"),
      name: file.name || "Attachment",
      filename: file.filename || "",
      type: file.type || "",
      src: file.url || file.dataUrl || (file.filename ? mediaSrc(saved.code, file.filename) : ""),
      dataUrl: file.dataUrl || "",
      blob: file.blob || null,
    });
  });
  return items;
}

function applyMemoryChrome(ticket) {
  memoryView.style.setProperty("--ombre-start", ticket?.ombreStart || DEFAULT_OMBRE.start);
  memoryView.style.setProperty("--ombre-end", ticket?.ombreEnd || DEFAULT_OMBRE.end);
  memoryView.style.setProperty("--type-color", ticket?.typeColor || DEFAULT_TYPE_COLOR);
  memoryEls.title.textContent = ticket?.place || "PLACE";
  memoryEls.date.textContent = ticket?.date || "MM/DD/YEAR";
  memoryEls.passenger.textContent = ticket?.passenger || "NAME";
  memoryEls.date.classList.toggle("is-empty", !ticket?.date);
  memoryEls.passenger.classList.toggle("is-empty", !ticket?.passenger);
  requestAnimationFrame(() => fitPlaceText(memoryEls.title));
}

function voiceLabel(items, item) {
  const custom = String(item.title || "").trim();
  if (custom) return custom;
  const voices = items.filter((entry) => entry.kind === "voice");
  return `voice recording ${voices.indexOf(item) + 1}`;
}

function voiceMeta(items) {
  return items
    .filter((item) => item.kind === "voice")
    .map((item) => ({ id: item.id, title: String(item.title || "").trim() }));
}

function drawWaveform(canvas, source) {
  const ctx = canvas.getContext("2d");
  const bars = 22;
  const paint = (peaks) => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#000";
    const gap = 2;
    const barW = (canvas.width - gap * (bars - 1)) / bars;
    peaks.forEach((peak, index) => {
      const height = Math.max(3, peak * canvas.height);
      ctx.fillRect(index * (barW + gap), (canvas.height - height) / 2, barW, height);
    });
  };
  paint(Array.from({ length: bars }, (_, index) => 0.28 + 0.55 * Math.abs(Math.sin(index * 0.75))));
  const blobPromise =
    source instanceof Blob
      ? Promise.resolve(source)
      : source
        ? fetch(source).then((response) => response.blob()).catch(() => null)
        : Promise.resolve(null);
  blobPromise.then(async (blob) => {
    if (!blob?.size || !canvas.isConnected) return;
    try {
      const audioCtx = new AudioContext();
      const buffer = await audioCtx.decodeAudioData(await blob.arrayBuffer());
      const data = buffer.getChannelData(0);
      const step = Math.max(1, Math.floor(data.length / bars));
      const peaks = [];
      for (let i = 0; i < bars; i += 1) {
        let max = 0;
        for (let j = 0; j < step; j += 1) max = Math.max(max, Math.abs(data[i * step + j] || 0));
        peaks.push(max);
      }
      const top = Math.max(...peaks, 0.01);
      paint(peaks.map((peak) => peak / top));
      audioCtx.close();
    } catch {
      /* keep the placeholder bars */
    }
  });
}

function appendVoicePlayer(row, item, items, editable) {
  const label = voiceLabel(items, item);
  const controls = document.createElement("div");
  controls.className = "scan-voice";
  const play = document.createElement("button");
  play.type = "button";
  play.className = "scan-play";
  play.setAttribute("aria-label", `Play ${label}`);
  let title;
  if (editable) {
    title = document.createElement("input");
    title.className = "scan-voice-label";
    title.type = "text";
    title.maxLength = 48;
    title.value = label;
    title.spellcheck = false;
    title.setAttribute("aria-label", "Voice recording title");
    title.addEventListener("focus", () => title.select());
    title.addEventListener("input", () => {
      item.title = title.value;
      play.setAttribute("aria-label", `Play ${title.value.trim() || voiceLabel(items, item)}`);
      scheduleDraftSave();
    });
    title.addEventListener("blur", () => {
      item.title = title.value.trim();
      title.value = voiceLabel(items, item);
      scheduleDraftSave();
    });
  } else {
    title = document.createElement("p");
    title.className = "scan-voice-label";
    title.textContent = label;
  }
  const audio = document.createElement("audio");
  audio.preload = "metadata";
  audio.playsInline = true;
  audio.controls = false;
  audio.setAttribute("playsinline", "");
  audio.setAttribute("webkit-playsinline", "");
  const storedVoice = item.filename || item.name || String(item.src || "").split("/").pop() || "";
  const src = item.blob
    ? useObjectUrl(item.blob)
    : item.src || "";
  const audioFallbacks = item.blob
    ? [src]
    : [...new Set([src, ...mediaSrcFallbacks(currentMemoryCode || editorCode, storedVoice)].filter(Boolean))];
  const audioType = normalizeAudioType(item.type, item.name || item.src || storedVoice);
  let audioAttempt = 0;
  if (audioFallbacks[0]) {
    // Set src directly. Odd MIME labels like audio/mp4a-latm break iPhone.
    audio.src = audioFallbacks[0];
    if (audioType) audio.setAttribute("type", audioType);
    audio.addEventListener("error", () => {
      audioAttempt += 1;
      if (audioAttempt < audioFallbacks.length) audio.src = audioFallbacks[audioAttempt];
    });
  }
  const wave = document.createElement("canvas");
  wave.className = "scan-wave";
  wave.width = 96;
  wave.height = 64;
  play.addEventListener("click", () => {
    if (audio.paused) {
      const start = audio.play();
      if (start && typeof start.catch === "function") {
        start
          .then(() => play.classList.add("is-playing"))
          .catch(() => play.classList.remove("is-playing"));
      } else {
        play.classList.add("is-playing");
      }
    } else {
      audio.pause();
      play.classList.remove("is-playing");
    }
  });
  audio.addEventListener("ended", () => play.classList.remove("is-playing"));
  audio.addEventListener("pause", () => {
    if (audio.ended) return;
    play.classList.remove("is-playing");
  });
  drawWaveform(wave, item.blob || item.src);
  controls.append(play, wave, audio);
  row.append(title, controls);
}

function renderMemoryList() {
  memoryEls.list.innerHTML = "";
  memoryItems.forEach((item) => {
    const row = document.createElement("article");
    row.className = "memory-item";
    row.dataset.id = item.id;
    if (item.kind === "text") {
      if (memoryEditable) {
        const field = document.createElement("textarea");
        field.rows = 6;
        field.maxLength = 2000;
        field.placeholder = "Write more here";
        field.value = item.body || "";
        field.addEventListener("input", () => {
          item.body = field.value;
        });
        row.appendChild(field);
      } else {
        const text = document.createElement("p");
        text.className = "memory-item-text";
        text.textContent = item.body || "";
        row.appendChild(text);
      }
    } else if (item.kind === "voice") {
      appendVoicePlayer(row, item, memoryItems, memoryEditable);
    } else if (item.kind === "file") {
      const storedName = item.filename || item.name || String(item.src || "").split("/").pop() || "";
      const href = item.blob
        ? useObjectUrl(item.blob)
        : item.src || item.dataUrl || "#";
      const isImage = (item.type || "").startsWith("image/")
        || /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(storedName);
      if (isImage) {
        const image = document.createElement("img");
        image.className = "memory-file-preview";
        image.alt = memoryEditable ? "Attachment" : "";
        const fallbacks = item.blob
          ? [href]
          : [...new Set([href, ...mediaSrcFallbacks(currentMemoryCode, storedName)].filter((url) => url && url !== "#"))];
        let attempt = 0;
        image.src = fallbacks[0] || href;
        image.addEventListener("error", () => {
          attempt += 1;
          if (attempt < fallbacks.length) image.src = fallbacks[attempt];
        });
        row.appendChild(image);
      } else if (!memoryEditable) {
        const link = document.createElement("a");
        link.className = "memory-file-link";
        link.href = href;
        link.download = item.name || "attachment";
        link.textContent = item.name || "Attachment";
        row.appendChild(link);
      }
    }
    if (memoryEditable) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "memory-remove";
      remove.textContent = "remove";
      remove.addEventListener("click", () => {
        memoryItems = memoryItems.filter((entry) => entry.id !== item.id);
        renderMemoryList();
      });
      row.appendChild(remove);
    }
    memoryEls.list.appendChild(row);
  });
  memoryEls.empty.hidden = memoryItems.length > 0 || memoryEditable;
}

async function openMemoryPage(code, editable, fromCommunity = false) {
  openedFromQr = false;
  stopActiveMedia();
  forgetObjectUrls();
  currentMemoryCode = code;
  memoryEditable = Boolean(editable);
  const fromCommunityView = Boolean(fromCommunity) && !memoryEditable;
  // QR scan uses the same cream preview as Community "view ticket",
  // just without the Edit / Back chrome.
  const previewOnly = !memoryEditable;
  memoryView.classList.toggle("is-community-view", previewOnly);
  memoryView.classList.toggle("is-qr-scan", Boolean(openedFromQr) && previewOnly);
  memoryView.classList.toggle("is-editable", memoryEditable);
  memoryView.classList.add("is-loading-media");
  const published = loadTickets().some((item) => item.code === code);
  memoryEls.back.href = published ? "#/community" : "#/new";
  const previewTop = document.querySelector(".memory-preview-top");
  const previewBack = document.querySelector(".memory-preview-back");
  const editTicket = document.querySelector("[data-edit-ticket]");
  if (previewTop) previewTop.hidden = !fromCommunityView;
  if (previewBack) {
    previewBack.hidden = !fromCommunityView;
    previewBack.href = published ? "#/community" : "#/new";
  }
  if (editTicket) {
    const showEdit = fromCommunityView && published;
    editTicket.hidden = !showEdit;
    editTicket.href = showEdit ? `#/edit/${encodeURIComponent(code)}` : "#/community";
  }
  memoryEls.save.textContent = "Save";
  setMemoryStatus("");
  memoryItems = [];
  memoryEls.empty.hidden = false;
  memoryEls.empty.textContent = "Loading…";
  memoryEls.list.innerHTML = "";
  const known = (await hydrateTicketFromShare(code)) || findTicketByCode(code);
  if (known) applyMemoryChrome(known);
  const saved = await fetchSavedMedia(code);
  if (currentMemoryCode !== code) return;
  const ticket = known || saved;
  if (!known && (ticket?.place || ticket?.passenger || ticket?.date)) {
    upsertTicketLocally({ ...ticket, code });
  }
  applyMemoryChrome(ticket);
  memoryItems = itemsFromSaved(saved);
  memoryEls.empty.textContent = "Nothing saved on this ticket yet.";
  memoryView.classList.remove("is-loading-media");
  renderMemoryList();
}

function pickAudioFile() {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "audio/*";
    input.setAttribute("capture", "user");
    input.addEventListener("change", () => resolve(input.files?.[0] || null));
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
}

function voiceItemFromFile(file) {
  return {
    kind: "voice",
    id: itemId("v"),
    blob: file,
    type: file.type || "audio/webm",
    src: "",
    name: file.name || "",
  };
}

async function addPreparedVoice(targetItems, rawBlob, name = "") {
  const id = itemId("v");
  const playable = await ensurePlayableAudio(rawBlob, name || `${id}.webm`);
  if (!playable?.blob?.size) return null;
  const item = {
    kind: "voice",
    id,
    blob: playable.blob,
    type: playable.type,
    src: useObjectUrl(playable.blob),
    name: playable.name || `${id}${playable.ext}`,
  };
  targetItems.push(item);
  return item;
}

async function startVoiceMemo() {
  if (!memoryEditable) return;
  if (activeRecorder && activeRecorder.state === "recording") {
    stopActiveMedia();
    return;
  }
  stopActiveMedia();
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    const file = await pickAudioFile();
    if (!file) return;
    await addPreparedVoice(memoryItems, file, file.name || "");
    renderMemoryList();
    return;
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  activeStream = stream;
  // Prefer mp4/aac on iPhone Safari — webm/opus is converted to WAV when needed.
  const types = ["audio/mp4", "audio/aac", "audio/webm;codecs=opus", "audio/webm"];
  const mimeType = types.find((type) => MediaRecorder.isTypeSupported(type)) || "";
  const chunks = [];
  activeRecorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  setVoiceButton(true);
  activeRecorder.addEventListener("dataavailable", (event) => {
    if (event.data.size) chunks.push(event.data);
  });
  activeRecorder.addEventListener("stop", () => {
    stream.getTracks().forEach((track) => track.stop());
    if (activeStream === stream) activeStream = null;
    setVoiceButton(false);
    const blob = new Blob(chunks, { type: activeRecorder?.mimeType || mimeType || chunks[0]?.type || "audio/webm" });
    activeRecorder = null;
    if (!blob.size) return;
    addPreparedVoice(memoryItems, blob).then(() => renderMemoryList());
  });
  activeRecorder.start();
}

function collectTextBodies() {
  memoryEls.list.querySelectorAll(".memory-item textarea").forEach((field) => {
    const item = memoryItems.find((entry) => entry.id === field.closest(".memory-item")?.dataset.id);
    if (item && item.kind === "text") item.body = field.value;
  });
}

async function saveMemoryPage() {
  if (!currentMemoryCode || !memoryEditable) return;
  stopActiveMedia();
  collectTextBodies();
  const ticket = findTicketByCode(currentMemoryCode) || snapshotEditor();
  setMemoryStatus("Saving…");
  const texts = memoryItems.filter((item) => item.kind === "text" && String(item.body || "").trim());
  const voices = memoryItems.filter((item) => item.kind === "voice");
  const files = memoryItems.filter((item) => item.kind === "file");
  for (const item of voices) {
    await prepareVoiceItem(item);
  }
  const payload = {
    code: currentMemoryCode,
    place: ticket.place || "",
    passenger: ticket.passenger || "",
    date: ticket.date || "",
    memory: ticket.memory || "",
    ombreStart: ticket.ombreStart || DEFAULT_OMBRE.start,
    ombreEnd: ticket.ombreEnd || DEFAULT_OMBRE.end,
    typeColor: ticket.typeColor || DEFAULT_TYPE_COLOR,
    texts: texts.map((item) => ({ id: item.id, body: item.body.trim() })),
    voices: voiceMeta(voices),
  };
  const data = new FormData();
  data.append("meta", JSON.stringify(payload));
  for (const item of voices) {
    const blob = item.blob || (await fileBlob(item));
    if (!blob) continue;
    const filename = item.name || `${item.id}${audioExtensionFor(item.type, item.name)}`;
    data.append(`voice-${item.id}`, blob, filename);
  }
  for (const item of files) {
    if (item.blob) {
      data.append(`file-${item.id}`, item.blob, item.name || "attachment");
    } else if (item.src) {
      const blob = await fetch(item.src).then((res) => res.blob());
      data.append(`file-${item.id}`, blob, item.name || "attachment");
    }
  }
  const markSaved = () => {
    memoryEls.save.textContent = "Saved";
    setMemoryStatus("");
    window.setTimeout(() => {
      if (memoryEls.save.textContent === "Saved") memoryEls.save.textContent = "Save";
    }, 1400);
  };
  await ensureApi();
  if (apiAvailable && storageAvailable) {
    try {
      const response = await fetch(await apiUrl(`/api/media/${encodeURIComponent(currentMemoryCode)}`), {
        method: "POST",
        body: data,
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.error || "save failed");
      }
      const saved = await response.json();
      memoryItems = itemsFromSaved(saved);
      try {
        await storeMediaLocally(currentMemoryCode, ticket, texts, voices, files);
      } catch {
        /* server copy is enough when local cache fails */
      }
      await cacheShareRecord(ticket, memoryItems);
      renderMemoryList();
      markSaved();
      return;
    } catch (error) {
      setMemoryStatus(error?.message || "Could not save media to the live site.");
      return;
    }
  }
  try {
    await storeMediaLocally(currentMemoryCode, ticket, texts, voices, files);
    await cacheShareRecord(ticket, memoryItems);
    markSaved();
    if (apiAvailable && !storageAvailable) {
      setMemoryStatus("Saved on this device only. Add GITHUB_TOKEN so phones can see images.");
    }
  } catch {
    setMemoryStatus("Could not save the extras on this browser.");
  }
}

function bindMemoryPage() {
  memoryEls.addText.addEventListener("click", () => {
    if (!memoryEditable) return;
    const id = itemId("t");
    memoryItems.push({ kind: "text", id, body: "" });
    renderMemoryList();
    memoryEls.list.querySelector(`[data-id="${id}"] textarea`)?.focus();
  });
  memoryEls.addVoice.addEventListener("click", () => {
    startVoiceMemo().catch(async () => {
      const file = await pickAudioFile();
      setVoiceButton(false);
      if (file) {
        await addPreparedVoice(memoryItems, file, file.name || "");
        renderMemoryList();
        setMemoryStatus("");
        return;
      }
      setMemoryStatus("Allow microphone access for this browser, then try again.");
    });
  });
  memoryEls.addFile.addEventListener("click", () => {
    if (!memoryEditable) return;
    memoryEls.fileInput.click();
  });
  memoryEls.fileInput.addEventListener("change", () => {
    if (!memoryEditable) return;
    [...(memoryEls.fileInput.files || [])].forEach((file) => {
      memoryItems.push({
        kind: "file",
        id: itemId("f"),
        blob: file,
        name: file.name,
        type: file.type,
        src: "",
      });
    });
    memoryEls.fileInput.value = "";
    renderMemoryList();
  });
  memoryEls.save.addEventListener("click", () => {
    saveMemoryPage();
  });
}

function syncPair(a, b, transform) {
  const apply = (from, to) => {
    let value = from.value;
    if (transform) value = transform(value);
    if (from.value !== value) {
      const start = from.selectionStart;
      const end = from.selectionEnd;
      from.value = value;
      if (typeof start === "number") from.setSelectionRange(start, end);
    }
    to.value = value;
  };
  a.addEventListener("input", () => {
    apply(a, b);
    scheduleDraftSave();
  });
  b.addEventListener("input", () => {
    apply(b, a);
    scheduleDraftSave();
  });
}

function dateFields(root) {
  return {
    mm: root.querySelector('[data-date="mm"]'),
    dd: root.querySelector('[data-date="dd"]'),
    year: root.querySelector('[data-date="year"]'),
  };
}

function isDateControlKey(event) {
  return (
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    [
      "Backspace",
      "Delete",
      "Tab",
      "ArrowLeft",
      "ArrowRight",
      "ArrowUp",
      "ArrowDown",
      "Home",
      "End",
      "Enter",
    ].includes(event.key)
  );
}

function writeDateValues(values) {
  [dateStub, dateMain].forEach((root) => {
    const fields = dateFields(root);
    DATE_KEYS.forEach((key) => {
      fields[key].value = values[key] || "";
    });
  });
}

function readDateValues(root) {
  const fields = dateFields(root);
  return {
    mm: fields.mm.value.replace(/\D/g, "").slice(0, DATE_MAX.mm),
    dd: fields.dd.value.replace(/\D/g, "").slice(0, DATE_MAX.dd),
    year: fields.year.value.replace(/\D/g, "").slice(0, DATE_MAX.year),
  };
}

function splitDateDigits(digits) {
  const value = String(digits).replace(/\D/g, "").slice(0, 8);
  return {
    mm: value.slice(0, 2),
    dd: value.slice(2, 4),
    year: value.slice(4, 8),
  };
}

function getDateValue() {
  const { mm, dd, year } = readDateValues(dateStub);
  if (!mm && !dd && !year) return "";
  return `${mm}/${dd}/${year}`;
}

function bindDateInputs() {
  [dateStub, dateMain].forEach((root) => {
    const fields = dateFields(root);
    DATE_KEYS.forEach((key, index) => {
      const input = fields[key];

      input.addEventListener("keydown", (event) => {
        if (event.key === "Backspace" && !input.value && index > 0) {
          event.preventDefault();
          const prev = fields[DATE_KEYS[index - 1]];
          prev.focus();
          prev.setSelectionRange(prev.value.length, prev.value.length);
          return;
        }
        if (isDateControlKey(event)) return;
        if (event.key.length === 1 && !/\d/.test(event.key)) {
          event.preventDefault();
        }
      });

      input.addEventListener("input", () => {
        const typed = input.value.replace(/\D/g, "");
        const values = readDateValues(root);
        values[key] = typed.slice(0, DATE_MAX[key]);
        let overflow = typed.slice(DATE_MAX[key]);
        for (let i = index + 1; i < DATE_KEYS.length && overflow.length; i += 1) {
          const nextKey = DATE_KEYS[i];
          values[nextKey] = overflow.slice(0, DATE_MAX[nextKey]);
          overflow = overflow.slice(DATE_MAX[nextKey]);
        }
        writeDateValues(values);
        if (typed.length >= DATE_MAX[key] && index < DATE_KEYS.length - 1) {
          const next = fields[DATE_KEYS[index + 1]];
          next.focus();
          next.select();
        }
      });

      input.addEventListener("paste", (event) => {
        const text = event.clipboardData?.getData("text") || "";
        const digits = text.replace(/\D/g, "");
        if (!digits) {
          event.preventDefault();
          return;
        }
        if (digits.length > 1) {
          event.preventDefault();
          const values = splitDateDigits(digits);
          writeDateValues(values);
          const targetKey = values.year.length
            ? "year"
            : values.dd.length
              ? "dd"
              : "mm";
          const target = fields[targetKey];
          target.focus();
          target.setSelectionRange(target.value.length, target.value.length);
        }
      });
    });
  });
}

/* Match the ticket-body aspect (~4x6 ticket with header removed). */
const DESIGN_W = 400;
const DESIGN_H = 432;
const DESIGN_BOARD = DESIGN_W;
let draftDesign = [];
let draftDesignMode = "pattern";
let designShapes = [];
let selectedShapeId = null;
let designDrag = null;

function cleanDesign(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((shape) => shape && ["square", "circle", "triangle", "ellipse", "rectangle"].includes(shape.type))
    .map((shape) => ({
      id: String(shape.id || itemId("s")),
      type: shape.type,
      x: Number(shape.x) || DESIGN_W / 2,
      y: Number(shape.y) || DESIGN_H / 2,
      w: Math.max(16, Number(shape.w) || 80),
      h: Math.max(16, Number(shape.h) || 80),
      rotation: Number(shape.rotation) || 0,
    }));
}

function cloneDesignShape(shape) {
  return { ...shape };
}

function shapeGeometry(shape, fill) {
  if (shape.type === "circle" || shape.type === "ellipse") {
    return `<ellipse data-shape="${shape.id}" cx="0" cy="0" rx="${shape.w / 2}" ry="${shape.h / 2}" fill="${fill}"/>`;
  }
  if (shape.type === "triangle") {
    return `<polygon data-shape="${shape.id}" points="0,${-shape.h / 2} ${shape.w / 2},${shape.h / 2} ${-shape.w / 2},${shape.h / 2}" fill="${fill}"/>`;
  }
  return `<rect data-shape="${shape.id}" x="${-shape.w / 2}" y="${-shape.h / 2}" width="${shape.w}" height="${shape.h}" fill="${fill}"/>`;
}

function designMarks(shapes) {
  return cleanDesign(shapes)
    .map(
      (shape) =>
        `<g transform="translate(${shape.x} ${shape.y}) rotate(${shape.rotation})">${shapeGeometry(shape, "#fff")}</g>`
    )
    .join("");
}

function designSymbolSvg(shapes) {
  const marks = designMarks(shapes);
  if (!marks) return "";
  return `<svg class="design-pattern" viewBox="0 0 ${DESIGN_W} ${DESIGN_H}" preserveAspectRatio="none" aria-hidden="true"><rect width="${DESIGN_W}" height="${DESIGN_H}" fill="#000"/>${marks}</svg>`;
}

function designArtSvg(shapes, id, mode) {
  return mode === "symbol" ? designSymbolSvg(shapes) : designPatternSvg(shapes, id);
}

function setDesignMode(mode) {
  draftDesignMode = mode === "symbol" ? "symbol" : "pattern";
  document.querySelectorAll("[data-design-choice]").forEach((button) => {
    const selected = button.dataset.designChoice === draftDesignMode;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", selected ? "true" : "false");
  });
}

function designPatternSvg(shapes) {
  const marks = designMarks(shapes);
  if (!marks) return "";
  const tile = 104;
  let tiles = "";
  for (let y = 0; y < DESIGN_H; y += tile) {
    for (let x = 0; x < DESIGN_W; x += tile) {
      tiles += `<svg x="${x}" y="${y}" width="${tile}" height="${tile}" viewBox="0 0 ${DESIGN_W} ${DESIGN_H}" overflow="hidden">${marks}</svg>`;
    }
  }
  return `<svg class="design-pattern" viewBox="0 0 ${DESIGN_W} ${DESIGN_H}" preserveAspectRatio="none" aria-hidden="true"><rect width="${DESIGN_W}" height="${DESIGN_H}" fill="#000"/>${tiles}</svg>`;
}

function renderEditorPattern() {
  const body = document.querySelector("#ticket-preview .ticket-body");
  const slot = document.querySelector("[data-design-pattern]");
  if (!body || !slot) return;
  const has = draftDesign.length > 0;
  body.classList.toggle("has-design", has);
  slot.innerHTML = has ? designArtSvg(draftDesign, "design-editor", draftDesignMode) : "";
  const edit = document.querySelector("[data-edit-design]");
  if (edit) edit.hidden = !has;
}

function boardPoint(event) {
  const svg = document.querySelector("[data-design-board]");
  const point = svg.createSVGPoint();
  point.x = event.clientX;
  point.y = event.clientY;
  const matrix = svg.getScreenCTM();
  if (!matrix) return { x: 0, y: 0 };
  const local = point.matrixTransform(matrix.inverse());
  return { x: local.x, y: local.y };
}

function toLocal(shape, point) {
  const dx = point.x - shape.x;
  const dy = point.y - shape.y;
  const angle = (-(shape.rotation || 0) * Math.PI) / 180;
  return {
    x: dx * Math.cos(angle) - dy * Math.sin(angle),
    y: dx * Math.sin(angle) + dy * Math.cos(angle),
  };
}

function renderDesignBoard() {
  const svg = document.querySelector("[data-design-board]");
  if (!svg) return;
  svg.setAttribute("viewBox", `0 0 ${DESIGN_W} ${DESIGN_H}`);
  const ordered = [...designShapes].sort((a, b) => (a.id === selectedShapeId) - (b.id === selectedShapeId));
  let markup = ordered
    .map((shape) => {
      const selected = shape.id === selectedShapeId;
      const handles = selected
        ? `<rect class="design-bounds" x="${-shape.w / 2}" y="${-shape.h / 2}" width="${shape.w}" height="${shape.h}"/>
          <line x1="0" y1="${-shape.h / 2}" x2="0" y2="${-shape.h / 2 - 28}" stroke="#fff" stroke-width="1.5"/>
          <circle data-handle="rotate" cx="0" cy="${-shape.h / 2 - 28}" r="7" fill="#000" stroke="#fff" stroke-width="1.5"/>
          ${["nw", "ne", "sw", "se"]
            .map((name) => {
              const x = name.includes("w") ? -shape.w / 2 : shape.w / 2;
              const y = name.includes("n") ? -shape.h / 2 : shape.h / 2;
              return `<rect data-handle="${name}" x="${x - 6}" y="${y - 6}" width="12" height="12" fill="#000" stroke="#fff" stroke-width="1.5"/>`;
            })
            .join("")}`
        : "";
      return `<g transform="translate(${shape.x} ${shape.y}) rotate(${shape.rotation || 0})">${shapeGeometry(shape, "#fff")}${handles}</g>`;
    })
    .join("");
  svg.innerHTML = markup;
  renderDesignExamples();
}

function renderDesignExamples() {
  const symbol = document.querySelector("[data-design-symbol]");
  const pattern = document.querySelector("[data-design-example]");
  if (!symbol || !pattern) return;
  const marks = designShapes
    .map(
      (shape) =>
        `<g transform="translate(${shape.x} ${shape.y}) rotate(${shape.rotation || 0})">${shapeGeometry(shape, "#fff")}</g>`
    )
    .join("");
  symbol.innerHTML = `<svg viewBox="0 0 ${DESIGN_W} ${DESIGN_H}" aria-hidden="true">${marks}</svg>`;
  pattern.innerHTML = designShapes.length ? designPatternSvg(designShapes, "design-live") : "";
}

function addDesignShape(type, x, y) {
  const spots = [
    [120, 130],
    [280, 130],
    [200, 280],
    [120, 280],
    [280, 280],
    [200, 130],
  ];
  const spot = spots[designShapes.length % spots.length];
  const sizes = {
    rectangle: [150, 64],
    ellipse: [156, 78],
    triangle: [112, 100],
  };
  const [w, h] = sizes[type] || [96, 96];
  const shape = {
    id: itemId("s"),
    type,
    x: Number.isFinite(x) ? Math.min(DESIGN_W - 24, Math.max(24, x)) : spot[0],
    y: Number.isFinite(y) ? Math.min(DESIGN_H - 24, Math.max(24, y)) : spot[1],
    w,
    h,
    rotation: 0,
  };
  designShapes.push(shape);
  selectedShapeId = shape.id;
  renderDesignBoard();
}

async function finishDesign() {
  draftDesign = cleanDesign(designShapes);
  renderEditorPattern();
  stashEditorDraft();
  if (editingId || loadTickets().some((ticket) => ticket.code === editorCode)) {
    await persistTicketUpdate(editorCode, {
      design: draftDesign,
      designMode: draftDesignMode,
    });
  }
  location.hash = "#/new";
}

function bindDesign() {
  document.querySelector("[data-add-design]")?.addEventListener("click", () => {
    location.hash = "#/design";
  });
  document.querySelector("[data-design-pattern]")?.addEventListener("click", () => {
    if (!draftDesign.length) return;
    location.hash = "#/design";
  });
  document.querySelector("[data-edit-design]")?.addEventListener("click", () => {
    if (!draftDesign.length) return;
    location.hash = "#/design";
  });
  document.querySelectorAll("[data-design-choice]").forEach((button) => {
    button.addEventListener("click", () => setDesignMode(button.dataset.designChoice));
  });
  const ghost = document.querySelector("[data-design-ghost]");
  let paletteDrag = null;
  const placeGhost = (button, x, y) => {
    if (!ghost) return;
    if (ghost.dataset.type !== button.dataset.shape) {
      ghost.replaceChildren(button.querySelector("svg").cloneNode(true));
      ghost.dataset.type = button.dataset.shape;
    }
    ghost.hidden = false;
    ghost.style.left = `${x}px`;
    ghost.style.top = `${y}px`;
  };
  const hideGhost = () => {
    if (!ghost) return;
    ghost.hidden = true;
    document.querySelector(".design-stage")?.classList.remove("is-drop");
  };
  document.querySelectorAll("[data-shape]").forEach((button) => {
    button.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      paletteDrag = {
        type: button.dataset.shape,
        id: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
      };
      button.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
  });
  window.addEventListener("pointermove", (event) => {
    if (!paletteDrag || event.pointerId !== paletteDrag.id) return;
    const button = document.querySelector(`[data-shape="${paletteDrag.type}"]`);
    if (button) placeGhost(button, event.clientX, event.clientY);
    const board = document.querySelector("[data-design-board]")?.getBoundingClientRect();
    const inside = board && event.clientX >= board.left && event.clientX <= board.right && event.clientY >= board.top && event.clientY <= board.bottom;
    document.querySelector(".design-stage")?.classList.toggle("is-drop", Boolean(inside));
  });
  window.addEventListener("pointerup", (event) => {
    if (!paletteDrag || event.pointerId !== paletteDrag.id) return;
    const drag = paletteDrag;
    paletteDrag = null;
    const moved = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 6;
    const board = document.querySelector("[data-design-board]")?.getBoundingClientRect();
    const inside = board && event.clientX >= board.left && event.clientX <= board.right && event.clientY >= board.top && event.clientY <= board.bottom;
    if (inside) {
      const point = boardPoint(event);
      addDesignShape(drag.type, point.x, point.y);
    } else if (!moved) {
      addDesignShape(drag.type);
    }
    hideGhost();
  });
  window.addEventListener("pointercancel", () => {
    hideGhost();
    paletteDrag = null;
  });
  document.querySelector("[data-shape-remove]")?.addEventListener("click", () => {
    if (!selectedShapeId) return;
    designShapes = designShapes.filter((shape) => shape.id !== selectedShapeId);
    selectedShapeId = null;
    renderDesignBoard();
  });
  document.querySelector("[data-design-done]")?.addEventListener("click", finishDesign);
  const svg = document.querySelector("[data-design-board]");
  if (!svg) return;
  svg.addEventListener("pointerdown", (event) => {
    const handle = event.target.dataset.handle;
    const shapeId = event.target.dataset.shape || event.target.closest("[data-shape]")?.dataset.shape;
    const hitId = shapeId || event.target.closest("g")?.querySelector("[data-shape]")?.dataset.shape;
    const point = boardPoint(event);
    if (handle && selectedShapeId) {
      const shape = designShapes.find((item) => item.id === selectedShapeId);
      if (!shape) return;
      designDrag = { mode: handle === "rotate" ? "rotate" : "scale", handle, id: shape.id, start: point, shape: cloneDesignShape(shape) };
      svg.setPointerCapture(event.pointerId);
      return;
    }
    if (hitId) {
      selectedShapeId = hitId;
      const shape = designShapes.find((item) => item.id === hitId);
      designDrag = { mode: "move", id: hitId, start: point, shape: cloneDesignShape(shape) };
      renderDesignBoard();
      svg.setPointerCapture(event.pointerId);
      return;
    }
    selectedShapeId = null;
    designDrag = null;
    renderDesignBoard();
  });
  svg.addEventListener("pointermove", (event) => {
    if (!designDrag) return;
    const point = boardPoint(event);
    const shape = designShapes.find((item) => item.id === designDrag.id);
    if (!shape) return;
    if (designDrag.mode === "move") {
      shape.x = designDrag.shape.x + (point.x - designDrag.start.x);
      shape.y = designDrag.shape.y + (point.y - designDrag.start.y);
    } else if (designDrag.mode === "rotate") {
      const startAngle = Math.atan2(designDrag.start.y - designDrag.shape.y, designDrag.start.x - designDrag.shape.x);
      const nextAngle = Math.atan2(point.y - designDrag.shape.y, point.x - designDrag.shape.x);
      shape.rotation = designDrag.shape.rotation + ((nextAngle - startAngle) * 180) / Math.PI;
    } else {
      const local = toLocal(designDrag.shape, point);
      if (["rectangle", "ellipse", "triangle"].includes(designDrag.shape.type)) {
        shape.w = Math.max(18, Math.abs(local.x) * 2);
        shape.h = Math.max(18, Math.abs(local.y) * 2);
      } else {
        const startLocal = toLocal(designDrag.shape, designDrag.start);
        const scale = Math.hypot(local.x, local.y) / Math.max(8, Math.hypot(startLocal.x, startLocal.y));
        const size = Math.max(18, designDrag.shape.w * scale);
        shape.w = size;
        shape.h = size;
      }
    }
    renderDesignBoard();
  });
  svg.addEventListener("pointerup", () => {
    designDrag = null;
  });
  window.addEventListener("keydown", (event) => {
    if (document.body.dataset.view !== "design") return;
    if (event.key !== "Backspace" && event.key !== "Delete") return;
    if (!selectedShapeId) return;
    event.preventDefault();
    designShapes = designShapes.filter((shape) => shape.id !== selectedShapeId);
    selectedShapeId = null;
    renderDesignBoard();
  });
}

async function printTicket(code) {
  const ticket = loadTickets().find((item) => item.code === code);
  if (!ticket) return;
  document.querySelectorAll(".print-sheet").forEach((node) => node.remove());
  const sheet = document.createElement("div");
  sheet.className = "print-sheet is-print-target";
  sheet.setAttribute("aria-hidden", "true");
  sheet.innerHTML = `
    <div
      class="ticket"
      data-code="${escapeHtml(ticket.code)}"
      style="--ombre-start: ${escapeHtml(ticket.ombreStart)}; --ombre-end: ${escapeHtml(ticket.ombreEnd)}; --type-color: ${escapeHtml(ticket.typeColor)}"
    >${ticketMarkup(ticket)}</div>
  `;
  document.body.appendChild(sheet);
  await paintTicketQrs(sheet);
  fitPlaceNames(sheet);
  document.body.classList.add("is-printing");
  const cleanup = () => {
    document.body.classList.remove("is-printing");
    sheet.remove();
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  window.print();
}

let emailTicketCode = "";

function setEmailStatus(message, isError = false) {
  const status = document.querySelector("[data-email-status]");
  if (!status) return;
  status.hidden = !message;
  status.textContent = message || "";
  status.classList.toggle("is-error", Boolean(isError && message));
}

async function ticketJpegBlob(ticket) {
  const host = document.createElement("div");
  host.className = "email-capture";
  host.setAttribute("aria-hidden", "true");
  host.innerHTML = `
    <div
      class="ticket"
      data-code="${escapeHtml(ticket.code)}"
      style="--ombre-start: ${escapeHtml(ticket.ombreStart)}; --ombre-end: ${escapeHtml(ticket.ombreEnd)}; --type-color: ${escapeHtml(ticket.typeColor)}"
    >${ticketMarkup(ticket)}</div>
  `;
  document.body.appendChild(host);
  await ensureShareForCode(ticket.code);
  await paintTicketQrs(host);
  fitPlaceNames(host);
  await document.fonts?.ready;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const qrCanvas = host.querySelector("[data-qr] canvas");
  if (!qrCanvas) {
    host.remove();
    throw new Error("Could not draw the ticket QR code.");
  }
  const node = host.querySelector(".ticket");
  if (!node || typeof html2canvas !== "function") {
    host.remove();
    throw new Error("Could not render the ticket image.");
  }
  const canvas = await html2canvas(node, {
    backgroundColor: "#ffffff",
    scale: 2,
    useCORS: true,
    logging: false,
    onclone: (clonedDoc, clonedTicket) => {
      // html2canvas sometimes drops QR canvases; copy pixels into an <img>.
      const liveQr = node.querySelector("[data-qr] canvas");
      const cloneHolder = clonedTicket.querySelector("[data-qr]");
      if (!liveQr || !cloneHolder) return;
      try {
        const image = clonedDoc.createElement("img");
        image.src = liveQr.toDataURL("image/png");
        image.width = liveQr.width;
        image.height = liveQr.height;
        image.alt = "";
        image.style.width = "100%";
        image.style.height = "100%";
        image.style.display = "block";
        cloneHolder.innerHTML = "";
        cloneHolder.appendChild(image);
      } catch {
        /* keep the cloned canvas if data URL fails */
      }
    },
  });
  host.remove();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
  if (!blob) throw new Error("Could not make a JPEG of the ticket.");
  return blob;
}

async function renderEmailPage(code) {
  const ticket = loadTickets().find((item) => item.code === code);
  const preview = document.querySelector("[data-email-preview]");
  const form = document.querySelector("[data-email-form]");
  const address = document.querySelector("[data-email-address]");
  const send = document.querySelector("[data-email-send]");
  if (!ticket) {
    location.hash = "#/community";
    return;
  }
  emailTicketCode = code;
  setEmailStatus("");
  if (address) address.value = "";
  if (form) form.dataset.code = code;
  if (send) send.disabled = false;
  if (!preview) return;
  preview.innerHTML = `
    <div
      class="ticket"
      data-code="${escapeHtml(ticket.code)}"
      style="--ombre-start: ${escapeHtml(ticket.ombreStart)}; --ombre-end: ${escapeHtml(ticket.ombreEnd)}; --type-color: ${escapeHtml(ticket.typeColor)}"
    >${ticketMarkup(ticket)}</div>
  `;
  await paintTicketQrs(preview);
  requestAnimationFrame(() => fitPlaceNames(preview));
}

async function blobToBase64(blob) {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function deliverTicketByEmail(email, ticket, blob) {
  const filename = `${(ticket.place || "ticket").toLowerCase().replace(/\s+/g, "-")}-4x6.jpg`;
  const imageBase64 = await blobToBase64(blob);
  const response = await fetch("/api/email-ticket", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email,
      code: ticket.code || "",
      place: ticket.place || "",
      passenger: ticket.passenger || "",
      ticketUrl: ticket.code ? ticketLink(ticket.code) : "",
      filename,
      imageBase64,
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || "Could not send the email.");
  }
  return `Sent to ${email}. Check spam if you don’t see it.`;
}

function bindEmail() {
  const form = document.querySelector("[data-email-form]");
  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const code = form.dataset.code || emailTicketCode;
    const ticket = loadTickets().find((item) => item.code === code);
    const address = document.querySelector("[data-email-address]");
    const send = document.querySelector("[data-email-send]");
    const email = String(address?.value || "").trim();
    if (!ticket) {
      setEmailStatus("Ticket not found.", true);
      return;
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setEmailStatus("Enter a valid email address.", true);
      return;
    }
    if (send) send.disabled = true;
    setEmailStatus("Preparing your 4x6 ticket…");
    try {
      const blob = await ticketJpegBlob(ticket);
      setEmailStatus("Sending…");
      const message = await deliverTicketByEmail(email, ticket, blob);
      setEmailStatus(message);
    } catch (error) {
      setEmailStatus(error?.message || "Could not send the email.", true);
    } finally {
      if (send) send.disabled = false;
    }
  });
}

function ticketMarkup(ticket) {
  const place = ticket.place?.trim() || "PLACE";
  const date = ticket.date?.trim() || "MM/DD/YEAR";
  const passenger = ticket.passenger?.trim() || "------------";

  return `
    <div class="ticket-sheet">
      <div class="ticket-head">
        <div class="ticket-qr" aria-hidden="true">
          <div data-qr></div>
        </div>
        <p class="ticket-place">${escapeHtml(place)}</p>
        <div class="ticket-meta">
          <div class="ticket-meta-field">
            <span>Date</span>
            <p class="ticket-date">${escapeHtml(date)}</p>
          </div>
          <div class="ticket-meta-field">
            <span>Passenger</span>
            <p class="ticket-passenger">${escapeHtml(passenger)}</p>
          </div>
        </div>
      </div>
      <div class="ticket-body${cleanDesign(ticket.design).length ? " has-design" : ""}">
        ${designArtSvg(ticket.design, `design-${escapeHtml(ticket.code)}`, ticket.designMode)}
      </div>
    </div>
  `;
}

function communityTickets() {
  return [...loadTickets()].sort((a, b) => b.id - a.id);
}

function communityPageCount() {
  return Math.max(1, Math.ceil(communityTickets().length / COMMUNITY_PAGE_SIZE));
}

function fitPlaceText(element) {
  if (!element || element.clientWidth < 8) return;
  const text = String(element.value ?? element.textContent ?? "").trim();
  element.style.fontSize = "";
  if (!text) return;
  const style = getComputedStyle(element);
  const max = parseFloat(style.fontSize);
  if (!max) return;
  const available = element.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
  const min = Math.max(11, max * 0.38);
  const widthAt = (size) => {
    const canvas = fitPlaceText.canvas || (fitPlaceText.canvas = document.createElement("canvas"));
    const ctx = canvas.getContext("2d");
    ctx.font = `${style.fontWeight} ${size}px ${style.fontFamily}`;
    const spacing = parseFloat(style.letterSpacing) || 0;
    return ctx.measureText(text).width + spacing * Math.max(0, text.length - 1);
  };
  if (widthAt(max) <= available) return;
  let low = min;
  let high = max;
  let best = min;
  for (let step = 0; step < 14; step += 1) {
    const mid = (low + high) / 2;
    if (widthAt(mid) <= available) {
      best = mid;
      low = mid;
    } else {
      high = mid;
    }
  }
  element.style.fontSize = `${best}px`;
}

function fitPlaceNames(root = document) {
  root.querySelectorAll(".ticket-place input, p.ticket-place, .scan-place, .memory-header h1").forEach(fitPlaceText);
}

async function ensureMediaOnServer(code, ticket) {
  await ensureApi();
  if (!apiAvailable || !code) return;
  const saved = await fetchSavedMedia(code);
  const items = itemsFromSaved(saved);
  const metaTicket = {
    code,
    place: ticket?.place || saved.place || "",
    passenger: ticket?.passenger || saved.passenger || "",
    date: ticket?.date || saved.date || "",
    memory: ticket?.memory || saved.memory || "",
    ombreStart: ticket?.ombreStart || saved.ombreStart || DEFAULT_OMBRE.start,
    ombreEnd: ticket?.ombreEnd || saved.ombreEnd || DEFAULT_OMBRE.end,
    typeColor: ticket?.typeColor || saved.typeColor || DEFAULT_TYPE_COLOR,
  };
  let remoteCount = -1;
  try {
    const response = await fetch(await apiUrl(`/api/media/${encodeURIComponent(code)}`));
    if (response.ok) {
      const remote = await response.json();
      remoteCount =
        (remote.texts || []).length + (remote.voices || []).length + (remote.files || []).length;
    } else {
      remoteCount = 0;
    }
  } catch {
    remoteCount = 0;
  }
  const localCount = (saved.texts || []).length + (saved.voices || []).length + (saved.files || []).length;
  if (remoteCount < 0) return;
  if (remoteCount >= localCount && remoteCount > 0) return;
  if (!localCount && remoteCount === 0) {
    try {
      await postMediaToApi(code, metaTicket, [], [], []);
    } catch {
      /* phone can still open the ticket shell from the share payload */
    }
    return;
  }
  await Promise.all(items.map((item) => (item.kind === "text" ? null : fileBlob(item))));
  try {
    await postMediaToApi(
      code,
      metaTicket,
      items.filter((item) => item.kind === "text"),
      items.filter((item) => item.kind === "voice"),
      items.filter((item) => item.kind === "file")
    );
  } catch {
    /* keep the local copy; QR share still carries short text */
  }
}

async function ensureShareForCode(code) {
  if (!code) return;
  const ticket = findTicketByCode(code) || { code };
  try {
    const media = await fetchSavedMedia(code);
    await cacheShareRecord({ ...media, ...ticket, code }, itemsFromSaved(media));
  } catch {
    if (!rememberedShareEncoded(code)) await cacheShareRecord(ticket, []);
  }
}

async function paintTicketQrs(root) {
  const cards = [...root.querySelectorAll(".ticket[data-code]")];
  for (const card of cards) {
    const holder = card.querySelector("[data-qr]");
    const code = card.dataset.code;
    if (!holder || !code) continue;
    await ensureShareForCode(code);
    qrPixels.delete(holder);
    paintQr(holder, ticketLink(code), card.style.getPropertyValue("--type-color").trim() || DEFAULT_TYPE_COLOR);
  }
  requestAnimationFrame(() => fitPlaceNames(root));
}

function ticketCardMarkup(ticket) {
  return `
    <div class="ticket-card" data-community-ticket="${escapeHtml(ticket.code)}">
      <div
        class="ticket"
        data-code="${escapeHtml(ticket.code)}"
        style="--ombre-start: ${escapeHtml(ticket.ombreStart)}; --ombre-end: ${escapeHtml(ticket.ombreEnd)}; --type-color: ${escapeHtml(ticket.typeColor)}"
      >${ticketMarkup(ticket)}</div>
      <div class="community-menu">
        <a class="community-menu-link" href="#/m/${encodeURIComponent(ticket.code)}/view">view ticket</a>
        <a class="community-menu-link" href="#/email/${encodeURIComponent(ticket.code)}">email ticket</a>
        <div class="community-print-wrap">
          <button type="button" class="community-menu-link" data-community-print="${escapeHtml(ticket.code)}">print ticket</button>
          <span class="community-print-note" aria-hidden="true">Make sure the printer is set to 100x150mm before printing</span>
        </div>
      </div>
    </div>
  `;
}

function renderCommunityPage() {
  const tickets = communityTickets();
  const pages = communityPageCount();
  communityPage = Math.min(Math.max(0, communityPage), pages - 1);
  const start = communityPage * COMMUNITY_PAGE_SIZE;
  const visible = tickets.slice(start, start + COMMUNITY_PAGE_SIZE);
  if (!visible.length) {
    grid.innerHTML = `<p class="community-empty">No tickets yet.</p>`;
  } else {
    grid.innerHTML = visible.map(ticketCardMarkup).join("");
    paintTicketQrs(grid);
  }
  const showArrows = tickets.length > COMMUNITY_PAGE_SIZE;
  communityPrev.hidden = !showArrows;
  communityNext.hidden = !showArrows;
}

function renderCommunity() {
  grid.classList.remove("is-out-next", "is-out-prev", "is-in-next", "is-in-prev");
  renderCommunityPage();
}

function slideCommunity(delta) {
  const tickets = communityTickets();
  if (tickets.length <= COMMUNITY_PAGE_SIZE || communityAnimating) return;
  const pages = communityPageCount();
  const nextPage = (communityPage + delta + pages) % pages;
  if (nextPage === communityPage) return;
  communityAnimating = true;
  const outClass = delta > 0 ? "is-out-next" : "is-out-prev";
  const inClass = delta > 0 ? "is-in-next" : "is-in-prev";
  grid.classList.add(outClass);
  window.setTimeout(() => {
    communityPage = nextPage;
    renderCommunityPage();
    grid.classList.remove(outClass);
    grid.classList.add(inClass);
    void grid.offsetWidth;
    grid.classList.remove(inClass);
    window.setTimeout(() => {
      communityAnimating = false;
    }, 280);
  }, 220);
}

function bindCommunity() {
  communityPrev.addEventListener("click", () => slideCommunity(-1));
  communityNext.addEventListener("click", () => slideCommunity(1));
  grid?.addEventListener("click", (event) => {
    const printButton = event.target.closest("[data-community-print]");
    if (!printButton) return;
    const code = printButton.dataset.communityPrint || "";
    if (code) printTicket(code);
  });
  window.addEventListener("keydown", (event) => {
    if (document.body.dataset.view !== "community") return;
    if (event.key === "ArrowLeft") slideCommunity(-1);
    if (event.key === "ArrowRight") slideCommunity(1);
  });
}

function renderTicketView(code) {
  const ticket = loadTickets().find((item) => item.code === code);
  if (!ticket) {
    location.hash = "#/community";
    return;
  }
  ticketFull.innerHTML = `
    <div
      class="ticket"
      data-code="${escapeHtml(ticket.code)}"
      style="--ombre-start: ${escapeHtml(ticket.ombreStart)}; --ombre-end: ${escapeHtml(ticket.ombreEnd)}; --type-color: ${escapeHtml(ticket.typeColor)}"
    >${ticketMarkup(ticket)}</div>
  `;
  paintTicketQrs(ticketFull);
}

let draftItems = [];
let draftRecorder = null;
let draftStream = null;

function setScanStatus(message) {
  const status = document.querySelector("[data-scan-status]");
  if (!status) return;
  status.hidden = !message;
  status.textContent = message || "";
}

function scanField(selector, value, empty) {
  const node = document.querySelector(selector);
  if (!node) return;
  const shown = value || "";
  if (node instanceof HTMLInputElement) {
    if (document.activeElement !== node && node.value !== shown) node.value = shown;
    node.placeholder = empty;
    const current = document.activeElement === node ? node.value : shown;
    node.classList.toggle("is-empty", !current);
    return;
  }
  const blank = !shown;
  node.textContent = blank ? empty : shown;
  node.classList.toggle("is-empty", blank);
}

function uppercaseField(input, max) {
  const next = input.value.toUpperCase().slice(0, max);
  if (input.value === next) return next;
  const start = input.selectionStart;
  const end = input.selectionEnd;
  input.value = next;
  if (typeof start === "number") input.setSelectionRange(start, end);
  return next;
}

function renderScanFields() {
  scanField("[data-scan-place]", placeStub.value.trim().toUpperCase(), "PLACE");
  scanField("[data-scan-date]", getDateValue(), "MM/DD/YEAR");
  scanField("[data-scan-passenger]", passengerStub.value.trim().toUpperCase(), "NAME");
  fitPlaceText(placeStub);
  fitPlaceText(document.querySelector("[data-scan-place]"));
}

function renderScanPreview() {
  renderScanFields();
  const body = document.querySelector("[data-scan-body]");
  if (!body) return;
  body.innerHTML = "";
  draftItems.forEach((item) => {
    const row = document.createElement("article");
    row.className = "scan-item";
    if (item.kind === "text") {
      const field = document.createElement("textarea");
      field.className = "scan-text";
      field.rows = 5;
      field.maxLength = 2000;
      field.placeholder = "Write here";
      field.value = item.body || "";
      field.addEventListener("input", () => {
        item.body = field.value;
        scheduleDraftSave();
      });
      row.appendChild(field);
    } else if (item.kind === "voice") {
      appendVoicePlayer(row, item, draftItems, true);
    } else if (item.kind === "file") {
      const image = document.createElement("img");
      image.className = "scan-image";
      image.alt = "";
      image.src = item.src || (item.blob ? useObjectUrl(item.blob) : "");
      row.appendChild(image);
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "scan-remove";
    remove.textContent = "remove";
    remove.addEventListener("click", () => {
      draftItems = draftItems.filter((entry) => entry.id !== item.id);
      renderScanPreview();
    });
    row.appendChild(remove);
    body.appendChild(row);
  });
  scheduleDraftSave();
}

function setDraftVoiceButton(recording) {
  const button = document.querySelector("[data-scan-voice]");
  if (!button) return;
  button.textContent = recording ? "stop recording" : "add voice memo";
  button.classList.toggle("is-recording", recording);
}

let draftVoiceStopPromise = null;

function stopDraftVoice() {
  if (draftVoiceStopPromise) return draftVoiceStopPromise;
  const recorder = draftRecorder;
  if (!recorder || recorder.state === "inactive") {
    draftRecorder = null;
    if (draftStream) {
      draftStream.getTracks().forEach((track) => track.stop());
      draftStream = null;
    }
    setDraftVoiceButton(false);
    return Promise.resolve();
  }

  draftVoiceStopPromise = new Promise((resolve) => {
    const mimeType = recorder.mimeType || "";
    const finish = () => {
      draftVoiceStopPromise = null;
      draftRecorder = null;
      setDraftVoiceButton(false);
      resolve();
    };
    recorder.addEventListener(
      "stop",
      async () => {
        if (draftStream) {
          draftStream.getTracks().forEach((track) => track.stop());
          draftStream = null;
        }
        const chunks = recorder._wahsmicChunks || [];
        const blob = new Blob(chunks, {
          type: mimeType || chunks[0]?.type || "audio/webm",
        });
        try {
          if (blob.size) {
            await addPreparedVoice(draftItems, blob);
            renderScanPreview();
          }
        } catch {
          /* keep going so Save Ticket is not blocked forever */
        } finally {
          finish();
        }
      },
      { once: true }
    );
    try {
      recorder.stop();
    } catch {
      finish();
    }
  });
  return draftVoiceStopPromise;
}

async function startDraftVoice() {
  if (draftRecorder && draftRecorder.state === "recording") {
    await stopDraftVoice();
    return;
  }
  await stopDraftVoice();
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    const file = await pickAudioFile();
    if (!file) return;
    await addPreparedVoice(draftItems, file, file.name || "");
    renderScanPreview();
    return;
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  draftStream = stream;
  // Prefer mp4/aac on iPhone Safari — webm/opus is converted to WAV when needed.
  const types = ["audio/mp4", "audio/aac", "audio/webm;codecs=opus", "audio/webm"];
  const mimeType = types.find((type) => MediaRecorder.isTypeSupported(type)) || "";
  const chunks = [];
  draftRecorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  draftRecorder._wahsmicChunks = chunks;
  setDraftVoiceButton(true);
  draftRecorder.addEventListener("dataavailable", (event) => {
    if (event.data.size) chunks.push(event.data);
  });
  draftRecorder.start();
}

let draftSaveTimer = 0;
let suppressDraftSave = false;

function scheduleDraftSave() {
  if (suppressDraftSave) return;
  window.clearTimeout(draftSaveTimer);
  draftSaveTimer = window.setTimeout(() => {
    stashEditorDraft();
  }, 300);
}

async function fileBlob(item) {
  if (item.blob) return item.blob;
  if (!item.src) return null;
  try {
    const response = await fetch(item.src);
    if (!response.ok) return null;
    const blob = await response.blob();
    item.blob = blob;
    if (!item.type) item.type = blob.type;
    return blob;
  } catch {
    return null;
  }
}

const MAX_MEDIA_UPLOAD_BYTES = 3.2 * 1024 * 1024;

async function compressImageBlob(blob, name = "image") {
  if (!blob || !(blob.type || "").startsWith("image/")) return { blob, name, type: blob?.type || "image/jpeg" };
  if ((blob.type || "") === "image/gif") return { blob, name, type: blob.type };
  try {
    const bitmap = await createImageBitmap(blob);
    const maxEdge = 1600;
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close?.();
    const qualities = [0.82, 0.7, 0.58, 0.45];
    let best = blob;
    for (const quality of qualities) {
      const compressed = await new Promise((resolve) => {
        canvas.toBlob((result) => resolve(result), "image/jpeg", quality);
      });
      if (!compressed) break;
      best = compressed;
      if (compressed.size <= MAX_MEDIA_UPLOAD_BYTES) break;
    }
    const outName = String(name || "image").replace(/\.[^.]+$/, "") + ".jpg";
    return { blob: best, name: outName, type: "image/jpeg" };
  } catch {
    return { blob, name, type: blob.type || "image/jpeg" };
  }
}

async function postMediaForm(code, payload, appenders = []) {
  const data = new FormData();
  data.append("meta", JSON.stringify(payload));
  for (const append of appenders) append(data);
  const response = await fetch(await apiUrl(`/api/media/${encodeURIComponent(code)}`), {
    method: "POST",
    body: data,
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(detail.error || "media upload failed");
  }
  return response.json();
}

function mediaTicketPayload(code, ticket, texts, extra = {}) {
  return {
    code,
    place: ticket.place || "",
    passenger: ticket.passenger || "",
    date: ticket.date || "",
    memory: ticket.memory || "",
    ombreStart: ticket.ombreStart || DEFAULT_OMBRE.start,
    ombreEnd: ticket.ombreEnd || DEFAULT_OMBRE.end,
    typeColor: ticket.typeColor || DEFAULT_TYPE_COLOR,
    texts: texts.map((item) => ({ id: item.id, body: String(item.body || "") })),
    ...extra,
  };
}

async function postMediaToApi(code, ticket, texts, voices, files) {
  for (const item of voices) {
    await prepareVoiceItem(item);
  }

  const preparedVoices = [];
  for (const item of voices) {
    const blob = await fileBlob(item);
    if (!blob) throw new Error("A voice memo could not be prepared for upload.");
    if (blob.size > MAX_MEDIA_UPLOAD_BYTES) {
      throw new Error("A voice memo is too large to upload. Try a shorter recording.");
    }
    preparedVoices.push({
      id: item.id,
      blob,
      type: item.type || blob.type || "audio/webm",
      name: item.name || `${item.id}${audioExtensionFor(item.type, item.name)}`,
      title: item.title || "",
    });
  }

  const preparedFiles = [];
  for (const item of files) {
    const raw = await fileBlob(item);
    if (!raw) throw new Error("An image could not be prepared for upload.");
    const compressed = await compressImageBlob(raw, item.name || "image");
    if (compressed.blob.size > MAX_MEDIA_UPLOAD_BYTES) {
      throw new Error("An image is still too large to upload after compressing.");
    }
    item.blob = compressed.blob;
    item.type = compressed.type;
    item.name = compressed.name;
    preparedFiles.push({
      id: item.id,
      blob: compressed.blob,
      type: compressed.type,
      name: compressed.name,
    });
  }

  // Always upload binaries one file at a time, then finalize meta using the
  // filenames the server actually stored. This avoids Vercel body limits and
  // prevents prune from deleting uploads after a client/server name mismatch.
  const voiceMetaList = [];
  for (const item of preparedVoices) {
    const written = await postMediaForm(
      code,
      mediaTicketPayload(code, ticket, texts, {
        mode: "merge-file",
        voices: [{ id: item.id, title: item.title || "" }],
      }),
      [(data) => data.append(`voice-${item.id}`, item.blob, item.name)]
    );
    const savedVoice = (written.voices || []).find((entry) => entry.id === item.id);
    if (!savedVoice?.filename) throw new Error("A voice memo did not save on the server.");
    voiceMetaList.push({
      id: savedVoice.id,
      filename: savedVoice.filename,
      type: savedVoice.type || item.type,
      title: savedVoice.title || item.title || "",
      ...(savedVoice.url ? { url: savedVoice.url } : {}),
    });
  }

  const fileMetaList = [];
  for (const item of preparedFiles) {
    const written = await postMediaForm(
      code,
      mediaTicketPayload(code, ticket, texts, {
        mode: "merge-file",
        voices: [],
      }),
      [(data) => data.append(`file-${item.id}`, item.blob, item.name)]
    );
    const savedFile = (written.files || []).find((entry) => entry.id === item.id);
    if (!savedFile?.filename) throw new Error("An image did not save on the server.");
    fileMetaList.push({
      id: savedFile.id,
      filename: savedFile.filename,
      name: savedFile.name || item.name,
      type: savedFile.type || item.type,
      ...(savedFile.url ? { url: savedFile.url } : {}),
    });
  }

  const finalized = await postMediaForm(
    code,
    mediaTicketPayload(code, ticket, texts, {
      mode: "replace",
      voices: voiceMetaList,
      files: fileMetaList,
    })
  );
  if ((finalized.texts || []).length < texts.length) {
    throw new Error("Ticket text did not save completely.");
  }
  if ((finalized.voices || []).length < preparedVoices.length) {
    throw new Error("Voice memos did not save completely.");
  }
  if ((finalized.files || []).length < preparedFiles.length) {
    throw new Error("Images did not save completely.");
  }
  return true;
}

function collectDraftTextBodies() {
  const textFields = [...document.querySelectorAll("[data-scan-body] textarea.scan-text")];
  const textItems = draftItems.filter((item) => item.kind === "text");
  textFields.forEach((field, index) => {
    if (textItems[index]) textItems[index].body = field.value;
  });
}

let draftMediaQueue = Promise.resolve();

async function saveDraftMedia(code, ticket, force = false) {
  const run = async () => {
    collectDraftTextBodies();
    const texts = draftItems.filter((item) => item.kind === "text");
    const voices = draftItems.filter((item) => item.kind === "voice");
    const files = draftItems.filter((item) => item.kind === "file");
    const trimmedTexts = texts.filter((item) => String(item.body || "").trim());
    const hasMedia = trimmedTexts.length || voices.length || files.length;
    if (!hasMedia && !force) return { ok: true, published: true, localOk: true };

    await ensureApi();
    let apiOk = false;
    let apiError = "";
    if (apiAvailable && storageAvailable) {
      try {
        // Always publish a media record for this ticket code so QR scans on
        // GitHub Pages can load place/date/name + any extras.
        apiOk = await postMediaToApi(code, ticket, trimmedTexts, voices, files);
      } catch (error) {
        apiOk = false;
        apiError = error?.message || "media upload failed";
      }
    }

    let localOk = false;
    try {
      await storeMediaLocally(code, ticket, trimmedTexts, voices, files);
      localOk = true;
    } catch {
      localOk = false;
    }
    try {
      await cacheShareRecord(ticket, draftItems);
    } catch {
      /* share payload is optional */
    }

    if (apiAvailable && storageAvailable) {
      return { ok: apiOk, published: apiOk, localOk, error: apiError };
    }
    return {
      ok: localOk || !hasMedia,
      published: false,
      localOk,
      error: hasMedia && !localOk ? "Could not save media in this browser." : "",
    };
  };

  const queued = draftMediaQueue.then(run, run);
  draftMediaQueue = queued.catch(() => {});
  return queued;
}

function bindScanPreview() {
  const refresh = () => {
    renderScanFields();
    scheduleDraftSave();
  };
  placeStub.addEventListener("input", refresh);
  passengerStub.addEventListener("input", refresh);
  dateStub.addEventListener("input", refresh);
  const previewPlace = document.querySelector("[data-scan-place]");
  const previewDate = document.querySelector("[data-scan-date]");
  const previewPassenger = document.querySelector("[data-scan-passenger]");
  previewPlace?.addEventListener("input", () => {
    placeStub.value = uppercaseField(previewPlace, 12);
    placeStub.dispatchEvent(new Event("input", { bubbles: true }));
  });
  previewPassenger?.addEventListener("input", () => {
    passengerStub.value = uppercaseField(previewPassenger, 22);
    passengerStub.dispatchEvent(new Event("input", { bubbles: true }));
  });
  previewDate?.addEventListener("input", () => {
    writeDateValues(splitDateDigits(previewDate.value));
    previewDate.classList.toggle("is-empty", !previewDate.value.trim());
  });
  previewDate?.addEventListener("blur", refresh);
  document.querySelector("[data-scan-text]")?.addEventListener("click", () => {
    const id = itemId("t");
    draftItems.push({ kind: "text", id, body: "" });
    renderScanPreview();
    const fields = document.querySelectorAll("[data-scan-body] textarea");
    fields[fields.length - 1]?.focus();
  });
  document.querySelector("[data-scan-voice]")?.addEventListener("click", () => {
    startDraftVoice().catch(async () => {
      const file = await pickAudioFile();
      setDraftVoiceButton(false);
      if (file) {
        await addPreparedVoice(draftItems, file, file.name || "");
        renderScanPreview();
        setScanStatus("");
        return;
      }
      setScanStatus("Allow microphone access for this browser, then try again.");
    });
  });
  const fileInput = document.querySelector("[data-scan-file]");
  document.querySelector("[data-scan-image]")?.addEventListener("click", () => fileInput?.click());
  fileInput?.addEventListener("change", () => {
    [...(fileInput.files || [])].forEach((file) => {
      if (!(file.type || "").startsWith("image/")) return;
      draftItems.push({
        kind: "file",
        id: itemId("f"),
        blob: file,
        name: file.name,
        type: file.type,
        src: "",
      });
    });
    fileInput.value = "";
    renderScanPreview();
  });
  editorQr?.addEventListener("click", async (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    window.clearTimeout(draftSaveTimer);
    const result = await saveDraftMedia(editorCode, snapshotEditor(), true);
    if (apiAvailable && storageAvailable && !result?.published) {
      setScanStatus(result?.error || "Could not publish media for this QR. Save the ticket, then try again.");
      return;
    }
    location.assign(editorQr.href);
  });
  renderScanPreview();
}

let editorLoadToken = 0;

async function loadEditorTicket(code) {
  const ticket = loadTickets().find((item) => item.code === code);
  if (!ticket) {
    location.hash = "#/community";
    return;
  }
  if (editingId === ticket.id && editorCode === ticket.code) {
    setEditorChrome(true);
    refreshEditorQr();
    renderEditorPattern();
    renderScanFields();
    return;
  }
  const token = ++editorLoadToken;
  window.clearTimeout(draftSaveTimer);
  stopDraftVoice();
  editingId = ticket.id;
  editorCode = ticket.code;
  placeStub.value = ticket.place || "";
  placeMain.value = placeStub.value;
  passengerStub.value = ticket.passenger || "";
  passengerMain.value = passengerStub.value;
  writeDateValues(splitDateDigits(ticket.date || ""));
  draftDesign = cleanDesign(ticket.design);
  draftDesignMode = ticket.designMode === "symbol" ? "symbol" : "pattern";
  designShapes = draftDesign.map((shape) => cloneDesignShape(shape));
  selectedShapeId = designShapes[0]?.id || null;
  setDesignMode(draftDesignMode);
  setEditorChrome(true);
  refreshEditorQr();
  syncTicket();
  renderEditorPattern();
  suppressDraftSave = true;
  draftItems = [];
  renderScanPreview();
  suppressDraftSave = false;
  const saved = await fetchSavedMedia(code);
  if (token !== editorLoadToken) return;
  const items = itemsFromSaved(saved);
  await Promise.all(items.map((item) => (item.kind === "text" ? null : fileBlob(item))));
  if (token !== editorLoadToken) return;
  draftItems = items;
  suppressDraftSave = true;
  renderScanPreview();
  suppressDraftSave = false;
  stashEditorDraft();
}

function setEditorChrome(editing) {
  const submit = document.querySelector(".view-new .submit-link");
  const back = document.querySelector(".view-new .back-link");
  if (submit) submit.textContent = editing ? "Save Ticket" : "Add Ticket";
  if (back) {
    back.href = editing ? "#/community" : "#/";
    back.textContent = editing ? "Back" : "Home";
  }
}

function resetEditor() {
  window.clearTimeout(draftSaveTimer);
  editorLoadToken += 1;
  editingId = null;
  clearEditorDraftStore();
  setEditorChrome(false);
  form.reset();
  placeMain.value = "";
  passengerMain.value = "";
  writeDateValues({ mm: "", dd: "", year: "" });
  editorCode = makeCode();
  refreshEditorQr();
  syncTicket();
  stopDraftVoice();
  draftItems = [];
  draftDesign = [];
  draftDesignMode = "pattern";
  designShapes = [];
  selectedShapeId = null;
  setDesignMode("pattern");
  setScanStatus("");
  renderScanPreview();
  renderEditorPattern();
}

function parseRoute() {
  const path = (location.pathname.replace(/\/+$/, "") || "/");
  const pathMatch = path.match(/(?:^|\/)m\/([^/]+)(?:\/(edit|view))?$/i);
  if (pathMatch) {
    const mode = pathMatch[2] || "";
    return {
      view: "memory",
      code: decodeURIComponent(pathMatch[1]),
      editable: mode === "edit",
      fromCommunity: mode === "view",
    };
  }
  const hash = (location.hash || "#/").replace(/^#/, "") || "/";
  const memoryMatch = hash.match(/^\/m\/([^/?#]+)(?:\/(edit|view))?\/?$/);
  if (memoryMatch) {
    const mode = memoryMatch[2] || "";
    return {
      view: "memory",
      code: decodeURIComponent(memoryMatch[1]),
      editable: mode === "edit",
      fromCommunity: mode === "view",
    };
  }
  const ticketMatch = hash.match(/^\/ticket\/([^/?#]+)\/?$/);
  if (ticketMatch) {
    return { view: "ticket", code: decodeURIComponent(ticketMatch[1]) };
  }
  const editMatch = hash.match(/^\/edit\/([^/?#]+)\/?$/);
  if (editMatch) {
    return { view: "new", code: decodeURIComponent(editMatch[1]), editing: true };
  }
  const emailMatch = hash.match(/^\/email\/([^/?#]+)\/?$/);
  if (emailMatch) {
    return { view: "email", code: decodeURIComponent(emailMatch[1]) };
  }
  if (hash.match(/^\/choose\/([^/?#]+)\/?$/)) return { view: "community" };
  if (hash === "/" || hash === "") return { view: "home" };
  const name = hash.replace(/^\//, "");
  if (views[name]) return { view: name };
  return { view: "home" };
}

let activeViewName = null;
let activeRouteKey = "";
let routeGeneration = 0;
let settleRouteMotion = null;

function routeKey(parsed) {
  const mode = parsed.editable ? "edit" : parsed.fromCommunity ? "view" : "";
  return `${parsed.view}:${parsed.code || ""}:${mode}`;
}

function viewTitle(viewName) {
  if (viewName === "new") return "New Ticket — We All Have So Much in Common";
  if (viewName === "community") return "Community — We All Have So Much in Common";
  if (viewName === "ticket") return "Ticket — We All Have So Much in Common";
  if (viewName === "memory") return "Ticket Memory — We All Have So Much in Common";
  if (viewName === "design") return "Design — We All Have So Much in Common";
  if (viewName === "email") return "Email Ticket — We All Have So Much in Common";
  return "We All Have So Much in Common";
}

function applyViewVisibility(viewName) {
  Object.entries(views).forEach(([name, el]) => {
    const isActive = name === viewName;
    el.hidden = !isActive;
    el.inert = !isActive;
    el.setAttribute("aria-hidden", isActive ? "false" : "true");
    el.classList.remove("is-leaving", "is-entering");
    el.style.removeProperty("--leave-scroll");
  });
  document.body.classList.remove("is-routing");
  document.querySelectorAll(".is-route-ghost").forEach((node) => node.remove());
  requestAnimationFrame(() => fitPlaceNames(views[viewName] || document));
}

function settleMotion() {
  const settle = settleRouteMotion;
  settleRouteMotion = null;
  if (settle) settle();
}

function cloneView(view) {
  const ghost = view.cloneNode(true);
  const liveCanvas = view.querySelectorAll("canvas");
  const ghostCanvas = ghost.querySelectorAll("canvas");
  liveCanvas.forEach((canvas, index) => {
    const copy = ghostCanvas[index];
    if (!copy) return;
    copy.width = canvas.width;
    copy.height = canvas.height;
    const context = copy.getContext("2d");
    if (context) context.drawImage(canvas, 0, 0);
  });
  ghost.removeAttribute("id");
  ghost.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
  ghost.classList.add("is-route-ghost");
  ghost.inert = true;
  return ghost;
}

async function prepareView(viewName, parsed) {
  document.body.dataset.view = viewName;
  document.title = viewTitle(viewName);
  if (viewName === "community") renderCommunity();
  if (viewName === "ticket") renderTicketView(parsed.code);
  if (viewName === "email") renderEmailPage(parsed.code);
  if (viewName === "new") {
    if (parsed.code) await loadEditorTicket(parsed.code);
    else if (!editorHasDraft()) await restoreEditorDraft();
    requestAnimationFrame(() => {
      refreshEditorQr();
      renderEditorPattern();
      renderScanPreview();
    });
  }
  if (viewName === "design") {
    designShapes = cleanDesign(draftDesign).map((shape) => cloneDesignShape(shape));
    selectedShapeId = designShapes[0]?.id || null;
    setDesignMode(draftDesignMode);
    renderDesignBoard();
  }
  if (viewName === "memory") await openMemoryPage(parsed.code, parsed.editable, parsed.fromCommunity);
}

function slideViews(leaving, entering, viewName) {
  const scrollY = window.scrollY || document.documentElement.scrollTop || 0;
  leaving.style.setProperty("--leave-scroll", `${scrollY}px`);
  document.body.classList.add("is-routing");
  leaving.hidden = false;
  leaving.inert = true;
  entering.hidden = false;
  entering.inert = true;
  entering.setAttribute("aria-hidden", "false");
  leaving.classList.add("is-leaving");
  entering.classList.add("is-entering");
  window.scrollTo(0, 0);
  entering.scrollTop = 0;

  const generation = ++routeGeneration;
  let pending = 2;
  let settled = false;
  const settle = () => {
    if (settled || generation !== routeGeneration) return;
    settled = true;
    leaving.removeEventListener("animationend", onEnd);
    entering.removeEventListener("animationend", onEnd);
    window.clearTimeout(timer);
    if (leaving.classList.contains("is-route-ghost")) leaving.remove();
    applyViewVisibility(viewName);
    if (settleRouteMotion === settle) settleRouteMotion = null;
  };
  const finishOne = () => {
    pending -= 1;
    if (pending > 0) return;
    settle();
  };
  const onEnd = (event) => {
    if (event.target !== leaving && event.target !== entering) return;
    if (event.animationName !== "view-slide-out" && event.animationName !== "view-slide-in") return;
    finishOne();
  };
  settleRouteMotion = settle;
  leaving.addEventListener("animationend", onEnd);
  entering.addEventListener("animationend", onEnd);
  const timer = window.setTimeout(settle, 700);
}

async function route() {
  stopActiveMedia();
  settleMotion();
  const parsed = parseRoute();
  if (
    (activeViewName === "new" || activeViewName === "design") &&
    parsed.view !== "new" &&
    parsed.view !== "design"
  ) {
    stashEditorDraft();
  }
  if (
    parsed.view === "new" &&
    !parsed.code &&
    editingId &&
    activeViewName &&
    activeViewName !== "design" &&
    activeViewName !== "new"
  ) {
    resetEditor();
  }
  const viewName = parsed.view;
  const nextKey = routeKey(parsed);
  const next = views[viewName];
  const previous = activeViewName ? views[activeViewName] : null;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const samePlace = nextKey === activeRouteKey;

  if (!previous || !next || previous === next && samePlace || samePlace || reduceMotion) {
    applyViewVisibility(viewName);
    activeViewName = viewName;
    activeRouteKey = nextKey;
    window.scrollTo(0, 0);
    await prepareView(viewName, parsed);
    return;
  }

  const leaving = previous === next ? cloneView(previous) : previous;
  if (leaving !== previous) document.body.appendChild(leaving);
  Object.entries(views).forEach(([name, el]) => {
    if (el === previous || el === next) return;
    el.hidden = true;
    el.inert = true;
    el.setAttribute("aria-hidden", "true");
    el.classList.remove("is-leaving", "is-entering");
  });
  await prepareView(viewName, parsed);
  activeViewName = viewName;
  activeRouteKey = nextKey;
  slideViews(leaving, next, viewName);
}

let editorCode = makeCode();
let editingId = null;
syncTicket();
refreshEditorQr();
bindAddMedia();
bindScanPreview();
bindDesign();
window.addEventListener("resize", () => fitPlaceNames());
document.fonts?.ready.then(() => fitPlaceNames());
bindCommunity();
bindEmail();
bindMemoryPage();
syncPair(placeStub, placeMain, (value) => value.toUpperCase());
syncPair(passengerStub, passengerMain, (value) => value.toUpperCase());
bindDateInputs();

async function saveEditorTicket() {
  const place = placeStub.value.trim().toUpperCase();
  const passenger = passengerStub.value.trim().toUpperCase();
  if (!place || !passenger) {
    setScanStatus("Add a place and passenger name before saving.");
    return false;
  }

  await stopDraftVoice();
  window.clearTimeout(draftSaveTimer);
  collectDraftTextBodies();
  setScanStatus("Saving ticket…");
  await ensureApi(true);
  if (!apiAvailable || !storageAvailable) {
    setScanStatus("Live saving is not available. Check GITHUB_TOKEN on Vercel, then try again.");
    return false;
  }
  const code = editorCode;
  const tickets = loadTickets();
  const existingIndex = tickets.findIndex((item) => item.code === code || item.id === editingId);
  const ticket = {
    id: existingIndex >= 0 ? tickets[existingIndex].id : tickets.reduce((max, item) => Math.max(max, item.id || 0), 0) + 1,
    place,
    date: getDateValue(),
    passenger,
    memory: "",
    ombreStart: DEFAULT_OMBRE.start,
    ombreEnd: DEFAULT_OMBRE.end,
    typeColor: DEFAULT_TYPE_COLOR,
    design: cleanDesign(draftDesign),
    designMode: draftDesignMode,
    code,
    updatedAt: Date.now(),
  };

  setScanStatus("Saving media…");
  const mediaResult = await saveDraftMedia(code, ticket, true);
  if (!mediaResult?.ok) {
    setScanStatus(mediaResult?.error || "Could not save ticket media. Try again.");
    return false;
  }
  if (apiAvailable && storageAvailable && !mediaResult.published) {
    setScanStatus(mediaResult.error || "Could not publish media for QR scans. Check GITHUB_TOKEN, then save again.");
    return false;
  }

  await cacheShareRecord(ticket, draftItems);
  if (existingIndex >= 0) tickets[existingIndex] = ticket;
  else tickets.push(ticket);

  setScanStatus("Publishing ticket…");
  const published = await saveTickets(tickets);
  const saved = loadTickets().find((item) => item.code === code);
  if (!saved) {
    setScanStatus("Ticket did not save in this browser. Try again.");
    return false;
  }
  await cacheShareRecord(saved, draftItems);
  if (!published) {
    setScanStatus(
      storageAvailable
        ? "Saved here, but not to the live site. Check GITHUB_TOKEN, then save again."
        : "Saved on this device only. Add GITHUB_TOKEN on Vercel so phones can load it."
    );
    return false;
  }

  // Confirm the live catalog and media actually contain this ticket before finishing.
  try {
    const remote = await fetchRemoteTickets();
    if (Array.isArray(remote) && !remote.some((item) => item.code === code)) {
      setScanStatus("Ticket publish did not stick. Wait a moment and save again.");
      return false;
    }
  } catch {
    /* catalog readback is best-effort */
  }
  if (apiAvailable && storageAvailable) {
    try {
      const response = await fetch(await apiUrl(`/api/media/${encodeURIComponent(code)}`), { cache: "no-store" });
      if (!response.ok) {
        setScanStatus("Ticket media did not publish for QR scans. Save again.");
        return false;
      }
      const media = await response.json();
      const expectedTexts = draftItems.filter((item) => item.kind === "text" && String(item.body || "").trim()).length;
      const expectedVoices = draftItems.filter((item) => item.kind === "voice").length;
      const expectedFiles = draftItems.filter((item) => item.kind === "file").length;
      const gotTexts = (media.texts || []).length;
      const gotVoices = (media.voices || []).length;
      const gotFiles = (media.files || []).length;
      if (
        !media ||
        media.code !== code ||
        String(media.place || "") !== place ||
        String(media.passenger || "") !== passenger ||
        gotTexts < expectedTexts ||
        gotVoices < expectedVoices ||
        gotFiles < expectedFiles
      ) {
        setScanStatus(
          `Ticket media incomplete (text ${gotTexts}/${expectedTexts}, voice ${gotVoices}/${expectedVoices}, images ${gotFiles}/${expectedFiles}). Save again.`
        );
        return false;
      }
    } catch {
      setScanStatus("Could not verify ticket media for QR scans. Save again.");
      return false;
    }
  }

  await ensureShareForCode(code);
  const ranked = communityTickets();
  const savedIndex = ranked.findIndex((item) => item.code === code);
  communityPage = Math.floor(Math.max(0, savedIndex) / COMMUNITY_PAGE_SIZE);
  setScanStatus("");
  resetEditor();
  return true;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = form.querySelector(".submit-link, [type='submit']");
  if (submit) submit.disabled = true;
  try {
    if (await saveEditorTicket()) location.hash = "#/community";
  } finally {
    if (submit) submit.disabled = false;
  }
});

window.addEventListener("hashchange", () => {
  route();
});
absorbTicketQuery();
(async () => {
  await loadShareOrigin();
  await syncTicketsCatalog();
  if (pendingQrFields?.code) {
    await hydrateTicketFromShare(pendingQrFields.code);
  }
  await route();
  refreshEditorQr();
  if (document.body.dataset.view === "community") renderCommunity();
  if (document.body.dataset.view === "email") {
    const parsed = parseRoute();
    if (parsed.code) renderEmailPage(parsed.code);
  }
})();
