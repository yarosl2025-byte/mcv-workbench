import { t as tr } from './i18n.js';
import { decorateIcons } from './icons.js';
import * as db from './store.js';

const FIRST_PAGE = 60, PAGE_SIZE = 100, SEARCH_PAUSE = 120;
const FLAG_PREFIX = 'dockmail_flags/';
const state = { query: '', year: null, keyword: '', dir: '', inSubject: false,
  reply: false, withAttachments: false, limit: FIRST_PAGE, selected: '' };
let ctx, index, timer;

export function init(context) {
  ctx = context;
  db.on(paths => {
    if (paths.some(path => path.startsWith('dockmail/'))) index = undefined;
  });
}

const label = (key, vars) => tr('dm.' + key, vars);
const esc = value => ctx.esc(value);
const flagFor = id => db.get(FLAG_PREFIX + id);
const isOpen = flag => flag?.reply === true && flag.done !== true;
export const openCount = () => db.all('dockmail_flags').filter(isOpen).length;
const direction = { in: '↓', out: '↑' };

function mailIndex() {
  if (index) return index;
  const years = new Set(), counts = new Map(), byId = new Map();
  const rows = db.all('dockmail').map(mail => {
    const date = mail.date || '';
    const year = /^\d{4}(?=-)/.exec(date)?.[0] || '';
    const keywords = Array.isArray(mail.kw) ? mail.kw : [];
    if (year) years.add(year);
    for (const keyword of new Set(keywords)) counts.set(keyword, (counts.get(keyword) || 0) + 1);
    const row = { mail, date, year, keywords, attachments: mail.att || 0,
      search: [mail.subject, mail.from, mail.to, mail.snippet, mail.attNames].join('\n').toLowerCase() };
    byId.set(mail.id, row);
    return row;
  });
  rows.sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
  return index = { rows, byId, years: [...years].sort().reverse(),
    keywords: [...counts].sort(([a], [b]) => a.localeCompare(b)) };
}

const selectedYear = data => data.years.includes(state.year) || state.year === ''
  ? state.year : data.years[0] || '';
const selectedKeyword = data => data.keywords.some(([keyword]) => keyword === state.keyword) ? state.keyword : '';

function results(data) {
  const terms = state.query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const year = selectedYear(data), keyword = selectedKeyword(data);
  return data.rows.filter(row => (!year || row.year === year)
    && (!keyword || row.keywords.includes(keyword))
    && (!state.dir || row.mail.dir === state.dir)
    && (!state.inSubject || row.mail.inSubject === true)
    && (!state.reply || isOpen(flagFor(row.mail.id)))
    && (!state.withAttachments || row.attachments > 0)
    && terms.every(term => row.search.includes(term)));
}

const option = (value, text, current) =>
  `<option value="${esc(value)}"${value === current ? ' selected' : ''}>${esc(text)}</option>`;
const checkbox = (id, key, checked) =>
  `<label class="dm-check"><input type="checkbox" id="${id}"${checked ? ' checked' : ''}> ${label(key)}</label>`;
const dirLabel = dir => Object.hasOwn(direction, dir) ? label(dir) : '';

function controls(data) {
  const year = selectedYear(data), keyword = selectedKeyword(data);
  return `<input class="search" type="search" id="dm-query" aria-label="${label('search')}"
    placeholder="${label('search')}" value="${esc(state.query)}">
    <div class="row">
      <label class="f">${label('year')}<select id="dm-year">
        ${option('', label('allYears'), year)}${data.years.map(value => option(value, value, year)).join('')}
      </select></label>
      <label class="f">${label('direction')}<select id="dm-dir">
        ${option('', label('all'), state.dir)}${Object.keys(direction).map(value => option(value, dirLabel(value), state.dir)).join('')}
      </select></label>
    </div>
    <div class="chips" role="group" aria-label="${label('keywords')}">
      ${[['', data.rows.length], ...data.keywords].map(([value, count]) =>
        `<button type="button" class="chip" data-act="dm-keyword" data-k="${esc(value)}"
          aria-pressed="${value === keyword}">${value ? esc(value) : label('all')} (${count})</button>`).join('')}
    </div>
    <div class="row">
      ${checkbox('dm-inSubject', 'inSubject', state.inSubject)}
      ${checkbox('dm-reply', 'reply', state.reply)}
      ${checkbox('dm-withAttachments', 'withAttachments', state.withAttachments)}
    </div>`;
}

