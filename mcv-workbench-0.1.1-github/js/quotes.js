import { formatNumber, t as tr } from './i18n.js';
import * as db from './store.js';

const SUPPLIERS = [
  ['ly-marine', 'LY Marine'],
  ['seven-ocean', 'Seven Ocean'],
  ['rms', 'RMS'],
  ['other', ''],
];
const QUOTES = 'approved-quotes', RECON = 'quote-reconciliation';
const msg = key => tr('quote.' + key);
const money = cents => cents == null ? '—' : formatNumber(cents / 100);
const inputMoney = cents => cents == null ? '' : (cents / 100).toFixed(2);
const sum = values => values.reduce((total, value) => total + value, 0);

let C;
let supplier = SUPPLIERS[0][0], editor = null, pending = false;

export function init(ctx) { C = ctx; }

function label(name, reconciliation) {
  return name || reconciliation?.name || msg('other');
}

function table(headers, rows, footer = '') {
  return `<div class="scroll"><table class="mtab"><thead><tr>${headers.map(key =>
    `<th scope="col">${msg(key)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody>${footer}</table></div>`;
}

function cells(values) {
  return values.map(value => `<td>${value}</td>`).join('');
}

function field(key, value, attributes = '') {
  return `<label class="f">${msg(key)}<input id="quote-${key}" name="${key}" value="${C.esc(value)}" ${attributes}></label>`;
}

function notesField(key, value) {
  return `<label class="f">${msg(key)}<textarea id="quote-${key}" name="${key}" rows="2">${C.esc(value)}</textarea></label>`;
}

function buttons() {
  return `<div class="row mt"><button class="btn pri" type="submit">${msg('save')}</button>
    <button class="btn" type="button" data-act="quote-cancel">${msg('cancel')}</button></div>`;
}

function quoteForm() {
  const record = editor.original || {};
  return `<form id="quote-entry" class="card">
    <h2>${msg(editor.id ? 'edit' : 'add')}</h2>
    <div class="fg mt">
      ${field('date', record.date || C.today(), 'type="date" required')}
      ${field('ref', record.ref, 'required')}
      ${field('request', record.request)}
      ${field('amount', inputMoney(record.cents), 'inputmode="decimal" required')}
      ${field('description', record.description, 'required')}
      ${notesField('notes', record.notes)}
    </div>${buttons()}
  </form>`;
}

function reconForm(reconciliation) {
  const { cents, date, notes, name } = reconciliation || {};
  return `<form id="quote-reconcile" class="card">
    <h2>${msg('reconcile')}</h2>
    <p class="note">${msg('scope')}</p>
    <div class="fg">
      ${supplier === 'other' ? field('supplier', name) : ''}
      ${field('statement', inputMoney(cents), 'inputmode="decimal"')}
      ${field('checked', date, 'type="date"')}
      ${notesField('reconNotes', notes)}
    </div>${buttons()}
  </form>`;
}

function supplierGroups() {
  const quotes = db.all(QUOTES).filter(item => Number.isSafeInteger(item.cents));
  return SUPPLIERS.map(([id, name]) => {
    const reconciliation = db.get(RECON + '/' + id);
    const records = quotes
      .filter(item => item.supplier === id)
      .sort((a, b) => b.date.localeCompare(a.date) || a.ref.localeCompare(b.ref));
    const total = sum(records.map(item => item.cents));
    const statement = reconciliation?.cents ?? null;
    return { id, name: label(name, reconciliation), reconciliation, records, total, statement };
  });
}

const usd = cents => cents == null ? '' : Math.round(cents) / 100;

export function quoteSheets() {
  const suppliers = supplierGroups();
  const count = sum(suppliers.map(group => group.records.length));
  const total = sum(suppliers.map(group => group.total));
  const statements = suppliers.map(group => group.statement).filter(value => value != null);
  const statementTotal = statements.length ? sum(statements) : null;
  const diff = statements.length === suppliers.length ? total - statementTotal : null;

  const summary = {
    name: 'Summary',
    rows: [
      ['Supplier', 'Approved Orders', 'Ship Log Total (USD)', 'Vendor Weekly List (USD)', 'Difference (USD)', 'Reconciled Date', 'Reconciliation Notes'],
      ...suppliers.map(group => [
        group.name,
        group.records.length,
        usd(group.total),
        usd(group.statement),
        group.statement == null ? '' : usd(group.total - group.statement),
        group.reconciliation?.date || '',
        group.reconciliation?.notes || '',
      ]),
      ['Total', count, usd(total), usd(statementTotal), usd(diff), '', ''],
    ],
  };

  const allRecords = suppliers
    .flatMap(group => group.records.map(item => ({ ...item, supplierName: group.name })))
    .sort((a, b) => b.date.localeCompare(a.date) || a.supplierName.localeCompare(b.supplierName) || a.ref.localeCompare(b.ref));

  const allSheet = {
    name: 'All Approved',
    rows: [
      ['No.', 'Supplier', 'Approval Date', 'Request No.', 'Quotation No.', 'Description', 'Amount (USD)', 'Notes'],
      ...allRecords.map((item, i) => [
        i + 1, item.supplierName, item.date, item.request || '', item.ref, item.description, usd(item.cents), item.notes || '',
      ]),
      ['', 'Total', '', '', '', '', usd(total), ''],
    ],
  };

  const perSupplier = suppliers
    .filter(group => group.records.length > 0)
    .map(group => ({
      name: group.name,
      rows: [
        ['No.', 'Approval Date', 'Request No.', 'Quotation No.', 'Description', 'Amount (USD)', 'Notes'],
        ...group.records.map((item, i) => [
          i + 1, item.date, item.request || '', item.ref, item.description, usd(item.cents), item.notes || '',
        ]),
        ['', '', '', '', 'Total', usd(group.total), ''],
      ],
    }));

  return [summary, allSheet, ...perSupplier];
}

export function view() {
  const { esc } = C;
  const suppliers = supplierGroups();
  const rows = suppliers.map(group => `<tr><th scope="row" class="stick">
    <button type="button" class="btn" data-act="quote-supplier" data-k="${group.id}" aria-pressed="${supplier === group.id}">${esc(group.name)}</button></th>
    ${cells([group.records.length, money(group.total), money(group.statement),
      money(group.statement == null ? null : group.total - group.statement),
      esc([group.reconciliation?.date, group.reconciliation?.notes].filter(Boolean).join(' · '))])}</tr>`).join('');
  const count = sum(suppliers.map(group => group.records.length));
  const total = sum(suppliers.map(group => group.total));
  const statements = suppliers.map(group => group.statement).filter(value => value != null);
  const statementTotal = statements.length ? sum(statements) : null;
  const diff = statements.length === suppliers.length ? total - statementTotal : null;
  const footer = `<tfoot><tr><th scope="row" class="stick">${msg('total')}</th>${cells([
    count, money(total), money(statementTotal), money(diff), '',
  ])}</tr></tfoot>`;

  const group = suppliers.find(group => group.id === supplier);
  const detail = group.records.sort((a, b) => b.date.localeCompare(a.date) || a.ref.localeCompare(b.ref));
  const entries = detail.map((item, i) => `<tr>${cells([
    i + 1, esc(item.date), esc(item.request), esc(item.ref), esc(item.description),
    money(item.cents), esc(item.notes),
    `<button class="btn" type="button" data-act="quote-edit" data-k="${esc(item.id)}">${msg('edit')}</button>`,
  ])}</tr>`).join('');
  return `<div id="approved-quotations">
    <section class="card">
      <h2>${msg('summary')}</h2>
      ${table(['supplier', 'count', 'shipTotal', 'statement', 'difference', 'reconNotes'], rows, footer)}
      <p class="note">${msg('scope')} ${msg('complete')}</p>
    </section>
    <section class="card" id="quote-ledger" aria-labelledby="quote-supplier-title">
      <div class="row between"><h2 id="quote-supplier-title">${esc(group.name)}</h2>
        <div class="row"><button class="btn pri" type="button" data-act="quote-add">${msg('add')}</button>
        <button class="btn" type="button" data-act="quote-recon">${msg('reconcile')}</button></div></div>
      ${entries ? table(['number', 'date', 'request', 'ref', 'description', 'amount', 'notes', 'actions'], entries) :
        `<p class="empty">${msg('empty')}</p>`}
    </section>
    ${editor?.kind === 'quote' ? quoteForm() : ''}
    ${editor?.kind === 'reconciliation' ? reconForm(editor.original) : ''}
  </div>`;
}

function show(focus) {
  C.render();
  document.querySelector(focus)?.focus();
}

export function onClick(action, element) {
  switch (action) {
    case 'quote-supplier':
      supplier = element.dataset.k;
      editor = null;
      show(`[data-act="quote-supplier"][data-k="${supplier}"]`);
      break;
    case 'quote-add':
      editor = { kind: 'quote', id: '', original: null };
      show('#quote-ref');
      break;
    case 'quote-edit': {
      const id = element.dataset.k;
      const original = db.get(QUOTES + '/' + id);
      if (!original) return true;
      editor = { kind: 'quote', id, original };
      show('#quote-ref');
      break;
    }
    case 'quote-recon':
      editor = { kind: 'reconciliation', original: db.get(RECON + '/' + supplier) };
      show('#quote-statement');
      break;
    case 'quote-cancel':
      editor = null;
      show('[data-act="quote-add"]');
      break;
    default: return false;
  }
  return true;
}

function parseCents(value) {
  const parts = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(value);
  if (!parts) return null;
  const cents = Number(parts[1] + (parts[2] || '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}

export function onSubmit(id, fields) {
  if (id !== 'quote-entry' && id !== 'quote-reconcile') return false;
  if (pending || !editor) return true;
  const draft = editor;
  const get = key => String(fields.get(key) ?? '').trim();
  const isQuote = id === 'quote-entry';
  const amount = get(isQuote ? 'amount' : 'statement');
  const cents = parseCents(amount);
  if (cents === null && (isQuote || amount)) {
    C.toast(msg('invalidAmount'));
    return true;
  }

  let path, data;
  if (isQuote) {
    const ref = get('ref'), description = get('description'), date = get('date');
    if (!ref || !description || !date) {
      C.toast(msg('required'));
      return true;
    }
    const duplicate = db.all(QUOTES).some(record => record.supplier === supplier &&
      record.id !== draft.id && record.ref.toLowerCase() === ref.toLowerCase());
    if (duplicate) {
      C.toast(msg('duplicate'));
      return true;
    }
    path = QUOTES + '/' + (draft.id || C.uid('quote'));
    data = { supplier, date, ref, description, cents, request: get('request'), notes: get('notes') };
  } else {
    path = RECON + '/' + supplier;
    data = { cents, date: get('checked'), notes: get('reconNotes') };
    if (supplier === 'other') data.name = get('supplier');
  }

  if (db.get(path) !== draft.original) {
    C.toast(msg('changed'));
    return true;
  }

  pending = true;
  db.set(path, data).then(() => {
    if (editor === draft) editor = null;
    C.refresh();
    C.toast(msg('saved'));
  }).catch(error => {
    C.toast(msg('saveError') + ' ' + error.message);
  }).finally(() => { pending = false; });
  return true;
}
