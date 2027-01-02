import hashlib
import os
import re
import time
import uuid
import random
from functools import wraps
from flask import Blueprint, request, jsonify, session
from werkzeug.security import generate_password_hash, check_password_hash
from db import get_db

api_bp = Blueprint("api", __name__, url_prefix="/api")

VALID_MENU_CATEGORIES = ("Paket", "Bundle", "Makanan", "Minuman", "Cemilan")
MAX_TABLE_NUMBER = 30
PRIVILEGED_ROLES = {"owner", "kepala_admin"}
STAFF_ROLES = {"lapangan", "kasir", "kepala_admin", "owner"}
MAX_LOGIN_FAILS = 3
LOGIN_LOCK_SECONDS = 120
_ENSURED_TABLES = set()


# =============================================================================
# 1. HELPERS & SCHEMA / MIGRATION
# =============================================================================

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
    low = clean.lower()
    if low == "snack":
        return "Cemilan"
    return clean


def normalize_drive_url(url: str) -> str:
    raw = (url or "").strip()
    if not raw:
        return ""
    match = re.search(r"/file/d/([a-zA-Z0-9_-]+)", raw) or re.search(r"[?&]id=([a-zA-Z0-9_-]+)", raw)
    if match:
        file_id = match.group(1)
        return f"https://lh3.googleusercontent.com/d/{file_id}=w800"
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


def _ensure_auth_guards_table(db):
    if "auth_guards" in _ENSURED_TABLES:
        return
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS auth_guards (
            scope_key TEXT PRIMARY KEY,
            fail_count INTEGER NOT NULL DEFAULT 0,
            lock_until_epoch INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
        """
    )
    db.execute("CREATE INDEX IF NOT EXISTS idx_auth_guards_lock_until ON auth_guards(lock_until_epoch)")
    _ENSURED_TABLES.add("auth_guards")


def _login_guard_key(email: str) -> str:
    ip = (request.headers.get("X-Forwarded-For") or request.remote_addr or "unknown").split(",")[0].strip()
    digest = hashlib.sha256(f"{ip}|{email}".encode("utf-8")).hexdigest()[:24]
    return f"login:{digest}"


def _check_login_lock(db, scope_key: str) -> int:
    _ensure_auth_guards_table(db)
    now_epoch = int(time.time())
    rows = db.query(
        "SELECT fail_count, lock_until_epoch FROM auth_guards WHERE scope_key = ? LIMIT 1",
        (scope_key,),
    )
    if not rows:
        return 0
    lock_until = int(rows[0].get("lock_until_epoch") or 0)
    return (lock_until - now_epoch) if lock_until > now_epoch else 0


def _record_login_failure(db, scope_key: str) -> tuple[int, int]:
    _ensure_auth_guards_table(db)
    now_epoch = int(time.time())
    rows = db.query(
        "SELECT fail_count, lock_until_epoch FROM auth_guards WHERE scope_key = ? LIMIT 1",
        (scope_key,),
    )
    cur_fails = int(rows[0].get("fail_count") or 0) if rows else 0
    cur_lock = int(rows[0].get("lock_until_epoch") or 0) if rows else 0

    if cur_lock > now_epoch:
        return MAX_LOGIN_FAILS, cur_lock - now_epoch

    next_fails = cur_fails + 1
    lock_until = now_epoch + LOGIN_LOCK_SECONDS if next_fails >= MAX_LOGIN_FAILS else 0

    db.execute(
        """
        INSERT INTO auth_guards (scope_key, fail_count, lock_until_epoch, updated_at)
        VALUES (?, ?, ?, datetime('now'))
        ON CONFLICT(scope_key) DO UPDATE SET
            fail_count = excluded.fail_count,
            lock_until_epoch = excluded.lock_until_epoch,
            updated_at = datetime('now')
        """,
        (scope_key, next_fails, lock_until),
    )
    remaining = (lock_until - now_epoch) if lock_until > now_epoch else 0
    return next_fails, remaining


def _clear_login_guard(db, scope_key: str):
    _ensure_auth_guards_table(db)
    db.execute("DELETE FROM auth_guards WHERE scope_key = ?", (scope_key,))


def _ensure_settings_schema(db):
    if "settings_parkiran_cols" in _ENSURED_TABLES:
        return
    cols = {c.get("name") for c in db.query("PRAGMA table_info(settings)")}
    for col_name, col_def in (
        ("gate_color", "TEXT NOT NULL DEFAULT 'green'"),
        ("welcome_text", "TEXT NOT NULL DEFAULT 'Selamat Datang di MEJAPASS'"),
        ("parking_status", "TEXT NOT NULL DEFAULT 'Longgar'"),
        ("parking_slots", "INTEGER NOT NULL DEFAULT 0"),
        ("announcement", "TEXT NOT NULL DEFAULT 'Silakan masuk & scan QR di meja kosong.'"),
        ("ad_promo_id", "TEXT NOT NULL DEFAULT ''"),
    ):
        if col_name not in cols:
            db.execute(f"ALTER TABLE settings ADD COLUMN {col_name} {col_def}")
    _ENSURED_TABLES.add("settings_parkiran_cols")


def _ensure_tables_schema(db):
    if "tables_meta_cols" in _ENSURED_TABLES:
        return
    cols = {c.get("name") for c in db.query("PRAGMA table_info(tables)")}
    for col_name, col_def in (
        ("capacity", "INTEGER NOT NULL DEFAULT 4"),
        ("zone", "TEXT NOT NULL DEFAULT 'Indoor'"),
        ("note", "TEXT NOT NULL DEFAULT ''"),
    ):
        if col_name not in cols:
            db.execute(f"ALTER TABLE tables ADD COLUMN {col_name} {col_def}")
    _ENSURED_TABLES.add("tables_meta_cols")


def _ensure_menu_items_schema(db):
    if "menu_items_cemilan_migrated" in _ENSURED_TABLES:
        return

    cols = {c.get("name") for c in db.query("PRAGMA table_info(menu_items)")}
    for col_name, col_def in (
        ("is_bundle", "INTEGER NOT NULL DEFAULT 0"),
        ("description", "TEXT NOT NULL DEFAULT ''"),
        ("taste", "TEXT NOT NULL DEFAULT ''"),
        ("texture", "TEXT NOT NULL DEFAULT ''"),
        ("spice_level", "TEXT NOT NULL DEFAULT ''"),
    ):
        if col_name not in cols:
            db.execute(f"ALTER TABLE menu_items ADD COLUMN {col_name} {col_def}")

    # Bersihkan data lama yang masih memakai 'Snack' atau 'Bundle'
    db.execute("UPDATE menu_items SET category = 'Cemilan' WHERE LOWER(category) = 'snack'")
    db.execute("UPDATE menu_items SET category = 'Paket', is_bundle = 1 WHERE LOWER(category) = 'bundle'")

    sql_rows = db.query(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'menu_items' LIMIT 1"
    )
    table_sql = (sql_rows[0].get("sql") or "") if sql_rows else ""

    needs_rebuild = False
    if "CHECK" in table_sql.upper():
        upper_sql = table_sql.upper()
        if "'PAKET'" not in upper_sql or "'CEMILAN'" not in upper_sql or "'SNACK'" in upper_sql:
            needs_rebuild = True

    if needs_rebuild:
        try:
            db.execute("PRAGMA foreign_keys = OFF")
        except Exception:
            pass
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS menu_items_new (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                category TEXT NOT NULL CHECK (category IN ('Paket', 'Bundle', 'Makanan', 'Minuman', 'Cemilan')),
                price INTEGER NOT NULL CHECK (price >= 0),
                is_available INTEGER NOT NULL DEFAULT 1,
                is_bundle INTEGER NOT NULL DEFAULT 0,
                image_url TEXT NOT NULL DEFAULT '',
                description TEXT NOT NULL DEFAULT '',
                taste TEXT NOT NULL DEFAULT '',
                texture TEXT NOT NULL DEFAULT '',
                spice_level TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )
            """
        )
        db.execute(
            """
            INSERT INTO menu_items_new (
                id, name, category, price, is_available, is_bundle, image_url,
                description, taste, texture, spice_level, created_at
            )
            SELECT
                id,
                name,
                CASE
                    WHEN LOWER(category) = 'snack' THEN 'Cemilan'
                    WHEN LOWER(category) = 'bundle' THEN 'Paket'
                    ELSE category
                END,
                price,
                is_available,
                CASE WHEN LOWER(category) IN ('paket', 'bundle') THEN 1 ELSE COALESCE(is_bundle, 0) END,
                image_url,
                COALESCE(description, ''),
                COALESCE(taste, ''),
                COALESCE(texture, ''),
                COALESCE(spice_level, ''),
                COALESCE(created_at, datetime('now'))
            FROM menu_items
            """
        )
        db.execute("DROP TABLE menu_items")
        db.execute("ALTER TABLE menu_items_new RENAME TO menu_items")
        try:
            db.execute("PRAGMA foreign_keys = ON")
        except Exception:
            pass

    _ENSURED_TABLES.add("menu_items_cemilan_migrated")


