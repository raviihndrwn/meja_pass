// [MODUL 2 - ORDERS & SCAN] Antrean pesanan, konfirmasi bayar, nota, dan auto-scan
(() => {
  const { state, $, formatRp, escapeHtml, dedupeMenus, showToast, apiRequest } = window.KasirCore;
  let scanTimer = null;

  function normalizeOrder(raw = {}) {
    const rawStatus = String(raw.payment_status ?? raw.status ?? "").trim().toLowerCase();
    const isPaid = ["paid", "lunas", "settled", "settlement", "completed", "done"].includes(rawStatus);
    const items = Array.isArray(raw.items) ? raw.items : [];
    const computedTotal = items.reduce(
      (sum, it) => sum + Number(it.qty ?? 1) * Number(it.unit_price ?? it.price ?? 0),
      0
    );
    const totalAmount = Number(raw.total_amount ?? raw.total ?? raw.grand_total ?? raw.amount ?? computedTotal ?? 0);
    const tableNum = raw.table_number ?? raw.table_no ?? raw.meja ?? null;

    return {
      ...raw,
      id: raw.id ?? raw.order_id,
      invoice_code: raw.invoice_code || raw.invoice || raw.code || `INV-${raw.id ?? ""}`,
      barcode_code: raw.barcode_code || raw.barcode || "",
      table_number: tableNum,
      customer_name: raw.customer_name || raw.buyer_name || raw.customer || "Tamu",
      payment_method: raw.payment_method || raw.method || "",
      payment_status: isPaid ? "paid" : "pending",
      kitchen_status: raw.kitchen_status || (isPaid ? "queued" : "waiting_payment"),
      total_amount: Number.isFinite(totalAmount) ? totalAmount : 0,
      items,
    };
  }

  function getNormalizedOrders() {
    const rawList = Array.isArray(state.orders)
      ? state.orders
      : Array.isArray(state.orders?.orders)
      ? state.orders.orders
      : Array.isArray(state.orders?.data)
      ? state.orders.data
      : [];
    const normalized = rawList.map(normalizeOrder);
    state.orders = normalized;
    return normalized;
  }

  function stopWebcam() {
    if (scanTimer) {
      clearInterval(scanTimer);
      scanTimer = null;
    }
    state.webcamStream?.getTracks().forEach((t) => t.stop());
    state.webcamStream = null;
    $("scan-nota-video")?.classList.add("hidden");
    $("btn-capture-webcam")?.classList.add("hidden");
  }

  function isMenuAvailable(m) {
    return m?.is_available !== false && Number(m?.is_available ?? 1) !== 0 && m?.stock_status !== "soldout";
  }

  function renderMetrics() {
    const orders = getNormalizedOrders();
    const totalTables = state.tables.length || 30;
    const emptyCount = state.tables.filter((t) => t.status === "empty").length;
    const occupiedCount = Math.max(0, state.tables.length - emptyCount);
    const activeMenus = state.menus.filter(isMenuAvailable).length;
    const soldoutMenus = Math.max(0, state.menus.length - activeMenus);
    const pendingOrders = orders.filter((o) => o.payment_status === "pending");
    const paidOrders = orders.filter((o) => o.payment_status === "paid");
    const sumByTotal = (list) => list.reduce((s, o) => s + Number(o.total_amount || 0), 0);

    if ($("metric-empty-tables")) $("metric-empty-tables").textContent = String(emptyCount);
    if ($("metric-total-tables")) $("metric-total-tables").textContent = String(totalTables);
    if ($("metric-occupied-tables")) $("metric-occupied-tables").textContent = `${occupiedCount} meja`;
    if ($("metric-active-menus")) $("metric-active-menus").textContent = String(activeMenus);
    if ($("metric-soldout-menus")) $("metric-soldout-menus").textContent = `${soldoutMenus} menu`;
    if ($("metric-pending-orders")) $("metric-pending-orders").textContent = String(pendingOrders.length);
    if ($("metric-pending-amount")) $("metric-pending-amount").textContent = formatRp(sumByTotal(pendingOrders));
    if ($("metric-paid-orders")) $("metric-paid-orders").textContent = String(paidOrders.length);
    if ($("metric-paid-revenue")) $("metric-paid-revenue").textContent = formatRp(sumByTotal(paidOrders));
  }

  function renderOrders() {
    const orders = getNormalizedOrders();

    document.querySelectorAll(".order-filter-btn").forEach((btn) => {
      const active = btn.dataset.orderFilter === state.orderFilter;
      btn.className = active
        ? "order-filter-btn rounded-full bg-[#7a0a0a] px-4 py-1.5 text-xs font-extrabold text-white transition cursor-pointer"
        : "order-filter-btn rounded-full border border-slate-200 bg-slate-50 px-4 py-1.5 text-xs font-extrabold text-slate-700 hover:bg-slate-100 transition cursor-pointer";
    });

    const listEl = $("orders-list-container");
    if (!listEl) return;

    const q = (state.orderSearch || "").trim().toLowerCase();
    const filtered = orders.filter((o) => {
      const matchStatus = state.orderFilter === "all" || o.payment_status === state.orderFilter;
      const tblLabel = o.table_number ? `meja ${o.table_number}` : "take away";
      const matchQ =
        !q ||
        [o.invoice_code, o.barcode_code, o.customer_name, tblLabel].some((v) =>
          String(v || "").toLowerCase().includes(q)
        );
      return matchStatus && matchQ;
    });

    if (!filtered.length) {
      listEl.innerHTML = `<div class="rounded-2xl border border-dashed border-slate-200 bg-slate-50 p-8 text-center text-xs font-bold text-slate-400">Belum ada pesanan yang sesuai filter.</div>`;
      renderOrderDetail(null);
      return;
    }

    if (!filtered.some((o) => Number(o.id) === Number(state.selectedOrderId))) {
      state.selectedOrderId = filtered[0].id;
    }

    listEl.innerHTML = filtered
      .map((o) => {
        const isSelected = Number(o.id) === Number(state.selectedOrderId);
        const isPaid = o.payment_status === "paid";
        const tblText = o.table_number ? `Meja ${String(o.table_number).padStart(2, "0")}` : "Take Away";
        return `
          <div data-order-id="${Number(o.id)}" class="order-row-card rounded-2xl border p-4 transition cursor-pointer ${
            isSelected ? "border-[#7a0a0a] bg-red-50/30 shadow-xs" : "border-slate-200 bg-white hover:border-slate-300"
          }">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <span class="text-xs font-black text-slate-900">${escapeHtml(o.invoice_code)}</span>
                <span class="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-extrabold text-slate-700">${escapeHtml(tblText)}</span>
                ${o.is_addon ? `<span class="rounded-md bg-amber-200 px-2 py-0.5 text-[10px] font-black text-amber-950">TAMBAHAN</span>` : ""}
              </div>
              <span class="rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${isPaid ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}">
                ${isPaid ? "LUNAS" : "MENUNGGU BAYAR"}
              </span>
            </div>
            <div class="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <span class="font-bold text-slate-800">${escapeHtml(o.customer_name)}</span>
                <span class="text-slate-400"> &bull; ${escapeHtml((o.payment_method || "").toUpperCase())} &bull; Dapur: <b>${escapeHtml(o.kitchen_status || "queued")}</b></span>
              </div>
              <span class="text-sm font-black text-brand-red">${formatRp(o.total_amount)}</span>
            </div>
          </div>`;
      })
      .join("");

    listEl.querySelectorAll(".order-row-card").forEach((card) => {
      card.addEventListener("click", () => {
        state.selectedOrderId = Number(card.dataset.orderId);
        renderOrders();
      });
    });

    renderOrderDetail(orders.find((o) => Number(o.id) === Number(state.selectedOrderId)) || null);
  }

  function renderOrderDetail(order) {
    const panel = $("order-detail-panel");
    if (!panel) return;
    if (!order) {
      panel.innerHTML = `<div class="text-center py-10 text-xs font-bold text-slate-400">Pilih pesanan untuk melihat rincian nota.</div>`;
      return;
    }

    const isPaid = order.payment_status === "paid";
    const itemsHtml = (order.items || []).length
      ? order.items
          .map(
            (it) => `
          <div class="flex items-start justify-between gap-2 border-b border-slate-200/70 pb-2 last:border-none last:pb-0">
            <div>
              <div class="font-bold text-slate-900">${escapeHtml(it.item_name)} <span class="text-slate-500">x${Number(it.qty || 1)}</span></div>
              ${it.note ? `<div class="text-[11px] text-amber-800 font-semibold">Catatan: ${escapeHtml(it.note)}</div>` : ""}
              ${it.split_person ? `<div class="text-[11px] text-slate-500">Patungan: ${escapeHtml(it.split_person)}</div>` : ""}
            </div>
            <div class="font-extrabold text-slate-800">${formatRp(Number(it.qty || 1) * Number(it.unit_price || 0))}</div>
          </div>`
          )
          .join("")
      : `<div class="text-slate-400 italic">Tidak ada rincian item.</div>`;

    panel.innerHTML = `
      <div class="flex items-start justify-between gap-2 border-b border-slate-200 pb-3">
        <div>
          <span class="text-[10px] font-extrabold uppercase tracking-wider text-maroon">Detail Pesanan</span>
          <h4 class="text-base font-black text-slate-950">${escapeHtml(order.invoice_code)}</h4>
          <p class="text-[11px] font-semibold text-slate-500">Kode Scan: <b>${escapeHtml(order.barcode_code || "-")}</b> &bull; ${order.table_number ? `Meja ${Number(order.table_number)}` : "Take Away"}</p>
        </div>
        <span class="rounded-full px-2.5 py-1 text-[10px] font-extrabold ${isPaid ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}">
          ${isPaid ? "LUNAS" : "MENUNGGU BAYAR"}
        </span>
      </div>
      <div class="space-y-1 text-xs">
        <div><span class="text-slate-500 font-semibold">Pemesan:</span> <b class="text-slate-900">${escapeHtml(order.customer_name)}</b></div>
        ${order.customer_wa ? `<div><span class="text-slate-500 font-semibold">WhatsApp:</span> <b class="text-slate-800">${escapeHtml(order.customer_wa)}</b></div>` : ""}
        <div><span class="text-slate-500 font-semibold">Metode:</span> <b class="text-slate-800">${escapeHtml((order.payment_method || "").toUpperCase())}</b> &bull; <span class="text-slate-500 font-semibold">Bill:</span> <b class="text-slate-800">${escapeHtml((order.bill_mode || "single").toUpperCase())}</b></div>
      </div>
      <div class="rounded-xl border border-slate-200 bg-white p-3 space-y-2 text-xs">
        <div class="text-[11px] font-extrabold text-slate-500 uppercase">Item Pesanan</div>
        ${itemsHtml}
      </div>
      <div class="flex items-center justify-between border-t border-slate-200 pt-3">
        <span class="text-xs font-extrabold text-slate-500">Total Tagihan</span>
        <span class="text-xl font-black text-brand-red">${formatRp(order.total_amount)}</span>
      </div>
      <div class="flex flex-wrap gap-2 pt-1">
        ${
          !isPaid
            ? `<button type="button" id="btn-detail-confirm-paid" class="flex-1 rounded-xl bg-emerald-600 hover:bg-emerald-700 py-2.5 px-3 text-xs font-extrabold text-white cursor-pointer">Konfirmasi LUNAS &amp; Kirim Dapur</button>`
            : `<span class="flex-1 rounded-xl bg-emerald-50 border border-emerald-200 py-2.5 px-3 text-center text-xs font-extrabold text-emerald-800">Sudah Lunas (Status Dapur: ${escapeHtml(order.kitchen_status || "queued")})</span>`
        }
        <button type="button" id="btn-detail-open-receipt" class="rounded-xl border border-slate-300 bg-white hover:bg-slate-100 py-2.5 px-3.5 text-xs font-extrabold text-slate-800 cursor-pointer">Nota</button>
      </div>`;

    panel.querySelector("#btn-detail-confirm-paid")?.addEventListener("click", () => confirmOrderPaid(order.id));
    panel.querySelector("#btn-detail-open-receipt")?.addEventListener("click", () => openReceiptModal(order.id));
  }

  async function confirmOrderPaid(orderId) {
    try {
      await apiRequest("/api/orders/confirm-payment", {
        method: "POST",
        body: JSON.stringify({ order_id: Number(orderId) }),
      });
      showToast("Pembayaran dikonfirmasi LUNAS & diteruskan ke dapur.", "success");
      if (typeof window.loadAllDashboardData === "function") {
        await window.loadAllDashboardData();
      }
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function openReceiptModal(orderId) {
    const order = getNormalizedOrders().find((o) => Number(o.id) === Number(orderId));
    if (!order || !$("rm-body") || !$("receipt-modal")) return;
    if ($("rm-store-label")) $("rm-store-label").textContent = state.settings.store_name || "MEJAPASS Kedai Utama";
    const itemsRows = (order.items || [])
      .map(
        (it) =>
          `<div class="flex justify-between text-xs"><span>${escapeHtml(it.item_name)} x${Number(it.qty || 1)}</span><b>${formatRp(Number(it.qty || 1) * Number(it.unit_price || 0))}</b></div>`
      )
      .join("");
    $("rm-body").innerHTML = `
      <div class="flex justify-between"><span>Invoice</span><b>${escapeHtml(order.invoice_code)}</b></div>
      <div class="flex justify-between"><span>Barcode</span><b>${escapeHtml(order.barcode_code || "-")}</b></div>
      <div class="flex justify-between"><span>Pemesan</span><b>${escapeHtml(order.customer_name)}</b></div>
      <div class="flex justify-between"><span>Meja</span><b>${order.table_number ? `Meja ${Number(order.table_number)}` : "Take Away"}</b></div>
      <div class="border-t border-dashed border-slate-300 pt-2 space-y-1">${itemsRows}</div>
      <div class="border-t border-dashed border-slate-300 pt-2 flex justify-between text-sm font-black"><span>TOTAL</span><span class="text-brand-red">${formatRp(order.total_amount)}</span></div>`;
    $("receipt-modal").classList.remove("hidden");
  }

  function renderManualMenuSelect() {
    const sel = $("mo-menu-item");
    if (!sel) return;
    const uniqueMenus = dedupeMenus(state.menus);
    const source = uniqueMenus.filter(isMenuAvailable);
    sel.innerHTML = (source.length ? source : uniqueMenus)
      .map((m) => `<option value="${Number(m.id)}">${escapeHtml(m.name)} — ${formatRp(m.price)}</option>`)
      .join("");
  }

  function findMatchingScanOrder() {
    const orders = getNormalizedOrders();
    const codeInput = ($("scan-order-id")?.value || "").trim().toLowerCase();
    const tableInput = Number($("scan-table-no")?.value || 0);
    const resultBox = $("scan-match-result");

    const byExactCode =
      codeInput &&
      orders.find((o) =>
        [o.id, o.invoice_code, o.barcode_code].some((v) => String(v || "").toLowerCase() === codeInput)
      );

    const byPartialCode =
      !byExactCode &&
      codeInput.length >= 4 &&
      orders.find((o) =>
        [o.invoice_code, o.barcode_code].some((v) => String(v || "").toLowerCase().includes(codeInput))
      );

    const byTable =
      !byExactCode &&
      !byPartialCode &&
      tableInput > 0 &&
      (orders.find((o) => Number(o.table_number) === tableInput && o.payment_status === "pending") ||
        orders.find((o) => Number(o.table_number) === tableInput));

    const found = byExactCode || byPartialCode || byTable || null;
    state.matchedScanOrder = found;
    if (!resultBox) return;

    resultBox.innerHTML = found
      ? `<div class="flex flex-wrap items-center justify-between gap-2"><div><div class="font-black text-slate-900">${escapeHtml(found.invoice_code)} (${escapeHtml(found.barcode_code || "-")})</div><div class="text-[11px] text-slate-600">Pemesan: <b>${escapeHtml(found.customer_name)}</b> &bull; ${found.table_number ? `Meja ${Number(found.table_number)}` : "Take Away"} &bull; Status: <b>${escapeHtml((found.payment_status || "").toUpperCase())}</b></div></div><div class="text-sm font-black text-brand-red">${formatRp(found.total_amount)}</div></div>`
      : `<span class="text-red-700 font-bold">Order tidak ditemukan. Periksa kembali ID/Invoice atau Nomor Meja.</span>`;
  }

  async function startLiveCodeScanner(video) {
    const canvas = $("scan-nota-canvas");
    if (!video || !canvas) return;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const nativeDetector = "BarcodeDetector" in window ? new window.BarcodeDetector() : null;

    scanTimer = setInterval(async () => {
      if (!state.webcamStream || video.readyState < 2) return;
      const w = video.videoWidth || 640;
      const h = video.videoHeight || 480;
      canvas.width = w;
      canvas.height = h;
      ctx.drawImage(video, 0, 0, w, h);

      let detectedCode = "";
      try {
        if (nativeDetector) {
          const codes = await nativeDetector.detect(canvas);
          detectedCode = codes?.[0]?.rawValue || "";
        }
        if (!detectedCode && window.jsQR) {
          const imgData = ctx.getImageData(0, 0, w, h);
          detectedCode = window.jsQR(imgData.data, w, h)?.data || "";
        }
      } catch (_) {}

      if (detectedCode) {
        const clean = String(detectedCode).trim();
        if ($("scan-order-id")) $("scan-order-id").value = clean;
        findMatchingScanOrder();
        showToast(`Kode terdeteksi: ${clean}`, "success");
        stopWebcam();
      }
    }, 700);
  }

  if (typeof window.loadAllDashboardData === "function" && !window.loadAllDashboardData.__ordersNormalized) {
    const origLoad = window.loadAllDashboardData;
    window.loadAllDashboardData = async (...args) => {
      const res = await origLoad(...args);
      getNormalizedOrders();
      renderMetrics();
      renderOrders();
      return res;
    };
    window.loadAllDashboardData.__ordersNormalized = true;
  }

  window.selectOrder = (id) => {
    state.selectedOrderId = Number(id);
    renderOrders();
  };
  window.confirmOrderPaid = confirmOrderPaid;
  window.openReceiptModal = openReceiptModal;
  window.KasirOrdersScan = {
    stopWebcam,
    normalizeOrder,
    renderMetrics,
    renderOrders,
    renderManualMenuSelect,
    findMatchingScanOrder,
    startLiveCodeScanner,
  };
})();