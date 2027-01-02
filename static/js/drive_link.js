/**
 * Normalisasi link Google Drive agar ringan di katalog MEJAPASS.
 * Menolak URL di luar allowlist Drive / usercontent atau skema non-HTTPS.
 */
const ALLOWED_DRIVE_HOSTS = new Set([
  "drive.google.com",
  "lh3.googleusercontent.com",
  "docs.google.com",
]);

const DRIVE_ID_RE = /^[a-zA-Z0-9_-]{10,}$/;

function extractDriveFileId(raw) {
  const clean = String(raw || "").trim();
  if (!clean) return "";
  const byPath = clean.match(/\/(?:file|document|uc)\/d\/([a-zA-Z0-9_-]{10,})/);
  const byQuery = clean.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  const candidate = (byPath && byPath[1]) || (byQuery && byQuery[1]) || "";
  return DRIVE_ID_RE.test(candidate) ? candidate : "";
}

function normalizeDriveSize(sizePx, fallback = 400) {
  const n = Number(sizePx);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(1200, Math.max(160, Math.round(n)));
}

function buildDriveImagePair(url, sizePx = 400) {
  const raw = String(url || "").trim();
  const size = normalizeDriveSize(sizePx, 400);
  if (!raw) return { primary: "", fallback: "", fileId: "" };

  if (raw.startsWith("/static/")) {
    return { primary: raw, fallback: "", fileId: "" };
  }

  let fileId = extractDriveFileId(raw);
  let parsed = null;
  try {
    parsed = new URL(raw);
  } catch (_) {
    return { primary: "", fallback: "", fileId: "" };
  }

  if (parsed.protocol !== "https:") {
    return { primary: "", fallback: "", fileId: "" };
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_DRIVE_HOSTS.has(host)) {
    return { primary: "", fallback: "", fileId: "" };
  }

  if (!fileId && host === "lh3.googleusercontent.com") {
    const idFromPath = (parsed.pathname.match(/\/d\/([a-zA-Z0-9_-]{10,})/) || [])[1];
    if (idFromPath && DRIVE_ID_RE.test(idFromPath)) {
      fileId = idFromPath;
    }
  }

  if (fileId) {
    return {
      primary: `https://lh3.googleusercontent.com/d/${fileId}=w${size}`,
      fallback: `https://drive.google.com/thumbnail?id=${fileId}&sz=w${size}`,
      fileId,
    };
  }

  return { primary: parsed.toString(), fallback: "", fileId: "" };
}

function resolveDriveImageUrl(url, sizePx = 400) {
  return buildDriveImagePair(url, sizePx).primary;
}

window.DriveLinkHelper = {
  extractDriveFileId,
  buildDriveImagePair,
  resolveDriveImageUrl,
};