def _ensure_menu_images_table(db):
    if "menu_images" in _ENSURED_TABLES:
        return
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS menu_images (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            menu_id INTEGER NOT NULL,
            image_url TEXT NOT NULL DEFAULT '',
            provider TEXT NOT NULL DEFAULT 'gdrive',
            is_primary INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (menu_id) REFERENCES menu_items(id) ON DELETE CASCADE
        )
        """
    )
    db.execute("CREATE INDEX IF NOT EXISTS idx_menu_images_menu_id ON menu_images(menu_id)")
    _ENSURED_TABLES.add("menu_images")


def _sync_primary_menu_image(db, menu_id: int, image_url: str):
    _ensure_menu_images_table(db)
    clean_url = (image_url or "").strip()
    if not clean_url:
        db.execute("DELETE FROM menu_images WHERE menu_id = ? AND is_primary = 1", (menu_id,))
        return

    provider = _detect_provider(clean_url)
    existing = db.query(
        "SELECT id FROM menu_images WHERE menu_id = ? AND is_primary = 1 LIMIT 1",
        (menu_id,),
    )
    if existing:
        db.execute(
            """
            UPDATE menu_images
            SET image_url = ?, provider = ?, updated_at = datetime('now')
            WHERE id = ?
            """,
            (clean_url, provider, existing[0]["id"]),
        )
    else:
        db.execute(
            """
            INSERT INTO menu_images (menu_id, image_url, provider, is_primary)
            VALUES (?, ?, ?, 1)
            """,
            (menu_id, clean_url, provider),
        )


def _ensure_waitlist_table(db):
    if "waitlist" in _ENSURED_TABLES:
        return
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS waitlist (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            customer_name TEXT NOT NULL,
            pax INTEGER NOT NULL DEFAULT 2,
            customer_wa TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'waiting',
            assigned_table INTEGER,
            created_at TEXT DEFAULT (datetime('now'))
        )
        """
    )
    _ENSURED_TABLES.add("waitlist")


def _ensure_table_sessions_schema(db):
    if "table_sessions" not in _ENSURED_TABLES:
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS table_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                table_number INTEGER NOT NULL,
                session_code TEXT NOT NULL UNIQUE,
                status TEXT NOT NULL DEFAULT 'open',
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                closed_at TEXT
            )
            """
        )
        db.execute(
            "CREATE INDEX IF NOT EXISTS idx_table_sessions_table_status ON table_sessions(table_number, status)"
        )
        _ENSURED_TABLES.add("table_sessions")

    if "orders_schema_cols" not in _ENSURED_TABLES:
        cols = db.query("PRAGMA table_info(orders)")
        col_names = {c.get("name") for c in cols}
        if "session_code" not in col_names:
            db.execute("ALTER TABLE orders ADD COLUMN session_code TEXT DEFAULT ''")
        if "device_token" not in col_names:
            db.execute("ALTER TABLE orders ADD COLUMN device_token TEXT DEFAULT ''")
        if "kitchen_status" not in col_names:
            db.execute("ALTER TABLE orders ADD COLUMN kitchen_status TEXT DEFAULT 'queued'")
        if "is_addon" not in col_names:
            db.execute("ALTER TABLE orders ADD COLUMN is_addon INTEGER DEFAULT 0")
        if "bill_mode" not in col_names:
            db.execute("ALTER TABLE orders ADD COLUMN bill_mode TEXT DEFAULT 'single'")
        _ENSURED_TABLES.add("orders_schema_cols")


def _ensure_promos_table(db):
    if "promos" in _ENSURED_TABLES:
        return
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS promos (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            badge TEXT NOT NULL DEFAULT 'PROMO',
            title TEXT NOT NULL,
            subtitle TEXT DEFAULT '',
            cta TEXT DEFAULT 'Lihat Paket →',
            target_category TEXT DEFAULT 'Paket',
            image_url TEXT DEFAULT '',
            is_active INTEGER DEFAULT 1,
            sort_order INTEGER DEFAULT 0,
            created_at TEXT DEFAULT (datetime('now'))
        )
        """
    )
    _ENSURED_TABLES.add("promos")


def _get_or_open_table_session(db, table_number: int, requested_code: str = "") -> dict:
    _ensure_table_sessions_schema(db)
    clean_req = (requested_code or "").strip().upper()

    if clean_req:
        rows = db.query(
            "SELECT * FROM table_sessions WHERE UPPER(session_code) = ? AND status = 'open' LIMIT 1",
            (clean_req,),
        )
        if rows:
            return rows[0]

    rows = db.query(
        "SELECT * FROM table_sessions WHERE table_number = ? AND status = 'open' ORDER BY id DESC LIMIT 1",
        (table_number,),
    )
    if rows:
        return rows[0]

    tbl_label = f"M{table_number:02d}"
    code = f"SES-{tbl_label}-{int(time.time()) % 10000}{random.randint(10, 99)}"
    session_id = db.execute(
        "INSERT INTO table_sessions (table_number, session_code, status) VALUES (?, ?, 'open')",
        (table_number, code),
    )
    created = db.query("SELECT * FROM table_sessions WHERE id = ?", (session_id,))
    if created:
        return created[0]
    return {"id": session_id, "table_number": table_number, "session_code": code, "status": "open"}


