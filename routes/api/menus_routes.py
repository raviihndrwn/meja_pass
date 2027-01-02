from flask import jsonify, request
from db import get_db
from . import api_bp
from .helpers import (
    VALID_MENU_CATEGORIES,
    _detect_provider,
    _normalize_input_category,
    _parse_active_flag,
    _parse_int_field,
    _to_db_category,
    cached_json_response,
    normalize_drive_url,
    staff_api_required,
)


def _sync_primary_menu_image(db, menu_id: int, image_url: str):
    clean_url = (image_url or "").strip()
    try:
        if not clean_url:
            db.execute("DELETE FROM menu_images WHERE menu_id = ? AND is_primary = 1", (menu_id,))
            return
        provider = _detect_provider(clean_url)
        existing = db.query("SELECT id FROM menu_images WHERE menu_id = ? AND is_primary = 1 LIMIT 1", (menu_id,))
        if existing:
            db.execute(
                "UPDATE menu_images SET image_url = ?, provider = ?, updated_at = datetime('now') WHERE id = ?",
                (clean_url, provider, existing[0]["id"]),
            )
        else:
            db.execute(
                "INSERT INTO menu_images (menu_id, image_url, provider, is_primary) VALUES (?, ?, ?, 1)",
                (menu_id, clean_url, provider),
            )
    except Exception:
        pass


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
        rows = db.query(
            """
            SELECT
                m.id, m.name, m.category, m.price, m.is_available,
                COALESCE(m.is_bundle, CASE WHEN LOWER(m.category) IN ('paket', 'bundle') THEN 1 ELSE 0 END) AS is_bundle,
                COALESCE(NULLIF(mi.image_url, ''), m.image_url, '') AS image_url,
                COALESCE(mi.provider, '') AS image_provider,
                COALESCE(m.description, '') AS description,
                COALESCE(m.taste, '') AS taste,
                COALESCE(m.texture, '') AS texture,
                COALESCE(m.spice_level, '') AS spice_level,
                m.created_at
            FROM menu_items m
            LEFT JOIN menu_images mi
                ON mi.id = (
                    SELECT mi2.id FROM menu_images mi2
                    WHERE mi2.menu_id = m.id AND mi2.is_primary = 1
                    ORDER BY mi2.id DESC LIMIT 1
                )
            ORDER BY m.id ASC
            """
        )
    except Exception:
        rows = db.query(
            """
            SELECT
                id, name, category, price, is_available,
                COALESCE(is_bundle, 0) AS is_bundle,
                COALESCE(image_url, '') AS image_url,
                '' AS image_provider,
                COALESCE(description, '') AS description,
                COALESCE(taste, '') AS taste,
                COALESCE(texture, '') AS texture,
                COALESCE(spice_level, '') AS spice_level,
                created_at
            FROM menu_items
            ORDER BY id ASC
            """
        )
    finally:
        db.close()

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

    return cached_json_response({"menus": rows}, max_age=15, s_maxage=30, swr=60)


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
        try:
            db.execute("DELETE FROM menu_images WHERE menu_id = ?", (menu_id,))
        except Exception:
            pass
        db.execute("DELETE FROM menu_items WHERE id = ?", (menu_id,))
        return jsonify({"deleted": True, "id": menu_id})
    finally:
        db.close()