import os
import re
from functools import wraps
from flask import jsonify, make_response, session

VALID_MENU_CATEGORIES = ("Paket", "Bundle", "Makanan", "Minuman", "Cemilan")
MAX_TABLE_NUMBER = 30
PRIVILEGED_ROLES = {"owner", "kepala_admin"}
STAFF_ROLES = {"lapangan", "kasir", "kepala_admin", "owner"}
MAX_LOGIN_FAILS = 3
LOGIN_LOCK_SECONDS = 120
_ENSURED_TABLES = set()


def migrations_enabled() -> bool:
    return os.environ.get("RUN_DB_MIGRATIONS", "").strip().lower() in ("1", "true", "yes", "on")


def cached_json_response(payload: dict, max_age: int = 15, s_maxage: int = 30, swr: int = 60):
    resp = make_response(jsonify(payload), 200)
    resp.headers["Cache-Control"] = (
        f"public, max-age={int(max_age)}, s-maxage={int(s_maxage)}, "
        f"stale-while-revalidate={int(swr)}"
    )
    return resp


def _to_db_category(category: str) -> str:
    clean = (category or "Makanan").strip()
    low = clean.lower()
    if low in ("cemilan", "snack"):
        return "Cemilan"
    if low in ("paket", "bundle"):
        return "Paket"
    if low == "makanan":
        return "Makanan"
    if low == "minuman":
        return "Minuman"
    return clean


def _normalize_input_category(category: str) -> str:
    clean = (category or "Makanan").strip()
    if clean.lower() == "snack":
        return "Cemilan"
    return clean


def normalize_drive_url(url: str) -> str:
    raw = (url or "").strip()
    if not raw:
        return ""
    match = re.search(r"/file/d/([a-zA-Z0-9_-]+)", raw) or re.search(r"[?&]id=([a-zA-Z0-9_-]+)", raw)
    if match:
        file_id = match.group(1)
        return f"https://lh3.googleusercontent.com/d/{file_id}=w400"
    if not re.match(r"^https?://", raw, flags=re.IGNORECASE):
        return ""
    return raw


def _detect_provider(url: str) -> str:
    low = (url or "").strip().lower()
    if "drive.google.com" in low or "googleusercontent.com" in low:
        return "gdrive"
    return "external"


def _get_owner_emails() -> set[str]:
    raw = os.environ.get("OWNER_EMAILS", "")
    return {p.strip().lower() for p in raw.split(",") if p.strip()}


def _parse_int_field(data: dict, key: str, default: int = 0):
    if key not in data or data[key] is None or data[key] == "":
        return default, None
    try:
        return int(data[key]), None
    except (TypeError, ValueError):
        return None, f"Field '{key}' harus berupa angka"


def _parse_active_flag(raw_value, default: int = 1) -> int:
    if raw_value is None:
        return default
    if isinstance(raw_value, str):
        return 1 if raw_value.strip().lower() in ("1", "true", "ya", "yes", "aktif", "tersedia") else 0
    return 1 if bool(raw_value) else 0


def staff_api_required(allowed_roles=None):
    allowed_set = {r.strip().lower() for r in allowed_roles} if allowed_roles else None

    def decorator(f):
        @wraps(f)
        def wrapper(*args, **kwargs):
            staff = session.get("staff")
            if not staff or not staff.get("id"):
                return jsonify({"error": "Sesi staf tidak ditemukan. Silakan login terlebih dahulu."}), 401

            role = (staff.get("role") or "").strip().lower()
            if not role:
                return jsonify({"error": "Peran staf tidak valid."}), 403

            if allowed_set and role not in allowed_set:
                return jsonify({"error": "Akses ditolak untuk peran ini."}), 403

            return f(*args, **kwargs)
        return wrapper
    return decorator