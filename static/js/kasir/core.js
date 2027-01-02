// [MODUL 1 - CORE] State terpusat, helper DOM, format uang, cache ringan, dan wrapper API
(() => {
  const PARKIRAN_STORAGE_KEY = "mejapass_parkiran_display_v1";
  const CACHE_STORAGE_KEY = "mejapass_kasir_cache_v1";
  const CACHE_TTL_MS = 15000;
  const DEFAULT_TIMEOUT_MS = 7000;
  const MAX_TOASTS = 4;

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
  const nfId = new Intl.NumberFormat("id-ID");
  const formatRp = (num) => "Rp " + nfId.format(Number(num || 0));

  const escapeHtml = (str) =>
    String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  function normalizeParkiranState(raw = {}, base = state.parkiran) {
    const gateColor = raw.gate_color === "red" || raw.mode === "red" ? "red" : "green";
    const welcome = raw.welcome_text ?? raw.welcomeText ?? base.welcome_text ?? "";
    const status = raw.parking_status ?? raw.parkingStatus ?? base.parking_status ?? "Longgar";
    const slots = Math.max(0, Number(raw.parking_slots ?? raw.parkingSlots ?? base.parking_slots ?? 0));
    return {
      ...base,
      ...raw,
      gate_color: gateColor,
      mode: gateColor,
      canDineIn: gateColor === "green",
      welcome_text: welcome,
      welcomeText: welcome,
      parking_status: status,
      parkingStatus: status,
      parking_slots: slots,
      parkingSlots: slots,
      announcement: raw.announcement ?? base.announcement ?? "",
      ad_promo_id: raw.ad_promo_id ?? base.ad_promo_id ?? "",
    };
  }

  function dedupeMenus(rawMenus) {
    if (!Array.isArray(rawMenus) || rawMenus.length === 0) return [];
    const byId = new Map();
    for (const m of rawMenus) {
      if (!m || typeof m !== "object") continue;
      const idKey = Number(m.id);
      if (Number.isFinite(idKey) && idKey > 0) {
        byId.set(idKey, m);
      } else {
        byId.set(`tmp:${Math.random()}`, m);
      }
    }
    const bySig = new Map();
    for (const m of byId.values()) {
      const sig = [
        String(m?.name || "").trim().toLowerCase(),
        String(m?.category || "").trim().toLowerCase(),
        Number(m?.price || 0),
      ].join("|");
      if (!bySig.has(sig)) bySig.set(sig, m);
    }
    return Array.from(bySig.values());
  }

  function showToast(message, type = "info") {
    const container = $("toast-container");
    if (!container) return;
    const tone = {
      success: "border-emerald-300 bg-emerald-900 text-white",
      error: "border-red-300 bg-red-900 text-white",
      info: "border-slate-700 bg-slate-900 text-white",
    };
    while (container.children.length >= MAX_TOASTS) {
      container.firstElementChild?.remove();
    }
    const el = document.createElement("div");
    el.className = `fade-in pointer-events-auto rounded-2xl border px-4 py-3 text-xs font-bold shadow-xl ${tone[type] || tone.info}`;
    el.textContent = String(message ?? "");
    container.appendChild(el);
    setTimeout(() => el.remove(), 3000);
  }

  async function apiRequest(url, options = {}) {
    const timeoutMs = Number(options.timeoutMs || DEFAULT_TIMEOUT_MS);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);

    try {
      const { timeoutMs: _ignored, headers: customHeaders, body, ...fetchOpts } = options;
      const isFormData = typeof FormData !== "undefined" && body instanceof FormData;
      const headers = {
        ...(body && !isFormData ? { "Content-Type": "application/json" } : {}),
        ...(customHeaders || {}),
      };
      const res = await fetch(url, {
        cache: "no-store",
        credentials: "same-origin",
        signal: ctrl.signal,
        headers,
        body,
        ...fetchOpts,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error || data.ok === false) {
        throw new Error(data.error || data.message || `Request gagal (${res.status})`);
      }
      return data;
    } catch (err) {
      if (err?.name === "AbortError") {
        throw new Error("Koneksi ke server melebihi batas waktu.");
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  function clearSnapshotCache() {
    try {
      sessionStorage.removeItem(CACHE_STORAGE_KEY);
    } catch (_) {}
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
      state.parkiran = normalizeParkiranState(snap.parkiran, state.parkiran);
    }
    return true;
  }

  function renderPrimaryViews() {
    window.KasirOrdersScan?.renderMetrics?.();
    window.KasirOrdersScan?.renderOrders?.();
    window.KasirMenusParkiran?.syncManualOrderMenuSelect?.();
  }

  function renderAllViews(options = {}) {
    renderPrimaryViews();
    if (options.onlyPrimary) return;
    window.KasirMenusParkiran?.renderMenusTable?.();
    window.KasirMenusParkiran?.renderTablesGrid?.();
    window.KasirMenusParkiran?.hydrateParkiranFormFromState?.();
    Kasir.syncParkiranPromos?.(state.promos);
  }

  function normalizeTablesSafe(raw) {
    const map = new Map();
    for (const t of Array.isArray(raw) ? raw : []) {
      const no = Number(t.table_number ?? t.table_no ?? t.no ?? t.id);
      if (no >= 1 && no <= 30) map.set(no, t);
    }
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
    const data = await apiRequest("/api/orders", { timeoutMs: 5500 });
    const list = Array.isArray(data) ? data : Array.isArray(data?.orders) ? data.orders : [];
    const norm = window.KasirOrdersScan?.normalizeOrder;
    state.orders = typeof norm === "function" ? list.map(norm) : list;
    return state.orders;
  }

  async function loadSecondaryDashboardData(silent = false) {
    const [tablesRes, promosRes, settingsRes] = await Promise.all([
      apiRequest("/api/tables", { timeoutMs: 6500 }).catch(() => null),
      apiRequest("/api/admin/promos", { timeoutMs: 6500 }).catch(() => null),
      apiRequest("/api/settings", { timeoutMs: 6500 }).catch(() => null),
    ]);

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
      state.parkiran = normalizeParkiranState(s, state.parkiran);
    }

    writeSnapshotCache();
    if (!silent) renderAllViews({ onlyPrimary: false });
  }

  async function loadAllDashboardData(options = {}) {
    const { includeSecondary = true, silent = false, force = false } = options;
    if (force) clearSnapshotCache();
    if (inflightLoad) return inflightLoad;

    inflightLoad = (async () => {
      const [ordersRes, menusRes] = await Promise.all([
        apiRequest("/api/orders", { timeoutMs: 5500 }).catch(() => null),
        apiRequest("/api/menus", { timeoutMs: 5500 }).catch(() => null),
      ]);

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
        const normMenu = window.KasirMenusParkiran?.normalizeMenuItem;
        const mapped = typeof normMenu === "function" ? rawMenus.map(normMenu) : rawMenus;
        state.menus = dedupeMenus(mapped);
      }

      writeSnapshotCache();
      if (!silent) renderAllViews({ onlyPrimary: !includeSecondary });

      if (includeSecondary) {
        loadSecondaryDashboardData(silent).catch(() => {});
      }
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
  Kasir.clearCache = clearSnapshotCache;

  window.KasirCore = {
    PARKIRAN_STORAGE_KEY,
    state,
    $,
    formatRp,
    escapeHtml,
    dedupeMenus,
    normalizeParkiranState,
    showToast,
    apiRequest,
    clearSnapshotCache,
    fetchOrdersFromApi,
    loadAllDashboardData,
    renderAllViews,
  };

  document.addEventListener("DOMContentLoaded", () => {
    const cached = readSnapshotCache();
    if (cached && applySnapshotToState(cached)) {
      renderAllViews({ onlyPrimary: false });
    }
    loadAllDashboardData({ includeSecondary: true });
  });
})();