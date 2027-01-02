// [MODUL 1 - CORE] State terpusat, helper DOM, format uang, cache ringan, dan wrapper API
(() => {
  const PARKIRAN_STORAGE_KEY = "mejapass_parkiran_display_v1";
  const CACHE_STORAGE_KEY = "mejapass_kasir_cache_v1";
  const CACHE_TTL_MS = 15000;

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
    setTimeout(() => el.remove(), 3200);
  }

  async function apiRequest(url, options = {}) {
    const method = String(options.method || "GET").toUpperCase();
    const res = await fetch(url, {
      cache: method === "GET" ? "default" : "no-store",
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

  function readSnapshotCache() {
    try {
      const raw = sessionStorage.getItem(CACHE_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || Date.now() - Number(parsed.ts || 0) > CACHE_TTL_MS) return null;
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function writeSnapshotCache() {
    try {
      sessionStorage.setItem(
        CACHE_STORAGE_KEY,
        JSON.stringify({
          ts: Date.now(),
          orders: state.orders,
          menus: state.menus,
          tables: state.tables,
          promos: state.promos,
          parkiran: state.parkiran,
        })
      );
    } catch (_) {}
  }

  function applySnapshotToState(snap) {
    if (!snap) return false;
    if (Array.isArray(snap.orders)) state.orders = snap.orders;
    if (Array.isArray(snap.menus)) state.menus = dedupeMenus(snap.menus);
    if (Array.isArray(snap.tables)) state.tables = snap.tables;
    if (Array.isArray(snap.promos)) state.promos = snap.promos;
    if (snap.parkiran && typeof snap.parkiran === "object") {
      state.parkiran = { ...state.parkiran, ...snap.parkiran };
    }
    return true;
  }

  function renderAllViews() {
    window.KasirOrdersScan?.renderMetrics?.();
    window.KasirOrdersScan?.renderOrders?.();
    window.KasirMenusParkiran?.renderMenusTable?.();
    window.KasirMenusParkiran?.renderTablesGrid?.();
    window.KasirMenusParkiran?.syncManualOrderMenuSelect?.();
    window.KasirMenusParkiran?.hydrateParkiranFormFromState?.();
    Kasir.syncParkiranPromos?.(state.promos);
  }

  function normalizeTablesSafe(raw) {
    const map = new Map();
    (Array.isArray(raw) ? raw : []).forEach((t) => {
      const no = Number(t.table_number ?? t.table_no ?? t.no ?? t.id);
      if (no >= 1 && no <= 30) map.set(no, t);
    });
    const out = [];
    for (let i = 1; i <= 30; i++) {
      const ex = map.get(i) || {};
      out.push({
        table_number: i,
        status: ex.status || "empty",
        capacity: Number(ex.capacity || 4),
        zone: ex.zone || "Indoor",
        note: ex.note || "",
        customer_name: ex.customer_name || ex.guest_name || "",
      });
    }
    return out;
  }

  let inflightLoad = null;

  async function fetchOrdersFromApi() {
    const data = await apiRequest("/api/orders");
    const list = Array.isArray(data) ? data : Array.isArray(data?.orders) ? data.orders : [];
    const norm = window.KasirOrdersScan?.normalizeOrder;
    state.orders = typeof norm === "function" ? list.map(norm) : list;
    return state.orders;
  }

  async function loadAllDashboardData(options = {}) {
    const { includeSecondary = true, silent = false } = options;
    if (inflightLoad) return inflightLoad;

    inflightLoad = (async () => {
      const tasks = [
        apiRequest("/api/orders").catch(() => null),
        apiRequest("/api/menus").catch(() => null),
      ];

      if (includeSecondary) {
        tasks.push(
          apiRequest("/api/tables").catch(() => null),
          apiRequest("/api/admin/promos").catch(() => null),
          apiRequest("/api/settings").catch(() => null)
        );
      }

      const [ordersRes, menusRes, tablesRes, promosRes, settingsRes] = await Promise.all(tasks);

      if (ordersRes !== null) {
        const list = Array.isArray(ordersRes)
          ? ordersRes
          : Array.isArray(ordersRes?.orders)
          ? ordersRes.orders
          : [];
        const norm = window.KasirOrdersScan?.normalizeOrder;
        state.orders = typeof norm === "function" ? list.map(norm) : list;
      }

      if (menusRes !== null) {
        const rawMenus = Array.isArray(menusRes?.menus)
          ? menusRes.menus
          : Array.isArray(menusRes)
          ? menusRes
          : [];
        state.menus = dedupeMenus(rawMenus);
      }

      if (includeSecondary) {
        if (tablesRes !== null) {
          const rawTables = Array.isArray(tablesRes?.tables)
            ? tablesRes.tables
            : Array.isArray(tablesRes)
            ? tablesRes
            : [];
          state.tables = normalizeTablesSafe(rawTables);
        }

        if (promosRes !== null) {
          state.promos = Array.isArray(promosRes?.promos) ? promosRes.promos : [];
        }

        if (settingsRes !== null) {
          const s = settingsRes?.settings || settingsRes || {};
          state.settings = { ...state.settings, ...(s.store_name ? { store_name: s.store_name } : {}) };
          state.parkiran = {
            ...state.parkiran,
            gate_color: s.gate_color || state.parkiran.gate_color || "green",
            welcome_text: s.welcome_text ?? state.parkiran.welcome_text ?? "",
            parking_status: s.parking_status || state.parkiran.parking_status || "Longgar",
            parking_slots: Number(s.parking_slots ?? state.parkiran.parking_slots ?? 0),
            announcement: s.announcement ?? state.parkiran.announcement ?? "",
            ad_promo_id: s.ad_promo_id ?? state.parkiran.ad_promo_id ?? "",
          };
        }
      }

      writeSnapshotCache();
      if (!silent) renderAllViews();
      return state;
    })().finally(() => {
      inflightLoad = null;
    });

    return inflightLoad;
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
    renderAllViews,
  };

  document.addEventListener("DOMContentLoaded", () => {
    const cached = readSnapshotCache();
    if (cached && applySnapshotToState(cached)) {
      renderAllViews();
    }
    loadAllDashboardData({ includeSecondary: true });
  });
})();