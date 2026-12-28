const mejaEl = document.getElementById("meja-app");
const TABLE_NO = Number(mejaEl && mejaEl.dataset ? mejaEl.dataset.tableNo : 1) || 1;
const TABLE_CODE = "M" + String(TABLE_NO).padStart(2, "0");
const SESSION_STORAGE_KEY = "mejapass_session_" + TABLE_CODE.toLowerCase();

let allMenus = [];
let activeCategory = "Semua";
let cart = [];
let billMode = "single";
let paymentMethod = "qris";
let pendingModalAction = null;
let secretClicks = 0;
let secretTimer = null;
let keyBuffer = "";
let selectedDetailMenu = null;
let detailMenuQty = 1;

let activeSessionCode = "";
let sessionOrders = [];
let lastSubmittedOrder = null;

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

function getInitialSessionCode() {
  const params = new URLSearchParams(window.location.search);
  const fromQuery = String(params.get("session") || params.get("code") || "").trim();
  if (fromQuery) {
    localStorage.setItem(SESSION_STORAGE_KEY, fromQuery);
    return fromQuery;
  }
  return String(localStorage.getItem(SESSION_STORAGE_KEY) || "").trim();
}

function persistSessionCode(code) {
  const clean = String(code || "").trim();
  activeSessionCode = clean;
  if (clean) {
    localStorage.setItem(SESSION_STORAGE_KEY, clean);
  } else {
    localStorage.removeItem(SESSION_STORAGE_KEY);
  }
}

function extractDriveId(rawUrl) {
  const raw = String(rawUrl || "").trim();
  if (!raw) return "";
  const match =
    raw.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) ||
    raw.match(/[?&]id=([a-zA-Z0-9_-]+)/) ||
    raw.match(/\/d\/([a-zA-Z0-9_-]+)/);
  return match ? match[1] : "";
}

function getDriveUrls(rawUrl, sizePx) {
  const size = sizePx || 400;
  const cacheKey = String(rawUrl || "") + "|" + String(size);
  if (driveUrlCache.has(cacheKey)) {
    return driveUrlCache.get(cacheKey);
  }

  const raw = String(rawUrl || "").trim();
  if (!raw || raw.startsWith("TEMPEL_LINK_DRIVE_")) {
    const empty = { primary: "", fallback: "" };
    driveUrlCache.set(cacheKey, empty);
    return empty;
  }

  let resolved = raw;
  if (typeof resolveDriveImageUrl === "function") {
    const fromHelper = String(resolveDriveImageUrl(raw) || "").trim();
    if (fromHelper && !fromHelper.startsWith("TEMPEL_LINK_DRIVE_")) {
      resolved = fromHelper;
    }
  }

  const fileId = extractDriveId(resolved) || (raw.includes("drive.google.com") ? extractDriveId(raw) : "");
  let result;
  if (fileId) {
    result = {
      primary: "https://lh3.googleusercontent.com/d/" + fileId + "=w" + size,
      fallback: "https://drive.google.com/thumbnail?id=" + fileId + "&sz=w" + size,
    };
  } else {
    result = { primary: resolved, fallback: "" };
  }

  driveUrlCache.set(cacheKey, result);
  return result;
}

function handleMenuImgError(imgEl) {
  const fallbackUrl = imgEl.getAttribute("data-fallback-url") || "";
  const alreadyTriedFallback = imgEl.getAttribute("data-tried-fallback") === "1";

  if (fallbackUrl && !alreadyTriedFallback) {
    imgEl.setAttribute("data-tried-fallback", "1");
    imgEl.src = fallbackUrl;
    return;
  }

  const cat = escapeAttr(imgEl.getAttribute("data-cat") || "Menu");
  const box = imgEl.closest(".menu-media-box");
  if (box) {
    box.className = "menu-media-box flex-col text-center";
    box.innerHTML =
      '<span class="text-[11px] font-bold text-slate-400">' + cat + "</span>" +
      '<span class="text-xs font-extrabold text-slate-600 mt-1">Gagal muat link Drive</span>';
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
      text: text,
      width: size,
      height: size,
      colorDark: "#0f172a",
      colorLight: "#ffffff",
      correctLevel: QRCode.CorrectLevel.M,
    });
  } else {
    el.innerHTML =
      '<div class="text-xs font-bold text-slate-500 p-3 border rounded-xl">' +
      "QR offline — kode: " + escapeAttr(text) +
      "</div>";
  }
}

