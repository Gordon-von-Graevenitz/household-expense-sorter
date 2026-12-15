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

  document.querySelectorAll("[data-excluded-toggle]").forEach((button) => {
    const table = document.getElementById(button.dataset.excludedToggle);
    if (!table) return;
    const excluded = [...table.querySelectorAll("[data-transaction-row].excluded-row")];
    const included = table.querySelectorAll("[data-export-row]");
    const empty = table.querySelector("[data-excluded-empty]");
    const key = `household-split:excluded:${button.dataset.visibilityScope}:${table.id}`;
    let hideExcluded = false;
    try { hideExcluded = sessionStorage.getItem(key) === "true"; } catch (_error) { /* optional storage */ }
    const update = () => {
      excluded.forEach((row) => { row.hidden = hideExcluded; });
      if (empty) empty.hidden = !(hideExcluded && excluded.length && !included.length);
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
        if (row && !row.hidden && Number.isFinite(saved.rowTop)) {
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

  document.querySelectorAll("form[data-confirm]").forEach((form) => {
    form.addEventListener("submit", (event) => {
      if (!window.confirm(form.dataset.confirm)) event.preventDefault();
    });
  });

  document.querySelectorAll("form[data-preserve-scroll]").forEach((form) => {
    form.addEventListener("submit", () => {
      const row = form.closest("[data-transaction-row]");
      sessionStorage.setItem(transactionScrollKey, JSON.stringify({
        rowId: row?.id,
        rowTop: row?.getBoundingClientRect().top,
        scrollY: window.scrollY,
      }));
    });
  });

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
      const rows = [...(table?.querySelectorAll("[data-export-row]") ?? [])];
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
