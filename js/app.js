import {
  KEY_COUNTDOWNS, DEFAULT_DAYS, DEFAULT_WALLET, DEFAULT_EXPENSES, TRAIN_DATA,
  PHRASE_CARDS, EMERGENCY_CONTACTS
} from './data.js';
import {
  SHEETS, mutationFor, normalizeMutation, syncExpenses, toCAD, validEndpoint, validExpense
} from './sync.js';

const STORAGE_KEY = 'japan_trip_2026_pwa_v1';
const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[character]);
const recordId = value => typeof value === 'string' && /^[\w-]+$/.test(value);
const hasStrings = (item, keys) => item && keys.every(key => typeof item[key] === 'string');
const unique = items => new Set(items.map(item => item.id)).size === items.length;
const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

const defaultGuide = {
  countdowns: KEY_COUNTDOWNS, trains: TRAIN_DATA, phrases: PHRASE_CARDS, contacts: EMERGENCY_CONTACTS
};

function validGuide(guide) {
  const rows = (items, fields) => Array.isArray(items) && items.every(item => hasStrings(item, fields));
  return guide && rows(guide.countdowns, ['label', 'sub', 'iso'])
    && guide.countdowns.every(item => Number.isFinite(Date.parse(item.iso)))
    && rows(guide.trains?.keyTrains, ['name', 'date', 'route', 'time', 'note', 'jpName'])
    && rows(guide.trains?.metroRef, ['line', 'span', 'tip', 'jpName'])
    && Array.isArray(guide.trains?.tips) && guide.trains.tips.every(tip => typeof tip === 'string')
    && rows(guide.phrases, ['id', 'tag', 'zh', 'jp', 'romaji'])
    && guide.phrases.every(item => recordId(item.id)) && unique(guide.phrases)
    && ['urgent', 'trip'].every(group => rows(guide.contacts?.[group], ['name', 'sub', 'phone', 'jpName'])
      && guide.contacts[group].every(item => /^\+?[\d-]+$/.test(item.phone)));
}

const timeRange = /^(?:[01]\d|2[0-3]):[0-5]\d(?:[–／](?:[01]\d|2[0-3]):[0-5]\d)?$/;

function initialState() {
  return structuredClone({
    version: 1, settings: { rate: 110, scriptUrl: '' }, days: DEFAULT_DAYS,
    guide: defaultGuide, wallet: DEFAULT_WALLET, expenses: DEFAULT_EXPENSES, syncQueue: [], deletedExpenseIds: []
  });
}

function restore(value) {
  const { version, settings, days, wallet, expenses, guide = defaultGuide, syncQueue = [], deletedExpenseIds = [] } = value || {};
  if ((version !== undefined && version !== 1) || !settings || !Number.isFinite(settings.rate) || settings.rate <= 0
      || typeof settings.scriptUrl !== 'string' || !validEndpoint(settings.scriptUrl)
      || !validGuide(guide) || !Array.isArray(days)
      || !days.every((day, index) => hasStrings(day, ['shortDate', 'weekday', 'theme', 'hotel', 'alert'])
        && validDate(day.date) && (!index || days[index - 1].date < day.date) && Array.isArray(day.items)
        && day.items.every(item => hasStrings(item, ['id', 'time', 'title', 'jpName', 'address', 'note', 'status'])
          && recordId(item.id) && item.title && typeof item.done === 'boolean') && unique(day.items))
      || !Array.isArray(wallet) || !wallet.every(item => hasStrings(item, ['id', 'category', 'title', 'jpName', 'date',
        'status', 'warning', 'address', 'phone']) && recordId(item.id) && ['confirmed', 'pending'].includes(item.status)
        && Array.isArray(item.refs) && item.refs.every(ref => hasStrings(ref, ['label', 'val']))) || !unique(wallet)
      || !Array.isArray(expenses) || !expenses.every(item => validExpense(item) && recordId(item.id)) || !unique(expenses)
      || !Array.isArray(syncQueue) || !Array.isArray(deletedExpenseIds) || !deletedExpenseIds.every(recordId)) {
    throw new Error('JSON 格式不符或資料已損毀');
  }

  const queue = new Map();
  for (const raw of syncQueue) {
    const item = normalizeMutation(raw);
    if (!item || !recordId(item.id)) throw new Error('備份含無效的待同步紀錄');
    queue.set(item.id, item);
  }
  // The old app also saved unsent expenses when no endpoint was set.
  for (const item of expenses) {
    if (item.synced === false && !queue.has(item.id) && !deletedExpenseIds.includes(item.id)) {
      queue.set(item.id, mutationFor(item, settings.rate));
    }
  }
  return { version: 1, settings, days, guide, wallet, expenses, syncQueue: [...queue.values()], deletedExpenseIds };
}

