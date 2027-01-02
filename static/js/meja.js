const mejaEl = document.getElementById("meja-app");
const TABLE_NO = Number(mejaEl && mejaEl.dataset ? mejaEl.dataset.tableNo : 1) || 1;
const TABLE_CODE = "M" + String(TABLE_NO).padStart(2, "0");
const SESSION_STORAGE_KEY = "mejapass_session_" + TABLE_CODE.toLowerCase();
const DEVICE_TOKEN_KEY = "mejapass_device_token";
const MENUS_CACHE_KEY = "mejapass_menus_cache_v1";
const PROMOS_CACHE_KEY = "mejapass_promos_cache_v1";
const CACHE_TTL_MS = 45000;
const FETCH_TIMEOUT_MS = 6500;

const FALLBACK_PROMOS = [
  {
    id: "paket-berdua",
    badge: "PROMO KEDAI",
    title: "Paket Berdua: 2 Menu Utama + 2 Es Teh",
    subtitle: "Hemat untuk makan di meja • Jam 11:00–16:00",
    cta: "Lihat Paket →",
    target_category: "Paket",
    image_url: "",
  },
  {
    id: "paket-rombongan",
    badge: "SPLIT BILL",
    title: "Paket Rombongan Meja (3–4 Orang)",
    subtitle: "Lebih gampang bayar sendiri-sendiri dalam satu sesi",
    cta: "Buka Paket →",
    target_category: "Paket",
    image_url: "",
  },
];

function getOrCreateDeviceToken() {
  let token = "";
  try {
    token = localStorage.getItem(DEVICE_TOKEN_KEY) || "";
  } catch (_) {}
  if (!token) {
    token =
      "DEV-" +
      Math.random().toString(36).slice(2, 10).toUpperCase() +
      "-" +
      Date.now().toString(36).toUpperCase();
    try {
      localStorage.setItem(DEVICE_TOKEN_KEY, token);
    } catch (_) {}
  }
  return token;
}
const DEVICE_TOKEN = getOrCreateDeviceToken();

let allMenus = [];
let promoItems = [...FALLBACK_PROMOS];
let activeCategory = "Semua";
let priceFilter = "all";
let priceSort = "default";
let cart = [];
let billMode = "single";
let paymentMethod = "qris";
let pendingModalAction = null;
let isSubmittingOrder = false;
let secretClicks = 0;
let secretTimer = null;
let keyBuffer = "";
let toastTimer = null;
let selectedDetailMenu = null;
let detailMenuQty = 1;

let activeSessionCode = "";
let sessionOrders = [];
let lastSubmittedOrder = null;

let promoSlideIndex = 0;
let promoAutoTimer = null;

const driveUrlCache = new Map();

function formatRp(num) {
  return "Rp " + Number(num || 0).toLocaleString("id-ID");
}

function escapeAttr(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function isSafeMediaUrl(url) {
  const raw = String(url || "").trim();
  if (!raw) return false;
  if (raw.startsWith("/static/")) return true;
  if (raw.startsWith("data:image/png;base64,")) return true;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:";
  } catch (_) {
    return false;
  }
}

function readCache(key) {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || Date.now() - Number(parsed.ts || 0) > CACHE_TTL_MS) return null;
    return parsed.data;
  } catch (_) {
    return null;
  }
}

function writeCache(key, data) {
  try {
    sessionStorage.setItem(key, JSON.stringify({ ts: Date.now(), data }));
  } catch (_) {}
}

