import json
import os
import re
import secrets
import time
import urllib.error
import urllib.request
from functools import wraps

from flask import Blueprint, flash, redirect, render_template, request, session, url_for
from werkzeug.security import check_password_hash, generate_password_hash

from db import get_db

pages_bp = Blueprint("pages", __name__)

PRIVILEGED_ROLES = {"owner", "kepala_admin"}
VALID_ROLES = {"kasir", "lapangan", "dapur", "kepala_admin", "owner"}
REGISTERABLE_ROLES = {"kasir", "lapangan", "dapur"}
GMAIL_PATTERN = re.compile(r"^[a-z0-9._%+-]+@gmail\.com$")
MAX_TABLE_NUMBER = 30
DEFAULT_STAFF_INVITE_TOKEN = "MEJAPASS-2026"

MAX_LOGIN_FAILS = 3
LOGIN_LOCK_SECONDS = 120

_SYSTEM_TABLES_READY = False

ROLE_REDIRECT = {
    "owner": "/admin",
    "kepala_admin": "/admin",
    "kasir": "/admin",
    "lapangan": "/lapangan",
    "dapur": "/dapur",
}

DEFAULT_STORE_SETTINGS = {
    "store_name": "MEJAPASS Kedai Utama",
    "qris_label": "QRIS MEJAPASS OFFICIAL",
    "receipt_note": "Terima kasih telah berkunjung ke MEJAPASS!",
}


def normalize_gmail(raw_email: str) -> str:
    cleaned = (raw_email or "").strip().lower()
    if not GMAIL_PATTERN.match(cleaned):
        return ""
    return cleaned


def _normalize_role(raw_role: str, fallback: str = "kasir") -> str:
    val = (raw_role or "").strip().lower()
    return val if val in ROLE_REDIRECT else fallback


def _get_owner_emails() -> set[str]:
    raw = os.environ.get("OWNER_EMAILS", "")
    owners = set()
    for part in raw.split(","):
        valid = normalize_gmail(part)
        if valid:
            owners.add(valid)
    return owners


def _get_reg_token() -> str:
    return (os.environ.get("ADMIN_REG_TOKEN") or "").strip()


def _get_reg_token_with_db_fallback() -> str:
    env_token = _get_reg_token()
    if env_token:
        return env_token
    db = get_db()
    try:
        rows = db.query("SELECT admin_reg_token FROM settings WHERE id = 1 LIMIT 1")
        if rows and rows[0].get("admin_reg_token"):
            return str(rows[0]["admin_reg_token"]).strip()
    except Exception:
        pass
    finally:
        db.close()
    return DEFAULT_STAFF_INVITE_TOKEN


def _send_staff_otp_email(to_email: str, otp_code: str, store_name: str = "MEJAPASS") -> tuple[bool, str]:
    api_key = (os.environ.get("BREVO_API_KEY") or "").strip()
    sender_email = (os.environ.get("SMTP_USER") or "").strip()

    if not api_key or not sender_email:
        return False, "BREVO_API_KEY dan SMTP_USER belum diisi di environment."

    payload = {
        "sender": {"name": store_name, "email": sender_email},
        "to": [{"email": to_email}],
        "subject": f"Kode OTP Reset Kata Sandi {store_name}: {otp_code}",
        "textContent": (
            f"Halo,\n\n"
            f"Kode OTP untuk mengatur ulang kata sandi akun staf {store_name} Anda adalah: {otp_code}\n"
            f"Kode ini berlaku selama 5 menit. Jangan bagikan kode ini kepada siapa pun."
        ),
    }

    req = urllib.request.Request(
        "https://api.brevo.com/v3/smtp/email",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "accept": "application/json",
            "api-key": api_key,
            "content-type": "application/json",
        },
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            if 200 <= resp.status < 300:
                return True, ""
            return False, f"Gagal mengirim OTP (status HTTP {resp.status})."
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="ignore")
        return False, f"Gagal API Email ({exc.code}): {detail}"
    except Exception as exc:
        return False, f"Gagal mengirim email OTP: {exc}"


def _ensure_system_tables(db):
    global _SYSTEM_TABLES_READY
    if _SYSTEM_TABLES_READY:
        return
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS admins (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            email TEXT NOT NULL UNIQUE,
            display_name TEXT,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'kasir',
            created_at TEXT DEFAULT (datetime('now'))
        )
        """
    )
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS store_settings (
            setting_key TEXT PRIMARY KEY,
            setting_value TEXT NOT NULL,
            updated_at TEXT DEFAULT (datetime('now'))
        )
        """
    )
    _SYSTEM_TABLES_READY = True