let state = initialState();
let unreadableStorage = false;
try {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw) state = restore(JSON.parse(raw));
} catch {
  unreadableStorage = true;
}

function save(next, replaceUnreadable = false) {
  if (unreadableStorage && !replaceUnreadable) throw new Error('舊資料無法讀取。請先匯入有效的 JSON 備份。');
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    throw new Error('無法儲存到這台裝置，請確認可用空間。');
  }
  state = next;
  unreadableStorage = false;
}

const tokyoDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit'
});
const tokyoClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});
function dayForToday() {
  const parts = Object.fromEntries(tokyoDate.formatToParts(new Date()).map(part => [part.type, part.value]));
  return state.days.find(day => day.date === [parts.year, parts.month, parts.day].join('-'))?.date
    || state.days[0]?.date;
}

let selectedDate = dayForToday();
let activeTab = 'itinerary';
let walletFilter = 'all';
let expenseFilter = 'booked';
let toolFilter = 'trains';
let editor;
let syncing = false;
let syncMessage = '';
let toastTimer;

function toast(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4200);
  if (document.querySelector('dialog[open]')) {
    // Keep errors in the active dialog's top layer as well.
    const dialog = document.querySelector('dialog[open]');
    let feedback = dialog.querySelector('.dialog-feedback');
    if (!feedback) {
      feedback = document.createElement('p');
      feedback.className = 'dialog-feedback danger';
      feedback.setAttribute('role', 'status');
      dialog.append(feedback);
    }
    feedback.textContent = message;
  }
}

function showDialog(dialog) {
  dialog.querySelector('.dialog-feedback')?.remove();
  dialog.showModal();
}

const price = {
  CAD: new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', currencyDisplay: 'code' }),
  JPY: new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' })
};
const money = (amount, currency = 'CAD') => price[currency].format(amount);
const total = items => items.reduce((sum, item) => sum + toCAD(item, state.settings.rate), 0);
const selectedDay = () => state.days.find(day => day.date === selectedDate);
const dateText = day => day.shortDate.replace('/', ' 月 ') + ' 日';
const confirmed = status => /^(已|積分)/.test(status);
const tag = (text, style = '') => text ? `<span class="tag ${style}">${esc(text)}</span>` : '';
const jp = text => text ? `<p class="ja" lang="ja">${esc(text)}</p>` : '';
const action = (name, label, id = '', attributes = '') =>
  `<button type="button" data-action="${name}" data-id="${esc(id)}" ${attributes}>${esc(label)}</button>`;