async function fetchJsonWithTimeout(url, options = {}) {
  const timeoutMs = Number(options.timeoutMs || FETCH_TIMEOUT_MS);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const { timeoutMs: _t, ...fetchOpts } = options;
    const res = await fetch(url, { signal: ctrl.signal, ...fetchOpts });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

function showToast(msg) {
  const el = document.getElementById("mp-toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 1900);
}

function renderMenuSkeletons(count) {
  const grid = document.getElementById("menu-grid");
  if (!grid) return;
  const total = count || 6;
  const cards = [];
  for (let i = 0; i < total; i += 1) {
    cards.push(
      '<div class="rounded-2xl overflow-hidden bg-white border border-stone-200/70">' +
        '<div class="menu-media-box mp-skeleton">' +
          '<span class="mp-spinner mp-spinner-sm"></span>' +
        "</div>" +
        '<div class="p-3 space-y-2">' +
          '<div class="h-3 w-3/4 rounded mp-skeleton"></div>' +
          '<div class="h-2.5 w-full rounded mp-skeleton"></div>' +
          '<div class="flex items-center justify-between pt-1">' +
            '<div class="h-3.5 w-16 rounded mp-skeleton"></div>' +
            '<div class="h-7 w-7 rounded-full mp-skeleton"></div>' +
          "</div>" +
        "</div>" +
      "</div>"
    );
  }
  grid.innerHTML = cards.join("");
}

function getExplicitSessionCodeFromUrl() {
  const params = new URLSearchParams(window.location.search);
  return String(params.get("session") || params.get("code") || "").trim();
}

function persistSessionCode(code) {
  const clean = String(code || "").trim();
  activeSessionCode = clean;
  try {
    if (clean) localStorage.setItem(SESSION_STORAGE_KEY, clean);
    else localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch (_) {}
}

function getDriveUrls(rawUrl, sizePx) {
  const size = Number(sizePx) || 360;
  const raw = String(rawUrl || "").trim();
  const cacheKey = raw + "|" + String(size);
  if (driveUrlCache.has(cacheKey)) return driveUrlCache.get(cacheKey);

  const empty = { primary: "", fallback: "" };
  if (!raw || raw.startsWith("TEMPEL_LINK_DRIVE_")) {
    driveUrlCache.set(cacheKey, empty);
    return empty;
  }

  if (window.DriveLinkHelper && typeof window.DriveLinkHelper.buildDriveImagePair === "function") {
    const pair = window.DriveLinkHelper.buildDriveImagePair(raw, size);
    const result = { primary: pair.primary || "", fallback: pair.fallback || "" };
    driveUrlCache.set(cacheKey, result);
    return result;
  }

  if (!isSafeMediaUrl(raw)) {
    driveUrlCache.set(cacheKey, empty);
    return empty;
  }

  const result = { primary: raw, fallback: "" };
  driveUrlCache.set(cacheKey, result);
  return result;
}

function markImageLoaded(imgEl) {
  imgEl.classList.add("is-loaded");
  const box = imgEl.closest(".menu-media-box");
  if (box) {
    const loader = box.querySelector(".menu-media-loader");
    if (loader) loader.classList.add("is-done");
  }
}

function handleMenuImgError(imgEl) {
  const fallbackUrl = imgEl.getAttribute("data-fallback-url") || "";
  const alreadyTriedFallback = imgEl.getAttribute("data-tried-fallback") === "1";

  if (fallbackUrl && isSafeMediaUrl(fallbackUrl) && !alreadyTriedFallback) {
    imgEl.setAttribute("data-tried-fallback", "1");
    imgEl.src = fallbackUrl;
    return;
  }

  const cat = escapeAttr(imgEl.getAttribute("data-cat") || "Menu");
  const box = imgEl.closest(".menu-media-box");
  if (box) {
    box.className = "menu-media-box flex-col text-center px-2";
    box.innerHTML =
      '<span class="text-[10px] font-bold uppercase tracking-wider text-stone-400">' + cat + "</span>" +
      '<span class="text-xs font-extrabold text-stone-500 mt-1">Foto belum tersedia</span>';
  }
}

function dedupeMenus(rawMenus) {
  const list = Array.isArray(rawMenus) ? rawMenus : [];
  const seenIds = new Set();
  const seenSignatures = new Set();

  return list.filter((m) => {
    const menuId = Number(m && m.id);
    const signature = [
      String((m && m.name) || "").trim().toLowerCase(),
      String((m && m.category) || "").trim().toLowerCase(),
      Number((m && m.price) || 0),
    ].join("|");

    if (Number.isFinite(menuId) && seenIds.has(menuId)) return false;
    if (seenSignatures.has(signature)) return false;
    if (Number.isFinite(menuId)) seenIds.add(menuId);
    seenSignatures.add(signature);
    return true;
  });
}

/* === PROMO CAROUSEL === */
function stopPromoAutoSlide() {
  if (promoAutoTimer) {
    clearInterval(promoAutoTimer);
    promoAutoTimer = null;
  }
}

function goToPromoSlide(index) {
  const track = document.getElementById("promo-carousel");
  const dots = document.querySelectorAll("#promo-dots .promo-dot");
  if (!track || !promoItems.length) return;

  promoSlideIndex = ((index % promoItems.length) + promoItems.length) % promoItems.length;
  track.scrollTo({
    left: promoSlideIndex * track.clientWidth,
    behavior: "smooth",
  });

  dots.forEach((d, i) => {
    d.className =
      "promo-dot h-1.5 rounded-full transition-all " +
      (i === promoSlideIndex ? "w-5 bg-[#7a0a0a]" : "w-1.5 bg-stone-300");
  });
}

function startPromoAutoSlide() {
  stopPromoAutoSlide();
  if (promoItems.length <= 1) return;
  promoAutoTimer = setInterval(() => {
    goToPromoSlide(promoSlideIndex + 1);
  }, 4500);
}

function renderPromoCarousel() {
  const section = document.getElementById("promo-section");
  const track = document.getElementById("promo-carousel");
  const dots = document.getElementById("promo-dots");
  if (!section || !track || !dots) return;

  if (!promoItems.length) {
    stopPromoAutoSlide();
    section.classList.add("hidden");
    return;
  }
  section.classList.remove("hidden");

  track.innerHTML = promoItems
    .map((p, idx) => {
      const urls = getDriveUrls(p.image_url, 640);
      const loadAttr = idx === 0 ? 'loading="eager"' : 'loading="lazy"';
      const visualHtml = urls.primary
        ? '<div class="relative w-28 sm:w-48 h-28 sm:h-36 rounded-xl overflow-hidden shrink-0 border border-stone-200/80 bg-stone-100">' +
            '<img src="' + escapeAttr(urls.primary) + '" alt="' + escapeAttr(p.title) + '" class="w-full h-full object-cover" ' + loadAttr + ' decoding="async" />' +
          "</div>"
        : '<div class="w-24 sm:w-40 h-28 sm:h-36 rounded-xl bg-gradient-to-br from-[#7a0a0a] to-[#e60000] text-white p-3 flex flex-col justify-between shrink-0 shadow-xs">' +
            '<span class="text-[10px] font-black uppercase tracking-wider text-white/80 font-logo-serif">MEJAPASS</span>' +
            '<span class="font-logo-serif font-bold text-2xl sm:text-3xl leading-none">Paket</span>' +
          "</div>";

      return (
        '<div class="promo-slide rounded-2xl border border-stone-200/90 bg-gradient-to-r from-white via-[#fff9f7] to-[#fdf2f0] p-4 sm:p-5 flex items-center justify-between gap-4 shadow-xs">' +
          '<div class="min-w-0 flex-1 space-y-1.5">' +
            '<div class="flex flex-wrap items-center gap-2">' +
              '<span class="inline-block px-2.5 py-0.5 rounded-full bg-[#e60000] text-white text-[10px] font-black tracking-wider">' + escapeAttr(p.badge || "PROMO") + "</span>" +
              '<span class="text-[11px] font-bold text-[#7a0a0a]">Meja ' + escapeAttr(TABLE_CODE) + "</span>" +
            "</div>" +
            '<div class="text-base sm:text-xl font-black text-stone-950 leading-tight">' + escapeAttr(p.title) + "</div>" +
            '<div class="text-xs sm:text-sm text-stone-600 font-medium line-clamp-2">' + escapeAttr(p.subtitle || "") + "</div>" +
            '<button type="button" data-promo-cat="' + escapeAttr(p.target_category || "Paket") + '" class="promo-cta-btn pt-1 inline-flex items-center gap-1 text-xs sm:text-sm font-black text-[#7a0a0a] hover:text-[#e60000] transition">' +
              escapeAttr(p.cta || "Lihat Paket →") +
            "</button>" +
          "</div>" +
          visualHtml +
        "</div>"
      );
    })
    .join("");

  dots.innerHTML = promoItems
    .map(
      (_, i) =>
        '<button type="button" data-slide="' + i + '" class="promo-dot h-1.5 rounded-full transition-all ' +
        (i === 0 ? "w-5 bg-[#7a0a0a]" : "w-1.5 bg-stone-300") +
        '"></button>'
    )
    .join("");

  track.querySelectorAll(".promo-cta-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.promoCat || "Paket";
      const catBtn = document.querySelector('.cat-btn[data-cat="' + target + '"]');
      if (catBtn) catBtn.click();
    });
  });

  dots.querySelectorAll(".promo-dot").forEach((dotBtn) => {
    dotBtn.addEventListener("click", () => {
      goToPromoSlide(Number(dotBtn.dataset.slide || 0));
      startPromoAutoSlide();
    });
  });

  if (!track.dataset.promoBound) {
    track.dataset.promoBound = "1";
    track.addEventListener(
      "scroll",
      () => {
        if (!promoItems.length) return;
        const rawIdx = Math.round(track.scrollLeft / Math.max(track.clientWidth, 1));
        const idx = ((rawIdx % promoItems.length) + promoItems.length) % promoItems.length;
        promoSlideIndex = idx;
        dots.querySelectorAll(".promo-dot").forEach((d, i) => {
          d.className =
            "promo-dot h-1.5 rounded-full transition-all " +
            (i === idx ? "w-5 bg-[#7a0a0a]" : "w-1.5 bg-stone-300");
        });
      },
      { passive: true }
    );
    track.addEventListener("pointerenter", stopPromoAutoSlide, { passive: true });
    track.addEventListener("pointerleave", startPromoAutoSlide, { passive: true });
    track.addEventListener("touchstart", stopPromoAutoSlide, { passive: true });
    track.addEventListener("touchend", startPromoAutoSlide, { passive: true });
  }

  promoSlideIndex = 0;
  track.scrollLeft = 0;
  startPromoAutoSlide();
}