function copyScanCode(code) {
  if (!code) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(String(code)).catch(() => {});
  }
  alert("Kode scan disalin: " + code);
}

function normalizeOrderForSession(order, fallbackItems) {
  const rawItems = Array.isArray(order.items) && order.items.length
    ? order.items
    : (Array.isArray(fallbackItems) ? fallbackItems : []);

  const totalFromItems = rawItems.reduce(
    (sum, it) => sum + Number(it.qty || 1) * Number(it.unit_price || it.price || 0),
    0
  );

  return {
    invoice_code: order.invoice_code || ("INV-" + Date.now()),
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

async function syncActiveTableSession() {
  const preferredCode = getInitialSessionCode();
  try {
    const url = preferredCode
      ? "/api/tables/" + TABLE_NO + "/active-session?session=" + encodeURIComponent(preferredCode)
      : "/api/tables/" + TABLE_NO + "/active-session";
    const res = await fetch(url);
    if (!res.ok) return;
    const data = await res.json();
    if (data && data.session && data.session.session_code) {
      persistSessionCode(data.session.session_code);
      if (Array.isArray(data.orders)) {
        sessionOrders = data.orders.map((o) => normalizeOrderForSession(o, []));
      }
      renderSessionBanner();
    }
  } catch (_) {
    // Fallback diam jika backend sesi meja belum diaktifkan
  }
}

async function syncSessionReceiptFromServer(code) {
  if (!code) return null;
  try {
    const res = await fetch("/api/sessions/" + encodeURIComponent(code) + "/receipt");
    if (!res.ok) return null;
    const data = await res.json();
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
    banner.className = "hidden rounded-2xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950 flex items-center justify-between gap-2";
    const anchor = document.getElementById("cust-name");
    const container = anchor ? anchor.closest(".grid") : null;
    if (container && container.parentNode) {
      container.parentNode.insertBefore(banner, container);
    }
  }

  if (!activeSessionCode && !sessionOrders.length) {
    banner.classList.add("hidden");
    return;
  }

  const count = sessionOrders.length;
  banner.classList.remove("hidden");
  banner.innerHTML =
    '<div>' +
      '<div class="font-black">Sesi Meja Aktif: ' + escapeAttr(activeSessionCode || TABLE_CODE) + "</div>" +
      '<div class="text-[11px]">Pesananmu akan masuk ke nota meja yang sama (' + count + " transaksi) &amp; dikelompokkan per orang.</div>" +
    "</div>" +
    '<button type="button" id="btn-show-session-receipt" class="px-2.5 py-1.5 rounded-xl bg-amber-900 text-white text-[10px] font-extrabold shrink-0">Lihat Nota</button>';

  const btn = document.getElementById("btn-show-session-receipt");
  if (btn) {
    btn.addEventListener("click", () => renderGroupedSessionReceipt(lastSubmittedOrder));
  }
}

function renderSingleReceipt(order) {
  const card = document.getElementById("receipt-card");
  const isQris = order.payment_method === "qris";
  const scanCode = order.session_code || order.barcode_code || order.invoice_code;
  const statusText = order.payment_status === "paid"
    ? "LUNAS (MASUK DAPUR)"
    : "MENUNGGU VERIFIKASI KASIR";
  const labelText = isQris
    ? "QR Sesi Meja (Scan Sama untuk Teman Nyusul)"
    : "Scan Kode Verifikasi Kasir";
  const addonHtml = order.is_addon
    ? '<span class="px-1.5 py-0.5 rounded bg-amber-400 text-slate-950 font-black">TAMBAHAN</span>'
    : "";

  card.classList.remove("hidden");
  card.innerHTML =
    '<div class="flex flex-wrap items-center justify-between gap-2">' +
      '<span class="text-[10px] sm:text-[11px] font-black px-2.5 py-1 rounded-full bg-emerald-500 text-slate-950">' + escapeAttr(statusText) + "</span>" +
      '<span class="text-xs font-bold text-slate-300">' + escapeAttr(order.invoice_code) + "</span>" +
    "</div>" +
    '<div class="bg-white text-slate-900 rounded-2xl p-3 sm:p-4 text-center space-y-2.5">' +
      '<div class="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">' + escapeAttr(labelText) + "</div>" +
      '<div class="flex justify-center">' +
        '<div id="single-qr-box" class="p-2 bg-white rounded-xl border border-slate-200 inline-block"></div>' +
      "</div>" +
      '<div class="flex items-center justify-center gap-2">' +
        '<span class="text-sm font-black tracking-widest">' + escapeAttr(scanCode) + "</span>" +
        '<button type="button" data-copy-code="' + escapeAttr(scanCode) + '" class="btn-copy-qr px-3 py-1 rounded-lg bg-slate-900 text-white text-[10px] font-extrabold">Salin</button>' +
      "</div>" +
    "</div>" +
    '<div class="text-xs text-slate-200 space-y-1">' +
      "<div>Pemesan: <b>" + escapeAttr(order.customer_name) + "</b> • Meja <b>" + escapeAttr(order.table_number) + "</b> " + addonHtml + "</div>" +
      "<div>Total: <b>" + formatRp(order.total_amount) + "</b> (" + escapeAttr((order.payment_method || "").toUpperCase()) + ")</div>" +
    "</div>";

  renderQrCodeBox("single-qr-box", scanCode, 160);
}

function renderGroupedSessionReceipt(latestOrder) {
  const card = document.getElementById("receipt-card");
  const ordersToGroup = sessionOrders.length
    ? sessionOrders
    : (latestOrder ? [latestOrder] : []);

  if (!ordersToGroup.length) return;

  const groups = groupOrdersByCustomer(ordersToGroup);
  const baseCode =
    (latestOrder && (latestOrder.session_code || latestOrder.barcode_code)) ||
    activeSessionCode ||
    ordersToGroup[0].barcode_code ||
    ordersToGroup[0].invoice_code;

  const grandTotal = groups.reduce((acc, g) => acc + Number(g.total || 0), 0);

  card.classList.remove("hidden");

  const groupsHtml = groups.map((g) => {
    const itemsHtml = g.items.map((it) => {
      const noteHtml = it.note
        ? '<div class="text-[10px] text-slate-500 italic">Catatan: ' + escapeAttr(it.note) + "</div>"
        : "";
      return (
        '<div class="py-1 border-b border-slate-100 last:border-b-0">' +
          '<div class="flex justify-between gap-2 text-xs">' +
            "<span>" + escapeAttr(it.item_name) + " × " + it.qty + "</span>" +
            "<b>" + formatRp(it.subtotal) + "</b>" +
          "</div>" +
          noteHtml +
        "</div>"
      );
    }).join("");

    const badgeHtml = g.allPaid
      ? '<span class="text-[10px] font-black px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">LUNAS</span>'
      : '<span class="text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">MENUNGGU</span>';

    return (
      '<div class="bg-white text-slate-900 rounded-2xl p-3 sm:p-4 space-y-2.5">' +
        '<div class="flex items-center justify-between gap-2">' +
          '<span class="font-black text-sm">' + escapeAttr(g.customer_name) + "</span>" +
          badgeHtml +
        "</div>" +
        '<div class="space-y-1">' + itemsHtml + "</div>" +
        '<div class="flex items-center justify-between border-t pt-2">' +
          '<span class="text-xs font-bold text-slate-600">Subtotal ' + escapeAttr(g.customer_name) + "</span>" +
          '<span class="text-sm sm:text-base font-black text-[#E60000]">' + formatRp(g.total) + "</span>" +
        "</div>" +
      "</div>"
    );
  }).join("");

  card.innerHTML =
    '<div class="space-y-3">' +
      '<div class="flex items-start justify-between gap-2">' +
        "<div>" +
          '<h3 class="text-base sm:text-lg font-black">Nota Meja Dikelompokkan per Orang</h3>' +
          '<p class="text-[11px] text-slate-300">Meja ' + escapeAttr(TABLE_CODE) + " • " + groups.length + " pemesan • Total Meja: <b>" + formatRp(grandTotal) + "</b></p>" +
        "</div>" +
      "</div>" +
      '<div class="bg-white text-slate-900 rounded-2xl p-3 text-center space-y-2">' +
        '<div class="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">QR Sesi Sama (Teman Nyusul Scan Ini)</div>' +
        '<div class="flex justify-center">' +
          '<div id="session-shared-qr" class="p-2 bg-white rounded-xl border border-slate-200 inline-block"></div>' +
        "</div>" +
        '<div class="flex items-center justify-center gap-2">' +
          '<span class="text-xs font-black tracking-widest">' + escapeAttr(baseCode) + "</span>" +
          '<button type="button" data-copy-code="' + escapeAttr(baseCode) + '" class="btn-copy-qr px-2.5 py-0.5 rounded bg-slate-900 text-white text-[10px] font-extrabold">Salin</button>' +
        "</div>" +
      "</div>" +
      '<div class="space-y-2.5">' + groupsHtml + "</div>" +
    "</div>";

  renderQrCodeBox("session-shared-qr", baseCode, 140);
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
  try {
    const res = await fetch("/api/menus");
    if (!res.ok) throw new Error("Gagal mengambil data menu dari server");
    const data = await res.json();
    allMenus = dedupeMenus(data.menus);

    const sel = document.getElementById("test-menu-select");
    if (sel) {
      sel.innerHTML = allMenus.map((m) =>
        '<option value="' + m.id + '">#' + m.id + " • " + escapeAttr(m.name) + " (" + escapeAttr(m.category) + ")</option>"
      ).join("");
    }
    renderMenus();
  } catch (err) {
    console.error(err);
    const grid = document.getElementById("menu-grid");
    if (grid) {
      grid.innerHTML = '<div class="col-span-full text-center py-12 text-sm font-bold text-red-600 bg-red-50 rounded-2xl">Gagal memuat menu dari database.</div>';
    }
  }
}

function applyCatalogImageTransparency() {
  if (typeof applyTransparentBorderToImg !== "function") return;
  document.querySelectorAll("#menu-grid img[data-raw-url]").forEach((imgEl) => {
    if (imgEl.getAttribute("data-bg-cleaned") === "1") return;
    const rawUrl = imgEl.getAttribute("data-raw-url") || "";
    if (!rawUrl) return;
    const runClean = () => {
      if (imgEl.getAttribute("data-bg-cleaned") === "1") return;
      imgEl.setAttribute("data-bg-cleaned", "1");
      applyTransparentBorderToImg(imgEl, rawUrl, 22);
    };
    if (imgEl.complete && imgEl.naturalWidth > 0) runClean();
    else imgEl.addEventListener("load", runClean, { once: true });
  });
}

function renderMenus() {
  const searchEl = document.getElementById("search-menu");
  const q = (searchEl ? searchEl.value : "").trim().toLowerCase();
  const filtered = allMenus.filter((m) => {
    const itemCat = (m.category || "").toLowerCase();
    const matchCat =
      activeCategory === "Semua" ||
      itemCat === activeCategory.toLowerCase() ||
      (activeCategory.toLowerCase() === "cemilan" && itemCat === "snack");
    const matchQ = !q || (m.name || "").toLowerCase().includes(q);
    return matchCat && matchQ;
  });

  const grid = document.getElementById("menu-grid");
  if (!grid) return;

  if (!filtered.length) {
    grid.innerHTML = '<div class="col-span-full text-center py-12 text-sm font-bold text-slate-400 bg-slate-50 rounded-2xl">Menu tidak ditemukan.</div>';
    return;
  }

  grid.innerHTML = filtered.map((m, idx) => {
    const available = Number(m.is_available) === 1;
    const urls = getDriveUrls(m.image_url, 400);
    const safeName = escapeAttr(m.name);
    const safeCat = escapeAttr(m.category);
    const loadAttr = idx < 6 ? 'loading="eager" fetchpriority="high"' : 'loading="lazy"';

    const mediaHtml = urls.primary
      ? '<div class="menu-media-box">' +
          '<img src="' + escapeAttr(urls.primary) + '" data-raw-url="' + escapeAttr(urls.primary) + '" data-fallback-url="' + escapeAttr(urls.fallback) + '" data-cat="' + safeCat + '" alt="' + safeName + '" ' + loadAttr + ' decoding="async" class="menu-media-img menu-drive-img" />' +
        "</div>"
      : '<div class="menu-media-box flex-col text-center">' +
          '<span class="text-[11px] font-bold text-slate-400">' + safeCat + "</span>" +
          '<span class="text-xs font-extrabold text-slate-500 mt-1">Foto belum ditautkan</span>' +
        "</div>";

    const disabledAttr = available ? "" : "disabled";
    const cardBorder = available ? "border-slate-200 hover:border-[#E60000]" : "border-slate-200 bg-slate-100 opacity-60 cursor-not-allowed";
    const barBg = available ? "bg-[#E60000]" : "bg-slate-400";

    return (
      '<button type="button" data-menu-id="' + m.id + '" ' + disabledAttr + ' class="menu-card-btn border-2 ' + cardBorder + ' rounded-2xl overflow-hidden text-left transition shadow-xs">' +
        "<div>" + mediaHtml +
          '<div class="p-2.5 sm:p-3">' +
            '<div class="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">' + safeCat + "</div>" +
            '<div class="text-xs sm:text-sm font-black text-slate-900 leading-snug mt-0.5 line-clamp-2">' + safeName + "</div>" +
          "</div>" +
        "</div>" +
        '<div class="' + barBg + ' text-white font-black text-[11px] sm:text-xs px-2.5 sm:px-3.5 py-2 flex items-center justify-between gap-1">' +
          '<span class="whitespace-nowrap">' + formatRp(m.price) + "</span>" +
          '<span class="whitespace-nowrap">' + (available ? "+ Tambah" : "Habis") + "</span>" +
        "</div>" +
      "</button>"
    );
  }).join("");

  grid.querySelectorAll("img.menu-drive-img").forEach((imgEl) => {
    imgEl.addEventListener("error", () => handleMenuImgError(imgEl), { once: true });
  });

  grid.querySelectorAll("button.menu-card-btn[data-menu-id]").forEach((btn) => {
    btn.addEventListener("click", () => openMenuDetail(Number(btn.dataset.menuId)));
  });

  applyCatalogImageTransparency();
}

function openMenuDetail(menuId) {
  selectedDetailMenu = allMenus.find((m) => Number(m.id) === Number(menuId));
  if (!selectedDetailMenu) return;

  detailMenuQty = 1;
  const m = selectedDetailMenu;
  const urls = getDriveUrls(m.image_url, 800);

  let modal = document.getElementById("menu-detail-modal");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "menu-detail-modal";
    modal.className = "fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-4";
    modal.innerHTML =
      '<div class="bg-white rounded-3xl max-w-md w-full max-h-[90vh] overflow-y-auto shadow-2xl">' +
        '<div class="flex justify-end p-3">' +
          '<button type="button" id="btn-close-detail-modal" class="bg-slate-100 rounded-full px-4 py-2 font-bold">✕ Tutup</button>' +
        "</div>" +
        '<div id="detail-menu-content" class="px-5 pb-5 space-y-4"></div>' +
      "</div>";
    document.body.appendChild(modal);
    document.getElementById("btn-close-detail-modal").addEventListener("click", closeMenuDetail);
  }

  const imgHtml = urls.primary
    ? '<img id="detail-menu-img" src="' + escapeAttr(urls.primary) + '" data-fallback-url="' + escapeAttr(urls.fallback) + '" class="w-full h-full object-contain" alt="' + escapeAttr(m.name) + '">'
    : '<span class="text-slate-400 text-sm">Foto belum tersedia</span>';

  document.getElementById("detail-menu-content").innerHTML =
    '<div class="w-full h-56 bg-slate-50 rounded-2xl overflow-hidden flex items-center justify-center">' + imgHtml + "</div>" +
    "<div>" +
      '<div class="text-xs font-bold text-red-600 uppercase">' + escapeAttr(m.category || "") + "</div>" +
      '<h2 class="text-2xl font-black text-slate-900 mt-1">' + escapeAttr(m.name) + "</h2>" +
      '<div class="text-xl font-black text-red-600 mt-2">' + formatRp(m.price) + "</div>" +
    "</div>" +
    '<div class="space-y-3 border-t pt-4">' +
      '<div><h3 class="font-black text-sm">Deskripsi Menu</h3><p class="text-sm text-slate-600 mt-1">' + escapeAttr(m.description || "Belum ada deskripsi menu.") + "</p></div>" +
      '<div><h3 class="font-black text-sm">Rasa</h3><p class="text-sm text-slate-600 mt-1">' + escapeAttr(m.taste || "Belum diisi") + "</p></div>" +
      '<div><h3 class="font-black text-sm">Tekstur</h3><p class="text-sm text-slate-600 mt-1">' + escapeAttr(m.texture || "Belum diisi") + "</p></div>" +
      "<div>" +
        '<h3 class="font-black text-sm mb-2">Catatan / Permintaan Khusus</h3>' +
        '<textarea id="detail-menu-note" rows="3" maxlength="300" placeholder="Contoh: Kurangi pedas, sambal dipisah, atau permintaan lainnya..." class="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm font-medium focus:outline-none focus:border-red-500 resize-none"></textarea>' +
        '<p class="text-[11px] text-slate-400 mt-1">Opsional. Tulis permintaan khusus untuk menu ini.</p>' +
      "</div>" +
    "</div>" +
    '<div class="flex items-center justify-between border-t pt-4">' +
      '<span class="font-extrabold text-sm">Jumlah Pesanan</span>' +
      '<div class="flex items-center gap-4">' +
        '<button type="button" id="btn-detail-minus" class="w-9 h-9 rounded-xl bg-slate-100 font-black text-lg">−</button>' +
        '<span id="detail-menu-qty" class="font-black text-lg">1</span>' +
        '<button type="button" id="btn-detail-plus" class="w-9 h-9 rounded-xl bg-slate-100 font-black text-lg">+</button>' +
      "</div>" +
    "</div>" +
    '<button type="button" id="btn-confirm-detail-menu" class="w-full bg-[#E60000] hover:bg-[#820000] text-white rounded-2xl py-3.5 font-black">Tambahkan ke Keranjang</button>';

  const detailImg = document.getElementById("detail-menu-img");
  if (detailImg) {
    detailImg.addEventListener("error", () => handleMenuImgError(detailImg), { once: true });
  }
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
  document.getElementById("detail-menu-qty").textContent = String(detailMenuQty);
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
  const itemQty = qty || 1;
  const itemNote = note || "";

  const existing = cart.find((c) => Number(c.menu_id) === Number(menuId) && c.note === itemNote);
  if (existing) {
    existing.qty += itemQty;
  } else {
    cart.push({
      menu_id: menu.id,
      item_name: menu.name,
      unit_price: Number(menu.price),
      qty: itemQty,
      note: itemNote,
    });
  }
  renderCart();
}

function updateQty(idx, delta) {
  cart[idx].qty += delta;
  if (cart[idx].qty <= 0) cart.splice(idx, 1);
  renderCart();
}

function renderCart() {
  const list = document.getElementById("cart-list");
  const totalEl = document.getElementById("cart-total");
  const badgeEl = document.getElementById("cart-badge");
  const footerSumEl = document.getElementById("footer-cart-summary");
  const splitBox = document.getElementById("split-summary-box");
  const splitList = document.getElementById("split-summary-list");

  const totalQty = cart.reduce((acc, it) => acc + Number(it.qty || 0), 0);
  badgeEl.textContent = String(totalQty);

  if (!cart.length) {
    list.innerHTML = '<div class="text-center py-8 text-xs font-bold text-slate-400 bg-slate-50 rounded-2xl border border-dashed border-slate-200">Klik kartu menu di katalog untuk menambahkan pesanan.</div>';
    totalEl.textContent = "Rp 0";
    footerSumEl.textContent = "Keranjang: 0 item • Rp 0";
    splitBox.classList.add("hidden");
    return;
  }

  let grandTotal = 0;

  list.innerHTML = cart.map((item, idx) => {
    const sub = item.qty * item.unit_price;
    grandTotal += sub;

    return (
      '<div class="bg-slate-50 border border-slate-200 rounded-2xl p-3 space-y-2">' +
        '<div class="flex items-start justify-between gap-2">' +
          "<div>" +
            '<div class="text-xs font-black text-slate-900">' + escapeAttr(item.item_name) + "</div>" +
            '<div class="text-[11px] font-bold text-[#E60000]">' + formatRp(sub) + "</div>" +
          "</div>" +
          '<div class="flex items-center gap-1.5">' +
            '<button type="button" data-cart-idx="' + idx + '" data-delta="-1" class="cart-qty-btn w-6 h-6 rounded-lg bg-white border font-black text-xs">-</button>' +
            '<span class="text-xs font-black w-5 text-center">' + item.qty + "</span>" +
            '<button type="button" data-cart-idx="' + idx + '" data-delta="1" class="cart-qty-btn w-6 h-6 rounded-lg bg-[#E60000] text-white font-black text-xs">+</button>' +
          "</div>" +
        "</div>" +
        '<input type="text" data-cart-idx="' + idx + '" value="' + escapeAttr(item.note) + '" placeholder="Catatan item (misal: pedas sedang, es dipisah)" class="cart-note-input w-full px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-[11px] font-medium" />' +
      "</div>"
    );
  }).join("");

  list.querySelectorAll(".cart-qty-btn").forEach((btn) => {
    btn.addEventListener("click", () => updateQty(Number(btn.dataset.cartIdx), Number(btn.dataset.delta)));
  });
  list.querySelectorAll(".cart-note-input").forEach((inp) => {
    inp.addEventListener("input", () => {
      cart[Number(inp.dataset.cartIdx)].note = inp.value;
    });
  });

  totalEl.textContent = formatRp(grandTotal);
  footerSumEl.textContent = "Keranjang: " + totalQty + " item • " + formatRp(grandTotal);

  if (billMode === "split") {
    const activeName = (document.getElementById("cust-name").value || "Pemesan Baru").trim() || "Pemesan Baru";
    const existingGroups = groupOrdersByCustomer(sessionOrders);
    const currentGroup = existingGroups.find((g) => g.customer_name.toLowerCase() === activeName.toLowerCase());
    const currentSubtotal = (currentGroup ? currentGroup.total : 0) + grandTotal;

    splitBox.classList.remove("hidden");
    const rows = existingGroups
      .filter((g) => g.customer_name.toLowerCase() !== activeName.toLowerCase())
      .map((g) =>
        '<div class="flex justify-between"><span>' + escapeAttr(g.customer_name) + " (Sesi Meja)</span><b>" + formatRp(g.total) + "</b></div>"
      );
    rows.push('<div class="flex justify-between"><span>' + escapeAttr(activeName) + " (Pesanan Ini)</span><b>" + formatRp(currentSubtotal) + "</b></div>");
    splitList.innerHTML = rows.join("");
  } else {
    splitBox.classList.add("hidden");
  }
}

function openConfirmModal(title, body, onConfirm) {
  document.getElementById("modal-title").textContent = title;
  document.getElementById("modal-body").textContent = body;
  pendingModalAction = onConfirm;
  document.getElementById("confirm-modal").classList.remove("hidden");
}

document.addEventListener("click", (e) => {
  const copyBtn = e.target.closest(".btn-copy-qr");
  if (copyBtn) copyScanCode(copyBtn.dataset.copyCode);
});

const tableBadge = document.getElementById("table-badge");
if (tableBadge) {
  tableBadge.addEventListener("click", () => {
    secretClicks += 1;
    clearTimeout(secretTimer);
    secretTimer = setTimeout(() => { secretClicks = 0; }, 1800);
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

document.getElementById("cust-name").addEventListener("input", () => {
  if (billMode === "split") renderCart();
});

document.getElementById("btn-clear-cart").addEventListener("click", () => {
  if (!cart.length) return;
  openConfirmModal("Kosongkan Keranjang?", "Semua item di keranjang meja ini akan dihapus.", () => {
    cart = [];
    renderCart();
  });
});

document.getElementById("btn-open-drawer").addEventListener("click", () => setDrawerOpen(true));
document.getElementById("btn-close-drawer").addEventListener("click", () => setDrawerOpen(false));
document.getElementById("cart-drawer-backdrop").addEventListener("click", (e) => {
  if (e.target.id === "cart-drawer-backdrop") setDrawerOpen(false);
});

document.getElementById("modal-cancel").addEventListener("click", () => {
  document.getElementById("confirm-modal").classList.add("hidden");
  pendingModalAction = null;
});

document.getElementById("modal-ok").addEventListener("click", async () => {
  document.getElementById("confirm-modal").classList.add("hidden");
  if (pendingModalAction) await pendingModalAction();
  pendingModalAction = null;
});

document.getElementById("btn-apply-drive").addEventListener("click", async () => {
  const menuId = Number(document.getElementById("test-menu-select").value);
  const rawUrl = document.getElementById("test-drive-url").value.trim();
  if (!menuId || !rawUrl) {
    alert("Pilih menu dan tempel link Google Drive terlebih dahulu.");
    return;
  }
  const res = await fetch("/api/menus/" + menuId, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ image_url: rawUrl }),
  });
  if (res.ok) {
    document.getElementById("test-drive-url").value = "";
    driveUrlCache.clear();
    await loadMenus();
  }
});

document.querySelectorAll(".cat-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    activeCategory = btn.dataset.cat;
    document.querySelectorAll(".cat-btn").forEach((b) => {
      b.className = b === btn
        ? "cat-btn px-3.5 sm:px-4 py-1.5 rounded-full bg-white text-[#E60000] whitespace-nowrap shrink-0"
        : "cat-btn px-3.5 sm:px-4 py-1.5 rounded-full hover:bg-white/15 whitespace-nowrap shrink-0";
    });
    renderMenus();
  });
});

