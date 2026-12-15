const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = fs.readFileSync(path.join(__dirname, '../../static/ledger/app.js'), 'utf8');

function render(counts, storage = new Map(), fixtures = [], menus = [], events = {}) {
  const panels = counts.map(([excludedCount, includedCount], i) => {
    const id = `partner-${i}-transactions`;
    const excluded = Array.from({ length: excludedCount }, () => ({ hidden: false }));
    const included = Array.from({ length: includedCount }, () => ({ hidden: false }));
    const empty = { hidden: true };
    const rows = [...excluded, ...included];
    const data = fixtures[i];
    if (data) rows.forEach((row, index) => { row.dataset = data[index]; });
    const order = [...rows];
    const filterEmpty = { hidden: true, parentNode: {
      insertBefore(row) { order.splice(order.indexOf(row), 1); order.push(row); },
    } };
    const table = {
      id,
      querySelectorAll: (selector) => selector === '[data-export-row]' ? included : selector === '[data-transaction-row]' ? rows : excluded,
      querySelector: (selector) => selector === '[data-filter-empty]' ? filterEmpty : empty,
    };
    const button = {
      dataset: { excludedToggle: id, visibilityScope: '1:1:2026-07:EUR', partnerName: `Partner ${i}` },
      setAttribute(name, value) { this[name] = value; },
      addEventListener(_event, callback) { this.click = callback; },
    };
    const defaults = { search: '', category: 'all', sort: 'date-asc', dateFrom: '', dateTo: '', amountFrom: '', amountTo: '' };
    const controls = Object.entries(defaults).map(([name, value]) => ({ dataset: { filter: name }, value, addEventListener(_event, cb) { this.change = cb; } }));
    const count = {};
    const reset = { addEventListener(_event, cb) { this.click = cb; } };
    const ranges = {};
    const filters = data ? {
      querySelectorAll: () => controls,
      querySelector: selector => selector === '[data-filter-count]' ? count : selector === '.filter-ranges' ? ranges : reset,
    } : null;
    const set = (name, value) => { const control = controls.find(c => c.dataset.filter === name); control.value = value; control.change(); };
    return { table, button, excluded, included, empty, filters, rows, order, count, reset, set, filterEmpty };
  });
  const document = {
    addEventListener(event, callback) { if (event === 'DOMContentLoaded') callback(); else events[event] = callback; },
    querySelector: selector => panels.find(p => selector === `[data-transaction-filters="${p.table.id}"]`)?.filters ?? null,
    querySelectorAll: (selector) => selector === '[data-excluded-toggle]' ? panels.map(p => p.button) : selector === '.row-actions[open]' ? menus.filter(menu => menu.open) : [],
    getElementById: (id) => panels.find(p => p.table.id === id)?.table,
  };
  vm.runInNewContext(script, { document, sessionStorage: {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  } });
  return panels;
}

test('transaction action menus dismiss on outside click and Escape but not inside clicks', () => {
  const events = {};
  const target = {};
  let focused = false;
  const first = { open: true, contains: node => node === target, querySelector: () => ({ focus() { focused = true; } }) };
  const second = { open: true, contains: () => false };
  render([], new Map(), [], [first, second], events);
  events.click({ target });
  assert.equal(first.open, true);
  assert.equal(second.open, false);
  events.click({ target: {} });
  assert.equal(first.open, false);
  first.open = true;
  events.keydown({ key: 'Escape', target });
  assert.equal(first.open, false);
  assert.equal(focused, true);
});

test('each panel toggles only its own excluded rows and preserves included export rows', () => {
  const [a, b] = render([[2, 1], [1, 2]]);
  assert.equal(a.button.textContent, 'Hide excluded (2)');
  a.button.click();
  assert.equal(a.button.textContent, 'Show excluded (2)');
  assert.ok(a.excluded.every(row => row.hidden));
  assert.ok(b.excluded.every(row => !row.hidden));
  assert.ok(a.included.every(row => !row.hidden));
  assert.equal(a.table.querySelectorAll('[data-export-row]').length, 1);
  b.button.click();
  a.button.click();
  assert.ok(a.excluded.every(row => !row.hidden));
  assert.ok(b.excluded.every(row => row.hidden));
});

test('combined filters and numeric/date sorting are independent and survive reload', () => {
  const data = [
    { date: '2026-07-01', merchant: 'Wolt', category: '1', categoryName: 'Restaurants', amount: '1000' },
    { date: '2026-07-03', merchant: 'WOLT Market', category: '1', categoryName: 'Restaurants', amount: '200' },
    { date: '2026-07-02', merchant: 'Grocer', category: 'none', categoryName: 'Uncategorised', amount: '9000' },
  ];
  const storage = new Map();
  const [a, b] = render([[1, 2], [0, 3]], storage, [data, data]);
  a.set('search', 'wOlT');
  a.set('category', '1');
  a.set('sort', 'amount-asc');
  assert.deepEqual(a.order.map(row => row.dataset.amount), ['200', '1000', '9000']);
  assert.equal(a.count.textContent, '2 of 3 transactions');
  assert.equal(b.count.textContent, '3 of 3 transactions');
  a.set('amountFrom', '5');
  a.set('dateTo', '2026-07-02');
  assert.equal(a.count.textContent, '1 of 3 transactions');
  a.button.click();
  assert.equal(a.count.textContent, '0 of 3 transactions');
  assert.equal(a.filterEmpty.hidden, false);
  const [reloaded] = render([[1, 2]], storage, [data]);
  assert.equal(reloaded.count.textContent, '0 of 3 transactions');
  reloaded.button.click();
  assert.equal(reloaded.count.textContent, '1 of 3 transactions');
  reloaded.reset.click();
  assert.equal(reloaded.count.textContent, '3 of 3 transactions');
  assert.deepEqual(reloaded.order.map(row => row.dataset.date), ['2026-07-01', '2026-07-02', '2026-07-03']);
  reloaded.set('sort', 'date-desc');
  assert.deepEqual(reloaded.order.map(row => row.dataset.date), ['2026-07-03', '2026-07-02', '2026-07-01']);
});

test('visibility survives reload, counts update and all-excluded and zero states work', () => {
  const storage = new Map();
  const [a] = render([[1, 1]], storage);
  a.button.click();
  const [reloaded, b] = render([[2, 0], [0, 2]], storage);
  assert.equal(reloaded.button.textContent, 'Show excluded (2)');
  assert.ok(reloaded.excluded.every(row => row.hidden));
  assert.equal(reloaded.empty.hidden, false);
  assert.equal(b.button.disabled, true);
  assert.equal(b.empty.hidden, true);
  reloaded.button.click();
  assert.equal(reloaded.empty.hidden, true);
});
