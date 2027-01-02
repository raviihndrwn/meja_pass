// [MODUL 4 - PROMOS] CRUD banner promo & sinkronisasi ke dropdown parkiran
(() => {
  const { state, $, escapeHtml, showToast, apiRequest } = window.KasirCore;
  const Kasir = (window.Kasir = window.Kasir || {});

  let loadedOnce = false;

  function syncParkiranPromos() {
    if (typeof Kasir.syncParkiranPromos === "function") {
      Kasir.syncParkiranPromos(state.promos);
    }
  }

  function toPreviewDriveUrl(raw) {
    const clean = String(raw || "").trim();
    if (!clean) return "";
    const match =
      clean.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) ||
      clean.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    return match ? `https://lh3.googleusercontent.com/d/${match[1]}=w400` : clean;
  }

  function setPromoFeedback(msg, isError = false) {
    const el = $("promo-feedback");
    if (!el) return;
    el.textContent = msg || "";
    el.className = "text-xs font-bold min-h-[18px] " + (isError ? "text-red-700" : "text-emerald-700");
  }

  function updatePromoPreview() {
    const badgeEl = $("prev-promo-badge");
    const titleEl = $("prev-promo-title");
    const subEl = $("prev-promo-subtitle");
    const ctaEl = $("prev-promo-cta");
    const visual = $("prev-promo-visual");
    if (!badgeEl || !titleEl || !subEl || !ctaEl || !visual) return;

    badgeEl.textContent = ($("promo-badge")?.value || "PROMO").trim() || "PROMO";
    titleEl.textContent = ($("promo-title")?.value || "Judul Promo").trim() || "Judul Promo";
    subEl.textContent = ($("promo-subtitle")?.value || "").trim() || "Berlaku untuk pemesanan di meja";
    ctaEl.textContent = ($("promo-cta")?.value || "Lihat Paket →").trim() || "Lihat Paket →";

    const previewUrl = toPreviewDriveUrl($("promo-image-url")?.value || "");
    if (previewUrl) {
      visual.className = "w-24 h-24 rounded-xl overflow-hidden border border-stone-200 shrink-0 bg-stone-100";
      const img = document.createElement("img");
      img.src = previewUrl;
      img.alt = "Preview";
      img.className = "w-full h-full object-cover";
      img.addEventListener("error", () => {
        visual.className =
          "w-24 h-24 rounded-xl bg-stone-200 text-stone-600 p-2 flex items-center justify-center text-[10px] font-black shrink-0";
        visual.textContent = "IMG ERR";
      });
      visual.replaceChildren(img);
    } else {
      visual.className =
        "w-24 h-24 rounded-xl bg-gradient-to-br from-[#7a0a0a] to-[#e60000] text-white p-2.5 flex flex-col justify-between shrink-0";
      visual.innerHTML =
        '<span class="text-[9px] font-black uppercase tracking-wider text-white/80">MEJAPASS</span><span class="font-tiro-brand text-xl leading-none">Paket</span>';
    }
  }

  function resetPromoForm() {
    if ($("promo-id")) $("promo-id").value = "";
    if ($("promo-badge")) $("promo-badge").value = "PROMO KEDAI";
    if ($("promo-target-category")) $("promo-target-category").value = "Paket";
    if ($("promo-sort-order")) $("promo-sort-order").value = "0";
    if ($("promo-title")) $("promo-title").value = "";
    if ($("promo-subtitle")) $("promo-subtitle").value = "";
    if ($("promo-cta")) $("promo-cta").value = "Lihat Paket →";
    if ($("promo-image-url")) $("promo-image-url").value = "";
    if ($("promo-is-active")) $("promo-is-active").checked = true;
    if ($("btn-promo-submit")) $("btn-promo-submit").textContent = "Simpan Promo";
    updatePromoPreview();
  }

  function fillPromoForm(promo) {
    if (!promo) return;
    if ($("promo-id")) $("promo-id").value = promo.id;
    if ($("promo-badge")) $("promo-badge").value = promo.badge || "PROMO";
    if ($("promo-target-category")) $("promo-target-category").value = promo.target_category || "Paket";
    if ($("promo-sort-order")) $("promo-sort-order").value = promo.sort_order ?? 0;
    if ($("promo-title")) $("promo-title").value = promo.title || "";
    if ($("promo-subtitle")) $("promo-subtitle").value = promo.subtitle || "";
    if ($("promo-cta")) $("promo-cta").value = promo.cta || "Lihat Paket →";
    if ($("promo-image-url")) $("promo-image-url").value = promo.image_url || "";
    if ($("promo-is-active")) $("promo-is-active").checked = Number(promo.is_active) === 1;
    if ($("btn-promo-submit")) $("btn-promo-submit").textContent = "Update Promo #" + promo.id;
    updatePromoPreview();
    $("promo-form")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function renderAdminPromos() {
    const list = $("promo-admin-list");
    if (!list) return;
    const promos = Array.isArray(state.promos) ? state.promos : [];
    if (!promos.length) {
      list.innerHTML =
        '<div class="p-6 text-center text-xs font-bold text-stone-400">Belum ada promo tersimpan. Halaman meja otomatis pakai fallback paket.</div>';
      return;
    }

    list.innerHTML = promos
      .map((p) => {
        const active = Number(p.is_active) === 1;
        const statusBadge = active
          ? '<span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black">AKTIF</span>'
          : '<span class="px-2 py-0.5 rounded-full bg-stone-200 text-stone-600 text-[10px] font-black">NONAKTIF</span>';

        return `
          <div class="p-3.5 sm:px-5 flex flex-wrap items-center justify-between gap-3 hover:bg-stone-50/80 transition">
            <div class="min-w-0 flex-1 space-y-0.5">
              <div class="flex flex-wrap items-center gap-2">
                <span class="px-2 py-0.5 rounded bg-[#7a0a0a] text-white text-[10px] font-black">${escapeHtml(p.badge)}</span>
                ${statusBadge}
                <span class="text-[11px] font-bold text-stone-400">Target: ${escapeHtml(p.target_category)} • Urutan ${Number(p.sort_order || 0)}</span>
              </div>
              <div class="text-sm font-black text-stone-900 truncate">${escapeHtml(p.title)}</div>
              <div class="text-xs text-stone-500 truncate">${escapeHtml(p.subtitle || "-")}</div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <button type="button" data-toggle-id="${Number(p.id)}" data-next-active="${active ? 0 : 1}"
                class="px-3 py-1.5 rounded-xl border border-stone-200 bg-white text-[11px] font-extrabold text-stone-700 hover:bg-stone-100 cursor-pointer">
                ${active ? "Nonaktifkan" : "Aktifkan"}
              </button>
              <button type="button" data-edit-id="${Number(p.id)}"
                class="px-3 py-1.5 rounded-xl bg-stone-900 text-white text-[11px] font-extrabold hover:bg-stone-800 cursor-pointer">
                Edit
              </button>
              <button type="button" data-del-id="${Number(p.id)}"
                class="px-3 py-1.5 rounded-xl bg-red-50 text-red-700 border border-red-200 text-[11px] font-extrabold hover:bg-red-100 cursor-pointer">
                Hapus
              </button>
            </div>
          </div>`;
      })
      .join("");

    list.querySelectorAll("[data-edit-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = state.promos.find((x) => Number(x.id) === Number(btn.dataset.editId));
        if (target) fillPromoForm(target);
      });
    });

    list.querySelectorAll("[data-toggle-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = Number(btn.dataset.toggleId);
        const nextActive = Number(btn.dataset.nextActive);
        try {
          await apiRequest(`/api/admin/promos/${id}`, {
            method: "PATCH",
            body: JSON.stringify({ is_active: nextActive }),
          });
          const msg = nextActive ? "Promo diaktifkan." : "Promo dinonaktifkan.";
          setPromoFeedback(msg);
          showToast(msg, "success");
          await loadAdminPromos();
        } catch (err) {
          setPromoFeedback(err.message || "Gagal mengubah status promo.", true);
          showToast(err.message || "Gagal mengubah status promo.", "error");
        }
      });
    });

    list.querySelectorAll("[data-del-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = Number(btn.dataset.delId);
        if (!window.confirm("Hapus banner promo ini?")) return;
        try {
          await apiRequest(`/api/admin/promos/${id}`, { method: "DELETE" });
          if (Number($("promo-id")?.value) === id) resetPromoForm();
          setPromoFeedback("Promo dihapus.");
          showToast("Promo dihapus.", "success");
          await loadAdminPromos();
        } catch (err) {
          setPromoFeedback(err.message || "Gagal menghapus promo.", true);
          showToast(err.message || "Gagal menghapus promo.", "error");
        }
      });
    });
  }

  async function loadAdminPromos() {
    try {
      const data = await apiRequest("/api/admin/promos");
      state.promos = Array.isArray(data.promos) ? data.promos : [];
      loadedOnce = true;
      renderAdminPromos();
      syncParkiranPromos();
    } catch (err) {
      setPromoFeedback(err.message || "Gagal memuat promo admin.", true);
    }
  }

  $("promo-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const promoId = String($("promo-id")?.value || "").trim();
    const payload = {
      badge: ($("promo-badge")?.value || "").trim(),
      target_category: $("promo-target-category")?.value || "Paket",
      sort_order: Number($("promo-sort-order")?.value || 0),
      title: ($("promo-title")?.value || "").trim(),
      subtitle: ($("promo-subtitle")?.value || "").trim(),
      cta: ($("promo-cta")?.value || "").trim(),
      image_url: ($("promo-image-url")?.value || "").trim(),
      is_active: $("promo-is-active")?.checked ? 1 : 0,
    };

    const url = promoId ? `/api/admin/promos/${encodeURIComponent(promoId)}` : "/api/admin/promos";
    const method = promoId ? "PATCH" : "POST";

    try {
      await apiRequest(url, { method, body: JSON.stringify(payload) });
      const msg = promoId ? "Promo berhasil diperbarui." : "Promo baru berhasil ditambahkan.";
      setPromoFeedback(msg);
      showToast(msg, "success");
      resetPromoForm();
      await loadAdminPromos();
    } catch (err) {
      setPromoFeedback(err.message || "Gagal menyimpan promo.", true);
      showToast(err.message || "Gagal menyimpan promo.", "error");
    }
  });

  ["promo-badge", "promo-title", "promo-subtitle", "promo-cta", "promo-image-url"].forEach((id) => {
    $(id)?.addEventListener("input", updatePromoPreview);
  });
  $("btn-promo-reset")?.addEventListener("click", resetPromoForm);
  $("btn-promo-refresh")?.addEventListener("click", loadAdminPromos);

  document.querySelectorAll('[data-workspace-tab="promos"], [data-mobile-tab="promos"]').forEach((el) => {
    el.addEventListener("click", () => {
      if (!loadedOnce) loadAdminPromos();
    });
  });

  if ($("promo-manager-panel")) {
    updatePromoPreview();
    loadAdminPromos();
  }
})();