async function loadPromos() {
  const cached = readCache(PROMOS_CACHE_KEY);
  if (Array.isArray(cached) && cached.length) {
    promoItems = cached;
    renderPromoCarousel();
  }
  try {
    const { ok, data } = await fetchJsonWithTimeout("/api/promos");
    if (!ok) return;
    if (Array.isArray(data.promos) && data.promos.length) {
      promoItems = data.promos;
      writeCache(PROMOS_CACHE_KEY, promoItems);
      renderPromoCarousel();
    }
  } catch (_) {}
}

if (!window.__mpPromoVisibilityBound) {
  window.__mpPromoVisibilityBound = true;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopPromoAutoSlide();
    else startPromoAutoSlide();
  });
  window.addEventListener("pagehide", stopPromoAutoSlide);
}

function getCartQtyForMenu(menuId) {
  return cart
    .filter((c) => Number(c.menu_id) === Number(menuId))
    .reduce((sum, c) => sum + Number(c.qty || 0), 0);
}

function syncMenuGridBadges() {
  const grid = document.getElementById("menu-grid");
  if (!grid) return;
  grid.querySelectorAll("button.menu-card-btn[data-menu-id]").forEach((btn) => {
    if (btn.disabled) return;
    const menuId = Number(btn.dataset.menuId);
    const inCartQty = getCartQtyForMenu(menuId);
    const slot = btn.querySelector("[data-menu-action-slot]");
    if (!slot) return;
    slot.innerHTML =
      inCartQty > 0
        ? '<span class="min-w-[28px] h-7 px-2 rounded-full bg-[#7a0a0a] text-white text-[11px] font-black flex items-center justify-center shadow-xs">+' + inCartQty + "</span>"
        : '<span class="menu-add-btn w-7 h-7 rounded-full text-sm font-bold flex items-center justify-center">+</span>';
  });
}

function unlockStaffBar() {
  const bar = document.getElementById("staff-quick-links");
  if (!bar) return;
  bar.classList.remove("hidden");
  bar.classList.add("flex");
}

function renderQrCodeBox(containerId, codeText, sizePx) {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.innerHTML = "";
  const text = String(codeText || "MEJAPASS");
  const size = sizePx || 160;

  if (typeof QRCode === "function") {
    new QRCode(el, {
      text,
      width: size,
      height: size,
      colorDark: "#0f172a",
      colorLight: "#ffffff",
      correctLevel: QRCode.CorrectLevel.M,
    });
  } else {
    el.innerHTML =
      '<div class="text-xs font-bold text-stone-500 p-3 border rounded-xl">' +
      "QR offline — kode: " + escapeAttr(text) +
      "</div>";
  }
}

function copyScanCode(code) {
  if (!code) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(String(code)).catch(() => {});
  }
  showToast("Kode disalin: " + code);
}

function scrollToReceiptCard() {
  const card = document.getElementById("receipt-card");
  if (!card) return;
  setTimeout(() => card.scrollIntoView({ behavior: "smooth", block: "center" }), 60);
}

function normalizeOrderForSession(order, fallbackItems) {
  const rawItems =
    Array.isArray(order.items) && order.items.length
      ? order.items
      : Array.isArray(fallbackItems)
      ? fallbackItems
      : [];

  const totalFromItems = rawItems.reduce(
    (sum, it) => sum + Number(it.qty || 1) * Number(it.unit_price || it.price || 0),
    0
  );

  return {
    invoice_code: order.invoice_code || "INV-" + Date.now(),
    barcode_code: order.barcode_code || order.session_code || order.invoice_code,
    session_code: order.session_code || activeSessionCode || "",
    table_number: order.table_number || TABLE_NO,
    customer_name: String(order.customer_name || "Tamu").trim(),
    payment_method: order.payment_method || paymentMethod,
    payment_status: order.payment_status || (order.payment_method === "qris" ? "paid" : "pending"),
    total_amount: Number(order.total_amount || totalFromItems || 0),
    is_addon: Boolean(order.is_addon),
    items: rawItems.map((it) => ({
      item_name: it.item_name || it.name || "Menu",
      qty: Number(it.qty || 1),
      unit_price: Number(it.unit_price || it.price || 0),
      note: String(it.note || "").trim(),
    })),
  };
}

function groupOrdersByCustomer(orders) {
  const groups = new Map();
  orders.forEach((ord) => {
    const key = String(ord.customer_name || "Tamu").trim().toLowerCase() || "tamu";
    if (!groups.has(key)) {
      groups.set(key, {
        customer_name: String(ord.customer_name || "Tamu").trim(),
        orders: [],
        items: [],
        total: 0,
        allPaid: true,
      });
    }
    const g = groups.get(key);
    g.orders.push(ord);
    g.total += Number(ord.total_amount || 0);
    if (ord.payment_status !== "paid") g.allPaid = false;
    (ord.items || []).forEach((it) => {
      g.items.push({
        item_name: it.item_name,
        qty: Number(it.qty || 1),
        subtotal: Number(it.qty || 1) * Number(it.unit_price || 0),
        note: it.note || "",
        invoice_code: ord.invoice_code,
      });
    });
  });
  return Array.from(groups.values());
}

async function syncExplicitSessionFromUrl() {
  const fromQuery = getExplicitSessionCodeFromUrl();
  if (!fromQuery) {
    persistSessionCode("");
    sessionOrders = [];
    renderSessionBanner();
    return;
  }
  persistSessionCode(fromQuery);
  await syncSessionReceiptFromServer(fromQuery);
  renderSessionBanner();
}

async function syncSessionReceiptFromServer(code) {
  const cleanCode = String(code || "").trim();
  if (!cleanCode) return null;
  try {
    const { ok, data } = await fetchJsonWithTimeout(
      "/api/sessions/" + encodeURIComponent(cleanCode) + "/receipt"
    );
    if (!ok) return null;
    if (Array.isArray(data.orders)) {
      sessionOrders = data.orders.map((o) => normalizeOrderForSession(o, []));
    }
    return data;
  } catch (_) {
    return null;
  }
}

function renderSessionBanner() {
  const drawer = document.getElementById("cart-drawer");
  if (!drawer) return;
  let banner = document.getElementById("table-session-banner");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "table-session-banner";
    banner.className =
      "hidden rounded-2xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950 flex items-center justify-between gap-2";
    const anchor = document.getElementById("cust-name");
    const container = anchor ? anchor.closest(".grid") : null;
    if (container && container.parentNode) container.parentNode.insertBefore(banner, container);
  }

  if (!activeSessionCode && !sessionOrders.length) {
    banner.classList.add("hidden");
    return;
  }

  banner.classList.remove("hidden");
  banner.innerHTML =
    '<div class="min-w-0 flex-1">' +
      '<div class="font-black truncate">Sesi Perangkat Ini: ' + escapeAttr(activeSessionCode || TABLE_CODE) + "</div>" +
      '<div class="text-[11px]">' + sessionOrders.length + " transaksi di sesi ini.</div>" +
    "</div>" +
    '<button type="button" id="btn-show-session-receipt" class="px-2.5 py-1.5 rounded-xl bg-amber-900 text-white text-[10px] font-extrabold shrink-0">Lihat Nota</button>';

  const btn = document.getElementById("btn-show-session-receipt");
  if (btn) {
    btn.onclick = () => {
      renderGroupedSessionReceipt(lastSubmittedOrder);
      scrollToReceiptCard();
    };
  }
}