def _load_store_settings(db) -> dict:
    settings = dict(DEFAULT_STORE_SETTINGS)
    rows = db.query("SELECT setting_key, setting_value FROM store_settings")
    for row in rows:
        key = row.get("setting_key")
        if key in settings and row.get("setting_value") is not None:
            settings[key] = row["setting_value"]
    return settings


def _resolve_effective_role(email: str, db_role: str) -> str:
    role = (db_role or "kasir").strip().lower()
    if role not in VALID_ROLES:
        role = "kasir"
    if email in _get_owner_emails() and role not in PRIVILEGED_ROLES:
        return "owner"
    return role


def _build_session_staff(admin_row: dict, effective_role: str) -> dict:
    email = admin_row["email"]
    return {
        "id": admin_row["id"],
        "email": email,
        "display_name": (admin_row.get("display_name") or email.split("@")[0]).strip(),
        "role": effective_role,
        "can_manage_settings": effective_role in PRIVILEGED_ROLES,
    }


def _check_login_lock() -> int:
    guard = session.get("login_fail_guard") or {"count": 0, "until": 0.0}
    remaining = float(guard.get("until") or 0.0) - time.time()
    if remaining > 0:
        return int(remaining) + 1
    if guard.get("until"):
        session.pop("login_fail_guard", None)
    return 0


def _record_login_failure() -> int:
    guard = session.get("login_fail_guard") or {"count": 0, "until": 0.0}
    count = int(guard.get("count") or 0) + 1
    if count >= MAX_LOGIN_FAILS:
        until = time.time() + LOGIN_LOCK_SECONDS
        session["login_fail_guard"] = {"count": 0, "until": until}
        return LOGIN_LOCK_SECONDS
    session["login_fail_guard"] = {"count": count, "until": 0.0}
    return 0


def _clear_auth_transient_state():
    session.pop("reset_staff_pwd", None)
    session.pop("login_fail_guard", None)


def _render_auth_page(
    *,
    role: str,
    mode: str,
    invite_token: str = "",
    disable_guardian: bool = False,
    error: str | None = None,
    email: str = "",
    status_code: int = 200,
):
    is_invite_valid = bool(invite_token and mode == "register")
    ctx = {
        "role": role,
        "mode": mode,
        "invite_token": invite_token if is_invite_valid else "",
        "invite_mode": is_invite_valid,
        "disable_guardian": bool(disable_guardian and is_invite_valid),
        "email": email,
    }
    if error:
        ctx["error"] = error
    html = render_template("admin_login.html", **ctx)
    return (html, status_code) if status_code != 200 else html


def login_required(allowed_roles=None):
    allowed_set = {r.strip().lower() for r in allowed_roles} if allowed_roles else None

    def decorator(f):
        @wraps(f)
        def wrapper(*args, **kwargs):
            staff = session.get("staff")
            if not staff or not staff.get("id"):
                role_hint = next(iter(allowed_set)) if allowed_set else "kasir"
                return redirect(url_for("pages.admin_login_page", role=role_hint))

            db = get_db()
            try:
                _ensure_system_tables(db)
                rows = db.query(
                    "SELECT id, email, display_name, role FROM admins WHERE id = ? LIMIT 1",
                    (staff.get("id"),),
                )
            finally:
                db.close()

            if not rows:
                session.pop("staff", None)
                flash("Sesi berakhir karena akun tidak ditemukan.", "error")
                return redirect(url_for("pages.admin_login_page"))

            fresh = rows[0]
            effective_role = _resolve_effective_role(fresh["email"], fresh.get("role") or "kasir")
            updated_staff = _build_session_staff(fresh, effective_role)
            session["staff"] = updated_staff

            if allowed_set and effective_role not in allowed_set:
                flash("Anda tidak memiliki akses ke halaman tersebut.", "error")
                return redirect(ROLE_REDIRECT.get(effective_role, "/admin/login"))

            return f(*args, **kwargs)

        return wrapper

    return decorator


@pages_bp.route("/")
def home_page():
    return render_template("meja.html", table_no=1, disable_guardian=False)


@pages_bp.route("/meja/<int:table_no>")
def meja_page(table_no):
    if not (1 <= table_no <= MAX_TABLE_NUMBER):
        return render_template("meja.html", table_no=1, disable_guardian=False), 404
    return render_template("meja.html", table_no=table_no, disable_guardian=False)


