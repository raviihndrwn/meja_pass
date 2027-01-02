from flask import jsonify, request
from db import get_db
from . import api_bp
from .helpers import (
    _normalize_input_category,
    _parse_active_flag,
    _parse_int_field,
    cached_json_response,
    normalize_drive_url,
    staff_api_required,
)


@api_bp.route("/promos", methods=["GET"])
def list_public_promos():
    db = get_db()
    try:
        rows = db.query(
            """
            SELECT id, badge, title, subtitle, cta, target_category, image_url, is_active, sort_order, created_at
            FROM promos WHERE is_active = 1 ORDER BY sort_order ASC, id DESC
            """
        )
    finally:
        db.close()

    for r in rows:
        r["image_url"] = normalize_drive_url(r.get("image_url") or "")
    return cached_json_response({"promos": rows}, max_age=20, s_maxage=45, swr=90)


@api_bp.route("/admin/promos", methods=["GET", "POST"])
@staff_api_required(["kasir", "kepala_admin", "owner"])
def admin_promos():
    db = get_db()
    try:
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