function renderSingleReceipt(order) {
  const card = document.getElementById("receipt-card");
  if (!card) return;
  const isQris = order.payment_method === "qris";
  const scanCode = order.session_code || order.barcode_code || order.invoice_code;
  const statusText =
    order.payment_status === "paid"
      ? "LUNAS (MASUK DAPUR)"
      : "MENUNGGU VERIFIKASI KASIR";
  const labelText = isQris
    ? "QR Pembayaran & Bukti Pesanan"
    : "Scan Kode Verifikasi Kasir";
  const addonHtml = order.is_addon
    ? '<span class="px-1.5 py-0.5 rounded bg-amber-400 text-stone-950 font-black">TAMBAHAN</span>'
    : "";

  card.classList.remove("hidden");
  card.innerHTML =
    '<div class="flex flex-wrap items-center justify-between gap-2">' +
      '<span class="text-[10px] sm:text-[11px] font-black px-2.5 py-1 rounded-full bg-emerald-500 text-stone-950">' + escapeAttr(statusText) + "</span>" +
      '<span class="text-xs font-bold text-stone-300">' + escapeAttr(order.invoice_code) + "</span>" +
    "</div>" +
    '<div class="bg-white text-stone-900 rounded-2xl p-3 sm:p-4 text-center space-y-2.5">' +
      '<div class="text-[10px] font-extrabold uppercase tracking-wider text-stone-500">' + escapeAttr(labelText) + "</div>" +
      '<div class="flex justify-center"><div id="single-qr-box" class="p-2 bg-white rounded-xl border border-stone-200 inline-block"></div></div>' +
      '<div class="flex items-center justify-center gap-2">' +
        '<span class="text-sm font-black tracking-widest">' + escapeAttr(scanCode) + "</span>" +
        '<button type="button" data-copy-code="' + escapeAttr(scanCode) + '" class="btn-copy-qr px-3 py-1 rounded-lg bg-stone-900 text-white text-[10px] font-extrabold">Salin</button>' +
      "</div>" +
    "</div>" +
    '<div class="text-xs text-stone-200 space-y-1">' +
      "<div>Pemesan: <b>" + escapeAttr(order.customer_name) + "</b> • Meja <b>" + escapeAttr(order.table_number) + "</b> " + addonHtml + "</div>" +
      "<div>Total: <b>" + formatRp(order.total_amount) + "</b> (" + escapeAttr((order.payment_method || "").toUpperCase()) + ")</div>" +
    "</div>";

  renderQrCodeBox("single-qr-box", scanCode, 160);
  scrollToReceiptCard();
}

function renderGroupedSessionReceipt(latestOrder) {
  const card = document.getElementById("receipt-card");
  if (!card) return;
  const ordersToGroup = sessionOrders.length
    ? sessionOrders
    : latestOrder
    ? [latestOrder]
    : [];
  if (!ordersToGroup.length) return;

  const groups = groupOrdersByCustomer(ordersToGroup);
  const baseCode =
    (latestOrder && (latestOrder.barcode_code || latestOrder.invoice_code)) ||
    activeSessionCode ||
    ordersToGroup[0].barcode_code ||
    ordersToGroup[0].invoice_code;
  const grandTotal = groups.reduce((acc, g) => acc + Number(g.total || 0), 0);

  card.classList.remove("hidden");
  const groupsHtml = groups
    .map((g) => {
      const itemsHtml = g.items
        .map((it) => {
          const noteHtml = it.note
            ? '<div class="text-[10px] text-stone-500 italic">Catatan: ' + escapeAttr(it.note) + "</div>"
            : "";
          return (
            '<div class="py-1 border-b border-stone-100 last:border-b-0">' +
              '<div class="flex justify-between gap-2 text-xs"><span>' + escapeAttr(it.item_name) + " × " + it.qty + "</span><b>" + formatRp(it.subtotal) + "</b></div>" +
              noteHtml +
            "</div>"
          );
        })
        .join("");
      const badgeHtml = g.allPaid
        ? '<span class="text-[10px] font-black px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">LUNAS</span>'
        : '<span class="text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">MENUNGGU</span>';
      return (
        '<div class="bg-white text-stone-900 rounded-2xl p-3 sm:p-4 space-y-2.5">' +
          '<div class="flex items-center justify-between gap-2"><span class="font-black text-sm">' + escapeAttr(g.customer_name) + "</span>" + badgeHtml + "</div>" +
          '<div class="space-y-1">' + itemsHtml + "</div>" +
          '<div class="flex items-center justify-between border-t pt-2"><span class="text-xs font-bold text-stone-600">Subtotal ' + escapeAttr(g.customer_name) + '</span><span class="text-sm sm:text-base font-black text-[#7a0a0a]">' + formatRp(g.total) + "</span></div>" +
        "</div>"
      );
    })
    .join("");

  card.innerHTML =
    '<div class="space-y-3">' +
      "<div>" +
        '<h3 class="text-base sm:text-lg font-black">Nota Independent Split Bill</h3>' +
        '<p class="text-[11px] text-stone-300">Meja ' + escapeAttr(TABLE_CODE) + " • " + groups.length + " pemesan • Total Sesi: <b>" + formatRp(grandTotal) + "</b></p>" +
      "</div>" +
      '<div class="bg-white text-stone-900 rounded-2xl p-3 text-center space-y-2">' +
        '<div class="text-[10px] font-extrabold uppercase tracking-wider text-stone-500">QR Verifikasi Pesanan / Kasir</div>' +
        '<div class="flex justify-center"><div id="session-shared-qr" class="p-2 bg-white rounded-xl border border-stone-200 inline-block"></div></div>' +
        '<div class="flex items-center justify-center gap-2">' +
          '<span class="text-xs font-black tracking-widest">' + escapeAttr(baseCode) + "</span>" +
          '<button type="button" data-copy-code="' + escapeAttr(baseCode) + '" class="btn-copy-qr px-2.5 py-0.5 rounded bg-stone-900 text-white text-[10px] font-extrabold">Salin</button>' +
        "</div>" +
      "</div>" +
      '<div class="space-y-2.5">' + groupsHtml + "</div>" +
    "</div>";

  renderQrCodeBox("session-shared-qr", baseCode, 140);
  scrollToReceiptCard();
}

