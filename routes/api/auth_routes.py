import hashlib
import os
import time
from flask import jsonify, request, session
from werkzeug.security import check_password_hash, generate_password_hash
from db import get_db
from . import api_bp
from .helpers import (
    LOGIN_LOCK_SECONDS,
    MAX_LOGIN_FAILS,
    PRIVILEGED_ROLES,
    _ENSURED_TABLES,
    _get_owner_emails,
    migrations_enabled,
)


def _ensure_auth_guards_table(db):
    if "auth_guards" in _ENSURED_TABLES or not migrations_enabled():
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
    try:
        rows = db.query(
            "SELECT fail_count, lock_until_epoch FROM auth_guards WHERE scope_key = ? LIMIT 1",
            (scope_key,),
        )
    except Exception:
        return 0
    if not rows:
        return 0
    lock_until = int(rows[0].get("lock_until_epoch") or 0)
    return (lock_until - now_epoch) if lock_until > now_epoch else 0


def _record_login_failure(db, scope_key: str) -> tuple[int, int]:
    _ensure_auth_guards_table(db)
    now_epoch = int(time.time())
    try:
        rows = db.query(
            "SELECT fail_count, lock_until_epoch FROM auth_guards WHERE scope_key = ? LIMIT 1",
            (scope_key,),
        )
    except Exception:
        return 1, 0

    cur_fails = int(rows[0].get("fail_count") or 0) if rows else 0
    cur_lock = int(rows[0].get("lock_until_epoch") or 0) if rows else 0
    if cur_lock > now_epoch:
        return MAX_LOGIN_FAILS, cur_lock - now_epoch

    next_fails = cur_fails + 1
    lock_until = now_epoch + LOGIN_LOCK_SECONDS if next_fails >= MAX_LOGIN_FAILS else 0
    try:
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
    except Exception:
        pass
    remaining = (lock_until - now_epoch) if lock_until > now_epoch else 0
    return next_fails, remaining


def _clear_login_guard(db, scope_key: str):
    _ensure_auth_guards_table(db)
    try:
        db.execute("DELETE FROM auth_guards WHERE scope_key = ?", (scope_key,))
    except Exception:
        pass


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
        rows = db.query("SELECT admin_reg_token FROM settings WHERE id = 1 LIMIT 1")
        db_token = (rows[0].get("admin_reg_token") if rows else "") or ""
        valid_token = (os.environ.get("ADMIN_REG_TOKEN") or db_token).strip()
        if not valid_token or token != valid_token:
            return jsonify({"error": "Token rahasia tidak valid"}), 403
        if db.query("SELECT id FROM admins WHERE email = ?", (email,)):
            return jsonify({"error": "Email sudah terdaftar"}), 409

        effective_role = "owner" if email in _get_owner_emails() else role
        admin_id = db.execute(
            "INSERT INTO admins (email, display_name, password_hash, role) VALUES (?, ?, ?, ?)",
            (email, display_name or "Admin", generate_password_hash(password), effective_role),
        )
        created = db.query("SELECT id, email, display_name, role FROM admins WHERE id = ? LIMIT 1", (admin_id,))
        row = created[0] if created else {"id": admin_id, "email": email, "display_name": display_name or "Admin", "role": effective_role}
        session["staff"] = {
            "id": row["id"],
            "email": row["email"],
            "display_name": (row.get("display_name") or email.split("@")[0]).strip(),
            "role": effective_role,
            "can_manage_settings": effective_role in PRIVILEGED_ROLES,
        }
        redirect_map = {"owner": "/admin", "kepala_admin": "/admin", "kasir": "/admin", "lapangan": "/lapangan", "dapur": "/dapur"}
        return jsonify({"id": row["id"], "email": email, "role": effective_role, "redirect": redirect_map.get(effective_role, "/admin")}), 201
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
            return jsonify({"error": f"Terlalu banyak percobaan gagal (3x). Login dikunci {remaining} detik.", "retry_after": remaining}), 429

        rows = db.query("SELECT * FROM admins WHERE email = ? LIMIT 1", (email,))
        if not rows or not check_password_hash(rows[0]["password_hash"], password):
            fails, rem = _record_login_failure(db, guard_key)
            if rem > 0:
                return jsonify({"error": f"Terlalu banyak percobaan gagal (3x). Login dikunci {rem} detik.", "retry_after": rem}), 429
            sisa = max(0, MAX_LOGIN_FAILS - fails)
            msg = f"Email staf belum terdaftar. Sisa percobaan: {sisa}x." if not rows else f"Email atau password salah. Sisa percobaan: {sisa}x."
            return jsonify({"error": msg}), 401

        user = rows[0]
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