def _build_session_receipt_payload(db, session_row: dict) -> dict:
    session_code = session_row["session_code"]
    orders = db.query(
        "SELECT * FROM orders WHERE UPPER(session_code) = ? ORDER BY id ASC",
        (session_code.upper(),),
    )
    order_ids = [o["id"] for o in orders]
    items_by_order = {}
    if order_ids:
        placeholders = ",".join("?" for _ in order_ids)
        all_items = db.query(
            f"SELECT * FROM order_items WHERE order_id IN ({placeholders}) ORDER BY id ASC",
            tuple(order_ids),
        )
        for it in all_items:
            items_by_order.setdefault(it["order_id"], []).append(it)

    groups_map = {}
    grand_total = 0
    paid_total = 0
    unpaid_total = 0

    for o in orders:
        o["items"] = items_by_order.get(o["id"], [])
        name = (o.get("customer_name") or "Tamu").strip()
        key = name.lower() or "tamu"
        if key not in groups_map:
            groups_map[key] = {
                "customer_name": name,
                "orders": [],
                "items": [],
                "total": 0,
                "paid_total": 0,
                "unpaid_total": 0,
                "all_paid": True,
                "bill_modes": [],
            }
        g = groups_map[key]
        g["orders"].append({
            "id": o["id"],
            "invoice_code": o["invoice_code"],
            "bill_mode": o.get("bill_mode") or "single",
            "payment_method": o["payment_method"],
            "payment_status": o["payment_status"],
            "total_amount": o["total_amount"],
        })
        mode = (o.get("bill_mode") or "single").strip().lower()
        if mode not in g["bill_modes"]:
            g["bill_modes"].append(mode)

        amt = int(o.get("total_amount") or 0)
        g["total"] += amt
        grand_total += amt
        if o.get("payment_status") == "paid":
            g["paid_total"] += amt
            paid_total += amt
        else:
            g["unpaid_total"] += amt
            unpaid_total += amt
            g["all_paid"] = False

        for it in o["items"]:
            g["items"].append({
                "item_name": it["item_name"],
                "qty": int(it["qty"] or 1),
                "unit_price": int(it["unit_price"] or 0),
                "subtotal": int(it["qty"] or 1) * int(it["unit_price"] or 0),
                "note": it.get("note") or "",
                "invoice_code": o["invoice_code"],
            })

    return {
        "session": session_row,
        "orders": orders,
        "groups": list(groups_map.values()),
        "grand_total": grand_total,
        "paid_total": paid_total,
        "unpaid_total": unpaid_total,
        "all_settled": (len(orders) > 0 and unpaid_total == 0),
    }


def _get_settings(db) -> dict:
    _ensure_settings_schema(db)
    rows = db.query("SELECT * FROM settings WHERE id = 1")
    if rows:
        return rows[0]
    db.execute(
        """
        INSERT OR IGNORE INTO settings (
            id, store_name, wa_footer, admin_reg_token, force_takeaway,
            gate_color, welcome_text, parking_status, parking_slots, announcement, ad_promo_id
        ) VALUES (1, ?, ?, ?, 0, 'green', 'Selamat Datang di MEJAPASS', 'Longgar', 0, 'Silakan masuk & scan QR di meja kosong.', '')
        """,
        (
            "MEJAPASS Cafe & Eatery",
            "Terima kasih telah berkunjung ke MEJAPASS.",
            os.environ.get("ADMIN_REG_TOKEN", "MEJAPASS-2026"),
        ),
    )
    rows_after = db.query("SELECT * FROM settings WHERE id = 1")
    return rows_after[0] if rows_after else {}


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


# =============================================================================
# 2. AUTH
# =============================================================================

@api_bp.route("/auth/register", methods=["POST"])
def auth_register():
    data = request.get_json(silent=True) or {}
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""
    token = (data.get("token") or "").strip()
    role = (data.get("role") or "kasir").strip().lower()
    display_name = (data.get("display_name") or email.split("@")[0]).strip()

    if role not in ("kasir", "lapangan", "dapur"):
        role = "kasir"
    if not email or len(password) < 6:
        return jsonify({"error": "Email dan password (min. 6 karakter) wajib diisi"}), 400

    db = get_db()
    try:
        settings = _get_settings(db)
        valid_token = (os.environ.get("ADMIN_REG_TOKEN") or settings.get("admin_reg_token") or "").strip()
        if not valid_token or token != valid_token:
            return jsonify({"error": "Token rahasia tidak valid"}), 403
        if db.query("SELECT id FROM admins WHERE email = ?", (email,)):
            return jsonify({"error": "Email sudah terdaftar"}), 409

        effective_role = "owner" if email in _get_owner_emails() else role
        admin_id = db.execute(
            "INSERT INTO admins (email, display_name, password_hash, role) VALUES (?, ?, ?, ?)",
            (email, display_name or "Admin", generate_password_hash(password), effective_role),
        )
        rows = db.query("SELECT id, email, display_name, role FROM admins WHERE id = ? LIMIT 1", (admin_id,))
        created = rows[0] if rows else {"id": admin_id, "email": email, "display_name": display_name or "Admin", "role": effective_role}
        session["staff"] = {
            "id": created["id"],
            "email": created["email"],
            "display_name": (created.get("display_name") or email.split("@")[0]).strip(),
            "role": effective_role,
            "can_manage_settings": effective_role in PRIVILEGED_ROLES,
        }
        redirect_map = {"owner": "/admin", "kepala_admin": "/admin", "kasir": "/admin", "lapangan": "/lapangan", "dapur": "/dapur"}
        return jsonify({"id": created["id"], "email": email, "role": effective_role, "redirect": redirect_map.get(effective_role, "/admin")}), 201
    finally:
        db.close()


