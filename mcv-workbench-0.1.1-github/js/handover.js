import { t as tr } from './i18n.js';
import { decorateIcons } from './icons.js';
import * as db from './store.js';

const SYSTEMS = [
  ['Main Engine', 'mainEngine'], ['Aux Engines / DG', 'auxEngines'], ['Boilers', 'boilers'],
  ['Purifiers', 'purifiers'], ['Pumps & Piping', 'pumps'], ['Compressors', 'compressors'],
  ['Electrical', 'electrical'], ['Automation', 'automation'], ['Deck Machinery', 'deck'],
  ['Safety & LSA/FFA', 'safety'], ['Steering', 'steering'], ['HVAC & Reefer', 'hvac'], ['Other', 'other'],
];
const STATUS = [['open', 'open'], ['in progress', 'progress'], ['done', 'done']];
const FIELDS = ['date', 'system', 'equipment', 'status', 'title', 'text', 'from', 'to'];
const systemLabel = (value, key = SYSTEMS.find(([name]) => name === value)?.[1]) =>
  key ? tr('ho.system.' + key) : C.esc(value);
const statusLabel = (value, key = STATUS.find(([name]) => name === value)?.[1]) =>
  key ? tr('ho.status.' + key) : C.esc(value);

let C;
export function init(ctx) {
  C = ctx;
  C.S.handover = { query: '', system: '', status: '', selected: '', draft: null, update: null, busy: false };
}

const pathFor = id => 'handover/' + id;
const option = (value, label, selected) =>
  `<option value="${C.esc(value)}"${value === selected ? ' selected' : ''}>${label}</option>`;
const options = (values, label, selected) =>
  values.map(([value, key]) => option(value, label(value, key), selected)).join('');
const badge = status => `<span class="tag ho-status" data-status="${C.esc(status)}">${statusLabel(status)}</span>`;

function entryList() {
  const { query, system, status } = C.S.handover;
  const { esc } = C;
  const q = query.trim().toLowerCase();
  const entries = db.all('handover').filter(entry =>
    (!system || entry.system === system) && (!status || entry.status === status) &&
    (!q || [entry.title, entry.text, entry.equipment, ...(entry.updates || []).map(update => update.text)]
      .some(text => (text || '').toLowerCase().includes(q))))
    .sort((a, b) => b.date.localeCompare(a.date) || (b.created || '').localeCompare(a.created || ''));
  const groups = new Map();
  for (const entry of entries) {
    if (!groups.has(entry.system)) groups.set(entry.system, []);
    groups.get(entry.system).push(entry);
  }
  return [...groups].map(([name, items]) => `<section class="card"><h2>${systemLabel(name)}</h2>
    <div class="list mt">${items.map(entry => `<button type="button" class="t ho-entry" data-act="ho-view" data-k="${esc(entry.id)}">
      <span class="tb"><span class="tt">${esc(entry.title)}</span>
        <span class="meta"><time datetime="${esc(entry.date)}">${esc(entry.date)}</time>
          <span class="ho-copy">${esc(entry.equipment)}</span>${badge(entry.status)}
          <span class="small">${tr('ho.updateCount', { 0: (entry.updates || []).length })}</span>
        </span>
      </span></button>`).join('')}</div></section>`).join('') ||
    `<div class="empty">${tr('s403')}</div>`;
}

function entryForm(draft) {
  const { esc } = C;
  return `<section class="card"><h2>${tr(draft.id ? 'ho.editEntry' : 'ho.new')}</h2>
    <form id="ho-entry-form" class="mt">
      <label class="f">${tr('ho.title')}<input name="title" required value="${esc(draft.title)}"></label>
      <div class="fg mt">
        <label class="f">${tr('ho.date')}<input type="date" name="date" required value="${esc(draft.date)}"></label>
        <label class="f">${tr('ho.system')}<select name="system">${options(SYSTEMS, systemLabel, draft.system)}</select></label>
        <label class="f">${tr('ho.equipment')}<input name="equipment" value="${esc(draft.equipment)}"></label>
        <label class="f">${tr('ho.status')}<select name="status">${options(STATUS, statusLabel, draft.status)}</select></label>
        <label class="f">${tr('ho.from')}<input name="from" value="${esc(draft.from)}"></label>
        <label class="f">${tr('ho.to')}<input name="to" value="${esc(draft.to)}"></label>
      </div>
      <label class="f mt">${tr('ho.text')}<textarea name="text" rows="5">
${esc(draft.text)}</textarea></label>
      <div class="row mt"><button type="button" class="btn" data-act="ho-cancel">${tr('s240')}</button>
        <button class="btn pri">${tr('s241')}</button></div>
    </form></section>`;
}