function mailRow({ mail, date, attachments }) {
  const mark = dirLabel(mail.dir);
  const snippet = (mail.snippet || '').split(/\r?\n/, 1)[0];
  return `<button type="button" class="t dm-row" data-act="dm-open" data-k="${esc(mail.id)}"
      aria-expanded="${mail.id === state.selected}" aria-controls="dm-detail">
    <span class="dm-line note">
      <time>${esc(date)}</time>
      ${mark ? `<span title="${mark}" aria-label="${mark}">${direction[mail.dir]}</span>` : ''}
      <span class="dm-party">${esc(mail.dir === 'out' ? mail.to : mail.from)}</span>
    </span>
    <strong>${esc(mail.subject || label('noSubject'))}</strong>
    ${snippet ? `<span class="dm-preview note">${esc(snippet)}</span>` : ''}
    <span class="dm-line">
      ${attachments ? `<span class="small">${label('attCount', { 0: attachments })}</span>` : ''}
      ${isOpen(flagFor(mail.id)) ? `<span class="tag warn">${label('reply')}</span>` : ''}
    </span>
  </button>`;
}

function list(data) {
  const matches = results(data);
  if (!matches.length) return `<p class="empty">${label('noResults')}</p>`;
  return matches.slice(0, state.limit).map(mailRow).join('') +
    (matches.length > state.limit
      ? `<button type="button" class="btn" data-act="dm-more" data-icon="chevron-down">${label('showMore')}</button>` : '');
}

function detail({ mail, date, keywords, attachments }) {
  const flag = flagFor(mail.id);
  const fields = [
    ['date', date], ['direction', dirLabel(mail.dir)], ['from', mail.from], ['to', mail.to], ['cc', mail.cc],
    ['att', attachments], ['attNames', mail.attNames],
    ['inSubject', mail.inSubject == null ? '' : label(mail.inSubject ? 'yes' : 'no')],
  ];
  return `<button class="btn dm-back" id="dm-back" type="button" data-act="dm-back" data-icon="chevron-left">${label('back')}</button>
    <section class="card">
      <h2 id="dm-subject">${esc(mail.subject || label('noSubject'))}</h2>
      <dl class="dm-fields">${fields.filter(([, value]) => value != null && value !== '')
        .map(([key, value]) => `<dt>${label(key)}</dt><dd>${esc(value)}</dd>`).join('')}</dl>
      ${keywords.length ? `<div class="chips mt" aria-label="${label('keywords')}">
        ${keywords.map(keyword => `<span class="tag">${esc(keyword)}</span>`).join('')}</div>` : ''}
      ${mail.snippet ? `<h3 class="mt">${label('snippet')}</h3><p class="dm-snippet">${esc(mail.snippet)}</p>` : ''}
      ${mail.file ? `<div class="row mt"><code>${esc(mail.file)}</code>
        <button class="btn" type="button" data-act="dm-copy" data-icon="copy">${label('copy')}</button></div>` : ''}
    </section>
    <section class="card dm-flag">
      <div class="row">
        ${checkbox('dm-flag', 'reply', isOpen(flag))}
        <button class="btn" type="button" data-act="dm-done" data-icon="check"${isOpen(flag) ? '' : ' disabled'}>${label('done')}</button>
        ${flag?.done ? `<span class="tag" role="status">${label('done')}</span>` : ''}
      </div>
      <label class="f">${label('note')}<input id="dm-note" value="${esc(flag?.note)}"></label>
    </section>`;
}

