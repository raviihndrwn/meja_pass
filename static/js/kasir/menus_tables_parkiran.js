// [MODUL 3 - MENUS, TABLES, PARKIRAN] Katalog & stok, grid meja 01-30, kontrol parkiran
(() => {
  const { state, $, formatRp, escapeHtml, showToast, apiRequest } = window.KasirCore;
  const K = (window.Kasir = window.Kasir || {});

  const MENU_CATEGORIES = ["Semua", "Paket", "Makanan", "Minuman", "Cemilan"];
  let activeTableNo = null;

  state.menuCategory = state.menuCategory || "Semua";
  state.menuSearch = state.menuSearch || "";
  state.menus = Array.isArray(state.menus) ? state.menus : [];
  state.tables = Array.isArray(state.tables) ? state.tables : [];
  state.promos = Array.isArray(state.promos) ? state.promos : [];
  state.parkiran = state.parkiran || {};

  function resolveDisplayCategory(cat, name) {
    const lowerName = String(name || "").toLowerCase();
    if (lowerName.includes("kentang")) return "Cemilan";
    const clean = String(cat || "").trim();
    if (clean.toLowerCase() === "snack") return "Cemilan";
    return clean || "Makanan";
  }

  function toBackendCategory(uiCat) {
    return uiCat === "Cemilan" ? "Snack" : uiCat;
  }

  function isMenuAvailable(m) {
    return m?.is_available !== false && Number(m?.is_available ?? 1) !== 0 && m?.stock_status !== "soldout";
  }

  function syncMetrics() {
    if (window.KasirOrdersScan?.renderMetrics) {
      window.KasirOrdersScan.renderMetrics();
      return;
    }
    const tables = normalizeTables(state.tables);
    const empty = tables.filter((t) => t.status === "empty").length;
    if ($("metric-empty-tables")) $("metric-empty-tables").textContent = String(empty);
    if ($("metric-total-tables")) $("metric-total-tables").textContent = String(tables.length);
    if ($("metric-occupied-tables")) $("metric-occupied-tables").textContent = `${tables.length - empty} meja`;
  }

  // =========================================================================
  // 1. KATALOG MENU & STOK
  // =========================================================================
  function renderMenuCategoryButtons() {
    document.querySelectorAll(".menu-cat-btn").forEach((btn) => {
      const cat = btn.getAttribute("data-menu-cat");
      const active = cat === state.menuCategory;
      btn.classList.toggle("bg-[#7a0a0a]", active);
      btn.classList.toggle("text-white", active);
      btn.classList.toggle("bg-slate-100", !active);
      btn.classList.toggle("text-slate-700", !active);
    });
  }

  function getFilteredMenus() {
    const q = (state.menuSearch || "").trim().toLowerCase();
    return (state.menus || []).filter((m) => {
      const cat = resolveDisplayCategory(m.category, m.name);
      const matchCat = state.menuCategory === "Semua" || cat === state.menuCategory;
      const matchQ =
        !q ||
        String(m.name || "").toLowerCase().includes(q) ||
        String(cat).toLowerCase().includes(q) ||
        String(m.id || "").toLowerCase().includes(q);
      return matchCat && matchQ;
    });
  }

  function renderMenusTable() {
    renderMenuCategoryButtons();
    const tbody = $("menus-table-body");
    if (!tbody) return;

    const filtered = getFilteredMenus();
    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="py-6 px-4 text-center text-slate-400 font-semibold">Belum ada menu yang cocok.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map((m) => {
        const available = isMenuAvailable(m);
        const nextAvail = available ? "0" : "1";
        const displayCat = resolveDisplayCategory(m.category, m.name);
        const driveLink = m.drive_url || m.image_url || "";
        return `
          <tr class="hover:bg-slate-50/80">
            <td class="py-3 px-4 font-bold text-slate-500">#${escapeHtml(m.id)}</td>
            <td class="py-3 px-4 font-extrabold text-slate-900">${escapeHtml(m.name)}</td>
            <td class="py-3 px-4 text-slate-600">${escapeHtml(displayCat)}</td>
            <td class="py-3 px-4 font-bold text-slate-900">${formatRp(m.price)}</td>
            <td class="py-3 px-4 max-w-[200px] truncate text-slate-500">${driveLink ? escapeHtml(driveLink) : "-"}</td>
            <td class="py-3 px-4 text-center">
              <button
                type="button"
                data-toggle-menu-id="${escapeHtml(m.id)}"
                data-next-available="${nextAvail}"
                class="btn-press rounded-full px-2.5 py-1 text-[11px] font-extrabold cursor-pointer ${
                  available ? "bg-emerald-100 text-emerald-700" : "bg-rose-100 text-rose-700"
                }"
              >
                ${available ? "Tersedia" : "Habis"}
              </button>
            </td>
            <td class="py-3 px-4 text-right whitespace-nowrap space-x-1.5">
              <button type="button" data-edit-menu-id="${escapeHtml(m.id)}" class="btn-press rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 px-2.5 py-1 text-[11px] font-extrabold text-slate-800 cursor-pointer">Edit</button>
              <button type="button" data-delete-menu-id="${escapeHtml(m.id)}" class="btn-press rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 px-2.5 py-1 text-[11px] font-extrabold text-red-700 cursor-pointer">Hapus</button>
            </td>
          </tr>`;
      })
      .join("");
  }

  function syncManualOrderMenuSelect() {
    if (window.KasirOrdersScan?.renderManualMenuSelect) {
      window.KasirOrdersScan.renderManualMenuSelect();
      return;
    }
    const sel = $("mo-menu-item");
    if (!sel) return;
    sel.innerHTML = (state.menus || [])
      .map((m) => `<option value="${Number(m.id)}">${escapeHtml(m.name)} — ${formatRp(m.price)}</option>`)
      .join("");
  }

  async function loadMenus() {
    try {
      const data = await apiRequest("/api/menus");
      state.menus = Array.isArray(data.menus) ? data.menus : Array.isArray(data) ? data : [];
      renderMenusTable();
      syncManualOrderMenuSelect();
      syncMetrics();
    } catch (err) {
      showToast("Gagal memuat katalog menu: " + err.message, "error");
    }
  }

  function bindMenuEvents() {
    document.querySelectorAll(".menu-cat-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const cat = btn.getAttribute("data-menu-cat");
        if (MENU_CATEGORIES.includes(cat)) {
          state.menuCategory = cat;
          renderMenusTable();
        }
      });
    });

    $("menu-search-input")?.addEventListener("input", (e) => {
      state.menuSearch = e.target.value || "";
      renderMenusTable();
    });

    $("menus-table-body")?.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-toggle-menu-id]");
      if (!btn) return;
      const id = btn.getAttribute("data-toggle-menu-id");
      const nextAvail = btn.getAttribute("data-next-available") === "1";
      try {
        await apiRequest(`/api/menus/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: JSON.stringify({ is_available: nextAvail ? 1 : 0 }),
        });
        showToast(`Stok menu #${id} diperbarui.`, "success");
        await loadMenus();
      } catch (err) {
        showToast("Gagal ubah stok: " + err.message, "error");
      }
    });

    let isSubmittingMenu = false;

    $("add-menu-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (isSubmittingMenu) return;

      const form = e.currentTarget;
      const submitBtn = form.querySelector('button[type="submit"]');
      const name = $("new-menu-name")?.value.trim();
      const rawCat = $("new-menu-cat")?.value || "Makanan";
      const displayCat = resolveDisplayCategory(rawCat, name);
      const backendCat = toBackendCategory(displayCat);
      const price = Number($("new-menu-price")?.value || 0);
      const drive_url = $("new-menu-drive")?.value.trim() || "";
      const description = $("new-menu-description")?.value.trim() || "";
      const taste = $("new-menu-taste")?.value.trim() || "";
      const texture = $("new-menu-texture")?.value.trim() || "";

      if (!name || price <= 0) {
        return showToast("Nama menu dan harga wajib diisi.", "error");
      }

      isSubmittingMenu = true;
      if (submitBtn) submitBtn.disabled = true;

      try {
        await apiRequest("/api/menus", {
          method: "POST",
          body: JSON.stringify({
            name,
            category: backendCat,
            price,
            drive_url,
            image_url: drive_url,
            description,
            taste,
            texture,
            is_available: 1,
          }),
        });

        form.reset();
        state.menuCategory = displayCat;
        showToast(`Menu "${name}" (${displayCat}) berhasil disimpan.`, "success");
        await loadMenus();
      } catch (err) {
        console.error("POST /api/menus gagal:", { name, backendCat, price, drive_url, err });
        showToast("Gagal menambah menu: " + err.message, "error");
      } finally {
        isSubmittingMenu = false;
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  // =========================================================================
  // 2. PANTAUAN MEJA 01–30
  // =========================================================================
  function normalizeTables(raw) {
    const map = new Map();
    (Array.isArray(raw) ? raw : []).forEach((t) => {
      const no = Number(t.table_number ?? t.table_no ?? t.no ?? t.id);
      if (no >= 1 && no <= 30) map.set(no, t);
    });
    const out = [];
    for (let i = 1; i <= 30; i++) {
      const existing = map.get(i) || {};
      out.push({
        table_number: i,
        status: existing.status || "empty",
        capacity: Number(existing.capacity || 4),
        zone: existing.zone || "Indoor",
        note: existing.note || "",
        customer_name: existing.customer_name || existing.guest_name || "",
      });
    }
    return out;
  }

  function statusBadgeStyle(status) {
    if (status === "occupied") return "border-[#7a0a0a] bg-red-50/80 text-[#7a0a0a]";
    if (status === "pending") return "border-amber-400 bg-amber-50 text-amber-800";
    return "border-emerald-300 bg-emerald-50/70 text-emerald-800";
  }

  function statusLabel(status) {
    if (status === "occupied") return "Terisi";
    if (status === "pending") return "Menunggu Bayar";
    return "Kosong";
  }

  function renderTablesGrid() {
    const grid = $("tables-grid-container");
    if (!grid) return;
    const tables = normalizeTables(state.tables);
    state.tables = tables;

    grid.innerHTML = tables
      .map((t) => {
        const labelNo = String(t.table_number).padStart(2, "0");
        return `
          <button
            type="button"
            data-table-no="${t.table_number}"
            class="table-card rounded-2xl border p-3.5 text-left transition hover:-translate-y-0.5 hover:shadow-sm cursor-pointer ${statusBadgeStyle(t.status)}"
          >
            <div class="flex items-center justify-between">
              <span class="text-sm font-black">Meja ${labelNo}</span>
              <span class="text-[10px] font-extrabold uppercase">${escapeHtml(statusLabel(t.status))}</span>
            </div>
            <div class="mt-1.5 text-[11px] font-semibold opacity-85 truncate">
              ${escapeHtml(t.zone || "Indoor")} &bull; ${escapeHtml(t.capacity)} kursi
            </div>
            ${t.note ? `<div class="mt-0.5 text-[10px] truncate opacity-80">${escapeHtml(t.note)}</div>` : ""}
          </button>`;
      })
      .join("");
  }

  function openTableModal(tableNo) {
    const t = normalizeTables(state.tables).find((item) => item.table_number === Number(tableNo));
    if (!t) return;
    activeTableNo = t.table_number;

    const modal = $("table-action-modal");
    if ($("tam-title")) $("tam-title").textContent = `Meja ${String(t.table_number).padStart(2, "0")}`;
    if ($("tam-desc")) {
      $("tam-desc").textContent = `Status saat ini: ${statusLabel(t.status)}${
        t.customer_name ? ` — Pemesan: ${t.customer_name}` : ""
      }.`;
    }
    if ($("tam-capacity")) $("tam-capacity").value = t.capacity || 4;
    if ($("tam-zone")) $("tam-zone").value = t.zone || "Indoor";
    if ($("tam-note")) $("tam-note").value = t.note || "";
    modal?.classList.remove("hidden");
  }

  function closeTableModal() {
    $("table-action-modal")?.classList.add("hidden");
    activeTableNo = null;
  }

  async function loadTables() {
    try {
      const data = await apiRequest("/api/tables");
      state.tables = normalizeTables(Array.isArray(data.tables) ? data.tables : data);
      renderTablesGrid();
      syncMetrics();
      renderParkiranPreview();
    } catch (err) {
      state.tables = normalizeTables([]);
      renderTablesGrid();
      showToast("Gagal memuat status meja: " + err.message, "error");
    }
  }

  function bindTableEvents() {
    $("tables-grid-container")?.addEventListener("click", (e) => {
      const card = e.target.closest("[data-table-no]");
      if (!card) return;
      openTableModal(card.getAttribute("data-table-no"));
    });

    $("btn-close-tam")?.addEventListener("click", closeTableModal);
    $("table-action-modal")?.addEventListener("click", (e) => {
      if (e.target.id === "table-action-modal") closeTableModal();
    });

    document.querySelectorAll(".tam-status-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!activeTableNo) return;
        const status = btn.getAttribute("data-set-table-status");
        try {
          await apiRequest(`/api/tables/${activeTableNo}/status`, {
            method: "PATCH",
            body: JSON.stringify({ status }),
          });
          showToast(`Status Meja ${String(activeTableNo).padStart(2, "0")} diubah ke ${statusLabel(status)}.`, "success");
          closeTableModal();
          await loadTables();
        } catch (err) {
          showToast("Gagal ubah status meja: " + err.message, "error");
        }
      });
    });

    $("table-edit-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!activeTableNo) return;
      const capacity = Number($("tam-capacity")?.value || 4);
      const zone = $("tam-zone")?.value.trim() || "Indoor";
      const note = $("tam-note")?.value.trim() || "";
      try {
        await apiRequest(`/api/tables/${activeTableNo}/status`, {
          method: "PATCH",
          body: JSON.stringify({ capacity, zone, note }),
        });
        showToast(`Detail Meja ${String(activeTableNo).padStart(2, "0")} disimpan.`, "success");
        closeTableModal();
        await loadTables();
      } catch (err) {
        showToast("Gagal menyimpan edit meja: " + err.message, "error");
      }
    });

    $("btn-reset-table-session")?.addEventListener("click", async () => {
      if (!activeTableNo) return;
      try {
        await apiRequest(`/api/tables/${activeTableNo}/status`, {
          method: "PATCH",
          body: JSON.stringify({ status: "empty", reset_session: true, customer_name: "" }),
        });
        showToast(`Sesi Meja ${String(activeTableNo).padStart(2, "0")} direset & dikosongkan.`, "success");
        closeTableModal();
        await loadTables();
      } catch (err) {
        showToast("Gagal reset sesi meja: " + err.message, "error");
      }
    });
  }

  // =========================================================================
  // 3. LAYAR DEPAN (PARKIRAN)
  // =========================================================================
  function syncGateButtons(color) {
    const isGreen = color !== "red";
    $("btn-gate-green")?.classList.toggle("ring-2", isGreen);
    $("btn-gate-green")?.classList.toggle("ring-emerald-600", isGreen);
    $("btn-gate-red")?.classList.toggle("ring-2", !isGreen);
    $("btn-gate-red")?.classList.toggle("ring-red-600", !isGreen);
  }

  function renderParkiranAdDropdown(selectedId = "") {
    const sel = $("pk-ad-promo");
    if (!sel) return;
    const activePromos = (state.promos || []).filter((p) => Number(p.is_active) === 1 || p.is_active === true);
    const currentVal = String(selectedId || state.parkiran.ad_promo_id || "");

    sel.innerHTML =
      `<option value="">— Tanpa Iklan (Hanya Kursi &amp; Status) —</option>` +
      activePromos
        .map(
          (p) =>
            `<option value="${escapeHtml(p.id)}">${escapeHtml(p.title || "Promo")} (${escapeHtml(p.target_category || "Semua")})</option>`
        )
        .join("");

    sel.value = currentVal;
  }

  function renderParkiranPreview() {
    const color = state.parkiran.gate_color === "red" ? "red" : "green";
    const welcome = $("pk-welcome-text")?.value ?? state.parkiran.welcome_text ?? "";
    const status = $("pk-status")?.value ?? state.parkiran.parking_status ?? "Longgar";
    const slots = $("pk-slots")?.value ?? state.parkiran.parking_slots ?? 0;
    const announcement = $("pk-announcement")?.value ?? state.parkiran.announcement ?? "";
    const adPromoId = $("pk-ad-promo")?.value ?? state.parkiran.ad_promo_id ?? "";

    const card = $("parkiran-preview-card");
    if (card) {
      card.classList.toggle("bg-emerald-600", color === "green");
      card.classList.toggle("bg-[#b91c1c]", color === "red");
    }

    if ($("preview-pk-badge")) $("preview-pk-badge").textContent = color === "green" ? "BISA MAKAN DI TEMPAT" : "FULL / PENUH";
    if ($("preview-pk-welcome")) $("preview-pk-welcome").textContent = welcome || "Selamat Datang di MEJAPASS";
    if ($("preview-pk-announcement")) $("preview-pk-announcement").textContent = announcement || "";

    const tables = normalizeTables(state.tables);
    const emptyCount = tables.filter((t) => t.status === "empty").length;
    if ($("preview-pk-tables")) $("preview-pk-tables").textContent = `${emptyCount} / ${tables.length} Meja`;
    if ($("preview-pk-slots")) $("preview-pk-slots").textContent = `${status} (${slots} slot)`;

    const promo = (state.promos || []).find((p) => String(p.id) === String(adPromoId));
    const adImg = $("preview-pk-ad-img");
    if (promo) {
      if ($("preview-pk-ad-badge")) $("preview-pk-ad-badge").textContent = promo.badge || "IKLAN WARUNG";
      if ($("preview-pk-ad-title")) $("preview-pk-ad-title").textContent = promo.title || "Promo Aktif";
      if ($("preview-pk-ad-sub")) $("preview-pk-ad-sub").textContent = promo.subtitle || promo.cta || "Tersedia di kasir";
      if (adImg) {
        if (promo.image_url) {
          adImg.src = promo.image_url;
          adImg.classList.remove("hidden");
        } else {
          adImg.classList.add("hidden");
        }
      }
    } else {
      if ($("preview-pk-ad-badge")) $("preview-pk-ad-badge").textContent = "IKLAN WARUNG";
      if ($("preview-pk-ad-title")) $("preview-pk-ad-title").textContent = "Belum ada iklan dipilih";
      if ($("preview-pk-ad-sub")) $("preview-pk-ad-sub").textContent = "Pilih promo di panel kiri untuk tampil di parkiran.";
      adImg?.classList.add("hidden");
    }

    syncGateButtons(color);
  }

  async function loadParkiranSettings() {
    try {
      const data = await apiRequest("/api/settings");
      const s = data.settings || data || {};
      state.parkiran = {
        ...state.parkiran,
        gate_color: s.gate_color || "green",
        welcome_text: s.welcome_text || "",
        parking_status: s.parking_status || "Longgar",
        parking_slots: Number(s.parking_slots ?? 0),
        announcement: s.announcement || "",
        ad_promo_id: s.ad_promo_id || "",
      };

      if ($("pk-welcome-text")) $("pk-welcome-text").value = state.parkiran.welcome_text;
      if ($("pk-status")) $("pk-status").value = state.parkiran.parking_status;
      if ($("pk-slots")) $("pk-slots").value = state.parkiran.parking_slots;
      if ($("pk-announcement")) $("pk-announcement").value = state.parkiran.announcement;

      renderParkiranAdDropdown(state.parkiran.ad_promo_id);
      renderParkiranPreview();
    } catch (_) {
      renderParkiranAdDropdown(state.parkiran.ad_promo_id);
      renderParkiranPreview();
    }
  }

  function bindParkiranEvents() {
    $("btn-gate-green")?.addEventListener("click", () => {
      state.parkiran.gate_color = "green";
      renderParkiranPreview();
    });

    $("btn-gate-red")?.addEventListener("click", () => {
      state.parkiran.gate_color = "red";
      renderParkiranPreview();
    });

    ["pk-welcome-text", "pk-status", "pk-slots", "pk-announcement", "pk-ad-promo"].forEach((id) => {
      const el = $(id);
      el?.addEventListener("input", renderParkiranPreview);
      el?.addEventListener("change", renderParkiranPreview);
    });

    $("parkiran-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const payload = {
        gate_color: state.parkiran.gate_color === "red" ? "red" : "green",
        welcome_text: $("pk-welcome-text")?.value.trim() || "",
        parking_status: $("pk-status")?.value || "Longgar",
        parking_slots: Number($("pk-slots")?.value || 0),
        announcement: $("pk-announcement")?.value.trim() || "",
        ad_promo_id: $("pk-ad-promo")?.value || "",
      };

      try {
        await apiRequest("/api/settings", {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        state.parkiran = { ...state.parkiran, ...payload };
        renderParkiranPreview();
        showToast("Pengaturan Layar Depan & Iklan Parkiran diterapkan.", "success");
      } catch (err) {
        showToast("Gagal menyimpan pengaturan parkiran: " + err.message, "error");
      }
    });
  }

  K.syncParkiranPromos = function (promos) {
    state.promos = Array.isArray(promos) ? promos : [];
    renderParkiranAdDropdown(state.parkiran.ad_promo_id);
    renderParkiranPreview();
  };

  window.KasirMenusParkiran = {
    renderMenusTable,
    syncManualOrderMenuSelect,
    renderTablesGrid,
    renderParkiranPreview,
    loadMenus,
    loadTables,
    loadParkiranSettings,
  };

  document.addEventListener("DOMContentLoaded", () => {
    bindMenuEvents();
    bindTableEvents();
    bindParkiranEvents();
    loadMenus();
    loadTables();
    loadParkiranSettings();
  });
})();