function updateForm(update) {
  return `<form class="mt" id="ho-update-form">
    <label class="f">${tr('ho.date')}<input type="date" name="date" required value="${C.esc(update.date)}"></label>
    <label class="f mt">${tr('ho.updateText')}<textarea name="text" rows="4" required>
${C.esc(update.text)}</textarea></label>
    <div class="row mt"><button type="button" class="btn" data-act="ho-cancel">${tr('s240')}</button>
      <button class="btn pri">${tr('s241')}</button></div></form>`;
}

function detail(entry) {
  const { esc, attachments } = C;
  const update = C.S.handover.update;
  return `<button type="button" class="btn" data-act="ho-back" data-icon="chevron-left">${tr('ho.back')}</button>
    <section class="card">
      <h2 class="ho-copy">${esc(entry.title)}</h2>
      <div class="meta mt"><time datetime="${esc(entry.date)}">${esc(entry.date)}</time>
        <span>${systemLabel(entry.system)}</span><span class="ho-copy">${esc(entry.equipment)}</span>${badge(entry.status)}</div>
      <div class="kv2 mt">
        <div class="ho-copy"><b>${tr('ho.from')}</b><div>${esc(entry.from)}</div></div>
        <div class="ho-copy"><b>${tr('ho.to')}</b><div>${esc(entry.to)}</div></div>
      </div>
      <div class="ho-copy mt">${esc(entry.text)}</div>
      <div class="row mt">
        <button type="button" class="btn" data-act="ho-add" ${update ? 'disabled' : ''}>${tr('ho.addUpdate')}</button>
        <button type="button" class="btn" data-act="ho-edit">${tr('s1000')}</button>
        ${entry.status === 'done' ? '' : `<button type="button" class="btn" data-act="ho-done" data-icon="check">${tr('ho.markDone')}</button>`}
        <button type="button" class="btn ghost" data-act="ho-delete">${tr('s239')}</button>
      </div>
    </section>
    <section class="card"><h2>${tr('ho.history')}</h2>
      ${update ? updateForm(update) : ''}
      ${(entry.updates || []).map(item => `<div class="mt"><time class="small" datetime="${esc(item.date)}">${esc(item.date)}</time>
        <div class="ho-copy">${esc(item.text)}</div></div>`).join('')}
    </section>
    <section class="card" id="ho-attachments">${attachments.html(entry, 'ho-att')}</section>`;
}

function handoverView() {
  const H = C.S.handover;
  const entry = H.selected && db.get(pathFor(H.selected));
  const heading = `<h1>${tr('ho.name')}</h1>`;
  if (H.draft) return heading + entryForm(H.draft);
  if (entry) return heading + detail(entry);
  return `${heading}<div class="row mt">
    <input class="search" type="search" id="ho-query" aria-label="${tr('ho.search')}" placeholder="${tr('ho.search')}" value="${C.esc(H.query)}">
    <select class="search" id="ho-system" aria-label="${tr('ho.system')}">
      ${option('', tr('ho.allSystems'), H.system)}${options(SYSTEMS, systemLabel, H.system)}</select>
    <select class="search" id="ho-status" aria-label="${tr('ho.status')}">
      ${option('', tr('ho.allStatuses'), H.status)}${options(STATUS, statusLabel, H.status)}</select>
    <button type="button" class="btn pri" data-act="ho-new">${tr('ho.new')}</button>
  </div><div id="ho-list">${entryList()}</div>`;
}

export const VIEWS = { handover: handoverView };

async function mutate(action) {
  const H = C.S.handover;
  if (H.busy) return;
  H.busy = true;
  try {
    await action();
  } catch (error) {
    C.toast(tr('s57') + error.message);
  } finally {
    H.busy = false;
  }
}

function show() {
  C.render();
  scrollTo(0, 0);
}

