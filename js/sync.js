export const SHEETS = Object.freeze({
  booked: '自費預訂清單',
  other: '其他免預訂開支',
  points: '積分與全程機票'
});

const sheetKey = name => Object.keys(SHEETS).find(key => SHEETS[key] === name);
const textFields = ['id', 'date', 'category', 'name', 'currency', 'method', 'status', 'note'];

export function validExpense(item) {
  return item && textFields.every(key => typeof item[key] === 'string')
    && item.id && item.name && Object.hasOwn(SHEETS, item.sheet)
    && ['CAD', 'JPY'].includes(item.currency) && Number.isFinite(item.amount) && item.amount >= 0;
}

export function validEndpoint(value) {
  if (value === '') return true;
  try {
    const url = new URL(value);
    return url.origin === 'https://script.google.com' && !url.username && !url.password && !url.hash
      && /^\/macros\/s\/[\w-]+\/exec$/.test(url.pathname);
  } catch {
    return false;
  }
}

export function toCAD(expense, rate) {
  return expense.currency === 'CAD' ? expense.amount : expense.amount / rate;
}

export function mutationFor(item, rate, operation = 'upsert') {
  const { sheet, synced, ...fields } = item;
  return {
    ...fields, sheetName: SHEETS[sheet], cadAmount: Number(toCAD(item, rate).toFixed(2)),
    operation, mutationId: crypto.randomUUID(), timestamp: new Date().toISOString()
  };
}

export function normalizeMutation(value) {
  if (!value || (value.operation && !['upsert', 'delete'].includes(value.operation))) return null;
  const sheet = sheetKey(value.sheetName);
  if (!validExpense({ ...value, sheet })) return null;
  return {
    ...Object.fromEntries(textFields.map(key => [key, value[key]])), amount: value.amount,
    sheetName: value.sheetName, cadAmount: Number.isFinite(value.cadAmount) ? value.cadAmount : value.amount,
    operation: value.operation || 'upsert',
    mutationId: typeof value.mutationId === 'string' && value.mutationId ? value.mutationId : crypto.randomUUID(),
    timestamp: typeof value.timestamp === 'string' ? value.timestamp : new Date().toISOString()
  };
}

async function request(fetcher, url, options) {
  const response = await fetcher(url, { cache: 'no-store', redirect: 'follow', ...options });
  if (!response.ok) throw new Error('無法連線至試算表');
  const body = await response.json();
  if (body.status !== 'ok') throw new Error('試算表拒絕請求，請檢查部署網址與金鑰');
  return body;
}

function mergeRemote(state, body) {
  if (!Number.isFinite(body.rate) || body.rate <= 0 || !Array.isArray(body.items)
      || !Array.isArray(body.deletedIds) || !body.deletedIds.every(id => typeof id === 'string' && id)) {
    throw new Error('試算表回傳格式不符');
  }

  const pending = new Set(state.syncQueue.map(item => item.id));
  const deleted = new Set(state.deletedExpenseIds);
  for (const id of body.deletedIds) if (!pending.has(id)) deleted.add(id);

  const merged = new Map(state.expenses.map(item => [item.id, item]));
  for (const record of body.items) {
    const item = { ...record, sheet: sheetKey(record?.sheetName), synced: true };
    if (!validExpense(item)) throw new Error('試算表有無法讀取的記帳項目');
    if (!pending.has(item.id)) {
      deleted.delete(item.id);
      const fields = Object.fromEntries(textFields.map(key => [key, item[key]]));
      merged.set(item.id, { ...fields, amount: item.amount, sheet: item.sheet, synced: true });
    }
  }

  return {
    ...state, settings: { ...state.settings, rate: body.rate }, deletedExpenseIds: [...deleted],
    expenses: [...merged.values()].filter(item => !deleted.has(item.id))
  };
}

export async function syncExpenses({ getState, save, singleId, fetcher = fetch }) {
  const initial = getState();
  const url = initial.settings.scriptUrl;
  if (!url || !validEndpoint(url)) throw new Error('請先設定 Google Apps Script 網址');
  const current = () => {
    const state = getState();
    if (state.settings.scriptUrl !== url) throw new Error('同步網址已變更，請重新同步');
    return state;
  };

  const queued = [...initial.syncQueue];
  if (queued.length) {
    const payload = queued.length === 1 && queued[0].id === singleId ? queued[0] : { items: queued };
    const body = await request(fetcher, url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    });
    const acknowledged = new Set(body.acknowledged || []);
    if (!queued.every(item => acknowledged.has(item.mutationId))) throw new Error('試算表未確認寫入，紀錄仍在待同步佇列');

    const state = current();
    const sent = new Map(queued.map(item => [item.id, item.mutationId]));
    const pending = new Set(state.syncQueue.filter(item => item.mutationId !== sent.get(item.id)).map(item => item.id));
    save({
      ...state,
      syncQueue: state.syncQueue.filter(item => pending.has(item.id)),
      expenses: state.expenses.map(item => sent.has(item.id) && !pending.has(item.id) ? { ...item, synced: true } : item)
    });
  }

  // A deliberate sync also pulls rate changes and records made on other devices.
  if (!singleId) {
    const body = await request(fetcher, url, { method: 'GET' });
    save(mergeRemote(current(), body));
  }
  return queued.length;
}