@pages_bp.route("/admin/qr-meja")
@login_required(["kasir", "kepala_admin", "owner"])
def admin_qr_meja_page():
    staff_info = session.get("staff") or {}
    role = (staff_info.get("role") or "").strip().lower()
    can_manage_invite = role in PRIVILEGED_ROLES
    invite_token = _get_reg_token_with_db_fallback() if can_manage_invite else ""

    return render_template(
        "admin/qr_meja.html",
        staff=staff_info,
        staff_invite_token=invite_token,
        can_manage_invite=can_manage_invite,
        disable_guardian=False,
    )


@pages_bp.route("/admin/daftar", methods=["GET"])
def admin_staff_invite_page():
    requested_role = (request.values.get("role") or "kasir").strip().lower()
    if requested_role not in REGISTERABLE_ROLES:
        requested_role = "kasir"

    provided_token = (request.values.get("token") or "").strip()
    expected_token = _get_reg_token_with_db_fallback()

    if (
        not expected_token
        or not provided_token
        or not secrets.compare_digest(provided_token, expected_token)
    ):
        return _render_auth_page(
            error="Link undangan staf tidak valid atau sudah kedaluwarsa.",
            role=requested_role,
            mode="login",
            invite_token="",
            disable_guardian=False,
            status_code=403,
        )

    return _render_auth_page(
        role=requested_role,
        mode="register",
        invite_token=provided_token,
        disable_guardian=True,
    )


@pages_bp.route("/admin/login", methods=["GET", "POST"])
def admin_login_page():
    requested_role = _normalize_role(request.values.get("role"), fallback="kasir")

    if request.method == "GET":
        return _render_auth_page(
            role=requested_role,
            mode="login",
            invite_token="",
            disable_guardian=False,
        )

    lock_remaining = _check_login_lock()
    if lock_remaining > 0:
        return _render_auth_page(
            error=f"Terlalu banyak percobaan gagal. Coba lagi dalam {lock_remaining} detik.",
            email=(request.form.get("email") or "").strip().lower(),
            role=requested_role,
            mode="login",
            invite_token="",
            disable_guardian=False,
            status_code=429,
        )

    raw_email = (request.form.get("email") or "").strip().lower()
    email = normalize_gmail(raw_email)
    password = request.form.get("password") or ""

    if not email:
        return _render_auth_page(
            error="Email staf wajib menggunakan format @gmail.com yang valid.",
            email=raw_email,
            role=requested_role,
            mode="login",
            invite_token="",
            disable_guardian=False,
        )

    if not password:
        return _render_auth_page(
            error="Password wajib diisi.",
            email=email,
            role=requested_role,
            mode="login",
            invite_token="",
            disable_guardian=False,
        )

    db = get_db()
    try:
        _ensure_system_tables(db)
        rows = db.query(
            "SELECT id, email, display_name, password_hash, role FROM admins WHERE email = ? LIMIT 1",
            (email,),
        )
    finally:
        db.close()

    if not rows:
        locked_for = _record_login_failure()
        msg = (
            f"Terlalu banyak percobaan gagal. Coba lagi dalam {locked_for} detik."
            if locked_for
            else "Email staf belum terdaftar. Silakan buat akun staf terlebih dahulu."
        )
        return _render_auth_page(
            error=msg,
            email=email,
            role=requested_role,
            mode="login",
            invite_token="",
            disable_guardian=False,
            status_code=429 if locked_for else 401,
        )

    admin = rows[0]
    if not check_password_hash(admin["password_hash"], password):
        locked_for = _record_login_failure()
        msg = (
            f"Terlalu banyak percobaan gagal. Coba lagi dalam {locked_for} detik."
            if locked_for
            else "Password salah. Periksa kembali kata sandi Anda."
        )
        return _render_auth_page(
            error=msg,
            email=email,
            role=requested_role,
            mode="login",
            invite_token="",
            disable_guardian=False,
            status_code=429 if locked_for else 401,
        )

    effective_role = _resolve_effective_role(email, admin.get("role") or "kasir")

    if effective_role not in PRIVILEGED_ROLES and effective_role != requested_role:
        return _render_auth_page(
            error=f"Akun ini terdaftar sebagai {effective_role.upper()}, bukan {requested_role.upper()}.",
            email=email,
            role=requested_role,
            mode="login",
            invite_token="",
            disable_guardian=False,
            status_code=403,
        )

    _clear_auth_transient_state()
    session["staff"] = _build_session_staff(admin, effective_role)

    if effective_role in PRIVILEGED_ROLES:
        return redirect(ROLE_REDIRECT.get(requested_role, "/admin"))
    return redirect(ROLE_REDIRECT.get(effective_role, "/admin"))