function clearReceiptPreviewForDraftChange() {
  const card = document.getElementById("receipt-card");
  if (!card || !cart.length) return;
  card.classList.add("hidden");
}

function setDrawerOpen(open) {
  const backdrop = document.getElementById("cart-drawer-backdrop");
  if (!backdrop) return;
  if (open) backdrop.classList.remove("hidden");
  else backdrop.classList.add("hidden");
}

async function loadMenus() {
  const cached = readCache(MENUS_CACHE_KEY);
  if (Array.isArray(cached) && cached.length) {
    allMenus = dedupeMenus(cached);
    renderMenus();
  } else {
    renderMenuSkeletons(6);
  }

  try {
    const { ok, data } = await fetchJsonWithTimeout("/api/menus");
    if (!ok) throw new Error("Gagal mengambil data menu dari server");
    allMenus = dedupeMenus(data.menus);
    writeCache(MENUS_CACHE_KEY, allMenus);
    renderMenus();
  } catch (err) {
    if (allMenus.length) return;
    console.error(err);
    const grid = document.getElementById("menu-grid");
    const countEl = document.getElementById("menu-count-label");
    if (countEl) countEl.textContent = "0 Menu";
    if (grid) {
      grid.innerHTML =
        '<div class="col-span-full text-center py-12 text-sm font-bold text-red-700 bg-red-50 rounded-2xl border border-red-200 space-y-2">' +
          "<div>Gagal memuat menu dari database.</div>" +
          '<button type="button" id="btn-retry-menus" class="px-4 py-1.5 rounded-xl bg-[#7a0a0a] text-white text-xs font-extrabold">Coba Lagi</button>' +
        "</div>";
      const retryBtn = document.getElementById("btn-retry-menus");
      if (retryBtn) retryBtn.addEventListener("click", loadMenus);
    }
  }
}

function renderMenus() {
  const searchEl = document.getElementById("search-menu");
  const q = (searchEl ? searchEl.value : "").trim().toLowerCase();

  const filtered = allMenus
    .filter((m) => {
      const itemCat = (m.category || "").toLowerCase();
      const matchCat =
        activeCategory === "Semua" ||
        itemCat === activeCategory.toLowerCase() ||
        (activeCategory.toLowerCase() === "paket" &&
          (itemCat === "bundle" || Number(m.is_bundle) === 1)) ||
        (activeCategory.toLowerCase() === "cemilan" && itemCat === "snack");
      const matchQ = !q || (m.name || "").toLowerCase().includes(q);
      const price = Number(m.price || 0);
      const matchPrice =
        priceFilter === "all" ||
        (priceFilter === "under15" && price <= 15000) ||
        (priceFilter === "15to25" && price > 15000 && price <= 25000) ||
        (priceFilter === "over25" && price > 25000);
      return matchCat && matchQ && matchPrice;
    })
    .sort((a, b) => {
      if (priceSort === "asc") return Number(a.price || 0) - Number(b.price || 0);
      if (priceSort === "desc") return Number(b.price || 0) - Number(a.price || 0);
      return 0;
    });

  const countEl = document.getElementById("menu-count-label");
  if (countEl) countEl.textContent = filtered.length + " Menu";

  const grid = document.getElementById("menu-grid");
  if (!grid) return;

  if (!filtered.length) {
    grid.innerHTML =
      '<div class="col-span-full text-center py-12 text-sm font-bold text-stone-400 bg-white rounded-2xl border border-stone-200">Menu tidak ditemukan.</div>';
    return;
  }

  grid.innerHTML = filtered
    .map((m, idx) => {
      const available = Number(m.is_available) === 1;
      const urls = getDriveUrls(m.image_url, 360);
      const safeName = escapeAttr(m.name);
      const safeCat = escapeAttr(m.category);
      const safeDesc = escapeAttr(m.description || "");
      const inCartQty = getCartQtyForMenu(m.id);
      const loadAttr = idx < 4 ? 'loading="eager" fetchpriority="high"' : 'loading="lazy"';
      const delayMs = Math.min(idx * 25, 200);

      const mediaHtml = urls.primary
        ? '<div class="menu-media-box">' +
            '<div class="menu-media-loader"><span class="mp-spinner mp-spinner-sm"></span></div>' +
            '<img src="' + escapeAttr(urls.primary) + '" data-raw-url="' + escapeAttr(urls.primary) + '" data-fallback-url="' + escapeAttr(urls.fallback) + '" data-cat="' + safeCat + '" alt="' + safeName + '" ' + loadAttr + ' decoding="async" class="menu-media-img menu-drive-img" />' +
          "</div>"
        : '<div class="menu-media-box flex-col text-center px-2">' +
            '<span class="text-[10px] font-bold uppercase tracking-wider text-stone-400">' + safeCat + "</span>" +
            '<span class="text-xs font-extrabold text-stone-500 mt-1">Foto belum ditautkan</span>' +
          "</div>";

      const disabledAttr = available ? "" : "disabled";
      const cardStyle = available
        ? "bg-white border-stone-200/80 hover:border-[#7a0a0a]/45 hover:shadow-md"
        : "bg-stone-100 border-stone-200 opacity-60 cursor-not-allowed";

      const actionPill = !available
        ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-stone-200 text-stone-500">Habis</span>'
        : inCartQty > 0
        ? '<span class="min-w-[28px] h-7 px-2 rounded-full bg-[#7a0a0a] text-white text-[11px] font-black flex items-center justify-center shadow-xs">+' + inCartQty + "</span>"
        : '<span class="menu-add-btn w-7 h-7 rounded-full text-sm font-bold flex items-center justify-center">+</span>';

      return (
        '<button type="button" data-menu-id="' + m.id + '" ' + disabledAttr + ' style="animation-delay:' + delayMs + 'ms" class="menu-card-btn border ' + cardStyle + ' rounded-2xl overflow-hidden text-left shadow-xs flex flex-col justify-between">' +
          "<div>" + mediaHtml +
            '<div class="p-2.5 sm:p-3 pb-1">' +
              '<div class="text-xs sm:text-sm font-black text-stone-900 leading-snug line-clamp-2">' + safeName + "</div>" +
              (safeDesc ? '<div class="text-[10px] sm:text-[11px] text-stone-500 mt-0.5 line-clamp-1">' + safeDesc + "</div>" : "") +
            "</div>" +
          "</div>" +
          '<div class="px-2.5 sm:px-3 pb-2.5 sm:pb-3 pt-1.5 flex items-center justify-between gap-2">' +
            '<span class="text-xs sm:text-sm font-black text-stone-900 whitespace-nowrap">' + formatRp(m.price) + "</span>" +
            '<span data-menu-action-slot>' + actionPill + "</span>" +
          "</div>" +
        "</button>"
      );
    })
    .join("");

  grid.querySelectorAll("img.menu-drive-img").forEach((imgEl) => {
    if (imgEl.complete && imgEl.naturalWidth > 0) {
      markImageLoaded(imgEl);
    } else {
      imgEl.addEventListener("load", () => markImageLoaded(imgEl), { once: true });
    }
    imgEl.addEventListener("error", () => handleMenuImgError(imgEl), { once: true });
  });

  if (!grid.dataset.menuBound) {
    grid.dataset.menuBound = "1";
    grid.addEventListener("click", (e) => {
      const btn = e.target.closest("button.menu-card-btn[data-menu-id]");
      if (!btn || btn.disabled) return;
      openMenuDetail(Number(btn.dataset.menuId));
    });
  }
}

