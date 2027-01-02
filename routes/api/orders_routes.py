import random
import time
import uuid
from flask import jsonify, request
from db import get_db
from . import api_bp
from .helpers import MAX_TABLE_NUMBER, staff_api_required


def _get_or_open_table_session(db, table_number: int, requested_code: str = "") -> dict:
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
    return created[0] if created else {"id": session_id, "table_number": table_number, "session_code": code, "status": "open"}


@api_bp.route("/orders", methods=["GET"])
def list_orders():
    status_filter = (request.args.get("payment_status") or "").strip().lower()
    kitchen_only = request.args.get("kitchen") == "1"
    db = get_db()
    try:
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