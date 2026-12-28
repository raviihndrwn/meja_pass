import os
import re
import time
import random
from functools import wraps
from flask import Blueprint, request, jsonify, session
from werkzeug.security import generate_password_hash, check_password_hash
from db import get_db

api_bp = Blueprint("api", __name__, url_prefix="/api")

VALID_MENU_CATEGORIES = ("Makanan", "Minuman", "Cemilan", "Snack")
MAX_TABLE_NUMBER = 30
PRIVILEGED_ROLES = {"owner", "kepala_admin"}
_ENSURED_TABLES = set()


def _to_db_category(category: str) -> str:
    clean = (category or "Makanan").strip()
    if clean.lower() == "cemilan":
        return "Snack"
    return clean


def normalize_drive_url(url: str) -> str:
    raw = (url or "").strip()
    if not raw:
        return ""
    match = re.search(r"/file/d/([a-zA-Z0-9_-]+)", raw) or re.search(r"[?&]id=([a-zA-Z0-9_-]+)", raw)
    if match:
        file_id = match.group(1)
        return f"https://lh3.googleusercontent.com/d/{file_id}=w800"
    return raw


def _detect_provider(url: str) -> str:
    low = (url or "").strip().lower()
    if "drive.google.com" in low or "googleusercontent.com" in low:
        return "gdrive"
    return "external"


def _get_owner_emails() -> set[str]:
    raw = os.environ.get("OWNER_EMAILS", "")
    return {p.strip().lower() for p in raw.split(",") if p.strip()}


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
    db.execute(
        "CREATE INDEX IF NOT EXISTS idx_menu_images_menu_id ON menu_images(menu_id)"
    )
    _ENSURED_TABLES.add("menu_images")


def _sync_primary_menu_image(db, menu_id: int, image_url: str):
    _ensure_menu_images_table(db)
    clean_url = (image_url or "").strip()
    if not clean_url:
        db.execute(
            "DELETE FROM menu_images WHERE menu_id = ? AND is_primary = 1",
            (menu_id,),
        )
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

    if "orders_session_col" not in _ENSURED_TABLES:
        cols = db.query("PRAGMA table_info(orders)")
        col_names = {c.get("name") for c in cols}
        if "session_code" not in col_names:
            db.execute("ALTER TABLE orders ADD COLUMN session_code TEXT DEFAULT ''")
        _ENSURED_TABLES.add("orders_session_col")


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
                "all_paid": True,
            }
        g = groups_map[key]
        g["orders"].append({
            "id": o["id"],
            "invoice_code": o["invoice_code"],
            "payment_method": o["payment_method"],
            "payment_status": o["payment_status"],
            "total_amount": o["total_amount"],
        })
        amt = int(o.get("total_amount") or 0)
        g["total"] += amt
        grand_total += amt
        if o.get("payment_status") != "paid":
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
    }


