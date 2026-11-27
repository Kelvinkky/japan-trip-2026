import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { DEFAULT_DAYS, DEFAULT_EXPENSES, KEY_COUNTDOWNS } from '../js/data.js';
import { mutationFor, syncExpenses, SHEETS } from '../js/sync.js';

assert.deepEqual([DEFAULT_DAYS, DEFAULT_EXPENSES, KEY_COUNTDOWNS], [[], [], []]);

// An in-memory spreadsheet executes the actual Apps Script handlers.
const tabs = new Map();
function createSheet(name) {
  const rows = [];
  let rate;
  const sheet = {
    getSheetId: () => tabs.size,
    getLastRow: () => rows.findLastIndex(row => row.some(value => value !== '')) + 1,
    appendRow: row => { rows[sheet.getLastRow()] = [...row]; },
    getRange(start, column, height, width) {
      if (start === 'B1') return { getValue: () => rate, setValue: value => { rate = value; } };
      if (start === 'K1') return { getValue: () => rows[0]?.[10] };
      if (start === 'K1:L1') return { setValues: values => rows[0].splice(10, 2, ...values[0]) };
      const get = (row, col) => rows[row]?.[col] ?? '';
      return {
        getValues: () => Array.from({ length: height }, (_, y) =>
          Array.from({ length: width }, (_, x) => get(start - 1 + y, column - 1 + x))),
        setValues: values => { rows[start - 1] = [...values[0]]; },
        clearContent: () => { rows[start - 1] = Array(width).fill(''); }
      };
    }
  };
  tabs.set(name, sheet);
  return sheet;
}
const book = { getSheetByName: name => tabs.get(name), insertSheet: createSheet };
createSheet('設定').getRange('B1').setValue('113');
let locked = false;
const server = vm.createContext({
  console,
  SpreadsheetApp: { getActiveSpreadsheet: () => book, flush() {} },
  LockService: { getScriptLock: () => ({
    waitLock() { assert.equal(locked, false); locked = true; },
    hasLock: () => locked,
    releaseLock() { locked = false; }
  }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: name => name === 'API_KEY' ? 'test-key' : null }) },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: contents => ({
    setMimeType: () => JSON.parse(contents)
  }) }
});
vm.runInContext(readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8'), server);
let state = {
  settings: { rate: 110, scriptUrl: 'https://script.google.com/macros/s/test/exec?key=test-key' },
  expenses: [], syncQueue: [], deletedExpenseIds: []
};
const original = { id: 'sample', sheet: 'booked', name: '=TEST()', date: '1/1', amount: 125,
  category: '咖啡', currency: 'JPY', method: '信用卡', status: '已預訂', note: '' };
const calls = [];
const config = {
  getState: () => state,
  save: value => { state = value; },
  fetcher: async (url, options) => {
    const parameter = Object.fromEntries(new URL(url).searchParams);
    calls.push(options);
    const body = options.method === 'POST'
      ? server.doPost({ parameter, postData: { contents: options.body } })
      : server.doGet({ parameter });
    return { ok: true, json: async () => body };
  }
};

state.expenses.push(original);
const single = mutationFor(original, state.settings.rate);
state.syncQueue.push(single);
await syncExpenses({ ...config, singleId: original.id });
assert.equal(calls[0].headers['Content-Type'], 'text/plain;charset=utf-8');
assert.equal(JSON.parse(calls[0].body).id, original.id);
assert.equal(state.syncQueue.length, 0);
assert.equal(state.expenses[0].synced, true);

const moved = { ...original, sheet: 'other', name: 'Sample purchase' };
const second = { ...original, id: 'second', sheet: 'points', name: 'Airfare' };
state.syncQueue.push(mutationFor(moved, 110), mutationFor(second, 110));
const offline = { ...config, fetcher: async () => { throw new TypeError('offline'); } };
await assert.rejects(syncExpenses(offline), /offline/);
assert.equal(state.syncQueue.length, 2);
await assert.rejects(syncExpenses({
  ...config, fetcher: async () => ({ ok: true, json: async () => ({ status: 'ok', acknowledged: [] }) })
}), /未確認/);
assert.equal(state.syncQueue.length, 2);
const retried = [...state.syncQueue];
assert.equal(await syncExpenses(config), 2);
assert.equal(JSON.parse(calls[1].body).items.length, 2);
assert.equal(calls[2].method, 'GET');
assert.equal(state.settings.rate, 113);
assert.deepEqual(state.expenses.map(item => [item.id, item.sheet]), [['sample', 'other'], ['second', 'points']]);

state.syncQueue = retried;
await syncExpenses(config);
assert.equal(state.expenses.length, 2, 'A retried batch must upsert by ID');
state.syncQueue.push(mutationFor(moved, 113, 'delete'));
await syncExpenses(config);
assert.deepEqual(state.expenses.map(item => item.id), ['second']);
assert.deepEqual(state.deletedExpenseIds, ['sample']);

const older = mutationFor(second, 113);
const newer = mutationFor({ ...second, amount: 123 }, 113);
state.syncQueue.push(older);
await syncExpenses({
  ...config, singleId: second.id,
  fetcher: async (url, options) => {
    state.syncQueue = [newer];
    return config.fetcher(url, options);
  }
});
assert.deepEqual(state.syncQueue, [newer]);
console.log('Verified public app defaults, single POST, offline retry, batch POST, GET and rate, move, deletion, replay, and edits during sync.');
