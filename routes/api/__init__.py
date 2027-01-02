from flask import Blueprint

api_bp = Blueprint("api", __name__, url_prefix="/api")

from . import auth_routes, menus_routes, orders_routes, promos_routes, tables_routes  # noqa: E402,F401