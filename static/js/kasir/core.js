// [MODUL 1 - CORE] State terpusat, helper DOM, format uang, dan wrapper API
(() => {
  const PARKIRAN_STORAGE_KEY = "mejapass_parkiran_display_v1";

  const Kasir = (window.Kasir = window.Kasir || {});
  const state = (Kasir.state = Object.assign(
    {
      activeTab: "orders",
      orderFilter: "all",
      orderSearch: "",
      menuCategory: "Semua",
      menuSearch: "",
      orders: [],
      selectedOrderId: null,
      menus: [],
      tables: [],
      promos: [],
      settings: {
        store_name: "MEJAPASS Kedai Utama",
        wa_footer: "Terima kasih telah berkunjung ke MEJAPASS!",
        receipt_note: "Terima kasih telah berkunjung ke MEJAPASS!",
        force_takeaway: 0,
      },
      parkiran: {
        gate_color: "green",
        mode: "green",
        canDineIn: true,
        welcome_text: "Selamat Datang di MEJAPASS",
        welcomeText: "Selamat Datang di MEJAPASS",
        parking_status: "Longgar",
        parkingStatus: "Longgar",
        parking_slots: 0,
        parkingSlots: 0,
        announcement: "Silakan masuk & scan QR di meja kosong.",
        ad_promo_id: "",
      },
      activeTableModalNo: null,
      webcamStream: null,
      matchedScanOrder: null,
    },
    Kasir.state || {}
  ));

  const $ = (id) => document.getElementById(id);
  const formatRp = (num) => "Rp " + Number(num || 0).toLocaleString("id-ID");

  const escapeHtml = (str) =>
    String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const uniqBy = (arr, keyFn) => {
    const seen = new Set();
    return (Array.isArray(arr) ? arr : []).filter((item) => {
      const k = keyFn(item);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };

  const dedupeMenus = (rawMenus) =>
    uniqBy(
      uniqBy(rawMenus, (m) => Number(m?.id)),
      (m) =>
        [
          String(m?.name || "").trim().toLowerCase(),
          String(m?.category || "").trim().toLowerCase(),
          Number(m?.price || 0),
        ].join("|")
    );

  function showToast(message, type = "info") {
    const container = $("toast-container");
    if (!container) return;
    const tone = {
      success: "border-emerald-300 bg-emerald-900 text-white",
      error: "border-red-300 bg-red-900 text-white",
      info: "border-slate-700 bg-slate-900 text-white",
    };
    const el = document.createElement("div");
    el.className = `fade-in pointer-events-auto rounded-2xl border px-4 py-3 text-xs font-bold shadow-xl ${tone[type] || tone.info}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => el.remove(), 3400);
  }

  async function apiRequest(url, options = {}) {
    const res = await fetch(url, {
      cache: "no-store",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error || data.ok === false) {
      throw new Error(data.error || data.message || `Request gagal (${res.status})`);
    }
    return data;
  }

  async function fetchOrdersFromApi() {
    try {
      const data = await apiRequest("/api/orders");
      const list = Array.isArray(data) ? data : Array.isArray(data?.orders) ? data.orders : [];
      const norm = window.KasirOrdersScan?.normalizeOrder;
      state.orders = typeof norm === "function" ? list.map(norm) : list;
    } catch (_) {}
    return state.orders;
  }

  async function loadAllDashboardData() {
    await fetchOrdersFromApi();
    try {
      const menuRes = await apiRequest("/api/menus");
      state.menus = dedupeMenus(Array.isArray(menuRes?.menus) ? menuRes.menus : []);
    } catch (_) {}

    try {
      const promoRes = await apiRequest("/api/admin/promos");
      state.promos = Array.isArray(promoRes?.promos) ? promoRes.promos : [];
      Kasir.syncParkiranPromos?.(state.promos);
    } catch (_) {}

    window.KasirOrdersScan?.renderMetrics?.();
    window.KasirOrdersScan?.renderOrders?.();
    window.KasirMenusParkiran?.renderMenusTable?.();
    window.KasirMenusParkiran?.syncManualOrderMenuSelect?.();
  }

  window.loadAllDashboardData = loadAllDashboardData;
  Kasir.toast = showToast;
  Kasir.api = apiRequest;
  Kasir.loadAll = loadAllDashboardData;

  window.KasirCore = {
    PARKIRAN_STORAGE_KEY,
    state,
    $,
    formatRp,
    escapeHtml,
    dedupeMenus,
    showToast,
    apiRequest,
    fetchOrdersFromApi,
    loadAllDashboardData,
  };

  document.addEventListener("DOMContentLoaded", () => {
    loadAllDashboardData();
  });
})();