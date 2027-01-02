/**
 * Mengubah link share Google Drive menjadi URL thumbnail 400px
 * agar lebih ringan dimuat pada kartu katalog menu MEJAPASS.
 * Menolak URL di luar allowlist Drive / usercontent atau skema non-HTTPS.
 */
const ALLOWED_DRIVE_HOSTS = new Set([
  "drive.google.com",
  "lh3.googleusercontent.com",
  "docs.google.com",
]);

const DRIVE_ID_RE = /^[a-zA-Z0-9_-]{10,}$/;

function extractDriveFileId(raw) {
  const byPath = raw.match(/\/file\/d\/([a-zA-Z0-9_-]{10,})/);
  const byQuery = raw.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  const candidate = (byPath && byPath[1]) || (byQuery && byQuery[1]) || "";
  return DRIVE_ID_RE.test(candidate) ? candidate : "";
}

function resolveDriveImageUrl(url) {
  const raw = (url || "").trim();
  if (!raw) return "";

  if (raw.startsWith("/static/")) {
    return raw;
  }

  const fileId = extractDriveFileId(raw);
  if (fileId) {
    return `https://drive.google.com/thumbnail?id=${fileId}&sz=w400`;
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch (_) {
    return "";
  }

  if (parsed.protocol !== "https:") return "";

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_DRIVE_HOSTS.has(host)) return "";

  if (host === "lh3.googleusercontent.com") {
    const idFromPath = (parsed.pathname.match(/\/d\/([a-zA-Z0-9_-]{10,})/) || [])[1];
    if (idFromPath) {
      return `https://lh3.googleusercontent.com/d/${idFromPath}=w800`;
    }
  }

  return "";
}