@api_bp.route("/auth/login", methods=["POST"])
def auth_login():
    data = request.get_json(silent=True) or {}
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""
    selected_role = (data.get("role") or "kasir").strip().lower()

    if not email or not password:
        return jsonify({"error": "Email dan password wajib diisi"}), 400

    guard_key = _login_guard_key(email)
    db = get_db()
    try:
        remaining = _check_login_lock(db, guard_key)
        if remaining > 0:
            return jsonify({
                "error": f"Terlalu banyak percobaan gagal (3x). Login dikunci {remaining} detik.",
                "retry_after": remaining,
            }), 429

        rows = db.query("SELECT * FROM admins WHERE email = ? LIMIT 1", (email,))
        if not rows:
            fails, rem = _record_login_failure(db, guard_key)
            if rem > 0:
                return jsonify({
                    "error": f"Terlalu banyak percobaan gagal (3x). Login dikunci {rem} detik.",
                    "retry_after": rem,
                }), 429
            sisa = max(0, MAX_LOGIN_FAILS - fails)
            return jsonify({"error": f"Email atau password salah. Sisa percobaan: {sisa}x."}), 401

        user = rows[0]
        if not check_password_hash(user["password_hash"], password):
            fails, rem = _record_login_failure(db, guard_key)
            if rem > 0:
                return jsonify({
                    "error": f"Terlalu banyak percobaan gagal (3x). Login dikunci {rem} detik.",
                    "retry_after": rem,
                }), 429
            sisa = max(0, MAX_LOGIN_FAILS - fails)
            return jsonify({"error": f"Email atau password salah. Sisa percobaan: {sisa}x."}), 401

        db_role = (user.get("role") or "kasir").strip().lower()
        effective_role = "owner" if (email in _get_owner_emails() and db_role not in PRIVILEGED_ROLES) else db_role
        display_name = (user.get("display_name") or email.split("@")[0]).strip()

        if effective_role not in PRIVILEGED_ROLES and selected_role in ("kasir", "lapangan", "dapur") and effective_role != selected_role:
            return jsonify({"error": f"Akun ini terdaftar sebagai {effective_role.upper()}, bukan {selected_role.upper()}."}), 403

        _clear_login_guard(db, guard_key)
        session["staff"] = {
            "id": user["id"],
            "email": user["email"],
            "display_name": display_name,
            "role": effective_role,
            "can_manage_settings": effective_role in PRIVILEGED_ROLES,
        }
        redirect_map = {"owner": "/admin", "kepala_admin": "/admin", "kasir": "/admin", "lapangan": "/lapangan", "dapur": "/dapur"}
        target_redirect = redirect_map.get(effective_role, "/admin")
        if effective_role in PRIVILEGED_ROLES and selected_role in ("admin", "kasir", "lapangan", "dapur"):
            target_redirect = "/admin" if selected_role in ("admin", "kasir") else f"/{selected_role}"

        return jsonify({"email": user["email"], "name": display_name, "role": effective_role, "redirect": target_redirect})
    finally:
        db.close()


@api_bp.route("/auth/logout", methods=["POST"])
def auth_logout():
    session.pop("staff", None)
    return jsonify({"ok": True})


@api_bp.route("/auth/me", methods=["GET"])
def auth_me():
    staff = session.get("staff")
    return jsonify({"authenticated": bool(staff), "staff": staff or None})


# =============================================================================
# 3. GATE, TABLES & SETTINGS
# =============================================================================

@api_bp.route("/gate-status", methods=["GET"])
def gate_status():
    db = get_db()
    try:
        settings = _get_settings(db)
        tables = db.query("SELECT * FROM tables ORDER BY table_number ASC")
        empty_tables = [t for t in tables if t["status"] == "empty"]
        force_takeaway = bool(settings.get("force_takeaway", 0))
        gate_color = (settings.get("gate_color") or "green").strip().lower()
        can_dine_in = (gate_color != "red") and (not force_takeaway) and (len(empty_tables) > 0)
        return jsonify({
            "can_dine_in": can_dine_in,
            "gate_color": "red" if not can_dine_in else "green",
            "badge": "HIJAU" if can_dine_in else "MERAH",
            "mode_label": "Bisa Makan di Tempat" if can_dine_in else "Hanya Menerima Take Away",
            "force_takeaway": force_takeaway,
            "empty_count": len(empty_tables),
            "total_tables": len(tables),
            "parking_status": settings.get("parking_status") or ("Longgar" if can_dine_in else "Penuh"),
            "parking_slots": int(settings.get("parking_slots") or 0),
            "welcome_text": settings.get("welcome_text") or "Selamat Datang di MEJAPASS",
            "announcement": settings.get("announcement") or "",
            "ad_promo_id": settings.get("ad_promo_id") or "",
            "store_name": settings.get("store_name", "MEJAPASS"),
            "wa_footer": settings.get("wa_footer", ""),
        })
    finally:
        db.close()


@api_bp.route("/tables", methods=["GET"])
def list_tables():
    db = get_db()
    try:
        _ensure_tables_schema(db)
        tables = db.query("SELECT * FROM tables ORDER BY table_number ASC")
        return jsonify({"tables": tables})
    finally:
        db.close()


@api_bp.route("/tables/<int:table_no>/active-session", methods=["GET"])
def get_table_active_session(table_no: int):
    if not (1 <= table_no <= MAX_TABLE_NUMBER):
        return jsonify({"error": "Nomor meja di luar rentang 1-30"}), 400

    req_session = (request.args.get("session") or "").strip().upper()
    db = get_db()
    try:
        _ensure_table_sessions_schema(db)
        if req_session:
            rows = db.query(
                "SELECT * FROM table_sessions WHERE table_number = ? AND UPPER(session_code) = ? AND status = 'open' LIMIT 1",
                (table_no, req_session),
            )
        else:
            rows = db.query(
                "SELECT * FROM table_sessions WHERE table_number = ? AND status = 'open' ORDER BY id DESC LIMIT 1",
                (table_no,),
            )

        if not rows:
            return jsonify({"session": None, "orders": [], "groups": [], "grand_total": 0, "paid_total": 0, "unpaid_total": 0, "all_settled": False})

        return jsonify(_build_session_receipt_payload(db, rows[0]))
    finally:
        db.close()


@api_bp.route("/sessions/<session_code>/receipt", methods=["GET"])
def get_session_receipt(session_code: str):
    clean_code = (session_code or "").strip().upper()
    if not clean_code:
        return jsonify({"error": "Kode sesi wajib diisi"}), 400

    db = get_db()
    try:
        _ensure_table_sessions_schema(db)
        rows = db.query("SELECT * FROM table_sessions WHERE UPPER(session_code) = ? LIMIT 1", (clean_code,))
        if not rows:
            return jsonify({"error": "Sesi meja tidak ditemukan"}), 404
        return jsonify(_build_session_receipt_payload(db, rows[0]))
    finally:
        db.close()