function openMenuDetail(menuId) {
  selectedDetailMenu = allMenus.find((m) => Number(m.id) === Number(menuId));
  if (!selectedDetailMenu) return;

  detailMenuQty = 1;
  const m = selectedDetailMenu;
  const urls = getDriveUrls(m.image_url, 640);

  let modal = document.getElementById("menu-detail-modal");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "menu-detail-modal";
    modal.className = "fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-4";
    modal.innerHTML =
      '<div class="bg-white rounded-3xl max-w-md w-full max-h-[90vh] overflow-y-auto shadow-2xl">' +
        '<div class="flex justify-end p-3">' +
          '<button type="button" id="btn-close-detail-modal" class="bg-stone-100 rounded-full px-4 py-2 text-xs font-bold">✕ Tutup</button>' +
        "</div>" +
        '<div id="detail-menu-content" class="px-5 pb-5 space-y-4"></div>' +
      "</div>";
    document.body.appendChild(modal);
    document.getElementById("btn-close-detail-modal").addEventListener("click", closeMenuDetail);
  }

  const imgHtml = urls.primary
    ? '<img id="detail-menu-img" src="' + escapeAttr(urls.primary) + '" data-fallback-url="' + escapeAttr(urls.fallback) + '" class="w-full h-full object-cover" alt="' + escapeAttr(m.name) + '">'
    : '<span class="text-stone-400 text-sm">Foto belum tersedia</span>';

  document.getElementById("detail-menu-content").innerHTML =
    '<div class="w-full h-56 bg-stone-100 rounded-2xl overflow-hidden flex items-center justify-center">' + imgHtml + "</div>" +
    "<div>" +
      '<div class="text-xs font-bold text-[#7a0a0a] uppercase">' + escapeAttr(m.category || "") + "</div>" +
      '<h2 class="text-2xl font-black text-stone-900 mt-1">' + escapeAttr(m.name) + "</h2>" +
      '<div class="text-xl font-black text-[#7a0a0a] mt-2">' + formatRp(m.price) + "</div>" +
    "</div>" +
    '<div class="space-y-3 border-t pt-4">' +
      '<div><h3 class="font-black text-sm">Deskripsi Menu</h3><p class="text-sm text-stone-600 mt-1">' + escapeAttr(m.description || "Belum ada deskripsi menu.") + "</p></div>" +
      "<div>" +
        '<h3 class="font-black text-sm mb-2">Catatan / Permintaan Khusus</h3>' +
        '<textarea id="detail-menu-note" rows="3" maxlength="300" placeholder="Contoh: Kurangi pedas, sambal dipisah, es sedikit..." class="w-full px-3 py-2.5 rounded-xl border border-stone-200 text-sm font-medium focus:outline-none focus:border-[#7a0a0a] resize-none"></textarea>' +
      "</div>" +
    "</div>" +
    '<div class="flex items-center justify-between border-t pt-4">' +
      '<span class="font-extrabold text-sm">Jumlah Pesanan</span>' +
      '<div class="flex items-center gap-4">' +
        '<button type="button" id="btn-detail-minus" class="w-9 h-9 rounded-xl bg-stone-100 font-black text-lg">−</button>' +
        '<span id="detail-menu-qty" class="font-black text-lg">1</span>' +
        '<button type="button" id="btn-detail-plus" class="w-9 h-9 rounded-xl bg-stone-100 font-black text-lg">+</button>' +
      "</div>" +
    "</div>" +
    '<button type="button" id="btn-confirm-detail-menu" class="w-full bg-[#e60000] hover:bg-[#c20000] text-white rounded-2xl py-3.5 font-black">Tambahkan ke Keranjang</button>';

  const detailImg = document.getElementById("detail-menu-img");
  if (detailImg) detailImg.addEventListener("error", () => handleMenuImgError(detailImg), { once: true });
  document.getElementById("btn-detail-minus").addEventListener("click", () => changeDetailQty(-1));
  document.getElementById("btn-detail-plus").addEventListener("click", () => changeDetailQty(1));
  document.getElementById("btn-confirm-detail-menu").addEventListener("click", confirmAddDetailMenu);

  modal.classList.remove("hidden");
}

function closeMenuDetail() {
  const modal = document.getElementById("menu-detail-modal");
  if (modal) modal.classList.add("hidden");
}

function changeDetailQty(amount) {
  detailMenuQty = Math.max(1, detailMenuQty + amount);
  const qtyEl = document.getElementById("detail-menu-qty");
  if (qtyEl) qtyEl.textContent = String(detailMenuQty);
}

function confirmAddDetailMenu() {
  if (!selectedDetailMenu) return;
  const noteEl = document.getElementById("detail-menu-note");
  const note = noteEl ? noteEl.value.trim() : "";
  addToCart(selectedDetailMenu.id, detailMenuQty, note);
  closeMenuDetail();
}

function addToCart(menuId, qty, note) {
  const menu = allMenus.find((m) => Number(m.id) === Number(menuId));
  if (!menu) return;
  const itemQty = Math.max(1, Number(qty) || 1);
  const itemNote = String(note || "").trim();

  const existing = cart.find(
    (c) => Number(c.menu_id) === Number(menuId) && c.note === itemNote
  );
  if (existing) existing.qty += itemQty;
  else {
    cart.push({
      menu_id: menu.id,
      item_name: menu.name,
      unit_price: Number(menu.price || 0),
      qty: itemQty,
      note: itemNote,
    });
  }
  renderCart();
  syncMenuGridBadges();
  showToast(menu.name + " masuk keranjang");
}

function updateQty(idx, delta) {
  const i = Number(idx);
  if (!Number.isInteger(i) || i < 0 || i >= cart.length) return;
  cart[i].qty += Number(delta || 0);
  if (cart[i].qty <= 0) cart.splice(i, 1);
  renderCart();
  syncMenuGridBadges();
}

function syncMobileCartBar(totalQty, summaryText) {
  const bar = document.getElementById("mobile-cart-bar");
  const badge = document.getElementById("cart-badge");
  if (!bar) return;
  if (totalQty > 0) {
    bar.classList.remove("is-hidden");
    const sub = document.getElementById("mobile-footer-cart-sub");
    if (sub) sub.textContent = summaryText;
    if (badge) {
      badge.classList.remove("mp-pop");
      void badge.offsetWidth;
      badge.classList.add("mp-pop");
    }
  } else {
    bar.classList.add("is-hidden");
  }
}