@pages_bp.route("/admin/register", methods=["POST"])
def admin_register_page():
    requested_role = (request.form.get("role") or "kasir").strip().lower()
    if requested_role not in REGISTERABLE_ROLES:
        requested_role = "kasir"

    raw_email = (request.form.get("email") or "").strip().lower()
    email = normalize_gmail(raw_email)
    password = request.form.get("password") or ""
    reg_token = (request.form.get("reg_token") or "").strip()
    expected_token = _get_reg_token_with_db_fallback()

    token_valid = bool(
        expected_token and reg_token and secrets.compare_digest(reg_token, expected_token)
    )

    if not token_valid:
        return _render_auth_page(
            error="Token rahasia kedai tidak valid.",
            email=email or raw_email,
            role=requested_role,
            mode="register",
            invite_token="",
            disable_guardian=False,
            status_code=403,
        )

    if not email:
        return _render_auth_page(
            error="Registrasi ditolak: Email staf wajib menggunakan @gmail.com yang valid.",
            email=raw_email,
            role=requested_role,
            mode="register",
            invite_token=reg_token,
            disable_guardian=True,
            status_code=400,
        )

    if len(password) < 6:
        return _render_auth_page(
            error="Password minimal 6 karakter.",
            email=email,
            role=requested_role,
            mode="register",
            invite_token=reg_token,
            disable_guardian=True,
            status_code=400,
        )

    role = "owner" if email in _get_owner_emails() else requested_role

    db = get_db()
    try:
        _ensure_system_tables(db)
        existing = db.query("SELECT id FROM admins WHERE email = ? LIMIT 1", (email,))
        if existing:
            return _render_auth_page(
                error="Email ini sudah terdaftar. Silakan masuk akun.",
                email=email,
                role=requested_role,
                mode="login",
                invite_token="",
                disable_guardian=False,
                status_code=409,
            )

        display_name = email.split("@")[0].replace(".", " ").replace("_", " ").title()
        pwd_hash = generate_password_hash(password)
        db.execute(
            "INSERT INTO admins (email, display_name, password_hash, role) VALUES (?, ?, ?, ?)",
            (email, display_name, pwd_hash, role),
        )
        created = db.query(
            "SELECT id, email, display_name, role FROM admins WHERE email = ? LIMIT 1",
            (email,),
        )[0]
    finally:
        db.close()

    _clear_auth_transient_state()
    session["staff"] = _build_session_staff(created, role)
    return redirect(ROLE_REDIRECT.get(requested_role, ROLE_REDIRECT.get(role, "/admin")))


@pages_bp.route("/admin/forgot-password", methods=["GET", "POST"])
def admin_forgot_password():
    requested_role = _normalize_role(request.values.get("role"), fallback="kasir")

    if request.method == "GET":
        return _render_auth_page(
            role=requested_role,
            mode="forgot",
            invite_token="",
            disable_guardian=False,
        )

    raw_email = (request.form.get("email") or "").strip().lower()
    email = normalize_gmail(raw_email)
    if not email:
        return _render_auth_page(
            error="Gunakan alamat @gmail.com yang valid dan terdaftar.",
            email=raw_email,
            role=requested_role,
            mode="forgot",
            invite_token="",
            disable_guardian=False,
        )

    db = get_db()
    try:
        _ensure_system_tables(db)
        rows = db.query("SELECT id, email FROM admins WHERE email = ? LIMIT 1", (email,))
        store_name = _load_store_settings(db).get("store_name", "MEJAPASS")
    finally:
        db.close()

    if not rows:
        return _render_auth_page(
            error="Email staf tidak ditemukan di database.",
            email=email,
            role=requested_role,
            mode="forgot",
            invite_token="",
            disable_guardian=False,
        )

    otp_code = f"{secrets.randbelow(1_000_000):06d}"
    session["reset_staff_pwd"] = {
        "email": email,
        "role": requested_role,
        "otp": otp_code,
        "expires_at": time.time() + 300,
        "attempts": 0,
    }

    ok, err_msg = _send_staff_otp_email(email, otp_code, store_name=store_name)
    if not ok:
        session.pop("reset_staff_pwd", None)
        return _render_auth_page(
            error=err_msg,
            email=email,
            role=requested_role,
            mode="forgot",
            invite_token="",
            disable_guardian=False,
        )

    flash("Kode OTP 6 digit telah dikirim ke Gmail Anda.", "success")
    return _render_auth_page(
        email=email,
        role=requested_role,
        mode="reset",
        invite_token="",
        disable_guardian=False,
    )