@api_bp.route("/tables/<int:table_no>/status", methods=["PATCH"])
@staff_api_required(STAFF_ROLES)
def update_table_status(table_no: int):
    if not (1 <= table_no <= MAX_TABLE_NUMBER):
        return jsonify({"error": "Nomor meja di luar rentang 1-30"}), 400
    data = request.get_json(silent=True) or {}
    db = get_db()
    try:
        _ensure_tables_schema(db)
        _ensure_table_sessions_schema(db)
        rows = db.query("SELECT * FROM tables WHERE table_number = ?", (table_no,))
        if not rows:
            return jsonify({"error": "Meja tidak ditemukan"}), 404
        cur = rows[0]

        new_status = (data.get("status") or cur.get("status") or "empty").strip().lower()
        if new_status not in ("empty", "occupied", "pending", "cleaning", "inactive"):
            return jsonify({"error": "Status meja tidak valid"}), 400

        capacity, err = _parse_int_field(data, "capacity", int(cur.get("capacity") or 4))
        if err or capacity < 1:
            return jsonify({"error": "Kapasitas kursi harus berupa angka >= 1"}), 400
        zone = (data["zone"] if "zone" in data else (cur.get("zone") or "Indoor")).strip() or "Indoor"
        note = (data["note"] if "note" in data else (cur.get("note") or "")).strip()

        db.execute(
            "UPDATE tables SET status = ?, capacity = ?, zone = ?, note = ?, updated_at = datetime('now') WHERE table_number = ?",
            (new_status, capacity, zone, note, table_no),
        )
        if new_status in ("empty", "cleaning", "inactive") or bool(data.get("reset_session")):
            db.execute(
                "UPDATE table_sessions SET status = 'closed', closed_at = datetime('now') WHERE table_number = ? AND status = 'open'",
                (table_no,),
            )
        updated = db.query("SELECT * FROM tables WHERE table_number = ?", (table_no,))[0]
        return jsonify({"table": updated})
    finally:
        db.close()


@api_bp.route("/tables/reset", methods=["POST"])
@staff_api_required(STAFF_ROLES)
def reset_all_tables():
    db = get_db()
    try:
        _ensure_table_sessions_schema(db)
        db.execute("UPDATE tables SET status = 'empty', updated_at = datetime('now')")
        db.execute("UPDATE table_sessions SET status = 'closed', closed_at = datetime('now') WHERE status = 'open'")
        tables = db.query("SELECT * FROM tables ORDER BY table_number ASC")
        return jsonify({"message": "Semua meja direset ke empty", "tables": tables})
    finally:
        db.close()


@api_bp.route("/settings", methods=["GET", "PATCH"])
def manage_settings():
    db = get_db()
    try:
        cur = _get_settings(db)
        if request.method == "GET":
            return jsonify({"settings": cur})

        staff = session.get("staff") or {}
        role = (staff.get("role") or "").strip().lower()
        if not staff.get("id"):
            return jsonify({"error": "Sesi staf tidak ditemukan."}), 401
        if role not in ("kasir", "kepala_admin", "owner"):
            return jsonify({"error": "Akses ditolak untuk peran ini."}), 403

        data = request.get_json(silent=True) or {}
        store_name = (data["store_name"] if "store_name" in data else (cur.get("store_name") or "MEJAPASS")).strip()
        wa_footer = (data["wa_footer"] if "wa_footer" in data else (cur.get("wa_footer") or "")).strip()
        admin_reg_token = (data["admin_reg_token"] if "admin_reg_token" in data else (cur.get("admin_reg_token") or "")).strip()
        force_takeaway = (1 if data["force_takeaway"] else 0) if "force_takeaway" in data else int(cur.get("force_takeaway") or 0)

        gate_color = (data.get("gate_color") or cur.get("gate_color") or "green").strip().lower()
        if gate_color not in ("green", "red"):
            gate_color = "green"
        welcome_text = (data["welcome_text"] if "welcome_text" in data else (cur.get("welcome_text") or "")).strip()
        parking_status = (data["parking_status"] if "parking_status" in data else (cur.get("parking_status") or "Longgar")).strip()
        parking_slots, err = _parse_int_field(data, "parking_slots", int(cur.get("parking_slots") or 0))
        if err:
            return jsonify({"error": err}), 400
        announcement = (data["announcement"] if "announcement" in data else (cur.get("announcement") or "")).strip()
        ad_promo_id = str(data["ad_promo_id"] if "ad_promo_id" in data else (cur.get("ad_promo_id") or "")).strip()

        if gate_color == "red" and "force_takeaway" not in data:
            force_takeaway = 1
        elif gate_color == "green" and "force_takeaway" not in data:
            force_takeaway = 0

        db.execute(
            """
            UPDATE settings
            SET store_name = ?, wa_footer = ?, admin_reg_token = ?, force_takeaway = ?,
                gate_color = ?, welcome_text = ?, parking_status = ?, parking_slots = ?,
                announcement = ?, ad_promo_id = ?
            WHERE id = 1
            """,
            (
                store_name, wa_footer, admin_reg_token, force_takeaway,
                gate_color, welcome_text, parking_status, parking_slots,
                announcement, ad_promo_id,
            ),
        )
        return jsonify({"settings": _get_settings(db)})
    finally:
        db.close()


# =============================================================================
# 4. MENUS
# =============================================================================

@api_bp.route("/menus", methods=["GET"])
def list_menus():
    category = (request.args.get("category") or "").strip()
    search = (request.args.get("q") or "").strip().lower()
    only_available = request.args.get("available") == "1"
    min_price = request.args.get("min_price", type=int)
    max_price = request.args.get("max_price", type=int)
    sort_mode = (request.args.get("sort") or "").strip().lower()

    db = get_db()
    try:
        _ensure_menu_items_schema(db)
        _ensure_menu_images_table(db)
        rows = db.query(
            """
            SELECT
                m.id, m.name, m.category, m.price, m.is_available,
                COALESCE(m.is_bundle, CASE WHEN LOWER(m.category) IN ('paket', 'bundle') THEN 1 ELSE 0 END) AS is_bundle,
                COALESCE(
                    NULLIF((
                        SELECT mi.image_url FROM menu_images mi
                        WHERE mi.menu_id = m.id AND mi.is_primary = 1
                        ORDER BY mi.id DESC LIMIT 1
                    ), ''),
                    m.image_url, ''
                ) AS image_url,
                COALESCE((
                    SELECT mi.provider FROM menu_images mi
                    WHERE mi.menu_id = m.id AND mi.is_primary = 1
                    ORDER BY mi.id DESC LIMIT 1
                ), '') AS image_provider,
                COALESCE(m.description, '') AS description,
                COALESCE(m.taste, '') AS taste,
                COALESCE(m.texture, '') AS texture,
                COALESCE(m.spice_level, '') AS spice_level,
                m.created_at
            FROM menu_items m
            ORDER BY m.id ASC
            """
        )
        if category and category.lower() != "semua":
            target_cat = _normalize_input_category(category).lower()
            rows = [
                r for r in rows
                if (r["category"] or "").lower() == target_cat
                or (target_cat == "paket" and ((r["category"] or "").lower() == "bundle" or int(r.get("is_bundle") or 0) == 1))
            ]
        if only_available:
            rows = [r for r in rows if int(r["is_available"]) == 1]
        if search:
            rows = [r for r in rows if search in (r["name"] or "").lower()]
        if min_price is not None:
            rows = [r for r in rows if int(r.get("price") or 0) >= min_price]
        if max_price is not None:
            rows = [r for r in rows if int(r.get("price") or 0) <= max_price]
        if sort_mode == "price_asc":
            rows.sort(key=lambda r: int(r.get("price") or 0))
        elif sort_mode == "price_desc":
            rows.sort(key=lambda r: int(r.get("price") or 0), reverse=True)
        return jsonify({"menus": rows})
    finally:
        db.close()


