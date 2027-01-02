// [MODUL 2 - ORDERS & SCAN] Antrean pesanan, konfirmasi bayar, nota, order manual, dan auto-scan
(() => {
  const { state, $, formatRp, escapeHtml, dedupeMenus, showToast, apiRequest } = window.KasirCore;

  let scanTimer = null;
  let isScanningFrame = false;
  let isConfirmingOrder = false;
  let isSubmittingManualOrder = false;
  let eventsBound = false;

  function normalizeOrder(raw = {}) {
    const rawStatus = String(raw.payment_status ?? raw.status ?? "").trim().toLowerCase();
    const isPaid = ["paid", "lunas", "settled", "settlement", "completed", "done"].includes(rawStatus);
    const items = Array.isArray(raw.items) ? raw.items : [];
    const computedTotal = items.reduce(
      (sum, it) => sum + Number(it.qty ?? 1) * Number(it.unit_price ?? it.price ?? 0),
      0
    );
    const totalAmount = Number(
      raw.total_amount ?? raw.total ?? raw.grand_total ?? raw.amount ?? computedTotal ?? 0
    );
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

  function isMenuAvailable(m) {
    return (
      m?.is_available !== false &&
      Number(m?.is_available ?? 1) !== 0 &&
      m?.stock_status !== "soldout"
    );
  }

  function stopWebcam() {
    if (scanTimer) {
      clearInterval(scanTimer);
      scanTimer = null;
    }
    isScanningFrame = false;
    state.webcamStream?.getTracks().forEach((t) => t.stop());
    state.webcamStream = null;
    $("scan-nota-video")?.classList.add("hidden");
    $("btn-capture-webcam")?.classList.add("hidden");
  }

  function renderMetrics() {
    const orders = getNormalizedOrders();
    const tables = Array.isArray(state.tables) ? state.tables : [];
    const totalTables = tables.length || 30;
    const emptyCount = tables.filter((t) => t.status === "empty").length;
    const occupiedCount = Math.max(0, tables.length - emptyCount);

    const menus = Array.isArray(state.menus) ? state.menus : [];
    const activeMenus = menus.filter(isMenuAvailable).length;
    const soldoutMenus = Math.max(0, menus.length - activeMenus);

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

  function syncOrderFilterButtons() {
    document.querySelectorAll(".order-filter-btn").forEach((btn) => {
      const active = btn.dataset.orderFilter === state.orderFilter;
      btn.className = active
        ? "order-filter-btn btn-press rounded-full bg-[#7a0a0a] px-4 py-1.5 text-xs font-extrabold text-white cursor-pointer"
        : "order-filter-btn btn-press rounded-full border border-slate-200 bg-slate-50 px-4 py-1.5 text-xs font-extrabold text-slate-700 hover:bg-slate-100 cursor-pointer";
    });
  }

  function renderOrders() {
    const orders = getNormalizedOrders();
    syncOrderFilterButtons();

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
            isSelected
              ? "border-[#7a0a0a] bg-red-50/30 shadow-xs"
              : "border-slate-200 bg-white hover:border-slate-300"
          }">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <span class="text-xs font-black text-slate-900">${escapeHtml(o.invoice_code)}</span>
                <span class="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-extrabold text-slate-700">${escapeHtml(tblText)}</span>
                ${o.is_addon ? `<span class="rounded-md bg-amber-200 px-2 py-0.5 text-[10px] font-black text-amber-950">TAMBAHAN</span>` : ""}
              </div>
              <span class="rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${
                isPaid ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
              }">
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
          <p class="text-[11px] font-semibold text-slate-500">Kode Scan: <b>${escapeHtml(order.barcode_code || "-")}</b> &bull; ${
            order.table_number ? `Meja ${Number(order.table_number)}` : "Take Away"
          }</p>
        </div>
        <span class="rounded-full px-2.5 py-1 text-[10px] font-extrabold ${
          isPaid ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
        }">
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
            ? `<button type="button" id="btn-detail-confirm-paid" class="btn-press flex-1 rounded-xl bg-emerald-600 hover:bg-emerald-700 py-2.5 px-3 text-xs font-extrabold text-white cursor-pointer disabled:opacity-60">Konfirmasi LUNAS &amp; Kirim Dapur</button>`
            : `<span class="flex-1 rounded-xl bg-emerald-50 border border-emerald-200 py-2.5 px-3 text-center text-xs font-extrabold text-emerald-800">Sudah Lunas (Status Dapur: ${escapeHtml(order.kitchen_status || "queued")})</span>`
        }
        <button type="button" id="btn-detail-open-receipt" class="btn-press rounded-xl border border-slate-300 bg-white hover:bg-slate-100 py-2.5 px-3.5 text-xs font-extrabold text-slate-800 cursor-pointer">Nota</button>
      </div>`;

    panel.querySelector("#btn-detail-confirm-paid")?.addEventListener("click", () => confirmOrderPaid(order.id));
    panel.querySelector("#btn-detail-open-receipt")?.addEventListener("click", () => openReceiptModal(order.id));
  }

  async function confirmOrderPaid(orderId) {
    if (isConfirmingOrder) return;
    isConfirmingOrder = true;

    const btn = $("btn-detail-confirm-paid");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Memproses...";
    }

    const prevOrders = [...getNormalizedOrders()];
    state.orders = prevOrders.map((o) =>
      Number(o.id) === Number(orderId)
        ? { ...o, payment_status: "paid", kitchen_status: "queued" }
        : o
    );
    renderMetrics();
    renderOrders();

    try {
      await apiRequest("/api/orders/confirm-payment", {
        method: "POST",
        body: JSON.stringify({ order_id: Number(orderId) }),
      });
      showToast("Pembayaran dikonfirmasi LUNAS & diteruskan ke dapur.", "success");
      if (typeof window.loadAllDashboardData === "function") {
        window.loadAllDashboardData({ includeSecondary: false, silent: false }).catch(() => {});
      }
    } catch (err) {
      state.orders = prevOrders;
      renderMetrics();
      renderOrders();
      showToast(err.message || "Gagal konfirmasi pembayaran.", "error");
    } finally {
      isConfirmingOrder = false;
    }
  }

  function openReceiptModal(orderId) {
    const order = getNormalizedOrders().find((o) => Number(o.id) === Number(orderId));
    if (!order || !$("rm-body") || !$("receipt-modal")) return;
    if ($("rm-store-label")) {
      $("rm-store-label").textContent = state.settings.store_name || "MEJAPASS Kedai Utama";
    }
    const itemsRows = (order.items || [])
      .map(
        (it) =>
          `<div class="flex justify-between text-xs"><span>${escapeHtml(it.item_name)} x${Number(it.qty || 1)}</span><b>${formatRp(
            Number(it.qty || 1) * Number(it.unit_price || 0)
          )}</b></div>`
      )
      .join("");
    $("rm-body").innerHTML = `
      <div class="flex justify-between"><span>Invoice</span><b>${escapeHtml(order.invoice_code)}</b></div>
      <div class="flex justify-between"><span>Barcode</span><b>${escapeHtml(order.barcode_code || "-")}</b></div>
      <div class="flex justify-between"><span>Pemesan</span><b>${escapeHtml(order.customer_name)}</b></div>
      <div class="flex justify-between"><span>Meja</span><b>${
        order.table_number ? `Meja ${Number(order.table_number)}` : "Take Away"
      }</b></div>
      <div class="border-t border-dashed border-slate-300 pt-2 space-y-1">${itemsRows}</div>
      <div class="border-t border-dashed border-slate-300 pt-2 flex justify-between text-sm font-black"><span>TOTAL</span><span class="text-brand-red">${formatRp(
        order.total_amount
      )}</span></div>`;
    $("receipt-modal").classList.remove("hidden");
  }

  function closeReceiptModal() {
    $("receipt-modal")?.classList.add("hidden");
  }

  function renderManualMenuSelect() {
    const sel = $("mo-menu-item");
    if (!sel) return;
    const uniqueMenus = dedupeMenus(state.menus);
    const source = uniqueMenus.filter(isMenuAvailable);
    sel.innerHTML = (source.length ? source : uniqueMenus)
      .map(
        (m) =>
          `<option value="${Number(m.id)}">${escapeHtml(m.name)} — ${formatRp(m.price)}</option>`
      )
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
      ? `<div class="flex flex-wrap items-center justify-between gap-2"><div><div class="font-black text-slate-900">${escapeHtml(
          found.invoice_code
        )} (${escapeHtml(found.barcode_code || "-")})</div><div class="text-[11px] text-slate-600">Pemesan: <b>${escapeHtml(
          found.customer_name
        )}</b> &bull; ${
          found.table_number ? `Meja ${Number(found.table_number)}` : "Take Away"
        } &bull; Status: <b>${escapeHtml((found.payment_status || "").toUpperCase())}</b></div></div><div class="text-sm font-black text-brand-red">${formatRp(
          found.total_amount
        )}</div></div>`
      : `<span class="text-red-700 font-bold">Order tidak ditemukan. Periksa kembali ID/Invoice atau Nomor Meja.</span>`;
  }

  async function startLiveCodeScanner(video) {
    const canvas = $("scan-nota-canvas");
    if (!video || !canvas) return;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const nativeDetector = "BarcodeDetector" in window ? new window.BarcodeDetector() : null;

    if (scanTimer) clearInterval(scanTimer);
    scanTimer = setInterval(async () => {
      if (isScanningFrame || !state.webcamStream || video.readyState < 2) return;
      isScanningFrame = true;
      try {
        const srcW = video.videoWidth || 640;
        const srcH = video.videoHeight || 480;
        const scale = Math.min(1, 640 / Math.max(srcW, srcH));
        const w = Math.max(1, Math.round(srcW * scale));
        const h = Math.max(1, Math.round(srcH * scale));
        canvas.width = w;
        canvas.height = h;
        ctx.drawImage(video, 0, 0, w, h);

        let detectedCode = "";
        if (nativeDetector) {
          const codes = await nativeDetector.detect(canvas);
          detectedCode = codes?.[0]?.rawValue || "";
        }
        if (!detectedCode && window.jsQR) {
          const imgData = ctx.getImageData(0, 0, w, h);
          detectedCode = window.jsQR(imgData.data, w, h)?.data || "";
        }

        if (detectedCode) {
          const clean = String(detectedCode).trim();
          if ($("scan-order-id")) $("scan-order-id").value = clean;
          findMatchingScanOrder();
          showToast(`Kode terdeteksi: ${clean}`, "success");
          stopWebcam();
        }
      } catch (_) {
      } finally {
        isScanningFrame = false;
      }
    }, 750);
  }

  function bindOrderAndScanEvents() {
    if (eventsBound) return;
    eventsBound = true;

    document.querySelectorAll(".order-filter-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.orderFilter = btn.dataset.orderFilter || "all";
        renderOrders();
      });
    });

    $("order-search-input")?.addEventListener("input", (e) => {
      state.orderSearch = e.target.value || "";
      renderOrders();
    });

    $("orders-list-container")?.addEventListener("click", (e) => {
      const card = e.target.closest(".order-row-card");
      if (!card) return;
      state.selectedOrderId = Number(card.dataset.orderId);
      renderOrders();
    });

    // Receipt Modal
    $("btn-close-receipt-modal")?.addEventListener("click", closeReceiptModal);
    $("btn-done-receipt-modal")?.addEventListener("click", closeReceiptModal);
    $("btn-print-receipt-action")?.addEventListener("click", () => window.print());
    $("receipt-modal")?.addEventListener("click", (e) => {
      if (e.target.id === "receipt-modal") closeReceiptModal();
    });

    // Manual Order Modal
    const manualModal = $("manual-order-modal");
    const closeManualModal = () => manualModal?.classList.add("hidden");
    $("btn-open-manual-order")?.addEventListener("click", () => {
      renderManualMenuSelect();
      manualModal?.classList.remove("hidden");
    });
    $("btn-close-manual-modal")?.addEventListener("click", closeManualModal);
    $("btn-cancel-manual")?.addEventListener("click", closeManualModal);
    manualModal?.addEventListener("click", (e) => {
      if (e.target === manualModal) closeManualModal();
    });

    $("manual-order-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (isSubmittingManualOrder) return;

      const submitBtn = e.currentTarget.querySelector('button[type="submit"]');
      const tableNo = Number($("mo-table")?.value || 1);
      const payMethod = $("mo-pay")?.value || "kasir";
      const customerName = ($("mo-customer")?.value || "").trim();
      const menuId = Number($("mo-menu-item")?.value || 0);
      const qty = Math.max(1, Number($("mo-qty")?.value || 1));
      const status = $("mo-status")?.value || "paid";
      const menuObj = (state.menus || []).find((m) => Number(m.id) === menuId);

      if (!customerName || !menuObj) {
        return showToast("Nama pemesan dan menu wajib dipilih.", "error");
      }

      isSubmittingManualOrder = true;
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = "Menyimpan...";
      }

      try {
        await apiRequest("/api/orders", {
          method: "POST",
          body: JSON.stringify({
            table_number: tableNo,
            customer_name: customerName,
            payment_method: payMethod,
            status,
            payment_status: status,
            items: [
              {
                menu_id: menuObj.id,
                item_name: menuObj.name,
                qty,
                unit_price: Number(menuObj.price || 0),
              },
            ],
          }),
        });
        e.currentTarget.reset();
        closeManualModal();
        showToast("Order manual kasir berhasil disimpan.", "success");
        if (typeof window.loadAllDashboardData === "function") {
          await window.loadAllDashboardData({ includeSecondary: false, silent: false });
        }
      } catch (err) {
        showToast(err.message || "Gagal menyimpan order manual.", "error");
      } finally {
        isSubmittingManualOrder = false;
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = "Simpan Order";
        }
      }
    });

    // Scan Nota
    $("btn-find-order-from-scan")?.addEventListener("click", findMatchingScanOrder);
    $("btn-confirm-scanned-order")?.addEventListener("click", async () => {
      if (!state.matchedScanOrder) findMatchingScanOrder();
      const target = state.matchedScanOrder;
      if (!target?.id) {
        return showToast("Pilih atau cari order terlebih dahulu.", "error");
      }
      await confirmOrderPaid(target.id);
    });

    $("scan-nota-file")?.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      stopWebcam();
      const reader = new FileReader();
      reader.onload = () => {
        const img = $("scan-nota-preview-img");
        if (img) img.src = String(reader.result || "");
        if ($("scan-nota-filename")) $("scan-nota-filename").textContent = file.name;
        $("scan-nota-preview-wrap")?.classList.remove("hidden");
        $("scan-nota-empty-box")?.classList.add("hidden");
      };
      reader.readAsDataURL(file);
    });

    $("btn-clear-nota-img")?.addEventListener("click", () => {
      if ($("scan-nota-file")) $("scan-nota-file").value = "";
      $("scan-nota-preview-wrap")?.classList.add("hidden");
      $("scan-nota-empty-box")?.classList.remove("hidden");
    });

    $("btn-toggle-webcam")?.addEventListener("click", async () => {
      if (state.webcamStream) {
        stopWebcam();
        return;
      }
      const video = $("scan-nota-video");
      if (!video || !navigator.mediaDevices?.getUserMedia) {
        return showToast("Kamera tidak didukung di browser ini.", "error");
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
          audio: false,
        });
        state.webcamStream = stream;
        video.srcObject = stream;
        video.classList.remove("hidden");
        $("btn-capture-webcam")?.classList.remove("hidden");
        $("scan-nota-empty-box")?.classList.add("hidden");
        startLiveCodeScanner(video);
      } catch (err) {
        showToast("Gagal membuka kamera: " + err.message, "error");
      }
    });

    $("btn-capture-webcam")?.addEventListener("click", () => {
      const video = $("scan-nota-video");
      const canvas = $("scan-nota-canvas");
      if (!video || !canvas || !state.webcamStream) return;
      canvas.width = video.videoWidth || 640;
      canvas.height = video.videoHeight || 480;
      canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
      const img = $("scan-nota-preview-img");
      if (img) img.src = dataUrl;
      if ($("scan-nota-filename")) $("scan-nota-filename").textContent = "kamera-nota.jpg";
      $("scan-nota-preview-wrap")?.classList.remove("hidden");
      stopWebcam();
    });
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
    bindOrderAndScanEvents,
  };

  document.addEventListener("DOMContentLoaded", () => {
    bindOrderAndScanEvents();
    renderMetrics();
    renderOrders();
    renderManualMenuSelect();
  });
})();