function renderCart() {
  const list = document.getElementById("cart-list");
  const totalEl = document.getElementById("cart-total");
  const badgeEl = document.getElementById("cart-badge");
  const footerSumEl = document.getElementById("footer-cart-summary");
  const mobileFooterSumEl = document.getElementById("mobile-footer-cart-summary");
  const splitBox = document.getElementById("split-summary-box");
  const splitList = document.getElementById("split-summary-list");

  const totalQty = cart.reduce((acc, it) => acc + Number(it.qty || 0), 0);
  if (badgeEl) badgeEl.textContent = String(totalQty);

  if (!cart.length) {
    if (list) {
      list.innerHTML =
        '<div class="text-center py-8 text-xs font-bold text-stone-400 bg-stone-50 rounded-2xl border border-dashed border-stone-200">Klik kartu menu di katalog untuk menambahkan pesanan.</div>';
    }
    if (totalEl) totalEl.textContent = "Rp 0";
    if (footerSumEl) footerSumEl.textContent = "Keranjang: 0 item • Rp 0";
    if (mobileFooterSumEl) mobileFooterSumEl.textContent = "0 item • Rp 0";
    syncMobileCartBar(0, "0 item • Rp 0");
    if (splitBox) splitBox.classList.add("hidden");
    return;
  }

  let grandTotal = 0;
  if (list) {
    list.innerHTML = cart
      .map((item, idx) => {
        const sub = Number(item.qty || 0) * Number(item.unit_price || 0);
        grandTotal += sub;
        return (
          '<div class="bg-stone-50 border border-stone-200 rounded-2xl p-3 space-y-2">' +
            '<div class="flex items-start justify-between gap-2">' +
              "<div>" +
                '<div class="text-xs font-black text-stone-900">' + escapeAttr(item.item_name) + "</div>" +
                '<div class="text-[11px] font-bold text-[#7a0a0a]">' + formatRp(sub) + "</div>" +
              "</div>" +
              '<div class="flex items-center gap-1.5">' +
                '<button type="button" data-cart-idx="' + idx + '" data-delta="-1" class="cart-qty-btn w-6 h-6 rounded-lg bg-white border font-black text-xs">-</button>' +
                '<span class="text-xs font-black w-5 text-center">' + item.qty + "</span>" +
                '<button type="button" data-cart-idx="' + idx + '" data-delta="1" class="cart-qty-btn w-6 h-6 rounded-lg bg-[#7a0a0a] text-white font-black text-xs">+</button>' +
              "</div>" +
            "</div>" +
            '<input type="text" data-cart-idx="' + idx + '" value="' + escapeAttr(item.note) + '" placeholder="Catatan item (misal: pedas sedang, es dipisah)" class="cart-note-input w-full px-2.5 py-1.5 rounded-lg bg-white border border-stone-200 text-[11px] font-medium" />' +
          "</div>"
        );
      })
      .join("");

    list.querySelectorAll(".cart-qty-btn").forEach((btn) => {
      btn.addEventListener("click", () =>
        updateQty(Number(btn.dataset.cartIdx), Number(btn.dataset.delta))
      );
    });
    list.querySelectorAll(".cart-note-input").forEach((inp) => {
      inp.addEventListener("input", () => {
        const i = Number(inp.dataset.cartIdx);
        if (cart[i]) cart[i].note = inp.value;
      });
    });
  }

  const summaryText = totalQty + " item • " + formatRp(grandTotal);
  if (totalEl) totalEl.textContent = formatRp(grandTotal);
  if (footerSumEl) footerSumEl.textContent = "Keranjang: " + summaryText;
  if (mobileFooterSumEl) mobileFooterSumEl.textContent = summaryText;
  syncMobileCartBar(totalQty, "Sesi Meja " + TABLE_CODE + " • Ketuk untuk bayar");

  if (splitBox && splitList) {
    if (billMode === "split") {
      const custInput = document.getElementById("cust-name");
      const activeName = (custInput ? custInput.value : "").trim() || "Pemesan Baru";
      const existingGroups = groupOrdersByCustomer(sessionOrders);
      splitBox.classList.remove("hidden");

      const rows = existingGroups
        .filter((g) => g.customer_name.toLowerCase() !== activeName.toLowerCase())
        .map((g) => {
          const badge = g.allPaid ? "LUNAS" : "MENUNGGU";
          return (
            '<div class="flex justify-between"><span>' +
            escapeAttr(g.customer_name) +
            " (" + badge + ")</span><b>" +
            formatRp(g.total) +
            "</b></div>"
          );
        });
      rows.push(
        '<div class="flex justify-between text-[#7a0a0a]"><span>' +
          escapeAttr(activeName) +
          " (Pesanan Ini)</span><b>" +
          formatRp(grandTotal) +
          "</b></div>"
      );
      splitList.innerHTML = rows.join("");
    } else {
      splitBox.classList.add("hidden");
    }
  }
}

function openConfirmModal(title, body, onConfirm) {
  const titleEl = document.getElementById("modal-title");
  const bodyEl = document.getElementById("modal-body");
  const modal = document.getElementById("confirm-modal");
  if (titleEl) titleEl.textContent = title;
  if (bodyEl) bodyEl.textContent = body;
  pendingModalAction = onConfirm;
  if (modal) modal.classList.remove("hidden");
}

/* === EVENT LISTENERS === */
document.addEventListener("click", (e) => {
  const copyBtn = e.target.closest(".btn-copy-qr");
  if (copyBtn) copyScanCode(copyBtn.dataset.copyCode);
});

const tableBadge = document.getElementById("table-badge");
if (tableBadge) {
  tableBadge.addEventListener("click", () => {
    secretClicks += 1;
    clearTimeout(secretTimer);
    secretTimer = setTimeout(() => {
      secretClicks = 0;
    }, 1800);
    if (secretClicks >= 5) {
      secretClicks = 0;
      unlockStaffBar();
    }
  });
}

window.addEventListener("keydown", (e) => {
  const activeTag = document.activeElement ? document.activeElement.tagName : "";
  if (["INPUT", "TEXTAREA", "SELECT"].includes(activeTag)) return;
  keyBuffer = (keyBuffer + String(e.key || "").toLowerCase()).slice(-7);
  if (keyBuffer === "mpadmin") {
    keyBuffer = "";
    unlockStaffBar();
  }
});

const custNameInput = document.getElementById("cust-name");
if (custNameInput) {
  custNameInput.addEventListener("input", () => {
    if (billMode === "split") renderCart();
  });
}

const clearCartBtn = document.getElementById("btn-clear-cart");
if (clearCartBtn) {
  clearCartBtn.addEventListener("click", () => {
    if (!cart.length) return;
    openConfirmModal("Kosongkan Keranjang?", "Semua item di keranjang ini akan dihapus.", () => {
      cart = [];
      renderCart();
      syncMenuGridBadges();
    });
  });
}

