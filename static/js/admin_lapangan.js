(function () {
  const pendingTableRequests = new Set();
  let tablesData = [];
  let waitlistData = [];
  let isBulkUpdating = false;

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function normalizeDbStatus(raw) {
    const val = String(raw || "").trim().toLowerCase();
    if (["occupied", "terisi", "busy", "active"].includes(val)) return "occupied";
    if (["inactive", "nonaktif", "maintenance", "disabled", "cleaning"].includes(val)) return "inactive";
    return "empty";
  }

  function showFeedback(message, isError = false) {
    const el = $("status-feedback");
    if (!el) return;
    el.textContent = message;
    el.className = isError
      ? "text-xs font-extrabold text-rose-600 mt-1 min-h-4"
      : "text-xs font-extrabold text-emerald-600 mt-1 min-h-4";
  }

  function setSyncBadge(text, ok = true) {
    const badge = $("syncIndicator");
    if (!badge) return;
    badge.className = ok
      ? "hidden sm:inline-flex items-center gap-1.5 rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-1 text-[10px] font-bold text-emerald-700"
      : "hidden sm:inline-flex items-center gap-1.5 rounded-full bg-amber-50 border border-amber-200 px-2.5 py-1 text-[10px] font-bold text-amber-700";
    const label = badge.querySelector("span:last-child");
    if (label) label.textContent = text;
  }

  async function apiRequest(url, options = {}) {
    const res = await fetch(url, {
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false || data.success === false) {
      throw new Error(data.error || data.message || `HTTP ${res.status}`);
    }
    return data;
  }

  function updateStats() {
    const offCount = tablesData.filter((t) => t.status === "inactive").length;
    const occupiedCount = tablesData.filter((t) => t.status === "occupied").length;
    const onCount = tablesData.length - offCount;

    if ($("stat-on")) $("stat-on").textContent = String(onCount);
    if ($("stat-off")) $("stat-off").textContent = String(offCount);
    if ($("stat-occupied")) $("stat-occupied").textContent = String(occupiedCount);
    if ($("stat-waitlist")) $("stat-waitlist").textContent = String(waitlistData.length);
  }

  function renderTables() {
    const grid = $("tables-grid");
    if (!grid) return;

    if (!tablesData.length) {
      grid.innerHTML = `<div class="col-span-full text-center py-8 text-xs font-bold text-slate-400">Belum ada data meja.</div>`;
      return;
    }

    grid.innerHTML = tablesData
      .map((t) => {
        const tableNo = Number(t.table_number);
        const isOff = t.status === "inactive";
        const isOccupied = t.status === "occupied";
        const isBusy = pendingTableRequests.has(tableNo) || isBulkUpdating;

        const cardStyle = isOff
          ? "border-rose-200 bg-rose-50/70"
          : isOccupied
            ? "border-amber-200 bg-amber-50/60"
            : "border-emerald-200 bg-emerald-50/60";

        const statusText = isOff ? "Nonaktif" : isOccupied ? "Terisi" : "Kosong";
        const statusColor = isOff ? "text-rose-600" : isOccupied ? "text-amber-700" : "text-emerald-700";

        const nextToggleStatus = isOff ? "empty" : "inactive";
        const nextOccupancyStatus = isOccupied ? "empty" : "occupied";
        const toggleLabel = isOff ? "ON" : "OFF";
        const toggleClass = isOff
          ? "bg-emerald-600 hover:bg-emerald-700 text-white"
          : "bg-white hover:bg-slate-100 text-slate-700 border border-slate-200";

        return `
          <div class="border rounded-2xl p-3 sm:p-4 flex flex-col justify-between gap-2.5 transition-none ${cardStyle} ${isBusy ? "opacity-75 pointer-events-none" : ""}">
            <div data-action="table-status" data-table="${tableNo}" data-status="${nextOccupancyStatus}" class="cursor-pointer select-none">
              <div class="text-sm font-black text-slate-900">Meja ${String(tableNo).padStart(2, "0")}</div>
              <div class="text-xs font-bold mt-0.5 ${statusColor}">${statusText}</div>
            </div>

            <div class="flex items-center gap-1.5 pt-1">
              <button type="button" ${isBusy ? "disabled" : ""}
                data-action="table-status" data-table="${tableNo}" data-status="${nextToggleStatus}"
                class="min-h-8 px-2.5 rounded-lg text-[11px] font-black cursor-pointer ${toggleClass}">
                ${isBusy ? "..." : toggleLabel}
              </button>
              <button type="button" ${isBusy ? "disabled" : ""}
                data-action="table-status" data-table="${tableNo}" data-status="${nextOccupancyStatus}"
                class="flex-1 min-h-8 px-2 rounded-lg bg-white/85 hover:bg-white border border-slate-200/80 text-[11px] font-extrabold text-slate-700 cursor-pointer">
                ${isOccupied ? "Kosongkan" : "Isi"}
              </button>
            </div>
          </div>`;
      })
      .join("");
  }

  async function setTableStatus(tableNo, rawStatus) {
    const num = Number(tableNo);
    const newStatus = normalizeDbStatus(rawStatus);
    if (!num || isBulkUpdating || pendingTableRequests.has(num)) return;

    const idx = tablesData.findIndex((t) => Number(t.table_number) === num);
    if (idx === -1) return;

    const prevStatus = tablesData[idx].status;
    tablesData[idx].status = newStatus;
    pendingTableRequests.add(num);
    renderTables();
    updateStats();

    try {
      const out = await apiRequest(`/api/tables/${num}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status: newStatus }),
      });
      if (out.table) {
        tablesData[idx] = {
          ...out.table,
          table_number: Number(out.table.table_number ?? num),
          status: normalizeDbStatus(out.table.status ?? newStatus),
        };
      }
      setSyncBadge("Turso Aktif", true);
      showFeedback(
        `Meja ${String(num).padStart(2, "0")} → ${newStatus === "inactive" ? "OFF" : newStatus === "occupied" ? "Terisi" : "ON (Kosong)"}.`
      );
    } catch (_) {
      tablesData[idx].status = prevStatus;
      setSyncBadge("Gagal Simpan", false);
      showFeedback(`Gagal mengubah Meja ${String(num).padStart(2, "0")}.`, true);
    } finally {
      pendingTableRequests.delete(num);
      renderTables();
      updateStats();
    }
  }

  async function setAllTablesStatus(targetStatus, feedbackLabel) {
    if (!tablesData.length || isBulkUpdating) return;
    const normalizedTarget = normalizeDbStatus(targetStatus);
    const snapshot = tablesData.map((t) => ({ ...t }));

    isBulkUpdating = true;
    tablesData = tablesData.map((t) => ({ ...t, status: normalizedTarget }));
    renderTables();
    updateStats();

    try {
      if (normalizedTarget === "empty") {
        const out = await apiRequest("/api/tables/reset", { method: "POST" });
        if (Array.isArray(out.tables)) {
          tablesData = out.tables.map((t) => ({
            ...t,
            table_number: Number(t.table_number),
            status: normalizeDbStatus(t.status),
          }));
        }
      } else {
        await Promise.all(
          snapshot.map((t) =>
            apiRequest(`/api/tables/${Number(t.table_number)}/status`, {
              method: "PATCH",
              body: JSON.stringify({ status: normalizedTarget }),
            })
          )
        );
      }
      setSyncBadge("Turso Aktif", true);
      showFeedback(feedbackLabel);
    } catch (_) {
      tablesData = snapshot;
      setSyncBadge("Gagal Simpan", false);
      showFeedback("Gagal memperbarui semua meja.", true);
    } finally {
      isBulkUpdating = false;
      renderTables();
      updateStats();
    }
  }

  function renderWaitlist() {
    const container = $("waitlist-list");
    const badge = $("wl-count-badge");
    if (badge) badge.textContent = `${waitlistData.length} Antrean`;
    if (!container) return;

    if (!waitlistData.length) {
      container.innerHTML = `<div class="text-center py-6 text-xs font-bold text-slate-400 bg-slate-50 rounded-2xl border border-dashed border-slate-200">Belum ada antrean waiting list.</div>`;
      return;
    }

    container.innerHTML = waitlistData
      .map(
        (item) => `
        <div class="border border-slate-200/90 rounded-2xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white">
          <div class="min-w-0">
            <div class="text-sm font-black text-slate-900 truncate">${escapeHtml(item.customer_name)}</div>
            <div class="text-xs font-semibold text-slate-500">
              ${Number(item.pax || 1)} orang${item.customer_wa ? ` • ${escapeHtml(item.customer_wa)}` : ""}
            </div>
          </div>
          <div class="grid grid-cols-2 sm:flex items-center gap-2 shrink-0">
            <button type="button" data-action="wl-assign" data-id="${item.id}" class="h-9 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold cursor-pointer">
              Tempatkan
            </button>
            <button type="button" data-action="wl-cancel" data-id="${item.id}" class="h-9 px-3 rounded-xl bg-slate-100 hover:bg-rose-50 hover:text-rose-600 text-slate-700 text-xs font-extrabold cursor-pointer">
              Batal
            </button>
          </div>
        </div>`
      )
      .join("");
  }

  async function loadTables() {
    try {
      const data = await apiRequest("/api/tables");
      const rows = Array.isArray(data) ? data : data.tables || [];
      tablesData = rows.map((t) => ({
        ...t,
        table_number: Number(t.table_number ?? t.tableNumber ?? t.id),
        status: normalizeDbStatus(t.status),
      }));
      renderTables();
      updateStats();
      setSyncBadge("Turso Aktif", true);
    } catch (_) {
      setSyncBadge("Gagal Muat", false);
      showFeedback("Gagal memuat data meja.", true);
    }
  }

  async function loadWaitlist() {
    try {
      const data = await apiRequest("/api/waitlist");
      const rows = Array.isArray(data) ? data : data.waitlist || [];
      waitlistData = rows;
      renderWaitlist();
      updateStats();
    } catch (_) {
      showFeedback("Gagal memuat antrean waiting list.", true);
    }
  }

  document.addEventListener("DOMContentLoaded", async () => {
    $("tables-grid")?.addEventListener("click", (e) => {
      const target = e.target.closest('[data-action="table-status"]');
      if (!target) return;
      const tableNo = Number(target.getAttribute("data-table"));
      const nextStatus = target.getAttribute("data-status");
      if (tableNo && nextStatus) setTableStatus(tableNo, nextStatus);
    });

    $("waitlist-list")?.addEventListener("click", async (e) => {
      const btn = e.target.closest("button[data-action]");
      if (!btn) return;
      const wlId = Number(btn.getAttribute("data-id"));
      const action = btn.getAttribute("data-action");
      if (!wlId) return;

      if (action === "wl-assign") {
        try {
          const out = await apiRequest(`/api/waitlist/${wlId}/assign`, { method: "POST", body: JSON.stringify({}) });
          showFeedback(`Tamu ditempatkan ke Meja ${String(out.assigned_table).padStart(2, "0")}.`);
          await Promise.all([loadTables(), loadWaitlist()]);
        } catch (_) {
          showFeedback("Gagal menempatkan tamu ke meja.", true);
        }
      } else if (action === "wl-cancel") {
        try {
          await apiRequest(`/api/waitlist/${wlId}/cancel`, { method: "POST" });
          showFeedback("Antrean waiting list dibatalkan.");
          await loadWaitlist();
        } catch (_) {
          showFeedback("Gagal membatalkan antrean.", true);
        }
      }
    });

    $("btn-refresh-all")?.addEventListener("click", async () => {
      await Promise.all([loadTables(), loadWaitlist()]);
      showFeedback("Data meja & waiting list diperbarui.");
    });
    $("btn-empty-all")?.addEventListener("click", () => setAllTablesStatus("empty", "Semua meja dikosongkan."));
    $("btn-red-all")?.addEventListener("click", () => setAllTablesStatus("inactive", "Semua meja dimatikan / OFF."));

    $("waitlist-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const nameEl = $("wl-name");
      const paxEl = $("wl-pax");
      const waEl = $("wl-wa");
      const customer_name = (nameEl?.value || "").trim();
      const pax = Number(paxEl?.value || 1);
      const customer_wa = (waEl?.value || "").trim();
      if (!customer_name || pax <= 0) return;

      try {
        await apiRequest("/api/waitlist", {
          method: "POST",
          body: JSON.stringify({ customer_name, pax, customer_wa }),
        });
        nameEl.value = "";
        paxEl.value = "2";
        waEl.value = "";
        showFeedback(`Tamu "${customer_name}" masuk ke waiting list.`);
        await loadWaitlist();
      } catch (_) {
        showFeedback("Gagal menambah waiting list.", true);
      }
    });

    await Promise.all([loadTables(), loadWaitlist()]);
  });
})();