const link = (url, label) =>
  `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;

function maps(item) {
  const query = encodeURIComponent([item.jpName || item.title, item.address].filter(Boolean).join(' '));
  return link('https://www.google.com/maps/search/?api=1&query=' + query, 'Google 地圖')
    + link('https://maps.apple.com/?q=' + query, 'Apple 地圖');
}

function updateClock() {
  const now = new Date();
  $('jst').textContent = tokyoClock.format(now);
  for (const time of $('countdowns').querySelectorAll('time')) {
    const minutes = Math.ceil((Date.parse(time.dateTime) - now) / 60000);
    const label = minutes <= 0 ? '已過' : `${Math.floor(minutes / 1440)} 天 ${Math.floor(minutes / 60) % 24} 時 ${minutes % 60} 分`;
    if (time.textContent !== label) time.textContent = label;
  }
}

function renderItinerary() {
  $('days').innerHTML = state.days.map(day =>
    `<button type="button" data-action="day" data-id="${day.date}" aria-pressed="${day.date === selectedDate}">
      <strong>${esc(day.shortDate)}</strong><small>週${esc(day.weekday)}</small></button>`).join('');
  const day = selectedDay();
  if (!day) {
    $('day-content').innerHTML = `<article class="card"><h3>載入你的旅程</h3>
      <p class="note">匯入 JSON 備份以查看行程、票券和記帳。</p>
      <div class="actions">${action('settings', '開啟設定與備份')}</div></article>`;
    return;
  }
  const items = [...day.items].sort((a, b) => a.time.localeCompare(b.time));
  const next = items.find(item => !item.done)?.id;
  $('day-content').innerHTML = `
    <div class="day-heading"><p class="muted">${esc(dateText(day))}（週${esc(day.weekday)}）</p>
      <h2>${esc(day.theme)}</h2><p class="muted">${esc(day.hotel)}</p></div>
    ${day.alert ? `<aside class="alert"><strong>當日提醒</strong><p>${esc(day.alert)}</p></aside>` : ''}
    <ol class="timeline stack">${items.map(item => `<li>
      <div class="timeline-rail"><time>${esc(item.time)}</time>
        ${action('done', item.done ? '✓' : '○', item.id,
          `class="check" aria-pressed="${item.done}" aria-label="${esc(item.title)}：已完成"`)}</div>
      <article class="card ${item.id === next ? 'next' : ''} ${item.done ? 'is-done' : ''}">
        <div class="card-head"><h3>${esc(item.title)}</h3>
          ${tag(item.status, confirmed(item.status) ? 'confirmed' : 'pending')}</div>
        ${jp(item.jpName)}
        ${item.note ? `<p class="note">${esc(item.note)}</p>` : ''}
        <div class="actions">${action('item-card', '日文大字', item.id)}${action('item', '編輯', item.id)}${maps(item)}</div>
      </article>
    </li>`).join('')}</ol>
    ${items.length ? '' : '<p class="muted">這天還沒有行程。</p>'}
    ${action('item', '＋ 新增行程', '', 'class="add-item"')}`;
}

function choices(id, name, values, selected) {
  $(id).innerHTML = Object.entries(values).map(([value, label]) =>
    action(name, label, value, `aria-pressed="${value === selected}"`)).join('');
}

function renderWallet() {
  const confirmedCount = state.wallet.filter(item => item.status === 'confirmed').length;
  $('wallet-count').textContent = `已確認 ${confirmedCount} · 待處理 ${state.wallet.length - confirmedCount}`;
  choices('wallet-filters', 'wallet-filter', { all: '全部', confirmed: '已確認', pending: '待處理' }, walletFilter);
  const items = state.wallet.filter(item => walletFilter === 'all' || walletFilter === item.status);
  $('wallet-list').innerHTML = items.map(item => `<article class="card">
    <div class="card-head"><p class="muted">${esc(item.category)} · ${esc(item.date)}</p>
      ${tag(item.status === 'confirmed' ? '已確認' : '待處理', item.status)}</div>
    <h3>${esc(item.title)}</h3>${jp(item.jpName)}
    <dl class="refs">${item.refs.map(ref => `<div><dt>${esc(ref.label)}</dt><dd>${ref.val.includes('〔私人備份〕')
      ? esc(ref.val) : action('copy', ref.val, ref.val, 'class="copy-ref"')}</dd></div>`).join('')}</dl>
    <p class="note">${esc(item.warning)}</p>
    <div class="actions">${action('wallet-card', '日文大字', item.id)}
      ${action('wallet-toggle', item.status === 'confirmed' ? '改為待處理' : '標為已確認', item.id)}
      ${item.address ? maps(item) : ''}
      ${item.phone ? `<a href="tel:${esc(item.phone.replace(/[^+\d]/g, ''))}">致電</a>` : ''}</div>
  </article>`).join('') || '<p class="muted">此分類沒有票券。</p>';
}

function renderExpenses() {
  const booked = state.expenses.filter(item => item.sheet === 'booked');
  const bookedConfirmed = booked.filter(item => confirmed(item.status));
  const bookedPending = booked.filter(item => !confirmed(item.status));
  $('expense-summary').innerHTML = `<article class="card summary">
    <h3>${SHEETS.booked}</h3><p class="total">${money(total(booked))}</p>
    <div class="details-grid">
      <div><span class="muted">已預訂</span><strong>${money(total(bookedConfirmed))}</strong></div>
      <div><span class="muted">待預訂</span><strong>${money(total(bookedPending))}</strong></div>
      <div><span class="muted">匯率</span><strong>1 CAD = ${esc(state.settings.rate)} JPY</strong></div>
    </div>
  </article>`;
  $('sync-status').textContent = [
    navigator.onLine ? (state.settings.scriptUrl ? '已設定試算表' : '尚未設定試算表') : '離線',
    `${state.syncQueue.length} 筆待同步`, syncMessage
  ].filter(Boolean).join(' · ');
  document.querySelector('[data-action=sync]').disabled = syncing;
  choices('expense-filters', 'expense-filter', SHEETS, expenseFilter);
  const items = state.expenses.filter(item => item.sheet === expenseFilter);
  const pending = new Set(state.syncQueue.map(item => item.id));
  $('expense-list').innerHTML = `<p class="expense-subtotal muted">${SHEETS[expenseFilter]} · ${items.length} 筆 · ${money(total(items))}</p>`
    + items.map(item => `<article class="card">
      <div class="card-head"><div><p class="muted">${esc(item.date)} · ${esc(item.category)}</p><h3>${esc(item.name)}</h3></div>
      <div class="money"><strong>${money(item.amount, item.currency)}</strong>
      ${item.currency === 'JPY' ? `<p class="muted">${money(toCAD(item, state.settings.rate))}</p>` :
        `<p class="muted">${money(item.amount * state.settings.rate, 'JPY')}</p>`}</div></div>
      <p class="note">${tag(item.status, confirmed(item.status) ? 'confirmed' : '')}
        ${esc(item.method)} ${pending.has(item.id) ? tag('待同步', 'pending') : ''}</p>
      ${item.note ? `<p class="note">${esc(item.note)}</p>` : ''}
      <div class="actions">${action('expense', '編輯', item.id)}</div>
    </article>`).join('');
}

function renderTools() {
  choices('tool-filters', 'tool-filter', { trains: '電車時刻', phrases: '日文句卡', emergency: '緊急聯絡' }, toolFilter);
  if (toolFilter === 'trains') {
    $('tool-content').innerHTML = `<h3 class="tool-group">關鍵列車</h3>${state.guide.trains.keyTrains.map((train, index) =>
      `<article class="card"><div class="card-head"><h3>${esc(train.name)}</h3>${tag(train.date)}</div>
        ${jp(train.jpName)}<p>${esc(train.route)} · ${esc(train.time)}</p><p class="muted">${esc(train.note)}</p>
        <div class="actions">${action('train-card', '日文大字', index)}</div></article>`).join('')}
      <h3 class="tool-group">主要路線首末班參考</h3>${state.guide.trains.metroRef.map((train, index) =>
        `<article class="card"><h3>${esc(train.line)}</h3>${jp(train.jpName)}<p>${esc(train.span)}</p>
          <p class="muted">${esc(train.tip)}</p><div class="actions">${action('metro-card', '日文大字', index)}</div></article>`).join('')}
      <h3 class="tool-group">換乘提示</h3><div class="card stack">${state.guide.trains.tips.map(tip => `<p>${esc(tip)}</p>`).join('')}</div>`;
  } else if (toolFilter === 'phrases') {
    $('tool-content').innerHTML = state.guide.phrases.map(phrase =>
      `<button type="button" class="card tool-card" data-action="phrase" data-id="${phrase.id}">
        ${tag(phrase.tag, 'confirmed')}<p>${esc(phrase.zh)}</p>${jp(phrase.jp)}</button>`).join('');
  } else {
    $('tool-content').innerHTML = Object.entries(state.guide.contacts).map(([group, contacts]) =>
      `<h3 class="tool-group">${group === 'urgent' ? '緊急與領事求助' : '酒店與預約餐廳'}</h3>
      ${contacts.map((contact, index) => `<article class="card"><div class="card-head">
        <div><h3>${esc(contact.name)}</h3>${jp(contact.jpName)}<p class="muted">${esc(contact.sub)}</p></div>
        <a class="phone ${contact.urgent ? 'danger' : ''}" href="tel:${esc(contact.phone)}">${esc(contact.phone)}</a></div>
        <div class="actions">${action('contact-card', '日文大字', group + ':' + index)}</div></article>`).join('')}`).join('');
  }
}

const renderers = { itinerary: renderItinerary, wallet: renderWallet, expenses: renderExpenses, tools: renderTools };
function switchTab(tab) {
  activeTab = tab;
  for (const name of Object.keys(renderers)) $(name).hidden = name !== tab;
  for (const button of document.querySelectorAll('[data-tab]')) {
    if (button.dataset.tab === tab) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  renderers[tab]();
  if (tab === 'itinerary') revealSelectedDate();
  window.scrollTo(0, 0);
}

function revealSelectedDate() {
  const rail = $('days');
  const date = rail.querySelector('[aria-pressed=true]');
  if (!date) return;
  if (date.offsetLeft < rail.scrollLeft || date.offsetLeft + date.offsetWidth > rail.scrollLeft + rail.clientWidth) {
    rail.scrollLeft = date.getBoundingClientRect().left - rail.getBoundingClientRect().left + rail.scrollLeft - 4;
  }
}

function showCard(label, zh, ja, sub = '', ref = '') {
  const values = { label, zh, ja: ja || zh, sub, ref };
  for (const [key, value] of Object.entries(values)) {
    const field = $('card-' + key);
    field.textContent = value;
    field.hidden = !value;
  }
  showDialog($('large-card'));
}

function input(label, name, value = '', attributes = '') {
  return `<label>${label}<input name="${name}" value="${esc(value)}" ${attributes}></label>`;
}

function select(label, name, value, options) {
  const values = Array.isArray(options) ? Object.fromEntries(options.map(option => [option, option])) : options;
  const entries = Object.entries(values);
  if (!Object.hasOwn(values, value)) entries.unshift([value, value]);
  return `<label>${label}<select name="${name}">${entries.map(([key, text]) => `<option value="${esc(key)}"
    ${key === value ? 'selected' : ''}>${esc(text)}</option>`).join('')}</select></label>`;
}

const notes = record => `<label>備註<textarea name="note" rows="3">${esc(record.note)}</textarea></label>`;

function openEditor(kind, id) {
  const day = selectedDay();
  const record = (kind === 'item' ? day.items : state.expenses).find(item => item.id === id);
  if (id && !record) return;
  editor = { kind, id, date: day?.date };
  const value = record || {};
  $('delete-record').hidden = !id;
  if (kind === 'item') {
    $('editor-title').textContent = id ? '編輯行程' : '新增行程';
    $('editor-fields').innerHTML = `
      <div class="field-grid">${input('時間', 'time', value.time || '', 'required placeholder="09:00"')}
        ${select('狀態', 'status', value.status || '', {
          '': '一般行程', '已確認': '已確認', '已購票': '已購票', '待預約': '待預約',
          '待購票': '待購票', '待搶票': '待搶票', '彈性': '彈性'
        })}</div>
      ${input('行程名稱', 'title', value.title, 'required')}
      ${input('日文原名', 'jpName', value.jpName)}
      ${input('日文地址', 'address', value.address)}${notes(value)}`;
  } else {
    $('editor-title').textContent = id ? '編輯記帳' : '快速記一筆';
    $('editor-fields').innerHTML = `
      <div class="field-grid">${select('日期', 'date', value.date || day?.shortDate || '出發前', ['出發前', ...state.days.map(d => d.shortDate)])}
        ${select('分區', 'sheet', value.sheet || expenseFilter, SHEETS)}</div>
      ${input('項目名稱', 'name', value.name, 'required')}
      <div class="field-grid">${select('分類', 'category', value.category || '餐飲', [
        '住宿', '交通', '餐飲', '咖啡', '門票/御朱印', '理髮/體驗', '購物/伴手禮', '其他'
      ])}${select('狀態', 'status', value.status || '已實支', ['已實支', '已預訂', '待預訂', '預估', '積分折抵'])}</div>
      <div class="field-grid">${select('幣別', 'currency', value.currency || 'JPY', ['JPY', 'CAD'])}
        ${input('原幣金額', 'amount', value.amount, 'type="number" step="any" min="0" required')}</div>
      <p id="conversion" class="muted" aria-live="polite"></p>
      ${select('付款方式', 'method', value.method || '信用卡', ['信用卡', '現金', 'Suica', '積分'])}${notes(value)}`;
    previewConversion();
  }
  showDialog($('editor'));
}

function previewConversion() {
  const fields = $('editor-form').elements;
  const amount = fields.amount.valueAsNumber;
  const currency = fields.currency.value;
  $('conversion').textContent = Number.isFinite(amount)
    ? '約 ' + (currency === 'CAD' ? money(amount * state.settings.rate, 'JPY') : money(amount / state.settings.rate))
    : '';
}

function editTrip(date, change) {
  save({ ...state, days: state.days.map(day => day.date === date ? { ...day, items: change(day.items) } : day) });
}

function editExpense(item, operation) {
  const old = state.expenses.some(record => record.id === item.id);
  const expenses = operation === 'delete' ? state.expenses.filter(record => record.id !== item.id)
    : old ? state.expenses.map(record => record.id === item.id ? item : record) : [item, ...state.expenses];
  const syncQueue = state.syncQueue.filter(record => record.id !== item.id);
  syncQueue.push(mutationFor(item, state.settings.rate, operation));
  const deletedExpenseIds = state.deletedExpenseIds.filter(id => id !== item.id);
  if (operation === 'delete') deletedExpenseIds.push(item.id);
  save({ ...state, expenses, syncQueue, deletedExpenseIds });
}

$('editor-form').addEventListener('input', () => {
  if (editor.kind === 'expense') previewConversion();
});

$('editor-form').addEventListener('submit', event => {
  event.preventDefault();
  const fields = Object.fromEntries([...new FormData(event.currentTarget)].map(([key, text]) => [key, text.trim()]));
  const id = editor.id || crypto.randomUUID();
  try {
    if (editor.kind === 'item') {
      if (!fields.title || !timeRange.test(fields.time)) throw new Error('請填寫行程名稱及 24 小時制時間（例如 09:00）。');
      editTrip(editor.date, items => editor.id
        ? items.map(item => item.id === id ? { ...item, ...fields } : item)
        : [...items, { id, ...fields, done: false }]);
      renderItinerary();
      revealSelectedDate();
    } else {
      const item = { id, ...fields, amount: Number(fields.amount), synced: false };
      if (!validExpense(item)) throw new Error('請填寫項目名稱與有效金額。');
      editExpense(item, 'upsert');
      expenseFilter = item.sheet;
      renderExpenses();
      if (state.settings.scriptUrl && navigator.onLine) runSync(id);
    }
    $('editor').close();
    toast('已儲存於這台裝置');
  } catch (error) {
    toast(error.message);
  }
});

function deleteRecord() {
  if (!editor.id || !window.confirm('確定刪除這筆紀錄？')) return;
  if (editor.kind === 'item') {
    editTrip(editor.date, items => items.filter(item => item.id !== editor.id));
    renderItinerary();
    revealSelectedDate();
  } else {
    const item = state.expenses.find(record => record.id === editor.id);
    editExpense(item, 'delete');
    renderExpenses();
    if (state.settings.scriptUrl && navigator.onLine) runSync(item.id);
  }
  $('editor').close();
  toast('已刪除紀錄');
}

async function runSync(singleId) {
  if (syncing) return;
  if (!state.settings.scriptUrl) return openSettings();
  if (!navigator.onLine) return toast('目前離線，紀錄會在連網後同步');
  syncing = true;
  syncMessage = '同步中';
  renderExpenses();
  let completed = false;
  try {
    const count = await syncExpenses({ getState: () => state, save, singleId });
    syncMessage = count ? `已同步 ${count} 筆` : '已更新試算表資料';
    completed = true;
  } catch (error) {
    syncMessage = error.message === 'Failed to fetch' ? '連線失敗，已保留待同步紀錄' : error.message;
  } finally {
    syncing = false;
    renderExpenses();
    if (completed && state.syncQueue.length && navigator.onLine) queueMicrotask(() => runSync());
  }
}

function openSettings() {
  const form = $('settings-form');
  form.elements.rate.value = state.settings.rate;
  form.elements.scriptUrl.value = state.settings.scriptUrl;
  if (!$('settings').open) showDialog($('settings'));
}

$('settings-form').addEventListener('submit', event => {
  event.preventDefault();
  const { rate, scriptUrl } = Object.fromEntries(new FormData(event.currentTarget));
  try {
    const url = scriptUrl.trim();
    if (!validEndpoint(url)) throw new Error('請填入 Google Apps Script 的 HTTPS /exec 網址。');
    if (!Number.isFinite(Number(rate)) || Number(rate) <= 0) throw new Error('請輸入大於零的匯率。');
    save({ ...state, settings: { rate: Number(rate), scriptUrl: url } });
    $('settings').close();
    renderExpenses();
    toast('已儲存設定');
    if (url && navigator.onLine && state.syncQueue.length) runSync();
  } catch (error) {
    toast(error.message);
  }
});

function download(name, data, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportCSV() {
  const heading = ['分區', '日期', '分類', '項目名稱', '幣別', '原幣金額', '折合 CAD', '付款方式', '狀態', '備註'];
  const rows = state.expenses.map(item => [SHEETS[item.sheet], item.date, item.category, item.name, item.currency,
    item.amount, toCAD(item, state.settings.rate).toFixed(2), item.method, item.status, item.note]);
  const cell = value => {
    const text = String(value);
    return '"' + (/^\s*[=+\-@]/.test(text) ? "'" : '') + text.replaceAll('"', '""') + '"';
  };
  download('japan-trip-expenses.csv', '\uFEFF' + [heading, ...rows].map(row => row.map(cell).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
}

$('backup-file').addEventListener('change', async event => {
  const file = event.currentTarget.files[0];
  event.currentTarget.value = '';
  if (!file) return;
  try {
    const value = restore(JSON.parse(await file.text()));
    if (syncing) throw new Error('請等同步結束後再匯入。');
    if (!window.confirm('匯入會取代這台裝置的行程、票券、記帳與待同步紀錄。確定匯入？')) return;
    save(value, true);
    selectedDate = dayForToday();
    renderTripHeader();
    syncMessage = '';
    $('settings').close();
    switchTab(activeTab);
    toast('已匯入 JSON 備份');
  } catch (error) {
    toast(error instanceof SyntaxError ? '此檔案不是有效的 JSON 備份' : error.message);
  }
});

document.addEventListener('click', async event => {
  const button = event.target.closest('button[data-action], button[data-tab]');
  if (!button) return;
  const { action: name, id, tab } = button.dataset;
  const day = selectedDay();
  try {
    if (tab) return switchTab(tab);
    switch (name) {
      case 'day':
        selectedDate = id;
        renderItinerary();
        revealSelectedDate();
        $('days').querySelector('[aria-pressed=true]').focus({ preventScroll: true });
        break;
      case 'done':
        editTrip(day.date, items => items.map(item => item.id === id ? { ...item, done: !item.done } : item));
        renderItinerary();
        revealSelectedDate();
        document.querySelector(`[data-action="done"][data-id="${CSS.escape(id)}"]`).focus({ preventScroll: true });
        break;
      case 'item-card': {
        const item = day.items.find(value => value.id === id);
        showCard('行程 · ' + day.shortDate, item.title, item.jpName, item.address);
        break;
      }
      case 'item':
      case 'expense': openEditor(name, id); break;
      case 'wallet-filter': walletFilter = id; renderWallet(); break;
      case 'expense-filter': expenseFilter = id; renderExpenses(); break;
      case 'tool-filter': toolFilter = id; renderTools(); break;
      case 'wallet-toggle':
        save({ ...state, wallet: state.wallet.map(item => item.id === id
          ? { ...item, status: item.status === 'confirmed' ? 'pending' : 'confirmed' } : item) });
        renderWallet();
        break;
      case 'wallet-card': {
        const item = state.wallet.find(value => value.id === id);
        const refs = item.refs.filter(ref => !ref.val.includes('〔私人備份〕')).map(ref => ref.label + ' ' + ref.val);
        showCard('預訂與票券', item.title, item.jpName, [item.address, item.phone].filter(Boolean).join(' · '), refs.join('\n'));
        break;
      }
      case 'phrase': {
        const phrase = state.guide.phrases.find(value => value.id === id);
        showCard(phrase.tag, phrase.zh, phrase.jp, phrase.romaji);
        break;
      }
      case 'train-card':
      case 'metro-card': {
        const train = name === 'train-card' ? state.guide.trains.keyTrains[id] : state.guide.trains.metroRef[id];
        showCard('電車時刻', train.name || train.line, train.jpName, train.route || train.span);
        break;
      }
      case 'contact-card': {
        const [group, index] = id.split(':');
        const contact = state.guide.contacts[group][index];
        showCard('聯絡方式', contact.name, contact.jpName, contact.phone);
        break;
      }
      case 'copy':
        await navigator.clipboard.writeText(id);
        toast('已複製');
        break;
      case 'settings': openSettings(); break;
      case 'script': {
        const code = fetch('./apps-script/Code.gs').then(async response => {
          if (!response.ok) throw new Error('暫時無法讀取 Apps Script。');
          return new Blob([await response.text()], { type: 'text/plain' });
        });
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': code })]);
        toast('已複製 Apps Script');
        break;
      }
      case 'reset':
        if (syncing) throw new Error('請等同步結束後再重設。');
        if (window.confirm('將清除這台裝置的手動編輯及待同步紀錄，並載入預設資料。確定重設？')) {
          save({ ...initialState(), settings: state.settings });
          selectedDate = dayForToday();
          renderTripHeader();
          syncMessage = '';
          $('settings').close();
          switchTab(activeTab);
          toast('已重設本機資料');
        }
        break;
      case 'close': button.closest('dialog').close(); break;
      case 'delete': deleteRecord(); break;
      case 'sync': runSync(); break;
      case 'csv': exportCSV(); break;
      case 'export':
        download('japan-trip-backup.json', JSON.stringify(state, null, 2), 'application/json;charset=utf-8');
        toast('已匯出 JSON 備份');
        break;
      case 'import': $('backup-file').click(); break;
      case 'update': applyUpdate(); break;
    }
  } catch (error) {
    toast(error.message);
  }
});

let registration;
let reloading = false;

function showUpdate() {
  $('update').hidden = !registration?.waiting || !navigator.serviceWorker.controller;
}

function applyUpdate() {
  if (!registration?.waiting) return showUpdate();
  reloading = true;
  registration.waiting.postMessage('ACTIVATE_UPDATE');
}

function updateOfflineStatus() {
  const ready = Boolean(navigator.serviceWorker?.controller);
  $('offline-status').textContent = ready
    ? (navigator.onLine ? '已可離線使用' : '離線模式')
    : (navigator.onLine ? '正在準備離線使用' : '離線快取尚未完成');
}

async function setupWorker() {
  if (!('serviceWorker' in navigator)) {
    $('offline-status').textContent = '需使用 HTTPS 或 localhost 啟用離線';
    return;
  }
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) window.location.reload();
    else updateOfflineStatus();
  });
  try {
    registration = await navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' });
    showUpdate();
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      worker?.addEventListener('statechange', () => {
        if (worker.state === 'installed') showUpdate();
        if (worker.state === 'redundant' && !navigator.serviceWorker.controller) {
          $('offline-status').textContent = '離線快取未完成，請連線後重新開啟';
        }
      });
    });
    navigator.serviceWorker.ready.then(updateOfflineStatus);
  } catch {
    $('offline-status').textContent = '離線快取未完成，請連線後重新開啟';
  }
}

function reconnect() {
  updateOfflineStatus();
  renderExpenses();
  if (navigator.onLine && state.settings.scriptUrl && state.syncQueue.length) runSync();
}

window.addEventListener('online', reconnect);
window.addEventListener('offline', reconnect);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (navigator.onLine) registration?.update().catch(() => {});
  reconnect();
});

function renderTripHeader() {
  const firstDay = state.days[0];
  const lastDay = state.days.at(-1);
  $('trip-dates').textContent = firstDay
    ? [dateText(firstDay), dateText(lastDay)].filter((date, index, dates) => dates.indexOf(date) === index).join(' — ')
    : '離線行程・票券・旅費';
  $('countdown-title').textContent = state.guide.countdowns.length ? '關鍵倒數' : '旅遊手帖';
  $('countdowns').hidden = !state.guide.countdowns.length;
  $('countdowns').innerHTML = state.guide.countdowns.map(item => `<article class="card countdown ${item.urgent ? 'urgent' : ''}">
    <strong>${esc(item.label)}</strong><small>${esc(item.sub)}</small><time datetime="${esc(item.iso)}"></time>
  </article>`).join('');
  updateClock();
}

renderTripHeader();
switchTab('itinerary');
setInterval(updateClock, 1000);
reconnect();
setupWorker();
if (unreadableStorage) toast('舊資料無法讀取，請從「設定與備份」匯入有效 JSON。');