export function onClick(act, el) {
  if (!act.startsWith('ho-')) return false;
  const H = C.S.handover;
  if (H.busy) return true;
  const path = pathFor(H.selected);
  const entry = db.get(path);
  switch (act) {
    case 'ho-new':
      H.selected = '';
      H.draft = { date: C.today(), system: H.system || SYSTEMS[0][0], status: 'open' };
      show();
      break;
    case 'ho-view':
      H.selected = el.dataset.k;
      show();
      break;
    case 'ho-back':
      H.selected = '';
      H.update = null;
      show();
      break;
    case 'ho-cancel':
      H.draft = null;
      H.update = null;
      show();
      break;
    case 'ho-edit':
      if (entry) {
        H.update = null;
        H.draft = { ...entry, id: H.selected };
        show();
      }
      break;
    case 'ho-add':
      if (entry) {
        H.update = { date: C.today(), text: '' };
        C.render();
        document.querySelector('#ho-update-form textarea').focus();
      }
      break;
    case 'ho-done':
      if (entry) mutate(() => save(path, { ...entry, status: 'done' }));
      break;
    case 'ho-delete':
      if (entry && confirm(tr('ho.confirmDelete'))) mutate(async () => {
        await db.del(path);
        H.selected = '';
        H.update = null;
        C.refresh();
        await Promise.all((entry.att || []).map(file => db.fileDel(file.id)));
      });
      break;
    case 'ho-att-open':
      if (entry) C.attachments.open(el.dataset.k, entry.att || []);
      break;
    case 'ho-att-delete':
      if (entry) mutate(async () => {
        const id = el.dataset.k;
        let saved = false;
        await save(path, { ...entry, att: (entry.att || []).filter(file => file.id !== id) }, () => { saved = true });
        if (saved) await db.fileDel(id);
      });
      break;
  }
  return true;
}

function refreshList() {
  const list = document.getElementById('ho-list');
  list.innerHTML = entryList();
  decorateIcons(list, 'handover');
}

export function onInput({ target: field }) {
  const H = C.S.handover;
  if (field.id === 'ho-query') {
    H.query = field.value;
    refreshList();
  } else if (field.form?.id === 'ho-entry-form' && H.draft) {
    H.draft[field.name] = field.value;
  } else if (field.form?.id === 'ho-update-form' && H.update) {
    H.update[field.name] = field.value;
  } else return false;
  return true;
}

export function onChange(event) {
  const field = event.target;
  const H = C.S.handover;
  if (field.id === 'ho-system' || field.id === 'ho-status') {
    H[field.id === 'ho-system' ? 'system' : 'status'] = field.value;
    refreshList();
    return true;
  }
  if (field.id !== 'ho-att-input') return onInput(event);
  const files = [...field.files];
  field.value = '';
  const path = pathFor(H.selected);
  if (!db.get(path) || !files.length) return true;
  mutate(async () => {
    const added = [];
    let saved = false;
    try {
      for (const file of files) {
        const attachment = await C.attachments.store(file);
        if (attachment) added.push(attachment);
      }
      const entry = db.get(path);
      if (entry && added.length) {
        await save(path, { ...entry, att: [...(entry.att || []), ...added] }, () => { saved = true });
      }
    } finally {
      if (!saved) await Promise.all(added.map(file => db.fileDel(file.id)));
    }
  });
  return true;
}

function save(path, entry, onSaved) {
  return C.put(path, { ...entry, updated: new Date().toISOString() }, () => {
    onSaved?.();
    C.refresh();
  });
}

export function onSubmit(id, form) {
  const H = C.S.handover;
  if (id === 'ho-entry-form') {
    if (!H.draft) return true;
    const fields = Object.fromEntries(FIELDS.map(name => [name, form.get(name)]));
    if (!fields.title.trim()) {
      C.toast(tr('ho.titleRequired'));
      return true;
    }
    const editing = H.draft.id;
    const key = editing || C.uid('ho');
    const path = pathFor(key);
    const old = editing ? db.get(path) : { created: new Date().toISOString(), updates: [] };
    if (old) mutate(() => save(path, { ...old, ...fields }, () => {
      H.draft = null;
      H.selected = key;
    }));
    return true;
  }
  if (id !== 'ho-update-form') return false;
  const path = pathFor(H.selected);
  const entry = db.get(path);
  const text = form.get('text');
  if (!text.trim()) {
    C.toast(tr('ho.updateRequired'));
    return true;
  }
  if (entry && H.update) mutate(() => save(path, {
    ...entry, updates: [...(entry.updates || []), { date: form.get('date'), text }],
  }, () => { H.update = null }));
  return true;
}
