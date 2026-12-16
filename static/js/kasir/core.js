// [MODUL 1 - CORE] Menyimpan state global, helper DOM singkat, format uang, dan pemanggil API
(() => {
  const PARKIRAN_STORAGE_KEY = "mejapass_parkiran_display_v1";

  // Pusat data sementara di browser (pesanan, menu, meja, pengaturan, status parkiran)
  const state = {
    activeTab: "orders",
    orderFilter: "all",
    orderSearch: "",
    menuCategory: "Semua",
    menuSearch: "",
    orders: [],
    selectedOrderId: null,
    menus: [],
    tables: [],
    settings: {
      store_name: "MEJAPASS Kedai Utama",
      wa_footer: "Terima kasih telah berkunjung ke MEJAPASS!",
      receipt_note: "Terima kasih telah berkunjung ke MEJAPASS!",
      force_takeaway: 0,
    },
    parkiran: {
      mode: "green",
      canDineIn: true,
      welcomeText: "BISA MAKAN DI TEMPAT",
      parkingStatus: "Longgar",
      parkingSlots: 18,
      announcement: "Silakan masuk & scan QR di meja kosong.",
    },
    activeTableModalNo: null,
    webcamStream: null,
    matchedScanOrder: null,
  };

  // Helper singkat pengganti document.getElementById agar kode lebih pendek
  const $ = (id) => document.getElementById(id);
  const formatRp = (num) => "Rp " + Number(num || 0).toLocaleString("id-ID");

  // Mencegah XSS saat merender teks dari database/input ke HTML
  const escapeHtml = (str) =>
    String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  // Menyaring data ganda berdasarkan fungsi kunci (dipakai agar katalog menu tidak duplikat)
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

  // Notifikasi melayang (toast) di pojok kanan bawah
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

  // Wrapper fetch JSON standar agar tidak mengulang header & cek error berulang kali
  async function apiRequest(url, options = {}) {
    const res = await fetch(url, {
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || `Request gagal (${res.status})`);
    return data;
  }

  window.KasirCore = { PARKIRAN_STORAGE_KEY, state, $, formatRp, escapeHtml, dedupeMenus, showToast, apiRequest };
})();