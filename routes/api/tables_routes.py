import os
from flask import jsonify, request, session
from db import get_db
from . import api_bp
from .helpers import MAX_TABLE_NUMBER, STAFF_ROLES, _parse_int_field, staff_api_required


def _get_settings(db) -> dict:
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
        ("MEJAPASS Cafe & Eatery", "Terima kasih telah berkunjung ke MEJAPASS.", os.environ.get("ADMIN_REG_TOKEN", "MEJAPASS-2026")),
    )
    rows_after = db.query("SELECT * FROM settings WHERE id = 1")
    return rows_after[0] if rows_after else {}


def _build_session_receipt_payload(db, session_row: dict) -> dict:
    session_code = session_row["session_code"]
    orders = db.query("SELECT * FROM orders WHERE UPPER(session_code) = ? ORDER BY id ASC", (session_code.upper(),))
    order_ids = [o["id"] for o in orders]
    items_by_order = {}
    if order_ids:
        placeholders = ",".join("?" for _ in order_ids)
        for it in db.query(f"SELECT * FROM order_items WHERE order_id IN ({placeholders}) ORDER BY id ASC", tuple(order_ids)):
            items_by_order.setdefault(it["order_id"], []).append(it)

    groups_map = {}
    grand_total = paid_total = unpaid_total = 0

    for o in orders:
        o["items"] = items_by_order.get(o["id"], [])
        name = (o.get("customer_name") or "Tamu").strip()
        key = name.lower() or "tamu"
        if key not in groups_map:
            groups_map[key] = {"customer_name": name, "orders": [], "items": [], "total": 0, "paid_total": 0, "unpaid_total": 0, "all_paid": True, "bill_modes": []}
        g = groups_map[key]
        g["orders"].append({"id": o["id"], "invoice_code": o["invoice_code"], "bill_mode": o.get("bill_mode") or "single", "payment_method": o["payment_method"], "payment_status": o["payment_status"], "total_amount": o["total_amount"]})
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
            g["items"].append({"item_name": it["item_name"], "qty": int(it["qty"] or 1), "unit_price": int(it["unit_price"] or 0), "subtotal": int(it["qty"] or 1) * int(it["unit_price"] or 0), "note": it.get("note") or "", "invoice_code": o["invoice_code"]})

    return {"session": session_row, "orders": orders, "groups": list(groups_map.values()), "grand_total": grand_total, "paid_total": paid_total, "unpaid_total": unpaid_total, "all_settled": (len(orders) > 0 and unpaid_total == 0)}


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
            "can_dine_in": can_dine_in, "gate_color": "red" if not can_dine_in else "green",
            "badge": "HIJAU" if can_dine_in else "MERAH",
            "mode_label": "Bisa Makan di Tempat" if can_dine_in else "Hanya Menerima Take Away",
            "force_takeaway": force_takeaway, "empty_count": len(empty_tables), "total_tables": len(tables),
            "parking_status": settings.get("parking_status") or ("Longgar" if can_dine_in else "Penuh"),
            "parking_slots": int(settings.get("parking_slots") or 0),
            "welcome_text": settings.get("welcome_text") or "Selamat Datang di MEJAPASS",
            "announcement": settings.get("announcement") or "", "ad_promo_id": settings.get("ad_promo_id") or "",
            "store_name": settings.get("store_name", "MEJAPASS"), "wa_footer": settings.get("wa_footer", ""),
        })
    finally:
        db.close()


@api_bp.route("/tables", methods=["GET"])
def list_tables():
    db = get_db()
    try:
        return jsonify({"tables": db.query("SELECT * FROM tables ORDER BY table_number ASC")})
    finally:
        db.close()


