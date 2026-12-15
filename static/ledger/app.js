document.addEventListener("DOMContentLoaded", () => {
  const periodPicker = document.querySelector(".period-picker");
  const monthPicker = document.querySelector("#month-picker");
  const submitPeriod = () => {
    if (/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(monthPicker.value)) {
      periodPicker.requestSubmit();
    }
  };
  if (periodPicker && monthPicker) {
    monthPicker.addEventListener("change", submitPeriod);
    document.querySelector("#currency-picker")?.addEventListener("change", submitPeriod);
  }

  const exportRowsByTable = new Map();
  document.querySelectorAll("[data-excluded-toggle]").forEach((button) => {
    const table = document.getElementById(button.dataset.excludedToggle);
    if (!table) return;
    const excluded = [...table.querySelectorAll("[data-transaction-row].excluded-row")];
    const included = table.querySelectorAll("[data-export-row]");
    exportRowsByTable.set(table.id, [...included]);
    const empty = table.querySelector("[data-excluded-empty]");
    const filters = document.querySelector(`[data-transaction-filters="${table.id}"]`);
    const rows = filters ? [...table.querySelectorAll("[data-transaction-row]")] : [];
    const excludedSet = new Set(excluded);
    const controls = filters ? [...filters.querySelectorAll("[data-filter]")] : [];
    const defaults = { search: "", category: "all", sort: "date-asc", dateFrom: "", dateTo: "", amountFrom: "", amountTo: "" };
    const stateKey = `household-split:filters:${button.dataset.visibilityScope}:${table.id}`;
    try {
      const saved = JSON.parse(sessionStorage.getItem(stateKey) || "{}");
      controls.forEach((control) => {
        const name = control.dataset.filter;
        control.value = typeof saved?.[name] === "string" ? saved[name] : defaults[name];
        if (control.tagName === "SELECT" && !control.value) control.value = defaults[name];
      });
    } catch (_error) { /* optional storage */ }
    if (filters && controls.some((control) => ["dateFrom", "dateTo", "amountFrom", "amountTo"].includes(control.dataset.filter) && control.value)) {
      filters.querySelector(".filter-ranges").open = true;
    }
    const key = `household-split:excluded:${button.dataset.visibilityScope}:${table.id}`;
    let hideExcluded = false;
    try { hideExcluded = sessionStorage.getItem(key) === "true"; } catch (_error) { /* optional storage */ }
    const update = () => {
      excluded.forEach((row) => { row.hidden = hideExcluded; });
      if (empty) empty.hidden = !(hideExcluded && excluded.length && !included.length);
      if (filters) {
        const state = Object.fromEntries(controls.map(control => [control.dataset.filter, control.value]));
        const search = state.search.trim().toLocaleLowerCase();
        const min = state.amountFrom === "" ? -Infinity : Math.round(Number(state.amountFrom) * 100);
        const max = state.amountTo === "" ? Infinity : Math.round(Number(state.amountTo) * 100);
        let visible = 0;
        rows.forEach((row) => {
          const data = row.dataset;
          row.hidden = (hideExcluded && excludedSet.has(row))
            || !data.merchant.toLocaleLowerCase().includes(search)
            || (state.category !== "all" && data.category !== state.category)
            || (state.dateFrom !== "" && data.date < state.dateFrom)
            || (state.dateTo !== "" && data.date > state.dateTo)
            || Number(data.amount) < min || Number(data.amount) > max;
          if (!row.hidden) visible++;
        });
        const [column, direction] = state.sort.split("-");
        const field = column === "category" ? "categoryName" : column;
        const sorted = [...rows].sort((a, b) => {
          const result = field === "amount" ? Number(a.dataset.amount) - Number(b.dataset.amount)
            : a.dataset[field].localeCompare(b.dataset[field], undefined, { sensitivity: "base" });
          return direction === "desc" ? -result : result;
        });
        // Use the initial row order for tie-breaking and preserve export order separately.
        const emptyRow = table.querySelector("[data-filter-empty]");
        sorted.forEach(row => emptyRow.parentNode.insertBefore(row, empty));
        const isAllExcluded = hideExcluded && excluded.length > 0 && !included.length;
        emptyRow.hidden = visible > 0 || !rows.length || isAllExcluded;
        filters.querySelector("[data-filter-count]").textContent = `${visible} of ${rows.length} transactions`;
        try { sessionStorage.setItem(stateKey, JSON.stringify(state)); } catch (_error) { /* optional storage */ }
      }
      const label = `${hideExcluded ? "Show" : "Hide"} excluded`;
      button.textContent = `${label} (${excluded.length})`;
      button.setAttribute("aria-label", `${label} transactions for ${button.dataset.partnerName} (${excluded.length})`);
      button.disabled = excluded.length === 0;
      button.hidden = false;
    };
    button.addEventListener("click", () => {
      hideExcluded = !hideExcluded;
      try { sessionStorage.setItem(key, String(hideExcluded)); } catch (_error) { /* optional storage */ }
      update();
    });
    if (filters) {
      controls.forEach(control => control.addEventListener("input", update));
      filters.querySelector("[data-reset-filters]").addEventListener("click", () => {
        controls.forEach(control => { control.value = defaults[control.dataset.filter]; });
        update();
      });
      filters.hidden = false;
    }
    update();
  });

  const transactionScrollKey = "household-split:transaction-scroll";
  const savedTransactionScroll = sessionStorage.getItem(transactionScrollKey);
  if (savedTransactionScroll) {
    sessionStorage.removeItem(transactionScrollKey);
    try {
      const saved = JSON.parse(savedTransactionScroll);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const row = document.getElementById(saved.rowId);
        if (Array.isArray(saved.panels)) {
          let restored = false;
          for (const panel of saved.panels) {
            const container = document.getElementById(panel.id);
            if (!container || container.dataset.scrollScope !== panel.scope) continue;
            restored = true;
            container.scrollTop = panel.top;
            container.scrollLeft = panel.left;
            if (row && !row.hidden && container.contains(row) && Number.isFinite(saved.rowOffset)) {
              container.scrollTop += row.getBoundingClientRect().top - container.getBoundingClientRect().top - saved.rowOffset;
            }
          }
          if (restored && Number.isFinite(saved.scrollY)) window.scrollTo(0, saved.scrollY);
        } else if (row && !row.hidden && Number.isFinite(saved.rowTop)) {
          window.scrollBy(0, row.getBoundingClientRect().top - saved.rowTop);
        } else if (Number.isFinite(saved.scrollY)) {
          window.scrollTo(0, saved.scrollY);
        }
      }));
    } catch (_error) {
      sessionStorage.removeItem(transactionScrollKey);
    }
  }

  const ratio = document.querySelector("#split-ratio");
  if (ratio) {
    const a = document.querySelector("[data-ratio-a]");
    const b = document.querySelector("[data-ratio-b]");
    ratio.addEventListener("input", () => {
      a.textContent = ratio.value;
      b.textContent = String(100 - Number(ratio.value));
    });
  }

  const tabs = [...document.querySelectorAll("[data-tab]")];
  const reviewPanel = document.querySelector("#review-panel");
  const settlementPanel = document.querySelector("#settlement-panel");
  const selectTab = (name) => {
    tabs.forEach((tab) => tab.setAttribute("aria-selected", String(tab.dataset.tab === name)));
    reviewPanel.hidden = name !== "review";
    settlementPanel.hidden = name !== "settlement";
  };
  tabs.forEach((tab) => tab.addEventListener("click", () => selectTab(tab.dataset.tab)));
  document.querySelector("[data-open-settlement]")?.addEventListener("click", () => selectTab("settlement"));

  document.querySelectorAll("input[type=file]").forEach((input) => {
    input.addEventListener("change", () => {
      const label = input.closest(".file-drop")?.querySelector("strong");
      if (label && input.files.length) label.textContent = input.files[0].name;
    });
  });

  document.addEventListener("click", (event) => {
    document.querySelectorAll(".row-actions[open]").forEach((menu) => {
      if (!menu.contains(event.target)) menu.open = false;
    });
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    document.querySelectorAll(".row-actions[open]").forEach((menu) => {
      menu.open = false;
      if (menu.contains(event.target)) menu.querySelector("summary")?.focus();
    });
  });

  document.querySelectorAll("form[data-confirm]").forEach((form) => {
    form.addEventListener("submit", (event) => {
      if (!window.confirm(form.dataset.confirm)) event.preventDefault();
    });
  });

  document.querySelectorAll("form[data-preserve-scroll]").forEach((form) => {
    form.addEventListener("submit", () => {
      const row = form.closest("[data-transaction-row]");
      const container = row?.closest(".transaction-scroll");
      sessionStorage.setItem(transactionScrollKey, JSON.stringify({
        rowId: row?.id,
        rowTop: row?.getBoundingClientRect().top,
        rowOffset: container ? row.getBoundingClientRect().top - container.getBoundingClientRect().top : null,
        scrollY: window.scrollY,
        panels: [...document.querySelectorAll(".transaction-scroll")].map(panel => ({
          id: panel.id, scope: panel.dataset.scrollScope, top: panel.scrollTop, left: panel.scrollLeft,
        })),
      }));
    });
  });

  // Category editors expand in place; action menus float in the browser's top layer.
  document.querySelectorAll(".transaction-scroll .category-editor").forEach((details) => {
    details.addEventListener("toggle", () => {
      if (details.open) details.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  });
  const floatingMenus = [];
  document.querySelectorAll(".row-actions").forEach((details) => {
    const menu = details.querySelector(".action-menu");
    const anchor = details.querySelector("summary");
    if (!menu?.showPopover || !anchor) return;
    menu.setAttribute("popover", "manual");
    const position = () => {
      if (!details.open || !menu.matches(":popover-open")) return;
      const rect = anchor.getBoundingClientRect();
      const region = details.closest(".transaction-scroll");
      const bounds = region?.getBoundingClientRect();
      const header = region?.querySelector("thead")?.getBoundingClientRect();
      const minTop = Math.max(0, bounds?.top ?? 0, header?.bottom ?? 0);
      const maxBottom = Math.min(window.innerHeight, bounds?.bottom ?? window.innerHeight);
      const minLeft = Math.max(0, bounds?.left ?? 0);
      const maxRight = Math.min(window.innerWidth, bounds?.right ?? window.innerWidth);
      if (!rect.width || !rect.height || rect.bottom <= minTop || rect.top >= maxBottom || rect.right <= minLeft || rect.left >= maxRight) {
        details.open = false;
        menu.hidePopover();
        return;
      }
      const gap = 4;
      const margin = 8;
      const width = menu.offsetWidth;
      const height = menu.offsetHeight;
      const left = Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin));
      const below = rect.bottom + gap;
      const above = rect.top - height - gap;
      const preferredTop = below + height <= window.innerHeight - margin ? below : above;
      const top = Math.max(margin, Math.min(preferredTop, window.innerHeight - height - margin));
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
    };
    details.addEventListener("toggle", () => {
      if (details.open) {
        if (!menu.matches(":popover-open")) menu.showPopover();
        position();
      } else if (menu.matches(":popover-open")) menu.hidePopover();
    });
    floatingMenus.push(position);
  });
  if (floatingMenus.length) {
    const reposition = () => floatingMenus.forEach(position => position());
    window.addEventListener("scroll", reposition, { capture: true, passive: true });
    window.addEventListener("resize", reposition);
  }

  const cleanSpreadsheetCell = (value) => String(value ?? "").replace(/[\t\r\n]+/g, " ").trim();

  const copyText = async (value) => {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return;
    }

    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand("copy");
    textarea.remove();
    if (!copied) throw new Error("Clipboard copy was not available.");
  };

  document.querySelectorAll("[data-copy-table]").forEach((button) => {
    button.addEventListener("click", async () => {
      const table = document.getElementById(button.dataset.copyTable);
      const rows = exportRowsByTable.get(table?.id) ?? [...(table?.querySelectorAll("[data-export-row]") ?? [])];
      const status = button.closest(".copy-sheets-control")?.querySelector(".copy-sheets-status");

      if (!rows.length) {
        if (status) status.textContent = "No included rows to copy.";
        return;
      }

      const spreadsheetText = rows
        .map((row) => [
          row.dataset.exportDate,
          row.dataset.exportCategory,
          row.dataset.exportDetails,
          row.dataset.exportAmount,
        ].map(cleanSpreadsheetCell).join("\t"))
        .join("\n");

      try {
        await copyText(spreadsheetText);
        if (status) status.textContent = `Copied ${rows.length} included ${rows.length === 1 ? "row" : "rows"}.`;
      } catch (_error) {
        if (status) status.textContent = "Could not copy. Please allow clipboard access and try again.";
      }
    });
  });
});
