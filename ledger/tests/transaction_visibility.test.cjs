const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = fs.readFileSync(path.join(__dirname, '../../static/ledger/app.js'), 'utf8');

function render(counts, storage = new Map()) {
  const panels = counts.map(([excludedCount, includedCount], i) => {
    const id = `partner-${i}-transactions`;
    const excluded = Array.from({ length: excludedCount }, () => ({ hidden: false }));
    const included = Array.from({ length: includedCount }, () => ({ hidden: false }));
    const empty = { hidden: true };
    const table = {
      id,
      querySelectorAll: (selector) => selector === '[data-export-row]' ? included : excluded,
      querySelector: () => empty,
    };
    const button = {
      dataset: { excludedToggle: id, visibilityScope: '1:1:2026-07:EUR', partnerName: `Partner ${i}` },
      setAttribute(name, value) { this[name] = value; },
      addEventListener(_event, callback) { this.click = callback; },
    };
    return { table, button, excluded, included, empty };
  });
  const document = {
    addEventListener(_event, callback) { callback(); },
    querySelector: () => null,
    querySelectorAll: (selector) => selector === '[data-excluded-toggle]' ? panels.map(p => p.button) : [],
    getElementById: (id) => panels.find(p => p.table.id === id)?.table,
  };
  vm.runInNewContext(script, { document, sessionStorage: {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  } });
  return panels;
}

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
