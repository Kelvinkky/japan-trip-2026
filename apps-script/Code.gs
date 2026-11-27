// Bound to the shared Google Sheet. Set API_KEY in Apps Script Properties.
const SHEETS = ['自費預訂清單', '其他免預訂開支', '積分與全程機票'];
const HEADER = ['日期', '分類', '項目名稱', '幣別', '原幣金額', '折合CAD', '付款方式', '狀態', '備註', '更新時間', 'ID', '已刪除'];

function doGet(e) {
  return respond_(e, function (book) {
    const items = [];
    const deletedIds = [];
    for (const sheetName of SHEETS) {
      const sheet = book.getSheetByName(sheetName);
      if (!sheet) continue;
      for (const [index, row] of rows_(sheet).entries()) {
        const id = String(row[10] || legacyId_(sheet, index));
        if (row[11] === true) {
          deletedIds.push(id);
        } else if (row[2] && ['JPY', 'CAD'].includes(row[3])) {
          items.push({
            id, sheetName,
            date: row[0] instanceof Date ? Utilities.formatDate(row[0], book.getSpreadsheetTimeZone(), 'M/d') : String(row[0] || ''),
            category: String(row[1] || ''), name: String(row[2]), currency: row[3], amount: Number(row[4]),
            method: String(row[6] || ''), status: String(row[7] || ''), note: String(row[8] || '')
          });
        }
      }
    }
    const properties = PropertiesService.getScriptProperties();
    const settingName = properties.getProperty('RATE_SHEET') || '設定';
    const rateCell = properties.getProperty('RATE_CELL') || 'B1';
    const settings = book.getSheetByName(settingName);
    const rate = settings ? Number(settings.getRange(rateCell).getValue()) : 110;
    if (!Number.isFinite(rate) || rate <= 0) throw new Error('The configured CAD/JPY rate must be positive');
    return { rate, items, deletedIds };
  });
}

function doPost(e) {
  return respond_(e, function (book) {
    const body = JSON.parse(e.postData.contents);
    const items = Array.isArray(body.items) ? body.items : [body];
    if (!items.length || !items.every(item => item && SHEETS.includes(item.sheetName)
        && typeof item.id === 'string' && /^[\w-]+$/.test(item.id)
        && typeof item.mutationId === 'string' && item.mutationId
        && ['upsert', 'delete'].includes(item.operation)
        && typeof item.name === 'string' && item.name
        && ['CAD', 'JPY'].includes(item.currency) && Number.isFinite(item.amount) && item.amount >= 0)) {
      throw new Error('Invalid expense');
    }

    const groups = new Map();
    for (const sheetName of SHEETS) {
      const sheet = book.getSheetByName(sheetName) || book.insertSheet(sheetName);
      if (sheet.getLastRow() === 0) sheet.appendRow(HEADER);
      if (!sheet.getRange('K1').getValue()) sheet.getRange('K1:L1').setValues([HEADER.slice(10)]);
      groups.set(sheetName, { sheet, rows: rows_(sheet) });
    }

    for (const item of items) {
      const target = groups.get(item.sheetName);
      let targetIndex = target.rows.findIndex((row, index) => String(row[10] || legacyId_(target.sheet, index)) === item.id);
      const oldRow = target.rows[targetIndex];
      const deleted = item.operation === 'delete';
      const date = new Date();
      const values = deleted
        ? ['', '', '', '', '', '', '', '', '', date, item.id, true]
        : [safeCell_(item.date), safeCell_(item.category), safeCell_(item.name), item.currency, item.amount,
          Number(item.cadAmount) || 0, safeCell_(item.method), safeCell_(item.status), safeCell_(item.note), date, item.id, false];

      if (oldRow) {
        target.sheet.getRange(targetIndex + 2, 1, 1, HEADER.length).setValues([values]);
        target.rows[targetIndex] = values;
      } else {
        target.sheet.appendRow(values);
        targetIndex = target.sheet.getLastRow() - 2;
        target.rows[targetIndex] = values;
      }
      for (const group of groups.values()) {
        group.rows.forEach((row, index) => {
          if (group === target && index === targetIndex) return;
          if (String(row[10] || legacyId_(group.sheet, index)) === item.id) {
            // Keep the row position so older entries retain their ID after a move.
            group.sheet.getRange(index + 2, 1, 1, HEADER.length).clearContent();
            group.rows[index] = Array(HEADER.length).fill('');
          }
        });
      }
    }
    SpreadsheetApp.flush();
    return { acknowledged: items.map(item => item.mutationId) };
  });
}

function respond_(event, action) {
  const key = PropertiesService.getScriptProperties().getProperty('API_KEY');
  let body = { status: 'error' };
  if (key && event && event.parameter && event.parameter.key === key) {
    const lock = LockService.getScriptLock();
    try {
      lock.waitLock(15000);
      body = { status: 'ok', ...action(SpreadsheetApp.getActiveSpreadsheet()) };
    } catch (error) {
      console.error(error.message);
    } finally {
      if (lock.hasLock()) lock.releaseLock();
    }
  }
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}

function rows_(sheet) {
  const count = sheet.getLastRow() - 1;
  return count > 0 ? sheet.getRange(2, 1, count, HEADER.length).getValues() : [];
}

function legacyId_(sheet, index) {
  return 'sheet-' + sheet.getSheetId() + '-' + (index + 2);
}

function safeCell_(value) {
  const text = String(value || '');
  return /^\s*[=+\-@]/.test(text) ? "'" + text : text;
}