@api_bp.route("/menus", methods=["POST"])
@staff_api_required(["kasir", "kepala_admin", "owner"])
def create_menu():
    data = request.get_json(silent=True) or {}
    name = (data.get("name") or "").strip()
    category = _normalize_input_category(data.get("category") or "Makanan")
    try:
        price = int(data.get("price") if data.get("price") is not None else -1)
    except (TypeError, ValueError):
        return jsonify({"error": "Harga menu harus berupa angka"}), 400

    is_available = _parse_active_flag(data.get("is_available"), 1)
    is_bundle = _parse_active_flag(data.get("is_bundle"), default=1 if category.lower() in ("paket", "bundle") else 0)
    raw_img = data.get("image_url") if data.get("image_url") is not None else data.get("drive_url", "")
    image_url = normalize_drive_url(raw_img or "")

    if not name or price < 0 or category not in VALID_MENU_CATEGORIES:
        return jsonify({"error": "Data menu tidak valid"}), 400

    db_category = _to_db_category(category)
    db = get_db()
    try:
        _ensure_menu_items_schema(db)
        _ensure_menu_images_table(db)
        new_id = db.execute(
            """
            INSERT INTO menu_items (
                name, category, price, is_available, is_bundle, image_url,
                description, taste, texture, spice_level, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
            """,
            (
                name, db_category, price, is_available, is_bundle, image_url,
                (data.get("description") or "").strip(),
                (data.get("taste") or "").strip(),
                (data.get("texture") or "").strip(),
                (data.get("spice_level") or "").strip(),
            ),
        )
        rows = db.query("SELECT id FROM menu_items WHERE id = ?", (new_id,)) if new_id else []
        if not rows:
            rows = db.query("SELECT id FROM menu_items WHERE name = ? AND category = ? ORDER BY id DESC LIMIT 1", (name, db_category))
        menu_id = rows[0]["id"]
        _sync_primary_menu_image(db, menu_id, image_url)
        item = db.query("SELECT * FROM menu_items WHERE id = ?", (menu_id,))[0]
        return jsonify({"menu": item}), 201
    finally:
        db.close()


@api_bp.route("/menus/<int:menu_id>", methods=["PATCH"])
@staff_api_required(["kasir", "kepala_admin", "owner"])
def update_menu(menu_id: int):
    data = request.get_json(silent=True) or {}
    db = get_db()
    try:
        _ensure_menu_items_schema(db)
        _ensure_menu_images_table(db)
        rows = db.query("SELECT * FROM menu_items WHERE id = ?", (menu_id,))
        if not rows:
            return jsonify({"error": "Menu tidak ditemukan"}), 404
        cur = rows[0]

        name = (data["name"] if "name" in data else (cur.get("name") or "")).strip()
        if not name:
            return jsonify({"error": "Nama menu wajib diisi"}), 400

        raw_cat = data["category"] if "category" in data else (cur.get("category") or "Makanan")
        category = _normalize_input_category(raw_cat)
        if category not in VALID_MENU_CATEGORIES:
            return jsonify({"error": "Kategori menu tidak valid"}), 400

        price, err = _parse_int_field(data, "price", int(cur.get("price") or 0))
        if err or price < 0:
            return jsonify({"error": "Harga menu harus berupa angka >= 0"}), 400

        is_available = (
            _parse_active_flag(data["is_available"], int(cur.get("is_available") or 0))
            if "is_available" in data else int(cur.get("is_available") or 0)
        )

        db_category = _to_db_category(category)
        category_changed = ("category" in data) and (db_category != (cur.get("category") or ""))
        if "is_bundle" in data:
            is_bundle = _parse_active_flag(data["is_bundle"], 0)
        elif category_changed:
            is_bundle = 1 if db_category == "Paket" else 0
        else:
            is_bundle = int(cur.get("is_bundle") or (1 if db_category == "Paket" else 0))

        raw_img = (
            data["image_url"] if "image_url" in data
            else (data["drive_url"] if "drive_url" in data else (cur.get("image_url") or ""))
        )
        image_url = normalize_drive_url(raw_img or "")

        db.execute(
            """
            UPDATE menu_items
            SET name = ?, category = ?, price = ?, is_available = ?, is_bundle = ?, image_url = ?,
                description = ?, taste = ?, texture = ?, spice_level = ?
            WHERE id = ?
            """,
            (
                name, db_category, price, is_available, is_bundle, image_url,
                (data["description"] if "description" in data else (cur.get("description") or "")).strip(),
                (data["taste"] if "taste" in data else (cur.get("taste") or "")).strip(),
                (data["texture"] if "texture" in data else (cur.get("texture") or "")).strip(),
                (data["spice_level"] if "spice_level" in data else (cur.get("spice_level") or "")).strip(),
                menu_id,
            ),
        )
        _sync_primary_menu_image(db, menu_id, image_url)
        updated = db.query("SELECT * FROM menu_items WHERE id = ?", (menu_id,))[0]
        return jsonify({"menu": updated})
    finally:
        db.close()


@api_bp.route("/menus/<int:menu_id>", methods=["DELETE"])
@staff_api_required(["kasir", "kepala_admin", "owner"])
def delete_menu(menu_id: int):
    db = get_db()
    try:
        if not db.query("SELECT id FROM menu_items WHERE id = ?", (menu_id,)):
            return jsonify({"error": "Menu tidak ditemukan"}), 404
        db.execute("DELETE FROM menu_images WHERE menu_id = ?", (menu_id,))
        db.execute("DELETE FROM menu_items WHERE id = ?", (menu_id,))
        return jsonify({"deleted": True, "id": menu_id})
    finally:
        db.close()


# =============================================================================
# 5. ORDERS & KITCHEN
# =============================================================================

@api_bp.route("/orders", methods=["GET"])
def list_orders():
    status_filter = (request.args.get("payment_status") or "").strip().lower()
    kitchen_only = request.args.get("kitchen") == "1"
    db = get_db()
    try:
        _ensure_table_sessions_schema(db)
        orders = db.query("SELECT * FROM orders ORDER BY id DESC")
        if status_filter in ("pending", "paid"):
            orders = [o for o in orders if o["payment_status"] == status_filter]
        if kitchen_only:
            orders = [o for o in orders if o["payment_status"] == "paid"]

        items_by_order = {}
        for it in db.query("SELECT * FROM order_items ORDER BY id ASC"):
            items_by_order.setdefault(it["order_id"], []).append(it)
        for o in orders:
            o["items"] = items_by_order.get(o["id"], [])
        return jsonify({"orders": orders})
    finally:
        db.close()


