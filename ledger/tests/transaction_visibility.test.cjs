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

test('floating action menu opens above a bottom-edge row and closes when scrolled out', () => {
  let rect = { top: 470, bottom: 500, left: 570, right: 600, width: 30, height: 30 };
  let open = false;
  const events = {};
  const menu = {
    offsetWidth: 190, offsetHeight: 90, style: {},
    setAttribute(name, value) { this[name] = value; },
    showPopover() { open = true; }, hidePopover() { open = false; },
    matches: () => open,
  };
  const anchor = { getBoundingClientRect: () => rect };
  const region = { getBoundingClientRect: () => ({ top: 100, bottom: 510, left: 0, right: 620 }), querySelector: () => ({ getBoundingClientRect: () => ({ bottom: 140 }) }) };
  const details = { open: true, querySelector: selector => selector === 'summary' ? anchor : menu, closest: () => region, addEventListener(_event, cb) { this.toggle = cb; } };
  const document = {
    addEventListener(event, callback) { if (event === 'DOMContentLoaded') callback(); },
    querySelector: () => null,
    querySelectorAll: selector => selector === '.row-actions' ? [details] : [],
  };
  const window = { innerWidth: 640, innerHeight: 530, addEventListener(event, cb) { events[event] = cb; } };
  vm.runInNewContext(script, { document, window, sessionStorage: { getItem: () => null } });
  details.toggle();
  assert.equal(menu.popover, 'manual');
  assert.equal(open, true);
  assert.equal(menu.style.top, '376px');
  assert.equal(menu.style.left, '410px');
  rect = { ...rect, top: 110, bottom: 140 };
  events.scroll();
  assert.equal(details.open, false);
  assert.equal(open, false);
});

test('transaction edits save and restore both independent scroll positions', () => {
  const storage = new Map();
  const a = { id: 'partner-A-scroll', dataset: { scrollScope: '1:1:2026-07:EUR' }, scrollTop: 320, scrollLeft: 22, getBoundingClientRect: () => ({ top: 100 }), contains: () => true };
  const b = { id: 'partner-B-scroll', dataset: { scrollScope: '1:1:2026-07:EUR' }, scrollTop: 175, scrollLeft: 11, contains: () => false };
  const row = { id: 'transaction-1', hidden: false, closest: () => a, getBoundingClientRect: () => ({ top: 150 }) };
  const form = { closest: () => row, addEventListener(_event, callback) { this.submit = callback; } };
  let pageScroll = 75;
  const document = {
    addEventListener(event, callback) { if (event === 'DOMContentLoaded') callback(); },
    querySelector: () => null,
    querySelectorAll: selector => selector === '.transaction-scroll' ? [a, b] : selector === 'form[data-preserve-scroll]' ? [form] : [],
    getElementById: id => [a, b, row].find(element => element.id === id),
  };
  const window = { scrollY: pageScroll, scrollTo(_x, y) { pageScroll = y; } };
  const run = () => vm.runInNewContext(script, { document, window, requestAnimationFrame: callback => callback(), sessionStorage: {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key),
  } });
  run();
  form.submit();
  a.scrollTop = a.scrollLeft = b.scrollTop = b.scrollLeft = pageScroll = 0;
  run();
  assert.deepEqual([a.scrollTop, a.scrollLeft, b.scrollTop, b.scrollLeft, pageScroll], [320, 22, 175, 11, 75]);
  form.submit();
  b.dataset.scrollScope = '1:1:2026-08:EUR';
  b.scrollTop = b.scrollLeft = 0;
  run();
  assert.deepEqual([b.scrollTop, b.scrollLeft], [0, 0]);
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
