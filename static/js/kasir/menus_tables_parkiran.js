// [MODUL 3 - MENUS, TABLES, PARKIRAN & EVENTS] Mengelola CRUD menu, grid meja, layar parkiran, dan event listener
(() => {
  const { PARKIRAN_STORAGE_KEY, state, $, formatRp, escapeHtml, showToast, apiRequest } = window.KasirCore;
  const { stopWebcam, renderMetrics, renderOrders, renderManualMenuSelect, findMatchingScanOrder } = window.KasirOrdersScan;

  // Berpindah antar tab workspace kasir dan menghentikan kamera jika keluar dari tab Scan Nota
  function switchWorkspaceTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll(".ws-tab").forEach((btn) => {
      const active = btn.dataset.workspaceTab === tabName;
      btn.className = active
        ? "ws-tab rounded-lg bg-[#7a0a0a] px-3.5 py-2 text-xs font-extrabold text-white shadow-xs transition cursor-pointer"
        : "ws-tab rounded-lg px-3.5 py-2 text-xs font-extrabold text-slate-700 hover:bg-white/70 transition cursor-pointer";
    });
    document.querySelectorAll(".ws-panel").forEach((p) => p.classList.toggle("hidden", p.id !== `panel-${tabName}`));
    if (tabName !== "scan-nota") stopWebcam();
  }

  // Membuat modal edit menu secara dinamis sekali saja lalu memakainya berulang
  function ensureEditMenuModal() {
    if ($("edit-menu-modal")) return;
    const modal = document.createElement("div");
    modal.id = "edit-menu-modal";
    modal.className = "hidden fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4";
    modal.innerHTML = `
      <div class="bg-white rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-slate-200">
        <div class="flex items-center justify-between border-b border-slate-200 pb-3">
          <div><span class="text-[10px] font-extrabold uppercase tracking-wider text-maroon">Katalog Menu</span><h3 id="edit-menu-modal-title" class="text-base font-black text-slate-900">Edit Menu</h3></div>
          <button id="btn-close-edit-menu-modal" type="button" class="rounded-xl bg-slate-100 hover:bg-slate-200 px-3 py-1.5 text-xs font-black text-slate-700 cursor-pointer">Tutup &times;</button>
        </div>
        <form id="edit-menu-form" class="space-y-3 text-xs">
          <input id="edit-menu-id" type="hidden" />
          <div><label class="block font-extrabold text-slate-600 mb-1">Nama Menu *</label><input id="edit-menu-name" type="text" required class="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 font-semibold text-slate-900 focus:bg-white focus:border-[#7a0a0a] focus:outline-none" /></div>
          <div class="grid grid-cols-2 gap-3">
            <div><label class="block font-extrabold text-slate-600 mb-1">Kategori *</label><select id="edit-menu-cat" class="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-bold text-slate-800"><option value="Makanan">Makanan</option><option value="Minuman">Minuman</option><option value="Cemilan">Cemilan</option></select></div>
            <div><label class="block font-extrabold text-slate-600 mb-1">Harga (Rp) *</label><input id="edit-menu-price" type="number" min="0" step="500" required class="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 font-semibold text-slate-900" /></div>
          </div>
          <div><label class="block font-extrabold text-slate-600 mb-1">Link Foto (Google Drive / Cloudinary / Lokal)</label><input id="edit-menu-image" type="text" placeholder="https://..." class="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 font-medium text-slate-900" /></div>
          <label class="flex items-center gap-2 pt-1 font-bold text-slate-700 cursor-pointer"><input id="edit-menu-available" type="checkbox" class="rounded border-slate-300" /><span>Menu tersedia (aktif di katalog)</span></label>
          <div class="flex gap-2.5 pt-2">
            <button id="btn-cancel-edit-menu" type="button" class="flex-1 rounded-xl bg-slate-100 hover:bg-slate-200 py-2.5 font-extrabold text-slate-700 cursor-pointer">Batal</button>
            <button type="submit" class="flex-1 rounded-xl bg-[#7a0a0a] hover:bg-[#a30d0d] py-2.5 font-extrabold text-white cursor-pointer">Simpan Perubahan</button>
          </div>
        </form>
      </div>`;
    document.body.appendChild(modal);

    const closeModal = () => modal.classList.add("hidden");
    $("btn-close-edit-menu-modal")?.addEventListener("click", closeModal);
    $("btn-cancel-edit-menu")?.addEventListener("click", closeModal);
    modal.addEventListener("click", (e) => { if (e.target === modal) closeModal(); });

    $("edit-menu-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const menuId = Number($("edit-menu-id")?.value || 0);
      const name = ($("edit-menu-name")?.value || "").trim();
      const category = $("edit-menu-cat")?.value || "Makanan";
      const price = Math.max(0, Number($("edit-menu-price")?.value || 0));
      const image_url = ($("edit-menu-image")?.value || "").trim();
      const is_available = Boolean($("edit-menu-available")?.checked);
      if (!menuId || !name) return showToast("Nama menu wajib diisi.", "error");

      try {
        await apiRequest(`/api/menus/${menuId}`, { method: "PATCH", body: JSON.stringify({ name, category, price, image_url, is_available }) });
        closeModal();
        showToast(`Menu "${name}" berhasil diperbarui.`, "success");
        await loadAllDashboardData();
      } catch (err) { showToast(err.message, "error"); }
    });
  }

  function openEditMenuModal(menuId) {
    ensureEditMenuModal();
    const m = state.menus.find((x) => Number(x.id) === Number(menuId));
    if (!m) return showToast("Data menu tidak ditemukan.", "error");
    $("edit-menu-modal-title").textContent = `Edit Menu #${m.id}`;
    $("edit-menu-id").value = String(m.id);
    $("edit-menu-name").value = m.name || "";
    $("edit-menu-cat").value = m.category || "Makanan";
    $("edit-menu-price").value = String(Number(m.price || 0));
    $("edit-menu-image").value = m.image_url || "";
    $("edit-menu-available").checked = Number(m.is_available) === 1;
    $("edit-menu-modal")?.classList.remove("hidden");
  }

  async function deleteMenuItem(menuId) {
    const m = state.menus.find((x) => Number(x.id) === Number(menuId));
    const label = m ? `"${m.name}" (#${m.id})` : `menu #${menuId}`;
    if (!window.confirm(`Yakin ingin menghapus ${label} dari katalog?`)) return;
    try {
      await apiRequest(`/api/menus/${Number(menuId)}`, { method: "DELETE" });
      showToast(`${label} berhasil dihapus.`, "success");
      await loadAllDashboardData();
    } catch (err) { showToast(err.message, "error"); }
  }

  // Merender tabel katalog menu berdasarkan kategori aktif & kata kunci pencarian
  function renderMenusTable() {
    const tbody = $("menus-table-body");
    if (!tbody) return;
    document.querySelectorAll(".menu-cat-btn").forEach((btn) => {
      const active = btn.dataset.menuCat === state.menuCategory;
      btn.className = active
        ? "menu-cat-btn rounded-full bg-[#7a0a0a] px-3.5 py-1.5 text-xs font-extrabold text-white cursor-pointer"
        : "menu-cat-btn rounded-full border border-slate-200 bg-slate-50 px-3.5 py-1.5 text-xs font-extrabold text-slate-700 hover:bg-slate-100 cursor-pointer";
    });

    const q = state.menuSearch.trim().toLowerCase();
    const filtered = state.menus.filter(
      (m) =>
        (state.menuCategory === "Semua" || (m.category || "").toLowerCase() === state.menuCategory.toLowerCase()) &&
        (!q || (m.name || "").toLowerCase().includes(q))
    );

    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="py-8 text-center text-slate-400 font-bold">Belum ada data menu.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map((m) => {
        const available = Number(m.is_available) === 1;
        return `
          <tr class="hover:bg-slate-50/80">
            <td class="py-3 px-4 font-bold text-slate-500">#${m.id}</td>
            <td class="py-3 px-4 font-extrabold text-slate-900">${escapeHtml(m.name)}</td>
            <td class="py-3 px-4 font-bold text-slate-600">${escapeHtml(m.category)}</td>
            <td class="py-3 px-4 font-extrabold text-slate-900">${formatRp(m.price)}</td>
            <td class="py-3 px-4 max-w-xs truncate text-[11px] text-slate-500">${escapeHtml(m.image_url || "Belum ada link")}</td>
            <td class="py-3 px-4 text-center">
              <div class="inline-flex items-center justify-center gap-1.5 flex-wrap">
                <button type="button" onclick="toggleMenuAvailability(${m.id}, ${available ? 0 : 1})" class="rounded-full px-3 py-1 text-[11px] font-extrabold cursor-pointer ${available ? "bg-emerald-100 text-emerald-800 hover:bg-emerald-200" : "bg-red-100 text-red-800 hover:bg-red-200"}">${available ? "Tersedia" : "Habis"}</button>
                <button type="button" onclick="openEditMenuModal(${m.id})" class="rounded-lg border border-slate-300 bg-white hover:bg-slate-100 px-2.5 py-1 text-[11px] font-extrabold text-slate-700 cursor-pointer">Edit</button>
                <button type="button" onclick="deleteMenuItem(${m.id})" class="rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 px-2.5 py-1 text-[11px] font-extrabold text-red-700 cursor-pointer">Hapus</button>
              </div>
            </td>
          </tr>`;
      })
      .join("");
  }

  async function toggleMenuAvailability(menuId, nextAvail) {
    try {
      await apiRequest(`/api/menus/${Number(menuId)}`, { method: "PATCH", body: JSON.stringify({ is_available: Boolean(nextAvail) }) });
      showToast("Status stok menu diperbarui di database.", "success");
      await loadAllDashboardData();
    } catch (err) { showToast(err.message, "error"); }
  }

  // Merender grid status meja 01-30 (prioritas Menunggu Bayar jika ada order pending di meja tersebut)
  function renderTablesGrid() {
    const grid = $("tables-grid-container");
    if (!grid) return;
    const pendingSet = new Set(state.orders.filter((o) => o.payment_status === "pending" && o.table_number).map((o) => Number(o.table_number)));
    const list = state.tables.length ? state.tables : Array.from({ length: 30 }, (_, i) => ({ table_number: i + 1, status: "empty" }));

    const styleMap = {
      pending: ["border-amber-300 bg-amber-50 text-amber-950", "Menunggu Bayar"],
      occupied: ["border-[#7a0a0a]/50 bg-red-50 text-red-950", "Terisi"],
      cleaning: ["border-slate-300 bg-slate-100 text-slate-700", "Dibersihkan"],
      inactive: ["border-slate-200 bg-slate-50 text-slate-400", "Nonaktif"],
      empty: ["border-emerald-300 bg-emerald-50/80 text-emerald-950", "Kosong"],
    };

    grid.innerHTML = list
      .map((t) => {
        const no = Number(t.table_number);
        const key = pendingSet.has(no) ? "pending" : (t.status || "empty").toLowerCase();
        const [cardStyle, labelText] = styleMap[key] || styleMap.empty;
        return `<button type="button" onclick="openTableModal(${no})" class="rounded-2xl border p-3.5 text-left transition hover:shadow-sm cursor-pointer ${cardStyle}"><div class="text-sm font-black">Meja ${String(no).padStart(2, "0")}</div><div class="mt-1 text-[11px] font-extrabold">${labelText}</div></button>`;
      })
      .join("");
  }

  function openTableModal(tableNo) {
    state.activeTableModalNo = Number(tableNo);
    const tbl = state.tables.find((t) => Number(t.table_number) === state.activeTableModalNo);
    $("tam-title").textContent = `Status Meja ${String(tableNo).padStart(2, "0")}`;
    $("tam-desc").textContent = `Status saat ini di database: ${(tbl?.status || "empty").toUpperCase()}. Pilih status baru untuk meja ini.`;
    $("table-action-modal").classList.remove("hidden");
  }

  // Menyinkronkan tombol mode Hijau/Merah dengan kartu pratinjau layar depan parkiran
  function syncParkiranFormAndPreview() {
    const isGreen = Boolean(state.parkiran.canDineIn);
    if ($("btn-gate-green") && $("btn-gate-red")) {
      $("btn-gate-green").className = isGreen
        ? "rounded-2xl border-2 border-emerald-600 bg-emerald-100 p-4 text-left transition cursor-pointer ring-2 ring-emerald-500/30"
        : "rounded-2xl border-2 border-emerald-200 bg-emerald-50/50 p-4 text-left transition cursor-pointer opacity-75";
      $("btn-gate-red").className = !isGreen
        ? "rounded-2xl border-2 border-[#e60000] bg-red-100 p-4 text-left transition cursor-pointer ring-2 ring-red-500/30"
        : "rounded-2xl border-2 border-red-200 bg-red-50/60 p-4 text-left transition cursor-pointer opacity-75";
    }

    const welcome = ($("pk-welcome-text")?.value || "").trim() || state.parkiran.welcomeText;
    const status = $("pk-status")?.value || state.parkiran.parkingStatus;
    const slots = Number($("pk-slots")?.value ?? state.parkiran.parkingSlots);
    const announcement = ($("pk-announcement")?.value || "").trim() || state.parkiran.announcement;
    const totalTables = state.tables.length || 30;
    const emptyCount = state.tables.filter((t) => t.status === "empty").length;

    if ($("parkiran-preview-card")) {
      $("parkiran-preview-card").className = `rounded-[26px] border-t-4 border-white/40 p-6 sm:p-7 text-white shadow-xl space-y-5 transition-colors ${isGreen ? "bg-emerald-600" : "bg-[#b91c1c]"}`;
    }
    if ($("preview-pk-badge")) $("preview-pk-badge").textContent = isGreen ? "HIJAU • BISA MAKAN DI TEMPAT" : "MERAH • PENUH / TAKE AWAY";
    if ($("preview-pk-welcome")) $("preview-pk-welcome").textContent = welcome;
    if ($("preview-pk-announcement")) $("preview-pk-announcement").textContent = announcement;
    if ($("preview-pk-tables")) $("preview-pk-tables").textContent = `${emptyCount} / ${totalTables} Meja`;
    if ($("preview-pk-slots")) $("preview-pk-slots").textContent = `${status} (±${slots})`;
  }

  // Mengambil seluruh data dashboard secara paralel dari endpoint API Flask
  async function loadAllDashboardData() {
    try {
      const [ordersRes, menusRes, tablesRes, gateRes, settingsRes] = await Promise.all([
        apiRequest("/api/orders"),
        apiRequest("/api/menus"),
        apiRequest("/api/tables"),
        apiRequest("/api/gate-status"),
        apiRequest("/api/settings"),
      ]);

      state.orders = ordersRes.orders || [];
      if (!state.selectedOrderId || !state.orders.some((o) => Number(o.id) === Number(state.selectedOrderId))) {
        state.selectedOrderId = state.orders[0]?.id || null;
      }

      state.menus = window.KasirCore.dedupeMenus(menusRes.menus);
      state.tables = tablesRes.tables || [];
      state.settings = { ...state.settings, ...(settingsRes.settings || {}) };
      state.parkiran.canDineIn = Boolean(gateRes.can_dine_in);
      state.parkiran.mode = state.parkiran.canDineIn ? "green" : "red";

      const subEl = $("navbar-store-subtitle");
      const adminText = $("dash-admin-name")?.textContent || "";
      if (subEl && state.settings.store_name) {
        subEl.innerHTML = `${escapeHtml(state.settings.store_name)} &bull; <span id="dash-admin-name" class="font-bold text-slate-800">${escapeHtml(adminText)}</span>`;
      }

      renderMetrics();
      renderOrders();
      renderMenusTable();
      renderManualMenuSelect();
      renderTablesGrid();
      syncParkiranFormAndPreview();
    } catch (err) {
      console.error(err);
      showToast(err.message || "Gagal memuat data dari database.", "error");
    }
  }

  // Mendaftarkan seluruh event listener form, tombol, modal, dan input
  function bindEvents() {
    document.querySelectorAll(".ws-tab").forEach((btn) => btn.addEventListener("click", () => switchWorkspaceTab(btn.dataset.workspaceTab)));
    document.querySelectorAll(".order-filter-btn").forEach((btn) => btn.addEventListener("click", () => { state.orderFilter = btn.dataset.orderFilter; renderOrders(); }));
    $("order-search-input")?.addEventListener("input", (e) => { state.orderSearch = e.target.value || ""; renderOrders(); });
    document.querySelectorAll(".menu-cat-btn").forEach((btn) => btn.addEventListener("click", () => { state.menuCategory = btn.dataset.menuCat; renderMenusTable(); }));
    $("menu-search-input")?.addEventListener("input", (e) => { state.menuSearch = e.target.value || ""; renderMenusTable(); });

    $("add-menu-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = ($("new-menu-name")?.value || "").trim();
      const category = $("new-menu-cat")?.value || "Makanan";
      const price = Number($("new-menu-price")?.value || 0);
      const image_url = ($("new-menu-drive")?.value || "").trim();
      try {
        await apiRequest("/api/menus", { method: "POST", body: JSON.stringify({ name, category, price, image_url, is_available: true }) });
        e.target.reset();
        showToast("Menu baru berhasil disimpan ke database.", "success");
        await loadAllDashboardData();
      } catch (err) { showToast(err.message, "error"); }
    });

    const manualModal = $("manual-order-modal");
    $("btn-open-manual-order")?.addEventListener("click", () => { renderManualMenuSelect(); manualModal?.classList.remove("hidden"); });
    $("btn-close-manual-modal")?.addEventListener("click", () => manualModal?.classList.add("hidden"));
    $("btn-cancel-manual")?.addEventListener("click", () => manualModal?.classList.add("hidden"));

    $("manual-order-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const menuObj = state.menus.find((m) => Number(m.id) === Number($("mo-menu-item")?.value || 0));
      if (!menuObj) return showToast("Pilih menu terlebih dahulu.", "error");
      try {
        const createdRes = await apiRequest("/api/orders", {
          method: "POST",
          body: JSON.stringify({
            table_number: Number($("mo-table")?.value || 1),
            order_type: "dine_in",
            bill_mode: "single",
            customer_name: ($("mo-customer")?.value || "").trim(),
            payment_method: $("mo-pay")?.value || "kasir",
            items: [{ menu_id: menuObj.id, item_name: menuObj.name, unit_price: Number(menuObj.price), qty: Math.max(1, Number($("mo-qty")?.value || 1)) }],
          }),
        });
        const newId = createdRes.order?.id;
        if (newId && ($("mo-status")?.value || "paid") === "paid" && createdRes.order?.payment_status !== "paid") {
          await apiRequest("/api/orders/confirm-payment", { method: "POST", body: JSON.stringify({ order_id: newId }) });
        }
        e.target.reset();
        manualModal?.classList.add("hidden");
        showToast("Order manual tersimpan ke database.", "success");
        await loadAllDashboardData();
      } catch (err) { showToast(err.message, "error"); }
    });

    const receiptModal = $("receipt-modal");
    $("btn-close-receipt-modal")?.addEventListener("click", () => receiptModal?.classList.add("hidden"));
    $("btn-done-receipt-modal")?.addEventListener("click", () => receiptModal?.classList.add("hidden"));
    $("btn-print-receipt-action")?.addEventListener("click", () => { receiptModal?.classList.add("hidden"); showToast("Nota dikirim ke printer kasir.", "success"); });

    const tamModal = $("table-action-modal");
    $("btn-close-tam")?.addEventListener("click", () => tamModal?.classList.add("hidden"));
    document.querySelectorAll(".tam-status-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const tableNo = state.activeTableModalNo;
        if (!tableNo) return;
        const backendStatus = btn.dataset.setTableStatus === "pending" ? "occupied" : btn.dataset.setTableStatus;
        try {
          await apiRequest(`/api/tables/${tableNo}/status`, { method: "PATCH", body: JSON.stringify({ status: backendStatus }) });
          tamModal?.classList.add("hidden");
          showToast(`Status Meja ${String(tableNo).padStart(2, "0")} diperbarui.`, "success");
          await loadAllDashboardData();
        } catch (err) { showToast(err.message, "error"); }
      });
    });

    $("scan-nota-file")?.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      stopWebcam();
      const reader = new FileReader();
      reader.onload = () => {
        $("scan-nota-preview-img").src = reader.result;
        $("scan-nota-filename").textContent = file.name;
        $("scan-nota-preview-wrap").classList.remove("hidden");
        $("scan-nota-empty-box").classList.add("hidden");
      };
      reader.readAsDataURL(file);
    });

    $("btn-clear-nota-img")?.addEventListener("click", () => {
      $("scan-nota-file").value = "";
      $("scan-nota-preview-wrap").classList.add("hidden");
      $("scan-nota-empty-box").classList.remove("hidden");
    });

    // Satu listener bersih untuk Kamera Live + Auto-Scan
    $("btn-toggle-webcam")?.addEventListener("click", async () => {
      if (state.webcamStream) return stopWebcam();
      try {
        state.webcamStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        const video = $("scan-nota-video");
        video.srcObject = state.webcamStream;
        video.classList.remove("hidden");
        $("btn-capture-webcam").classList.remove("hidden");
        window.KasirOrdersScan.startLiveCodeScanner(video);
      } catch (_) {
        showToast("Kamera tidak dapat diakses. Gunakan tombol Pilih / Foto Nota.", "error");
      }
    });

    $("btn-capture-webcam")?.addEventListener("click", () => {
      const video = $("scan-nota-video"), canvas = $("scan-nota-canvas");
      if (!video || !canvas) return;
      canvas.width = video.videoWidth || 640;
      canvas.height = video.videoHeight || 480;
      canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
      $("scan-nota-preview-img").src = canvas.toDataURL("image/jpeg", 0.9);
      $("scan-nota-filename").textContent = "kamera-nota.jpg";
      $("scan-nota-preview-wrap").classList.remove("hidden");
      $("scan-nota-empty-box").classList.add("hidden");
      stopWebcam();
    });

    $("btn-find-order-from-scan")?.addEventListener("click", findMatchingScanOrder);
    $("btn-confirm-scanned-order")?.addEventListener("click", async () => {
      if (!state.matchedScanOrder) findMatchingScanOrder();
      if (!state.matchedScanOrder) return showToast("Cari dan cocokkan order terlebih dahulu.", "error");
      const targetCode = state.matchedScanOrder.invoice_code;
      await window.confirmOrderPaid(state.matchedScanOrder.id);
      if ($("scan-match-result")) {
        $("scan-match-result").className = "rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-emerald-950 font-bold";
        $("scan-match-result").textContent = `Order ${targetCode} sudah ditandai LUNAS & dikirim ke dapur.`;
      }
      state.matchedScanOrder = null;
    });

    $("btn-gate-green")?.addEventListener("click", () => { state.parkiran.canDineIn = true; state.parkiran.mode = "green"; syncParkiranFormAndPreview(); });
    $("btn-gate-red")?.addEventListener("click", () => { state.parkiran.canDineIn = false; state.parkiran.mode = "red"; syncParkiranFormAndPreview(); });
    ["pk-welcome-text", "pk-status", "pk-slots", "pk-announcement"].forEach((id) => {
      $(id)?.addEventListener("input", syncParkiranFormAndPreview);
      $(id)?.addEventListener("change", syncParkiranFormAndPreview);
    });

    $("parkiran-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      state.parkiran.welcomeText = ($("pk-welcome-text")?.value || "").trim() || state.parkiran.welcomeText;
      state.parkiran.parkingStatus = $("pk-status")?.value || state.parkiran.parkingStatus;
      state.parkiran.parkingSlots = Number($("pk-slots")?.value ?? state.parkiran.parkingSlots);
      state.parkiran.announcement = ($("pk-announcement")?.value || "").trim() || state.parkiran.announcement;
      try {
        localStorage.setItem(PARKIRAN_STORAGE_KEY, JSON.stringify({ ...state.parkiran, updatedAt: Date.now() }));
      } catch (_) {}
      syncParkiranFormAndPreview();

      try {
        await apiRequest("/api/settings", { method: "PATCH", body: JSON.stringify({ force_takeaway: state.parkiran.canDineIn ? 0 : 1 }) });
        showToast("Status layar depan / mode operasional disimpan ke database.", "success");
        await loadAllDashboardData();
      } catch (err) { showToast(err.message, "error"); }
    });

    $("btn-open-logout-modal")?.addEventListener("click", () => $("logout-confirm-modal")?.classList.remove("hidden"));
    $("btn-cancel-logout")?.addEventListener("click", () => $("logout-confirm-modal")?.classList.add("hidden"));
  }

  window.switchWorkspaceTab = switchWorkspaceTab;
  window.loadAllDashboardData = loadAllDashboardData;
  window.openEditMenuModal = openEditMenuModal;
  window.deleteMenuItem = deleteMenuItem;
  window.toggleMenuAvailability = toggleMenuAvailability;
  window.openTableModal = openTableModal;

  document.addEventListener("DOMContentLoaded", async () => {
    bindEvents();
    switchWorkspaceTab("orders");
    await loadAllDashboardData();
  });
})();