@pages_bp.route("/admin/reset-password", methods=["POST"])
def admin_reset_password():
    payload = session.get("reset_staff_pwd")
    requested_role = _normalize_role(
        request.form.get("role") or (payload or {}).get("role"),
        fallback="kasir",
    )
    otp_input = (request.form.get("otp") or "").strip()
    new_password = request.form.get("new_password") or ""

    if not payload:
        return _render_auth_page(
            error="Sesi reset kata sandi tidak ditemukan atau sudah berakhir. Minta kode OTP baru.",
            role=requested_role,
            mode="forgot",
            invite_token="",
            disable_guardian=False,
        )

    email = payload["email"]

    if time.time() > payload["expires_at"]:
        session.pop("reset_staff_pwd", None)
        return _render_auth_page(
            error="Kode OTP sudah kedaluwarsa (lebih dari 5 menit). Silakan minta kode baru.",
            email=email,
            role=requested_role,
            mode="forgot",
            invite_token="",
            disable_guardian=False,
        )

    if payload["attempts"] >= 5:
        session.pop("reset_staff_pwd", None)
        return _render_auth_page(
            error="Terlalu banyak percobaan salah. Silakan minta kode OTP baru.",
            email=email,
            role=requested_role,
            mode="forgot",
            invite_token="",
            disable_guardian=False,
        )

    if not secrets.compare_digest(otp_input, payload["otp"]):
        payload["attempts"] += 1
        session["reset_staff_pwd"] = payload
        return _render_auth_page(
            error=f"Kode OTP tidak cocok (sisa percobaan: {5 - payload['attempts']}).",
            email=email,
            role=requested_role,
            mode="reset",
            invite_token="",
            disable_guardian=False,
        )

    if len(new_password) < 6:
        return _render_auth_page(
            error="Password baru minimal 6 karakter.",
            email=email,
            role=requested_role,
            mode="reset",
            invite_token="",
            disable_guardian=False,
        )

    db = get_db()
    try:
        _ensure_system_tables(db)
        db.execute(
            "UPDATE admins SET password_hash = ? WHERE email = ?",
            (generate_password_hash(new_password), email),
        )
    finally:
        db.close()

    _clear_auth_transient_state()
    flash("Kata sandi berhasil diperbarui. Silakan masuk dengan kata sandi baru.", "success")
    return redirect(url_for("pages.admin_login_page", role=requested_role))


@pages_bp.route("/admin/logout")
def admin_logout():
    session.pop("staff", None)
    _clear_auth_transient_state()
    return redirect(url_for("pages.admin_login_page"))


@pages_bp.route("/admin")
@login_required(["kasir", "kepala_admin", "owner"])
def dashboard_kasir():
    return render_template("admin_kasir.html", staff=session["staff"], disable_guardian=False)