@api_bp.route("/orders", methods=["POST"])
def create_order():
    data = request.get_json(silent=True) or {}
    customer_name = (data.get("customer_name") or "").strip()
    customer_wa = (data.get("customer_wa") or "").strip()
    order_type = (data.get("order_type") or "dine_in").strip().lower()
    bill_mode = (data.get("bill_mode") or "single").strip().lower()
    device_token = (data.get("device_token") or "").strip()[:120]
    payment_method = (data.get("payment_method") or "qris").strip().lower()
    requested_session_code = (data.get("session_code") or "").strip().upper()
    raw_table = data.get("table_number")
    table_number = int(raw_table) if raw_table not in (None, "") else None
    items = data.get("items") or []

    if table_number is not None and not (1 <= table_number <= MAX_TABLE_NUMBER):
        return jsonify({"error": f"Nomor meja harus berada di rentang 1-{MAX_TABLE_NUMBER}"}), 400
    if not customer_name or not items:
        return jsonify({"error": "Nama pelanggan dan item pesanan wajib diisi"}), 400
    if order_type not in ("dine_in", "take_away", "kasir"):
        order_type = "dine_in"
    if bill_mode not in ("single", "split"):
        bill_mode = "single"
    if payment_method not in ("qris", "kasir", "cash"):
        payment_method = "qris"

    db = get_db()
    try:
        _ensure_table_sessions_schema(db)
        is_addon = 0
        session_code = ""
        if table_number is not None and order_type == "dine_in":
            sess = _get_or_open_table_session(db, table_number, requested_session_code)
            session_code = sess["session_code"]
            existing_orders = db.query(
                "SELECT id, bill_mode, device_token FROM orders WHERE UPPER(session_code) = ? ORDER BY id ASC",
                (session_code.upper(),),
            )
            if existing_orders:
                is_addon = 1
                existing_mode = (existing_orders[0].get("bill_mode") or "single").strip().lower()
                owner_device = (existing_orders[0].get("device_token") or "").strip()
                if existing_mode == "single" and owner_device and device_token and owner_device != device_token:
                    return jsonify({"error": "Meja ini sedang memakai Single Bill (1 HP). Minta kasir mengaktifkan Split Bill."}), 409

        computed_total = 0
        clean_items = []
        for it in items:
            item_name = (it.get("item_name") or it.get("name") or "").strip()
            qty = int(it.get("qty") or 1)
            unit_price = int(it.get("unit_price") if "unit_price" in it else (it.get("price") or 0))
            if not item_name or qty <= 0 or unit_price < 0:
                continue
            computed_total += qty * unit_price
            clean_items.append({
                "menu_id": it.get("menu_id"),
                "item_name": item_name,
                "unit_price": unit_price,
                "qty": qty,
                "note": (it.get("note") or "").strip(),
                "split_person": (it.get("split_person") or "").strip() or customer_name,
            })
        if not clean_items:
            return jsonify({"error": "Daftar item pesanan tidak valid"}), 400

        suffix = f"{int(time.time()) % 10000}{random.randint(10, 99)}"
        unique_tag = uuid.uuid4().hex[:6].upper()
        invoice_code = f"INV-{suffix}-{unique_tag}"
        barcode_code = f"MP-{suffix}-{unique_tag}"
        payment_status = "paid" if payment_method == "qris" else "pending"

        order_id = db.execute(
            """
            INSERT INTO orders (
                invoice_code, barcode_code, session_code, device_token, table_number, order_type, bill_mode,
                customer_name, customer_wa, payment_method, payment_status,
                kitchen_status, is_addon, total_amount
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)
            """,
            (
                invoice_code, barcode_code, session_code, device_token, table_number, order_type, bill_mode,
                customer_name, customer_wa, payment_method, payment_status, is_addon, computed_total,
            ),
        )
        for ci in clean_items:
            db.execute(
                """
                INSERT INTO order_items (
                    order_id, menu_id, item_name, unit_price, qty, note, split_person, is_addon
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    order_id, ci["menu_id"], ci["item_name"], ci["unit_price"],
                    ci["qty"], ci["note"], ci["split_person"], is_addon,
                ),
            )
        if table_number is not None and order_type == "dine_in":
            db.execute(
                "UPDATE tables SET status = 'occupied', updated_at = datetime('now') WHERE table_number = ?",
                (table_number,),
            )

        created = db.query("SELECT * FROM orders WHERE id = ?", (order_id,))[0]
        created["items"] = db.query("SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC", (order_id,))
        return jsonify({"order": created}), 201
    finally:
        db.close()


@api_bp.route("/orders/confirm-payment", methods=["POST"])
@staff_api_required(["kasir", "kepala_admin", "owner"])
def confirm_order_payment():
    data = request.get_json(silent=True) or {}
    code = (data.get("code") or data.get("barcode_code") or data.get("invoice_code") or "").strip().upper()
    raw_order_id = data.get("order_id")
    db = get_db()
    try:
        if raw_order_id not in (None, ""):
            try:
                order_id = int(raw_order_id)
            except (TypeError, ValueError):
                return jsonify({"error": "order_id tidak valid"}), 400
            rows = db.query("SELECT * FROM orders WHERE id = ?", (order_id,))
        elif code:
            rows = db.query(
                "SELECT * FROM orders WHERE UPPER(barcode_code) = ? OR UPPER(invoice_code) = ? OR UPPER(session_code) = ? ORDER BY id DESC LIMIT 1",
                (code, code, code),
            )
        else:
            return jsonify({"error": "Kode barcode/invoice atau order_id wajib dikirim"}), 400
        if not rows:
            return jsonify({"error": "Pesanan tidak ditemukan"}), 404

        target = rows[0]
        db.execute(
            "UPDATE orders SET payment_status = 'paid', kitchen_status = CASE WHEN kitchen_status = 'done' THEN 'queued' ELSE kitchen_status END WHERE id = ?",
            (target["id"],),
        )
        updated = db.query("SELECT * FROM orders WHERE id = ?", (target["id"],))[0]
        updated["items"] = db.query("SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC", (target["id"],))
        return jsonify({"order": updated})
    finally:
        db.close()


@api_bp.route("/orders/<int:order_id>/kitchen-status", methods=["PATCH"])
@staff_api_required(["dapur", "kasir", "kepala_admin", "owner"])
def update_kitchen_status(order_id: int):
    data = request.get_json(silent=True) or {}
    kitchen_status = (data.get("kitchen_status") or "").strip().lower()
    if kitchen_status not in ("queued", "cooking", "done"):
        return jsonify({"error": "Status dapur tidak valid"}), 400
    db = get_db()
    try:
        if not db.query("SELECT id FROM orders WHERE id = ?", (order_id,)):
            return jsonify({"error": "Pesanan tidak ditemukan"}), 404
        db.execute("UPDATE orders SET kitchen_status = ? WHERE id = ?", (kitchen_status, order_id))
        updated = db.query("SELECT * FROM orders WHERE id = ?", (order_id,))[0]
        updated["items"] = db.query("SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC", (order_id,))
        return jsonify({"order": updated})
    finally:
        db.close()


# =============================================================================
# 6. WAITLIST
# =============================================================================

@api_bp.route("/waitlist", methods=["GET"])
def list_waitlist():
    db = get_db()
    try:
        _ensure_waitlist_table(db)
        return jsonify({"waitlist": db.query("SELECT * FROM waitlist WHERE status = 'waiting' ORDER BY id ASC")})
    finally:
        db.close()


@api_bp.route("/waitlist", methods=["POST"])
@staff_api_required(STAFF_ROLES)
def add_waitlist():
    data = request.get_json(silent=True) or {}
    customer_name = (data.get("customer_name") or "").strip()
    pax, err = _parse_int_field(data, "pax", 2)
    if err or pax <= 0:
        return jsonify({"error": "Nama tamu dan jumlah orang wajib diisi"}), 400
    customer_wa = (data.get("customer_wa") or "").strip()
    if not customer_name:
        return jsonify({"error": "Nama tamu dan jumlah orang wajib diisi"}), 400
    db = get_db()
    try:
        _ensure_waitlist_table(db)
        new_id = db.execute(
            "INSERT INTO waitlist (customer_name, pax, customer_wa, status) VALUES (?, ?, ?, 'waiting')",
            (customer_name, pax, customer_wa),
        )
        entry = db.query("SELECT * FROM waitlist WHERE id = ?", (new_id,))[0]
        return jsonify({"entry": entry}), 201
    finally:
        db.close()


@api_bp.route("/waitlist/<int:wl_id>/assign", methods=["POST"])
@staff_api_required(STAFF_ROLES)
def assign_waitlist(wl_id: int):
    data = request.get_json(silent=True) or {}
    req_table = data.get("table_number")
    db = get_db()
    try:
        _ensure_waitlist_table(db)
        if not db.query("SELECT id FROM waitlist WHERE id = ? AND status = 'waiting'", (wl_id,)):
            return jsonify({"error": "Antrean waiting list tidak ditemukan"}), 404
        t_rows = (
            db.query("SELECT * FROM tables WHERE table_number = ? AND status = 'empty'", (int(req_table),))
            if req_table is not None
            else db.query("SELECT * FROM tables WHERE status = 'empty' ORDER BY table_number ASC LIMIT 1")
        )
        if not t_rows:
            return jsonify({"error": "Tidak ada meja kosong yang tersedia"}), 400
        chosen_table = t_rows[0]["table_number"]
        db.execute("UPDATE tables SET status = 'occupied', updated_at = datetime('now') WHERE table_number = ?", (chosen_table,))
        db.execute("UPDATE waitlist SET status = 'seated', assigned_table = ? WHERE id = ?", (chosen_table, wl_id))
        return jsonify({"assigned_table": chosen_table, "waitlist_id": wl_id})
    finally:
        db.close()


@api_bp.route("/waitlist/<int:wl_id>/cancel", methods=["POST"])
@staff_api_required(STAFF_ROLES)
def cancel_waitlist(wl_id: int):
    db = get_db()
    try:
        _ensure_waitlist_table(db)
        db.execute("UPDATE waitlist SET status = 'cancelled' WHERE id = ?", (wl_id,))
        return jsonify({"cancelled": True, "id": wl_id})
    finally:
        db.close()


# =============================================================================
# 7. PROMOS
# =============================================================================

@api_bp.route("/promos", methods=["GET"])
def list_public_promos():
    db = get_db()
    try:
        _ensure_promos_table(db)
        rows = db.query(
            """
            SELECT id, badge, title, subtitle, cta, target_category, image_url, is_active, sort_order, created_at
            FROM promos WHERE is_active = 1 ORDER BY sort_order ASC, id DESC
            """
        )
        for r in rows:
            r["image_url"] = normalize_drive_url(r.get("image_url") or "")
        return jsonify({"promos": rows})
    finally:
        db.close()


@api_bp.route("/admin/promos", methods=["GET", "POST"])
@staff_api_required(["kasir", "kepala_admin", "owner"])
def admin_promos():
    db = get_db()
    try:
        _ensure_promos_table(db)
        if request.method == "GET":
            rows = db.query("SELECT * FROM promos ORDER BY sort_order ASC, id DESC")
            for r in rows:
                r["image_url"] = normalize_drive_url(r.get("image_url") or "")
            return jsonify({"promos": rows})

        data = request.get_json(silent=True) or {}
        title = (data.get("title") or "").strip()
        if not title:
            return jsonify({"error": "Judul promo wajib diisi"}), 400
        sort_order, err = _parse_int_field(data, "sort_order", 0)
        if err:
            return jsonify({"error": err}), 400
        new_id = db.execute(
            """
            INSERT INTO promos (badge, title, subtitle, cta, target_category, image_url, is_active, sort_order)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                (data.get("badge") or "PROMO").strip(),
                title,
                (data.get("subtitle") or "").strip(),
                (data.get("cta") or "Lihat Paket →").strip(),
                _normalize_input_category(data.get("target_category") or "Paket"),
                normalize_drive_url(data.get("image_url") or ""),
                _parse_active_flag(data.get("is_active"), 1),
                sort_order,
            ),
        )
        promo = db.query("SELECT * FROM promos WHERE id = ?", (new_id,))[0]
        return jsonify({"promo": promo}), 201
    finally:
        db.close()