@api_bp.route("/tables/<int:table_no>/active-session", methods=["GET"])
def get_table_active_session(table_no: int):
    if not (1 <= table_no <= MAX_TABLE_NUMBER):
        return jsonify({"error": "Nomor meja di luar rentang 1-30"}), 400
    req_session = (request.args.get("session") or "").strip().upper()
    db = get_db()
    try:
        rows = (
            db.query("SELECT * FROM table_sessions WHERE table_number = ? AND UPPER(session_code) = ? AND status = 'open' LIMIT 1", (table_no, req_session))
            if req_session
            else db.query("SELECT * FROM table_sessions WHERE table_number = ? AND status = 'open' ORDER BY id DESC LIMIT 1", (table_no,))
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
        db.execute("UPDATE tables SET status = ?, capacity = ?, zone = ?, note = ?, updated_at = datetime('now') WHERE table_number = ?", (new_status, capacity, zone, note, table_no))
        if new_status in ("empty", "cleaning", "inactive") or bool(data.get("reset_session")):
            db.execute("UPDATE table_sessions SET status = 'closed', closed_at = datetime('now') WHERE table_number = ? AND status = 'open'", (table_no,))
        return jsonify({"table": db.query("SELECT * FROM tables WHERE table_number = ?", (table_no,))[0]})
    finally:
        db.close()


@api_bp.route("/tables/reset", methods=["POST"])
@staff_api_required(STAFF_ROLES)
def reset_all_tables():
    db = get_db()
    try:
        db.execute("UPDATE tables SET status = 'empty', updated_at = datetime('now')")
        db.execute("UPDATE table_sessions SET status = 'closed', closed_at = datetime('now') WHERE status = 'open'")
        return jsonify({"message": "Semua meja direset ke empty", "tables": db.query("SELECT * FROM tables ORDER BY table_number ASC")})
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
        if not staff.get("id"):
            return jsonify({"error": "Sesi staf tidak ditemukan."}), 401
        if (staff.get("role") or "").strip().lower() not in ("kasir", "kepala_admin", "owner"):
            return jsonify({"error": "Akses ditolak untuk peran ini."}), 403
        data = request.get_json(silent=True) or {}
        gate_color = (data.get("gate_color") or cur.get("gate_color") or "green").strip().lower()
        if gate_color not in ("green", "red"):
            gate_color = "green"
        force_takeaway = (1 if data["force_takeaway"] else 0) if "force_takeaway" in data else (1 if gate_color == "red" else 0 if gate_color == "green" else int(cur.get("force_takeaway") or 0))
        parking_slots, err = _parse_int_field(data, "parking_slots", int(cur.get("parking_slots") or 0))
        if err:
            return jsonify({"error": err}), 400
        db.execute(
            """
            UPDATE settings
            SET store_name = ?, wa_footer = ?, admin_reg_token = ?, force_takeaway = ?,
                gate_color = ?, welcome_text = ?, parking_status = ?, parking_slots = ?,
                announcement = ?, ad_promo_id = ?
            WHERE id = 1
            """,
            (
                (data["store_name"] if "store_name" in data else (cur.get("store_name") or "MEJAPASS")).strip(),
                (data["wa_footer"] if "wa_footer" in data else (cur.get("wa_footer") or "")).strip(),
                (data["admin_reg_token"] if "admin_reg_token" in data else (cur.get("admin_reg_token") or "")).strip(),
                force_takeaway, gate_color,
                (data["welcome_text"] if "welcome_text" in data else (cur.get("welcome_text") or "")).strip(),
                (data["parking_status"] if "parking_status" in data else (cur.get("parking_status") or "Longgar")).strip(),
                parking_slots,
                (data["announcement"] if "announcement" in data else (cur.get("announcement") or "")).strip(),
                str(data["ad_promo_id"] if "ad_promo_id" in data else (cur.get("ad_promo_id") or "")).strip(),
            ),
        )
        return jsonify({"settings": _get_settings(db)})
    finally:
        db.close()


@api_bp.route("/waitlist", methods=["GET"])
def list_waitlist():
    db = get_db()
    try:
        return jsonify({"waitlist": db.query("SELECT * FROM waitlist WHERE status = 'waiting' ORDER BY id ASC")})
    finally:
        db.close()


@api_bp.route("/waitlist", methods=["POST"])
@staff_api_required(STAFF_ROLES)
def add_waitlist():
    data = request.get_json(silent=True) or {}
    customer_name = (data.get("customer_name") or "").strip()
    pax, err = _parse_int_field(data, "pax", 2)
    if err or pax <= 0 or not customer_name:
        return jsonify({"error": "Nama tamu dan jumlah orang wajib diisi"}), 400
    db = get_db()
    try:
        new_id = db.execute("INSERT INTO waitlist (customer_name, pax, customer_wa, status) VALUES (?, ?, ?, 'waiting')", (customer_name, pax, (data.get("customer_wa") or "").strip()))
        return jsonify({"entry": db.query("SELECT * FROM waitlist WHERE id = ?", (new_id,))[0]}), 201
    finally:
        db.close()


@api_bp.route("/waitlist/<int:wl_id>/assign", methods=["POST"])
@staff_api_required(STAFF_ROLES)
def assign_waitlist(wl_id: int):
    data = request.get_json(silent=True) or {}
    req_table = data.get("table_number")
    db = get_db()
    try:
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
        db.execute("UPDATE waitlist SET status = 'cancelled' WHERE id = ?", (wl_id,))
        return jsonify({"cancelled": True, "id": wl_id})
    finally:
        db.close()