def _get_settings(db) -> dict:
    rows = db.query("SELECT * FROM settings WHERE id = 1")
    if rows:
        return rows[0]
    db.execute(
        "INSERT OR IGNORE INTO settings (id, store_name, wa_footer, admin_reg_token, force_takeaway) VALUES (1, ?, ?, ?, 0)",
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


@api_bp.route("/gate-status", methods=["GET"])
def gate_status():
    db = get_db()
    try:
        settings = _get_settings(db)
        tables = db.query("SELECT * FROM tables ORDER BY table_number ASC")
        empty_tables = [t for t in tables if t["status"] == "empty"]
        force_takeaway = bool(settings.get("force_takeaway", 0))
        can_dine_in = (not force_takeaway) and (len(empty_tables) > 0)
        return jsonify({
            "can_dine_in": can_dine_in,
            "badge": "HIJAU" if can_dine_in else "MERAH",
            "mode_label": "Bisa Makan di Tempat" if can_dine_in else "Hanya Menerima Take Away",
            "force_takeaway": force_takeaway,
            "empty_count": len(empty_tables),
            "total_tables": len(tables),
            "store_name": settings.get("store_name", "MEJAPASS"),
        })
    finally:
        db.close()


@api_bp.route("/tables", methods=["GET"])
def list_tables():
    db = get_db()
    try:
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
            return jsonify({"session": None, "orders": [], "groups": [], "grand_total": 0})

        payload = _build_session_receipt_payload(db, rows[0])
        return jsonify(payload)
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
        rows = db.query(
            "SELECT * FROM table_sessions WHERE UPPER(session_code) = ? LIMIT 1",
            (clean_code,),
        )
        if not rows:
            return jsonify({"error": "Sesi meja tidak ditemukan"}), 404
        payload = _build_session_receipt_payload(db, rows[0])
        return jsonify(payload)
    finally:
        db.close()


@api_bp.route("/tables/<int:table_no>/status", methods=["PATCH"])
@staff_api_required(["lapangan", "kasir", "kepala_admin", "owner"])
def update_table_status(table_no: int):
    data = request.get_json(silent=True) or {}
    new_status = (data.get("status") or "").strip().lower()
    if new_status not in ("empty", "occupied", "cleaning", "inactive"):
        return jsonify({"error": "Status meja tidak valid"}), 400

    db = get_db()
    try:
        _ensure_table_sessions_schema(db)
        existing = db.query("SELECT id FROM tables WHERE table_number = ?", (table_no,))
        if not existing:
            return jsonify({"error": "Meja tidak ditemukan"}), 404
        db.execute(
            "UPDATE tables SET status = ?, updated_at = datetime('now') WHERE table_number = ?",
            (new_status, table_no),
        )
        if new_status in ("empty", "cleaning", "inactive"):
            db.execute(
                "UPDATE table_sessions SET status = 'closed', closed_at = datetime('now') WHERE table_number = ? AND status = 'open'",
                (table_no,),
            )
        updated = db.query("SELECT * FROM tables WHERE table_number = ?", (table_no,))[0]
        return jsonify({"table": updated})
    finally:
        db.close()


@api_bp.route("/tables/reset", methods=["POST"])
@staff_api_required(["lapangan", "kasir", "kepala_admin", "owner"])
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


@api_bp.route("/menus", methods=["GET"])
def list_menus():
    category = (request.args.get("category") or "").strip()
    search = (request.args.get("q") or "").strip().lower()
    only_available = request.args.get("available") == "1"

    db = get_db()
    try:
        _ensure_menu_images_table(db)
        rows = db.query(
            """
            SELECT
                m.id,
                m.name,
                m.category,
                m.price,
                m.is_available,
                COALESCE(
                    NULLIF((
                        SELECT mi.image_url
                        FROM menu_images mi
                        WHERE mi.menu_id = m.id AND mi.is_primary = 1
                        ORDER BY mi.id DESC
                        LIMIT 1
                    ), ''),
                    m.image_url,
                    ''
                ) AS image_url,
                COALESCE((
                    SELECT mi.provider
                    FROM menu_images mi
                    WHERE mi.menu_id = m.id AND mi.is_primary = 1
                    ORDER BY mi.id DESC
                    LIMIT 1
                ), '') AS image_provider,
                m.created_at
            FROM menu_items m
            ORDER BY m.id ASC
            """
        )
        if category and category.lower() != "semua":
            target_cat = category.lower()
            rows = [
                r for r in rows
                if (r["category"] or "").lower() == target_cat
                or (target_cat == "cemilan" and (r["category"] or "").lower() == "snack")
            ]
        if only_available:
            rows = [r for r in rows if int(r["is_available"]) == 1]
        if search:
            rows = [r for r in rows if search in (r["name"] or "").lower()]
        return jsonify({"menus": rows})
    finally:
        db.close()


@api_bp.route("/menus", methods=["POST"])
@staff_api_required(["kasir", "kepala_admin", "owner"])
def create_menu():
    data = request.get_json(silent=True) or {}
    name = (data.get("name") or "").strip()
    category = (data.get("category") or "Makanan").strip()
    try:
        price = int(data.get("price") if data.get("price") is not None else -1)
    except (TypeError, ValueError):
        return jsonify({"error": "Harga menu harus berupa angka"}), 400

    raw_avail = data.get("is_available", True)
    if isinstance(raw_avail, str):
        is_available = 1 if raw_avail.strip().lower() in ("1", "true", "ya", "yes", "tersedia") else 0
    else:
        is_available = 1 if bool(raw_avail) else 0

    image_url = normalize_drive_url(data.get("image_url") or "")

    if not name:
        return jsonify({"error": "Nama menu wajib diisi"}), 400
    if price < 0:
        return jsonify({"error": "Harga menu tidak boleh kurang dari 0"}), 400
    if category not in VALID_MENU_CATEGORIES:
        return jsonify({"error": f"Kategori menu tidak valid: {category}"}), 400

    db_category = _to_db_category(category)

    db = get_db()
    try:
        new_id = db.execute(
            """
            INSERT INTO menu_items (name, category, price, is_available, image_url, created_at)
            VALUES (?, ?, ?, ?, ?, datetime('now'))
            """,
            (name, db_category, price, is_available, image_url),
        )
        rows = db.query("SELECT id FROM menu_items WHERE id = ?", (new_id,)) if new_id else []
        if not rows:
            rows = db.query(
                "SELECT id FROM menu_items WHERE name = ? AND category = ? ORDER BY id DESC LIMIT 1",
                (name, db_category),
            )
        if not rows:
            return jsonify({"error": "Menu tersimpan namun data baru tidak terbaca kembali dari database"}), 500

        menu_id = rows[0]["id"]
        _sync_primary_menu_image(db, menu_id, image_url)
        item = db.query(
            """
            SELECT
                m.id,
                m.name,
                m.category,
                m.price,
                m.is_available,
                COALESCE(NULLIF(mi.image_url, ''), m.image_url, '') AS image_url,
                m.created_at
            FROM menu_items m
            LEFT JOIN menu_images mi
                ON mi.menu_id = m.id AND mi.is_primary = 1
            WHERE m.id = ?
            """,
            (menu_id,),
        )[0]
        return jsonify({"menu": item}), 201
    except Exception as exc:
        return jsonify({"error": f"Gagal menyimpan menu ke database: {exc}"}), 500
    finally:
        db.close()


@api_bp.route("/menus/<int:menu_id>", methods=["PATCH"])
@staff_api_required(["kasir", "kepala_admin", "owner"])
def update_menu(menu_id: int):
    data = request.get_json(silent=True) or {}
    db = get_db()
    try:
        rows = db.query("SELECT * FROM menu_items WHERE id = ?", (menu_id,))
        if not rows:
            return jsonify({"error": "Menu tidak ditemukan"}), 404
        cur = rows[0]

        name = (data.get("name") if "name" in data else cur["name"]).strip()
        category = (data.get("category") if "category" in data else cur["category"]).strip()
        price = int(data["price"]) if "price" in data else int(cur["price"])
        is_available = (1 if data["is_available"] else 0) if "is_available" in data else int(cur["is_available"])
        image_url = (
            normalize_drive_url(data["image_url"])
            if "image_url" in data
            else (cur["image_url"] or "")
        )

        if not name or price < 0 or category not in VALID_MENU_CATEGORIES:
            return jsonify({"error": "Data perubahan menu tidak valid"}), 400

        db_category = _to_db_category(category)

        db.execute(
            "UPDATE menu_items SET name = ?, category = ?, price = ?, is_available = ?, image_url = ? WHERE id = ?",
            (name, db_category, price, is_available, image_url, menu_id),
        )
        _sync_primary_menu_image(db, menu_id, image_url)
        updated = db.query(
            """
            SELECT
                m.id,
                m.name,
                m.category,
                m.price,
                m.is_available,
                COALESCE(NULLIF(mi.image_url, ''), m.image_url, '') AS image_url,
                m.created_at
            FROM menu_items m
            LEFT JOIN menu_images mi
                ON mi.menu_id = m.id AND mi.is_primary = 1
            WHERE m.id = ?
            """,
            (menu_id,),
        )[0]
        return jsonify({"menu": updated})
    finally:
        db.close()


@api_bp.route("/menus/<int:menu_id>", methods=["DELETE"])
@staff_api_required(["kasir", "kepala_admin", "owner"])
def delete_menu(menu_id: int):
    db = get_db()
    try:
        rows = db.query("SELECT id FROM menu_items WHERE id = ?", (menu_id,))
        if not rows:
            return jsonify({"error": "Menu tidak ditemukan"}), 404
        db.execute("DELETE FROM menu_images WHERE menu_id = ?", (menu_id,))
        db.execute("DELETE FROM menu_items WHERE id = ?", (menu_id,))
        return jsonify({"deleted": True, "id": menu_id})
    finally:
        db.close()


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

        all_items = db.query("SELECT * FROM order_items ORDER BY id ASC")
        items_by_order = {}
        for it in all_items:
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
        if table_number is not None:
            active_same_table = db.query(
                "SELECT id FROM orders WHERE table_number = ? AND kitchen_status != 'done'",
                (table_number,),
            )
            if active_same_table:
                is_addon = 1
            if order_type == "dine_in":
                sess = _get_or_open_table_session(db, table_number, requested_session_code)
                session_code = sess["session_code"]

        computed_total = 0
        clean_items = []
        for it in items:
            item_name = (it.get("item_name") or it.get("name") or "").strip()
            qty = int(it.get("qty") or 1)
            unit_price = int(it.get("unit_price") if "unit_price" in it else (it.get("price") or 0))
            note = (it.get("note") or "").strip()
            split_person = (it.get("split_person") or "").strip() or customer_name
            menu_id = it.get("menu_id")
            if not item_name or qty <= 0 or unit_price < 0:
                continue
            computed_total += qty * unit_price
            clean_items.append({
                "menu_id": menu_id,
                "item_name": item_name,
                "unit_price": unit_price,
                "qty": qty,
                "note": note,
                "split_person": split_person,
            })

        if not clean_items:
            return jsonify({"error": "Daftar item pesanan tidak valid"}), 400

        suffix = f"{int(time.time()) % 10000}{random.randint(10, 99)}"
        invoice_code = f"INV-{suffix}"
        barcode_code = session_code or f"MP-{suffix}"
        payment_status = "paid" if payment_method == "qris" else "pending"

        order_id = db.execute(
            """
            INSERT INTO orders (
                invoice_code, barcode_code, session_code, table_number, order_type, bill_mode,
                customer_name, customer_wa, payment_method, payment_status,
                kitchen_status, is_addon, total_amount
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)
            """,
            (
                invoice_code, barcode_code, session_code, table_number, order_type, bill_mode,
                customer_name, customer_wa, payment_method, payment_status,
                is_addon, computed_total,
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
    order_id = data.get("order_id")

    db = get_db()
    try:
        if order_id:
            rows = db.query("SELECT * FROM orders WHERE id = ?", (int(order_id),))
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
        rows = db.query("SELECT * FROM orders WHERE id = ?", (order_id,))
        if not rows:
            return jsonify({"error": "Pesanan tidak ditemukan"}), 404
        db.execute("UPDATE orders SET kitchen_status = ? WHERE id = ?", (kitchen_status, order_id))
        updated = db.query("SELECT * FROM orders WHERE id = ?", (order_id,))[0]
        updated["items"] = db.query("SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC", (order_id,))
        return jsonify({"order": updated})
    finally:
        db.close()


@api_bp.route("/waitlist", methods=["GET"])
def list_waitlist():
    db = get_db()
    try:
        _ensure_waitlist_table(db)
        rows = db.query("SELECT * FROM waitlist WHERE status = 'waiting' ORDER BY id ASC")
        return jsonify({"waitlist": rows})
    finally:
        db.close()


@api_bp.route("/waitlist", methods=["POST"])
@staff_api_required(["lapangan", "kasir", "kepala_admin", "owner"])
def add_waitlist():
    data = request.get_json(silent=True) or {}
    customer_name = (data.get("customer_name") or "").strip()
    pax = int(data.get("pax") or 2)
    customer_wa = (data.get("customer_wa") or "").strip()

    if not customer_name or pax <= 0:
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
@staff_api_required(["lapangan", "kasir", "kepala_admin", "owner"])
def assign_waitlist(wl_id: int):
    data = request.get_json(silent=True) or {}
    req_table = data.get("table_number")

    db = get_db()
    try:
        _ensure_waitlist_table(db)
        wl_rows = db.query("SELECT * FROM waitlist WHERE id = ? AND status = 'waiting'", (wl_id,))
        if not wl_rows:
            return jsonify({"error": "Antrean waiting list tidak ditemukan"}), 404

        if req_table is not None:
            t_rows = db.query("SELECT * FROM tables WHERE table_number = ? AND status = 'empty'", (int(req_table),))
        else:
            t_rows = db.query("SELECT * FROM tables WHERE status = 'empty' ORDER BY table_number ASC LIMIT 1")

        if not t_rows:
            return jsonify({"error": "Tidak ada meja kosong yang tersedia"}), 400

        chosen_table = t_rows[0]["table_number"]
        db.execute(
            "UPDATE tables SET status = 'occupied', updated_at = datetime('now') WHERE table_number = ?",
            (chosen_table,),
        )
        db.execute(
            "UPDATE waitlist SET status = 'seated', assigned_table = ? WHERE id = ?",
            (chosen_table, wl_id),
        )
        return jsonify({"assigned_table": chosen_table, "waitlist_id": wl_id})
    finally:
        db.close()


@api_bp.route("/waitlist/<int:wl_id>/cancel", methods=["POST"])
@staff_api_required(["lapangan", "kasir", "kepala_admin", "owner"])
def cancel_waitlist(wl_id: int):
    db = get_db()
    try:
        _ensure_waitlist_table(db)
        db.execute("UPDATE waitlist SET status = 'cancelled' WHERE id = ?", (wl_id,))
        return jsonify({"cancelled": True, "id": wl_id})
    finally:
        db.close()


@api_bp.route("/settings", methods=["GET", "PATCH"])
@staff_api_required(["kepala_admin", "owner"])
def manage_settings():
    db = get_db()
    try:
        cur = _get_settings(db)
        if request.method == "GET":
            return jsonify({"settings": cur})

        data = request.get_json(silent=True) or {}
        store_name = (data["store_name"] if "store_name" in data else cur["store_name"]).strip()
        wa_footer = (data["wa_footer"] if "wa_footer" in data else cur["wa_footer"]).strip()
        admin_reg_token = (data["admin_reg_token"] if "admin_reg_token" in data else cur["admin_reg_token"]).strip()
        force_takeaway = (1 if data["force_takeaway"] else 0) if "force_takeaway" in data else int(cur["force_takeaway"])

        db.execute(
            "UPDATE settings SET store_name = ?, wa_footer = ?, admin_reg_token = ?, force_takeaway = ? WHERE id = 1",
            (store_name, wa_footer, admin_reg_token, force_takeaway),
        )
        updated = _get_settings(db)
        return jsonify({"settings": updated})
    finally:
        db.close()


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
        pw_hash = generate_password_hash(password)
        admin_id = db.execute(
            "INSERT INTO admins (email, display_name, password_hash, role) VALUES (?, ?, ?, ?)",
            (email, display_name or "Admin", pw_hash, effective_role),
        )
        rows = db.query("SELECT id, email, display_name, role FROM admins WHERE id = ? LIMIT 1", (admin_id,))
        created = rows[0] if rows else {
            "id": admin_id,
            "email": email,
            "display_name": display_name or "Admin",
            "role": effective_role,
        }
        session["staff"] = {
            "id": created["id"],
            "email": created["email"],
            "display_name": (created.get("display_name") or email.split("@")[0]).strip(),
            "role": effective_role,
            "can_manage_settings": effective_role in PRIVILEGED_ROLES,
        }
        redirect_map = {"owner": "/admin", "kepala_admin": "/admin", "kasir": "/admin", "lapangan": "/lapangan", "dapur": "/dapur"}
        return jsonify({
            "id": created["id"],
            "email": email,
            "role": effective_role,
            "redirect": redirect_map.get(effective_role, "/admin"),
        }), 201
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

    db = get_db()
    try:
        rows = db.query("SELECT * FROM admins WHERE email = ? LIMIT 1", (email,))
        if not rows:
            return jsonify({"error": "Email staf belum terdaftar"}), 401

        user = rows[0]
        if not check_password_hash(user["password_hash"], password):
            return jsonify({"error": "Email atau password salah"}), 401

        db_role = (user.get("role") or "kasir").strip().lower()
        effective_role = "owner" if (email in _get_owner_emails() and db_role not in PRIVILEGED_ROLES) else db_role
        display_name = (user.get("display_name") or email.split("@")[0]).strip()

        if effective_role not in PRIVILEGED_ROLES and selected_role in ("kasir", "lapangan", "dapur") and effective_role != selected_role:
            return jsonify({"error": f"Akun ini terdaftar sebagai {effective_role.upper()}, bukan {selected_role.upper()}."}), 403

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

        return jsonify({
            "email": user["email"],
            "name": display_name,
            "role": effective_role,
            "redirect": target_redirect,
        })
    finally:
        db.close()