@api_bp.route("/admin/promos/<int:promo_id>", methods=["PATCH", "DELETE"])
@staff_api_required(["kasir", "kepala_admin", "owner"])
def admin_promo_detail(promo_id: int):
    db = get_db()
    try:
        _ensure_promos_table(db)
        rows = db.query("SELECT * FROM promos WHERE id = ?", (promo_id,))
        if not rows:
            return jsonify({"error": "Promo tidak ditemukan"}), 404
        if request.method == "DELETE":
            db.execute("DELETE FROM promos WHERE id = ?", (promo_id,))
            return jsonify({"deleted": True, "id": promo_id})

        cur = rows[0]
        data = request.get_json(silent=True) or {}
        sort_order, err = _parse_int_field(data, "sort_order", int(cur.get("sort_order") or 0))
        if err:
            return jsonify({"error": err}), 400
        db.execute(
            """
            UPDATE promos
            SET badge = ?, title = ?, subtitle = ?, cta = ?, target_category = ?,
                image_url = ?, is_active = ?, sort_order = ?
            WHERE id = ?
            """,
            (
                (data["badge"] if "badge" in data else cur["badge"]).strip(),
                (data["title"] if "title" in data else cur["title"]).strip(),
                (data["subtitle"] if "subtitle" in data else (cur.get("subtitle") or "")).strip(),
                (data["cta"] if "cta" in data else (cur.get("cta") or "Lihat Paket →")).strip(),
                _normalize_input_category(data["target_category"] if "target_category" in data else (cur.get("target_category") or "Paket")),
                normalize_drive_url(data["image_url"] if "image_url" in data else (cur.get("image_url") or "")),
                _parse_active_flag(data["is_active"], int(cur.get("is_active") or 0)) if "is_active" in data else int(cur.get("is_active") or 0),
                sort_order,
                promo_id,
            ),
        )
        updated = db.query("SELECT * FROM promos WHERE id = ?", (promo_id,))[0]
        return jsonify({"promo": updated})
    finally:
        db.close()