function view() {
  const data = mailIndex();
  const meta = db.get('dockmail_meta/meta');
  const selected = data.byId.get(state.selected);
  return `<div class="dm-workspace${selected ? ' dm-reading' : ''}">
    <section class="dm-overview" aria-labelledby="dm-title">
      <header><h1 id="dm-title">${label('name')}</h1>
        <div class="row note"><span>${label('records', { 0: data.rows.length })}</span>
          ${meta?.generated ? `<span>${label('generated', { 0: esc(meta.generated) })}</span>` : ''}</div>
      </header>
      ${data.rows.length ? controls(data) + `<div id="dm-list" class="list">${list(data)}</div>`
        : `<p class="empty">${label('empty')}</p>`}
    </section>
    <aside class="dm-detail" id="dm-detail" aria-labelledby="dm-subject"${selected ? '' : ' hidden'}>
      ${selected ? detail(selected) : ''}
    </aside>
  </div>`;
}

export const VIEWS = { dockmail: view };

function refreshList() {
  clearTimeout(timer);
  const root = document.getElementById('dm-list');
  if (!root) return;
  root.innerHTML = list(mailIndex());
  decorateIcons(root, 'dockmail');
}

function saveFlag(changes) {
  if (!mailIndex().byId.has(state.selected)) return;
  const flag = flagFor(state.selected);
  ctx.put(FLAG_PREFIX + state.selected, {
    reply: flag?.reply === true, note: flag?.note || '', done: flag?.done === true,
    ...changes, updated: new Date().toISOString(),
  });
}

async function copyPath() {
  const path = mailIndex().byId.get(state.selected)?.mail.file;
  if (!path) return;
  try {
    await navigator.clipboard.writeText(path);
    ctx.toast(label('copied'));
  } catch {
    prompt(label('copy'), path);
  }
}

export function onClick(action, element) {
  switch (action) {
    case 'dm-open':
      state.selected = element.dataset.k;
      ctx.render();
      document.getElementById('dm-back')?.focus();
      break;
    case 'dm-back': {
      const previous = state.selected;
      state.selected = '';
      ctx.render();
      const row = document.querySelector(`[data-act="dm-open"][data-k="${CSS.escape(previous)}"]`);
      (row || document.getElementById('dm-query'))?.focus();
      break;
    }
    case 'dm-keyword':
      state.keyword = element.dataset.k;
      document.querySelectorAll('[data-act="dm-keyword"]').forEach(button =>
        button.setAttribute('aria-pressed', button === element));
      state.limit = FIRST_PAGE;
      refreshList();
      break;
    case 'dm-more': {
      const previous = state.limit;
      state.limit += PAGE_SIZE;
      refreshList();
      document.getElementById('dm-list').children[previous]?.focus();
      break;
    }
    case 'dm-copy': copyPath(); break;
    case 'dm-done': saveFlag({ done: true }); break;
    default: return false;
  }
  return true;
}

export function onInput({ target }) {
  if (target.id !== 'dm-query') return false;
  state.query = target.value;
  state.limit = FIRST_PAGE;
  clearTimeout(timer);
  timer = setTimeout(refreshList, SEARCH_PAUSE);
  return true;
}

export function onChange({ target }) {
  switch (target.id) {
    case 'dm-year': state.year = target.value; break;
    case 'dm-dir': state.dir = target.value; break;
    case 'dm-inSubject': state.inSubject = target.checked; break;
    case 'dm-reply': state.reply = target.checked; break;
    case 'dm-withAttachments': state.withAttachments = target.checked; break;
    case 'dm-flag':
      saveFlag({ reply: target.checked, done: false });
      // Allow the app's queued render to update the sheet while the checkbox has focus.
      ctx.refresh(target);
      return true;
    case 'dm-note': saveFlag({ note: target.value }); return true;
    default: return false;
  }
  state.limit = FIRST_PAGE;
  refreshList();
  return true;
}

export function dockmailSheets() {
  const headers = ['date', 'dir', 'from', 'to', 'subject', 'keywords', 'att', 'reply', 'note', 'file'];
  return [{ name: tr('dm.name', undefined, 'en'), rows: [
    headers.map(key => tr('dm.' + key, undefined, 'en')),
    ...results(mailIndex()).map(({ mail, date, keywords, attachments }) => {
      const flag = flagFor(mail.id);
      return [date, mail.dir, mail.from, mail.to, mail.subject, keywords.join(', '), attachments,
        tr(isOpen(flag) ? 'dm.yes' : 'dm.no', undefined, 'en'), flag?.note, mail.file];
    }),
  ] }];
}