document.getElementById("search-menu").addEventListener("input", renderMenus);

document.querySelectorAll(".bill-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    billMode = btn.dataset.bill;
    document.querySelectorAll(".bill-btn").forEach((b) => {
      b.className = b === btn
        ? "bill-btn py-2 px-3 rounded-xl border-2 border-[#E60000] bg-[#E60000] text-white text-xs font-extrabold"
        : "bill-btn py-2 px-3 rounded-xl border-2 border-slate-200 bg-slate-50 text-slate-700 text-xs font-extrabold";
    });
    clearReceiptPreviewForDraftChange();
    renderCart();
  });
});

document.querySelectorAll(".pay-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    paymentMethod = btn.dataset.pay;
    document.querySelectorAll(".pay-btn").forEach((b) => {
      b.className = b === btn
        ? "pay-btn py-2.5 px-3 rounded-xl border-2 border-emerald-600 bg-emerald-600 text-white text-xs font-extrabold text-left"
        : "pay-btn py-2.5 px-3 rounded-xl border-2 border-slate-200 bg-slate-50 text-slate-700 text-xs font-extrabold text-left";
    });
    clearReceiptPreviewForDraftChange();
  });
});

document.getElementById("btn-open-confirm").addEventListener("click", () => {
  const customerName = document.getElementById("cust-name").value.trim();
  if (!customerName) {
    alert("Isi Nama Pemesan terlebih dahulu.");
    return;
  }
  if (!cart.length) {
    alert("Pilih minimal 1 menu terlebih dahulu.");
    return;
  }

  const submittedSnapshot = cart.map((it) => ({ ...it }));
  const totalText = document.getElementById("cart-total").textContent;
  const payLabel = paymentMethod === "qris" ? "QRIS (QR Kotak)" : "Kasir / Tunai";

  openConfirmModal(
    "Konfirmasi & Generate QR?",
    "Meja " + TABLE_CODE + " • Pemesan: " + customerName + " • Mode: " + billMode.toUpperCase() + " • Pembayaran: " + payLabel + " • Total: " + totalText + ".",
    async () => {
      const payload = {
        table_number: TABLE_NO,
        order_type: "dine_in",
        bill_mode: billMode,
        session_code: activeSessionCode || undefined,
        customer_name: customerName,
        customer_wa: document.getElementById("cust-wa").value.trim(),
        payment_method: paymentMethod,
        items: submittedSnapshot,
      };

      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const out = await res.json();
      if (res.ok && out.order) {
        const normalized = normalizeOrderForSession(out.order, submittedSnapshot);
        if (normalized.session_code) {
          persistSessionCode(normalized.session_code);
        }

        lastSubmittedOrder = normalized;
        sessionOrders.push(normalized);
        renderSessionBanner();

        if (billMode === "split") {
          await syncSessionReceiptFromServer(activeSessionCode);
          renderGroupedSessionReceipt(normalized);
        } else {
          renderSingleReceipt(normalized);
        }

        cart = [];
        document.getElementById("cust-name").value = "";
        renderCart();
      } else {
        alert(out.error || "Gagal mengirim pesanan.");
      }
    }
  );
});

loadMenus();
syncActiveTableSession();