@pages_bp.route("/admin/pengaturan", methods=["GET", "POST"])
@login_required(["kepala_admin", "owner"])
def admin_pengaturan_page():
    current_staff = session["staff"]
    current_role = (current_staff.get("role") or "").strip().lower()

    db = get_db()
    try:
        _ensure_system_tables(db)

        if request.method == "POST":
            action = (request.form.get("action") or "").strip()

            if action == "save_store_settings":
                store_name = (request.form.get("store_name") or "").strip() or DEFAULT_STORE_SETTINGS["store_name"]
                qris_label = (request.form.get("qris_label") or "").strip() or DEFAULT_STORE_SETTINGS["qris_label"]
                receipt_note = (request.form.get("receipt_note") or "").strip() or DEFAULT_STORE_SETTINGS["receipt_note"]

                for key, val in [
                    ("store_name", store_name),
                    ("qris_label", qris_label),
                    ("receipt_note", receipt_note),
                ]:
                    db.execute(
                        """
                        INSERT INTO store_settings (setting_key, setting_value, updated_at)
                        VALUES (?, ?, datetime('now'))
                        ON CONFLICT(setting_key) DO UPDATE SET
                            setting_value = excluded.setting_value,
                            updated_at = datetime('now')
                        """,
                        (key, val),
                    )
                flash("Pengaturan kedai berhasil disimpan.", "success")

            elif action == "update_role":
                try:
                    target_id = int(request.form.get("staff_id") or 0)
                except ValueError:
                    target_id = 0

                new_role = (request.form.get("new_role") or "").strip().lower()
                if target_id <= 0 or new_role not in VALID_ROLES:
                    flash("Data akun atau role tidak valid.", "error")
                elif new_role == "owner" and current_role != "owner":
                    flash("Hanya Owner yang dapat menetapkan jabatan Owner.", "error")
                else:
                    db.execute("UPDATE admins SET role = ? WHERE id = ?", (new_role, target_id))
                    flash("Hak akses staf berhasil diperbarui.", "success")

            elif action == "delete_staff":
                try:
                    target_id = int(request.form.get("staff_id") or 0)
                except ValueError:
                    target_id = 0

                if target_id <= 0:
                    flash("ID akun staf tidak valid.", "error")
                elif target_id == int(current_staff.get("id") or 0):
                    flash("Tidak dapat menghapus akun Anda sendiri.", "error")
                else:
                    db.execute("DELETE FROM admins WHERE id = ?", (target_id,))
                    flash("Akun staf berhasil dihapus.", "success")

            elif action == "delete_order":
                if current_role != "owner":
                    flash("Hanya Owner yang dapat menghapus nota secara permanen dari database.", "error")
                else:
                    try:
                        order_id = int((request.form.get("order_id") or "").strip())
                    except ValueError:
                        order_id = 0

                    if order_id <= 0:
                        flash("ID nota tidak valid.", "error")
                    else:
                        target_orders = db.query(
                            "SELECT id, invoice_code, table_number FROM orders WHERE id = ? LIMIT 1",
                            (order_id,),
                        )
                        if not target_orders:
                            flash("Nota tidak ditemukan atau sudah dihapus.", "error")
                        else:
                            target = target_orders[0]
                            inv_code = target.get("invoice_code") or f"#{order_id}"
                            db.execute("DELETE FROM order_items WHERE order_id = ?", (order_id,))
                            db.execute("DELETE FROM orders WHERE id = ?", (order_id,))

                            tbl_no = target.get("table_number")
                            if tbl_no:
                                remaining = db.query(
                                    "SELECT id FROM orders WHERE table_number = ? LIMIT 1",
                                    (tbl_no,),
                                )
                                if not remaining:
                                    db.execute(
                                        "UPDATE tables SET status = 'empty', updated_at = datetime('now') WHERE table_number = ?",
                                        (tbl_no,),
                                    )
                                    try:
                                        db.execute(
                                            "UPDATE table_sessions SET status = 'closed', closed_at = datetime('now') WHERE table_number = ? AND status = 'open'",
                                            (tbl_no,),
                                        )
                                    except Exception:
                                        pass

                            flash(f"Nota {inv_code} berhasil dihapus permanen dari database.", "success")

            else:
                flash("Aksi tidak dikenali.", "error")

            return redirect(url_for("pages.admin_pengaturan_page"))

        staff_list = db.query(
            "SELECT id, email, display_name, role, created_at FROM admins ORDER BY id ASC"
        )
        orders_list = []
        if current_role == "owner":
            orders_list = db.query(
                """
                SELECT id, invoice_code, table_number, customer_name, payment_method,
                       payment_status, total_amount, created_at
                FROM orders
                ORDER BY id DESC
                LIMIT 100
                """
            )
        store_settings = _load_store_settings(db)
    finally:
        db.close()

    return render_template(
        "admin_pengaturan.html",
        staff=current_staff,
        staff_list=staff_list,
        orders_list=orders_list,
        settings=store_settings,
        current_token=_get_reg_token_with_db_fallback(),
        disable_guardian=False,
    )


@pages_bp.route("/lapangan")
@login_required(["lapangan", "kepala_admin", "owner"])
def dashboard_lapangan():
    return render_template("admin_lapangan.html", staff=session["staff"], disable_guardian=False)


@pages_bp.route("/dapur")
@login_required(["dapur", "kepala_admin", "owner"])
def dashboard_dapur():
    return render_template("dapur.html", staff=session["staff"], disable_guardian=False)


@pages_bp.route("/parkiran", methods=["GET"])
def parkiran_display_page():
    db = get_db()
    try:
        _ensure_system_tables(db)
        store_settings = _load_store_settings(db)
    finally:
        db.close()
    return render_template("parkiran.html", settings=store_settings, disable_guardian=False)