const openDrawerBtn = document.getElementById("btn-open-drawer");
if (openDrawerBtn) openDrawerBtn.addEventListener("click", () => setDrawerOpen(true));
const mobileBarBtn = document.getElementById("btn-mobile-bar-cart");
if (mobileBarBtn) mobileBarBtn.addEventListener("click", () => setDrawerOpen(true));
const closeDrawerBtn = document.getElementById("btn-close-drawer");
if (closeDrawerBtn) closeDrawerBtn.addEventListener("click", () => setDrawerOpen(false));
const drawerBackdrop = document.getElementById("cart-drawer-backdrop");
if (drawerBackdrop) {
  drawerBackdrop.addEventListener("click", (e) => {
    if (e.target.id === "cart-drawer-backdrop") setDrawerOpen(false);
  });
}

const modalCancelBtn = document.getElementById("modal-cancel");
if (modalCancelBtn) {
  modalCancelBtn.addEventListener("click", () => {
    const modal = document.getElementById("confirm-modal");
    if (modal) modal.classList.add("hidden");
    pendingModalAction = null;
  });
}

const modalOkBtn = document.getElementById("modal-ok");
if (modalOkBtn) {
  modalOkBtn.addEventListener("click", async () => {
    if (isSubmittingOrder) return;
    const confirmBtn = document.getElementById("btn-open-confirm");
    const action = pendingModalAction;
    pendingModalAction = null;
    const modal = document.getElementById("confirm-modal");
    if (modal) modal.classList.add("hidden");
    if (!action) return;

    isSubmittingOrder = true;
    modalOkBtn.disabled = true;
    if (confirmBtn) {
      confirmBtn.disabled = true;
      confirmBtn.innerHTML =
        '<span class="mp-spinner mp-spinner-sm" style="border-color:rgba(255,255,255,0.3);border-top-color:#fff;"></span><span>Memproses pesanan...</span>';
    }
    try {
      await action();
    } catch (err) {
      console.error("Order submit error:", err);
      showToast("Gagal terhubung ke server, coba lagi");
    } finally {
      isSubmittingOrder = false;
      modalOkBtn.disabled = false;
      if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.innerHTML = "<span>Konfirmasi &amp; Generate QR Pembayaran</span>";
      }
    }
  });
}

document.querySelectorAll(".cat-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    activeCategory = btn.dataset.cat;
    document.querySelectorAll(".cat-btn").forEach((b) => {
      b.className =
        b === btn
          ? "cat-btn px-4 py-1.5 rounded-full bg-[#7a0a0a] text-white shadow-xs whitespace-nowrap shrink-0 transition"
          : "cat-btn px-4 py-1.5 rounded-full bg-stone-200/65 text-stone-700 hover:bg-stone-200 whitespace-nowrap shrink-0 transition";
    });
    renderMenus();
  });
});

const priceFilterEl = document.getElementById("price-filter");
if (priceFilterEl) {
  priceFilterEl.addEventListener("change", () => {
    priceFilter = priceFilterEl.value;
    renderMenus();
  });
}

const priceSortEl = document.getElementById("price-sort");
if (priceSortEl) {
  priceSortEl.addEventListener("change", () => {
    priceSort = priceSortEl.value;
    renderMenus();
  });
}

const searchMenuEl = document.getElementById("search-menu");
if (searchMenuEl) searchMenuEl.addEventListener("input", renderMenus);

document.querySelectorAll(".bill-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    billMode = btn.dataset.bill;
    document.querySelectorAll(".bill-btn").forEach((b) => {
      b.className =
        b === btn
          ? "bill-btn py-2 px-3 rounded-xl border-2 border-[#7a0a0a] bg-[#7a0a0a] text-white text-xs font-extrabold"
          : "bill-btn py-2 px-3 rounded-xl border-2 border-stone-200 bg-stone-50 text-stone-700 text-xs font-extrabold";
    });
    clearReceiptPreviewForDraftChange();
    renderCart();
  });
});

document.querySelectorAll(".pay-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    paymentMethod = btn.dataset.pay;
    document.querySelectorAll(".pay-btn").forEach((b) => {
      b.className =
        b === btn
          ? "pay-btn py-2.5 px-3 rounded-xl border-2 border-emerald-600 bg-emerald-600 text-white text-xs font-extrabold text-left"
          : "pay-btn py-2.5 px-3 rounded-xl border-2 border-stone-200 bg-stone-50 text-stone-700 text-xs font-extrabold text-left";
    });
    clearReceiptPreviewForDraftChange();
  });
});

const openConfirmBtn = document.getElementById("btn-open-confirm");
if (openConfirmBtn) {
  openConfirmBtn.addEventListener("click", () => {
    if (isSubmittingOrder) return;
    const custEl = document.getElementById("cust-name");
    const customerName = custEl ? custEl.value.trim() : "";
    if (!customerName) {
      showToast("Isi Nama Pemesan terlebih dahulu");
      if (custEl) custEl.focus();
      return;
    }
    if (!cart.length) {
      showToast("Pilih minimal 1 menu terlebih dahulu");
      return;
    }

    const submittedSnapshot = cart.map((it) => ({ ...it }));
    const totalEl = document.getElementById("cart-total");
    const totalText = totalEl ? totalEl.textContent : "Rp 0";
    const payLabel = paymentMethod === "qris" ? "QRIS (QR Kotak)" : "Kasir / Tunai";
    const modeLabel = billMode === "split" ? "SPLIT BILL (BAYAR SENDIRI)" : "SINGLE BILL (1 HP)";

    openConfirmModal(
      "Konfirmasi & Generate QR?",
      "Meja " +
        TABLE_CODE +
        " • Pemesan: " +
        customerName +
        " • Mode: " +
        modeLabel +
        " • Pembayaran: " +
        payLabel +
        " • Total: " +
        totalText +
        ".",
      async () => {
        const waEl = document.getElementById("cust-wa");
        const payload = {
          table_number: TABLE_NO,
          order_type: "dine_in",
          bill_mode: billMode,
          device_token: DEVICE_TOKEN,
          session_code: activeSessionCode || undefined,
          customer_name: customerName,
          customer_wa: waEl ? waEl.value.trim() : "",
          payment_method: paymentMethod,
          items: submittedSnapshot,
        };

        const { ok, data: out } = await fetchJsonWithTimeout("/api/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          timeoutMs: 10000,
        });

        if (ok && out.order) {
          const normalized = normalizeOrderForSession(out.order, submittedSnapshot);
          if (normalized.session_code) persistSessionCode(normalized.session_code);

          lastSubmittedOrder = normalized;
          sessionOrders.push(normalized);
          renderSessionBanner();

          if (billMode === "split") {
            if (activeSessionCode) await syncSessionReceiptFromServer(activeSessionCode);
            renderGroupedSessionReceipt(normalized);
          } else {
            renderSingleReceipt(normalized);
          }

          cart = [];
          if (custEl) custEl.value = "";
          renderCart();
          syncMenuGridBadges();
          showToast("Pesanan berhasil dikirim!");
        } else {
          showToast(out.error || "Gagal mengirim pesanan");
        }
      }
    );
  });
}

renderPromoCarousel();
loadPromos();
loadMenus();
syncExplicitSessionFromUrl();


