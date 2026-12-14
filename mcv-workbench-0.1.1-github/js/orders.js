import { t as tr } from './i18n.js';
import { decorateIcons, ico } from './icons.js';
import * as db from './store.js';
import * as QUOTE from './quotes.js';

const TYPES = new Map([
  ['Order', 'order'], ['Request', 'request'], ['Requisition', 'requisition'],
  ['Purchase Order', 'po'], ['Goods Received', 'receipt'], ['Part', 'part'], ['Dock', 'dock'],
]);
const ITEM_CODES = ['a', 'pn', 'dw', 'ino', 'ln'];
const ITEM_COLUMNS = ['d', ...ITEM_CODES, 'mk', 'mdl', 'q', 'rq', 'dq', 'u', 'up', 'lt', 'cur', 'st', 'al', 'od', 'rd', 'dd'];
const FIRST_PAGE = 60, PAGE_SIZE = 100, SEARCH_PAUSE = 120, PHOTO_MAX = 25 * 1024 * 1024;
const isImageFile = file => /^image\//i.test(file.type) || /\.(jpe?g|png|webp|gif|heic|heif|bmp|avif)$/i.test(file.name || '');
const fmtSize = n => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
const typeLabel = type => tr('ord.type.' + TYPES.get(type));
const statusOf = order => (order.type === 'Requisition' && order.stage) || order.status || '';
const lineCount = order => order.items?.length || 0;
const normalize = value => String(value ?? '').toLowerCase().replace(/[\s\-\/_.]/g, '');
const lowerText = values => values.join('\n').toLowerCase();

let C, index, timer;
let tab = 'lookup';
let revision = 0, requestedRevision = -1;
let photoCounts = new Map(), photoCountsLoaded = false;
let photosPanel = null, viewer = null;
const busyPhotos = new Set();
const photoUrls = new Map();
const state = {
  query: '', type: '', status: '', open: false, sort: 'newest', limit: FIRST_PAGE,
  selected: '', lineQuery: '', lineState: '',
};

export function init(ctx) {
  C = ctx;
  QUOTE.init(ctx);
  db.on(paths => { if (paths.some(path => path.startsWith('orders/'))) revision++ });
}

function addLink(map, code, entry) {
  if (!code) return;
  if (!map.has(code)) map.set(code, new Set());
  map.get(code).add(entry);
}

function orderIndex() {
  if (requestedRevision !== revision) {
    requestedRevision = revision;
    buildIndex(revision);
  }
  return index;
}

async function buildIndex(buildRevision) {
  const start = performance.now();
  let deadline = start + 12, processed = 0;
  const entries = new Map(), codes = new Map(), primary = new Map(), reverse = new Map(), receiptsAndDock = new Map();
  const counts = new Map(), statuses = new Map([['', new Set()]]);
  for (const order of db.all('orders')) {
    const numbers = Object.values(order.num);
    const entry = {
      order, references: new Set([order.primary, ...numbers].map(normalize).filter(Boolean)),
      text: lowerText([order.title, order.status, order.stage, ...Object.values(order.fields)]),
      descriptions: lowerText((order.items || []).map(item => item.d)),
      itemCodes: new Map(),
    };
    entries.set(order.id, entry);
    counts.set(order.type, (counts.get(order.type) || 0) + 1);
    const status = statusOf(order);
    if (!statuses.has(order.type)) statuses.set(order.type, new Set());
    if (status) {
      statuses.get(order.type).add(status);
      statuses.get('').add(status);
    }
    for (const code of entry.references) addLink(codes, code, entry);
    addLink(primary, normalize(order.primary), entry);
    if (order.type === 'Purchase Order') addLink(reverse, normalize(order.num.Requisition), entry);
    if (order.type === 'Goods Received' || order.type === 'Dock') {
      for (const number of numbers) addLink(receiptsAndDock, normalize(number), entry);
    }
    // A code can occur on many lines. Its first line supplies the result preview.
    for (const item of order.items || []) {
      for (const column of ITEM_CODES) {
        const code = normalize(item[column]);
        if (!code || entry.itemCodes.has(code)) continue;
        entry.itemCodes.set(code, item);
        addLink(codes, code, entry);
      }
    }
    // Let the browser paint and handle input between indexing batches.
    if (++processed % 32 === 0 && performance.now() >= deadline) {
      await new Promise(resolve => setTimeout(resolve, 0));
      if (buildRevision !== revision) return;
      deadline = performance.now() + 12;
    }
  }
  // A small build may finish before the first render returns.
  await Promise.resolve();
  if (buildRevision !== revision) return;
  index = { entries, codes, primary, reverse, receiptsAndDock, counts, statuses };
  if (!statuses.get(state.type)?.has(state.status)) state.status = '';
  if (!entries.has(state.selected)) state.selected = '';
  if (!photoCountsLoaded) {
    photoCountsLoaded = true;
    db.orderPhotoCounts().then(countsMap => {
      photoCounts = countsMap;
      if (C.S.view === 'orders' && tab === 'lookup' && !state.selected) refreshList();
    }).catch(() => { photoCountsLoaded = false; });
  }
  performance.clearMeasures('orders-index');
  performance.measure('orders-index', { start, end: performance.now() });
  if (C.S.view === 'orders') C.refresh();
}

function queryTerms(query) {
  const groups = query.split(/[,\r\n]+/);
  const words = groups.flatMap(group => group.trim().toLowerCase().split(/\s+/)).filter(Boolean);
  const codes = new Set([...groups, ...words].map(normalize).filter(Boolean));
  return { codes: [...codes], words };
}

function rankedOrders({ codes, words }, data) {
  if (!words.length) return [...data.entries.values()].map(entry => ({ entry, rank: 0 }));
  const hits = new Map();
  const add = (entry, rank, item) => {
    if (!hits.has(entry) || rank < hits.get(entry).rank) hits.set(entry, { entry, rank, item });
  };
  for (const [code, entries] of data.codes) {
    const rank = codes.includes(code) ? 0
      : codes.some(term => code.startsWith(term)) ? 1
      : codes.some(term => code.includes(term)) ? 2 : -1;
    if (rank < 0) continue;
    for (const entry of entries) {
      if (entry.references.has(code)) add(entry, rank);
      else add(entry, 3, entry.itemCodes.get(code));
    }
  }
  for (const entry of data.entries.values()) {
    if (hits.has(entry)) continue;
    if (words.some(term => entry.descriptions.includes(term))) {
      const item = entry.order.items.find(line => words.some(term => (line.d || '').toLowerCase().includes(term)));
      if (item) {
        add(entry, 3, item);
        continue;
      }
    }
    if (words.some(term => entry.text.includes(term))) add(entry, 4);
  }
  return [...hits.values()];
}

function compareDates(a, b, oldest = false) {
  if (a.date === b.date) return 0;
  if (!a.date || !b.date) return a.date ? -1 : b.date ? 1 : 0;
  return oldest ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date);
}

function results(data = orderIndex()) {
  const { query, type, status, open, sort } = state;
  const terms = queryTerms(query);
  return rankedOrders(terms, data).filter(({ entry: { order } }) =>
    (!type || order.type === type) && (!status || statusOf(order) === status) && (!open || order.open === true)
  ).sort((a, b) => {
    const first = a.entry.order, second = b.entry.order;
    const byOpen = Number(second.open === true) - Number(first.open === true);
    const bySort = sort === 'mostLines' ? lineCount(second) - lineCount(first)
      : sort === 'oldest' ? compareDates(first, second, true) : 0;
    return a.rank - b.rank || bySort || (terms.words.length ? byOpen : 0) || compareDates(first, second) || byOpen;
  });
}

function statusChip(order) {
  const status = statusOf(order);
  return status ? `<span class="tag order-status" data-open="${order.open === true}">${C.esc(status)}</span>` : '';
}

function card({ entry: { order }, item }) {
  const { esc } = C;
  const photos = photoCounts.get(order.id) || 0;
  return `<button type="button" class="card order-card" data-act="ord-view" data-k="${esc(order.id)}">
    <span class="meta"><span class="tag">${typeLabel(order.type)}</span><b>${esc(order.primary)}</b></span>
    ${order.title ? '<span class="tt">' + esc(order.title) + '</span>' : ''}
    <span class="meta">${statusChip(order)}
      ${order.date ? '<time>' + esc(order.date) + '</time>' : ''}
      <span>${tr('ord.lineCount', { 0: lineCount(order) })}</span>
      ${photos ? `<span class="tag att-tag">${ico('camera', { size: 12 })} ${photos}</span>` : ''}
    </span>
    ${item?.d ? '<span class="note">' + esc(item.d) + '</span>' : ''}
  </button>`;
}

function list(data) {
  const matches = results(data);
  if (!matches.length) return '<p class="empty">' + tr('ord.noResults') + '</p>';
  return matches.slice(0, state.limit).map(card).join('') +
    (matches.length > state.limit ? '<button type="button" class="btn" data-act="ord-more">' + tr('ord.showMore') + '</button>' : '');
}

function option(value, label, selected) {
  return `<option value="${C.esc(value)}"${value === selected ? ' selected' : ''}>${C.esc(label)}</option>`;
}

function statusOptions(data) {
  return option('', tr('ord.allStatuses'), state.status) +
    [...(data.statuses.get(state.type) || [])].sort((a, b) => a.localeCompare(b))
      .map(status => option(status, status, state.status)).join('');
}

function controls(data) {
  return `<input class="search" type="search" id="ord-query" aria-label="${tr('ord.search')}" placeholder="${tr('ord.search')}" value="${C.esc(state.query)}">
    <div class="chips">${['', ...TYPES.keys()].map(type => `<button type="button" class="chip" data-act="ord-type"
      data-k="${C.esc(type)}" aria-pressed="${state.type === type}">${type ? typeLabel(type) : tr('ord.all')}
      (${type ? data.counts.get(type) || 0 : data.entries.size})</button>`).join('')}</div>
    <div class="row order-filters">
      <label class="order-open"><input type="checkbox" id="ord-open"${state.open ? ' checked' : ''}> ${tr('ord.openOnly')}</label>
      <label class="f">${tr('ord.status')}<select id="ord-status">${statusOptions(data)}</select></label>
      <label class="f">${tr('ord.sort')}<select id="ord-sort">
        ${['newest', 'oldest', 'mostLines'].map(sort => option(sort, tr('ord.' + sort), state.sort)).join('')}
      </select></label>
    </div>`;
}

function linkedRecords(entry, data) {
  const linked = new Set();
  const add = (entries, type) => {
    for (const candidate of entries || []) {
      if (!type || candidate.order.type === type) linked.add(candidate);
    }
  };
  const { order } = entry;
  if (order.type === 'Purchase Order') add(data.primary.get(normalize(order.num.Requisition)), 'Requisition');
  if (order.type === 'Requisition') {
    for (const code of order.pos || []) add(data.primary.get(normalize(code)), 'Purchase Order');
    add(data.reverse.get(normalize(order.primary)));
  }
  for (const code of entry.references) add(data.receiptsAndDock.get(code));
  linked.delete(entry);
  return [...linked].map(candidate => candidate.order);
}

const present = value => value != null && String(value).trim() !== '';
const codeButton = code => present(code)
  ? `<button type="button" class="order-code" data-act="ord-code" data-k="${C.esc(code)}">${C.esc(code)}</button>` : '';

function lineMatches(item, terms) {
  return terms.every(term => Object.values(item).some(value => String(value ?? '').toLowerCase().includes(term)) ||
    ITEM_CODES.some(key => normalize(term) && normalize(item[key]).includes(normalize(term))));
}

function lineRows(order, columns) {
  const terms = state.lineQuery.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const lines = order.items.filter(item => (!state.lineState || (item.st === 'delivered') === (state.lineState === 'done')) &&
    lineMatches(item, terms));
  if (!lines.length) return `<tr><td colspan="${columns.length}">${tr('ord.noLines')}</td></tr>`;
  return lines.map(item => '<tr>' + columns.map(key =>
    '<td>' + (ITEM_CODES.includes(key) ? codeButton(item[key]) : C.esc(item[key])) + '</td>'
  ).join('') + '</tr>').join('');
}

function lineColumns(order) {
  return ITEM_COLUMNS.filter(key => key === 'd' || order.items.some(item => present(item[key])));
}

function lineTable(order) {
  const columns = lineColumns(order);
  return `<section class="card">
    <h2>${tr('ord.lines')}</h2>
    <div class="row mt">
      <input type="search" class="search" id="ord-line-query" aria-label="${tr('ord.lineSearch')}" placeholder="${tr('ord.lineSearch')}" value="${C.esc(state.lineQuery)}">
      <div class="seg" role="group" aria-label="${tr('ord.lineState')}">
        ${['', 'open', 'done'].map(value => `<button type="button" data-act="ord-line-state" data-k="${value}"
          aria-pressed="${value === state.lineState}">${tr('ord.' + (value || 'all'))}</button>`).join('')}
      </div>
    </div>
    <div class="order-table mt" tabindex="0" role="region" aria-label="${tr('ord.lines')}"><table>
      <thead><tr>${columns.map(key => '<th scope="col">' + tr('ord.item.' + key) + '</th>').join('')}</tr></thead>
      <tbody id="ord-line-rows">${lineRows(order, columns)}</tbody>
    </table></div>
  </section>`;
}

function clearPhotoUrls() {
  for (const url of photoUrls.values()) URL.revokeObjectURL(url);
  photoUrls.clear();
}

function closeViewer() {
  viewer = null;
  document.getElementById('ord-photo-lightbox')?.remove();
}

function photosInner(orderId) {
  const { esc } = C;
  const panel = photosPanel?.orderId === orderId ? photosPanel : null;
  const photos = panel?.photos ?? null;
  const failed = !!panel?.failed;
  const busy = busyPhotos.has(orderId) || photos === null;
  const disabled = busy ? ' disabled' : '';
  const count = photos?.length || 0;
  const body = photos?.length
    ? `<div class="order-photos-grid mt">${photos.map(photo => `<figure class="order-photo-item">
        <button type="button" class="order-photo-thumb" data-act="ord-photo-view" data-k="${esc(photo.id)}" aria-label="${esc(photo.name)}">
          <img data-ord-photo="${esc(photo.id)}" alt="${esc(photo.name)}" loading="lazy">
        </button>
        <figcaption class="order-photo-bar">
          <span class="order-photo-name" title="${esc(photo.name)}">${esc(photo.name)}</span>
          <button type="button" class="btn ghost order-photo-btn" data-act="ord-photo-download" data-k="${esc(photo.id)}" aria-label="${tr('ord.photoDownload')}" title="${tr('ord.photoDownload')}">${ico('download', { size: 15 })}</button>
          <button type="button" class="btn ghost order-photo-btn" data-act="ord-photo-remove" data-k="${esc(photo.id)}" aria-label="${tr('att.remove')}" title="${tr('att.remove')}"${disabled}>${ico('trash', { size: 15 })}</button>
        </figcaption>
      </figure>`).join('')}</div>`
    : `<p class="note mt" role="status">${tr(failed ? 'ord.photoError' : photos ? 'ord.noPhotos' : 'ord.photosLoading')}</p>`;
  return `<div class="row between">
      <h2>${tr('ord.photos')}${count ? ` (${count})` : ''}</h2>
      <button type="button" class="btn pri" data-act="ord-photo-pick" data-icon="camera"${disabled}>${tr('ord.addPhotos')}</button>
    </div>
    <input type="file" id="ord-photos-input" accept="image/*" multiple hidden>
    ${body}
    <div class="small mt">${tr('ord.photosLocal')}</div>`;
}

function renderPhotos() {
  const root = document.getElementById('ord-photos');
  if (!root || !state.selected) return;
  root.innerHTML = photosInner(state.selected);
  decorateIcons(root, 'orders');
  if (photosPanel?.orderId === state.selected && photosPanel.photos?.length) hydrateOrderPhotos(photosPanel);
}

async function getPhotoUrl(orderId, photoId) {
  if (photoUrls.has(photoId)) return photoUrls.get(photoId);
  const blob = await db.orderPhotoGet(orderId, photoId);
  if (!blob) return '';
  const url = URL.createObjectURL(blob);
  if (photosPanel?.orderId === orderId) photoUrls.set(photoId, url);
  else { URL.revokeObjectURL(url); return ''; }
  return url;
}

function hydrateOrderPhotos(panel) {
  const root = document.getElementById('ord-photos');
  if (!root) return;
  root.querySelectorAll('img[data-ord-photo]').forEach(img => {
    const id = img.dataset.ordPhoto;
    getPhotoUrl(panel.orderId, id).then(url => {
      if (url && img.isConnected && photosPanel === panel) img.src = url;
    }).catch(() => {});
  });
}

async function loadOrderPhotos(panel) {
  try {
    panel.photos = await db.orderPhotos(panel.orderId);
    panel.failed = false;
    if (panel.photos.length) photoCounts.set(panel.orderId, panel.photos.length);
    else photoCounts.delete(panel.orderId);
  } catch {
    panel.photos = [];
    panel.failed = true;
  }
  if (photosPanel !== panel) return;
  renderPhotos();
}

async function changeOrderPhotos(orderId, change) {
  if (busyPhotos.has(orderId)) return;
  busyPhotos.add(orderId);
  renderPhotos();
  try {
    await change();
  } catch {
    C.toast(tr('ord.photoError'));
  } finally {
    busyPhotos.delete(orderId);
    if (photosPanel?.orderId === orderId) await loadOrderPhotos(photosPanel);
  }
}

async function downloadOrderPhoto(orderId, photo) {
  try {
    const blob = await db.orderPhotoGet(orderId, photo.id);
    if (!blob) throw new Error('Missing photo');
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = photo.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch {
    C.toast(tr('ord.photoError'));
  }
}

async function renderViewer() {
  if (!viewer || photosPanel?.orderId !== viewer.orderId || !photosPanel.photos?.length) {
    closeViewer();
    return;
  }
  const photos = photosPanel.photos;
  viewer.index = Math.max(0, Math.min(viewer.index, photos.length - 1));
  const photo = photos[viewer.index];
  const url = await getPhotoUrl(viewer.orderId, photo.id).catch(() => '');
  if (!url) { C.toast(tr('ord.photoError')); closeViewer(); return; }
  if (!viewer || viewer.orderId !== photosPanel.orderId) return;
  const { esc } = C;
  let el = document.getElementById('ord-photo-lightbox');
  if (!el) {
    el = document.createElement('div');
    el.id = 'ord-photo-lightbox';
    el.className = 'order-photo-lightbox';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.addEventListener('click', e => {
      if (e.target === el) closeViewer();
    });
    document.body.appendChild(el);
  }
  const multi = photos.length > 1;
  el.innerHTML = `<div class="order-photo-lb-top">
      <span class="order-photo-lb-title">${esc(photo.name)} <small>(${viewer.index + 1}/${photos.length} · ${fmtSize(photo.size)})</small></span>
      <div class="row">
        <button type="button" class="btn" data-act="ord-photo-download" data-k="${esc(photo.id)}" aria-label="${tr('ord.photoDownload')}">${ico('download', { size: 16 })}</button>
        <button type="button" class="btn" data-act="ord-photo-close" aria-label="${tr('ord.photoClose')}">${ico('close', { size: 16 })}</button>
      </div>
    </div>
    <div class="order-photo-lb-stage">
      ${multi ? `<button type="button" class="btn order-photo-lb-nav" data-act="ord-photo-prev" aria-label="${tr('ord.photoPrev')}">${ico('chevron-left', { size: 22 })}</button>` : ''}
      <img src="${url}" alt="${esc(photo.name)}">
      ${multi ? `<button type="button" class="btn order-photo-lb-nav" data-act="ord-photo-next" aria-label="${tr('ord.photoNext')}">${ico('chevron-right', { size: 22 })}</button>` : ''}
    </div>`;
}

addEventListener('keydown', e => {
  if (!viewer) return;
  if (e.key === 'Escape') { e.preventDefault(); closeViewer(); }
  else if (e.key === 'ArrowLeft' && photosPanel?.photos?.length > 1) {
    e.preventDefault();
    viewer.index = (viewer.index - 1 + photosPanel.photos.length) % photosPanel.photos.length;
    renderViewer();
  } else if (e.key === 'ArrowRight' && photosPanel?.photos?.length > 1) {
    e.preventDefault();
    viewer.index = (viewer.index + 1) % photosPanel.photos.length;
    renderViewer();
  }
});

export function afterRender(active = true) {
  if (!active || tab !== 'lookup' || !state.selected) {
    if (photosPanel || viewer) { photosPanel = null; clearPhotoUrls(); closeViewer(); }
    return;
  }
  if (!photosPanel || photosPanel.orderId !== state.selected) {
    clearPhotoUrls();
    closeViewer();
    photosPanel = { orderId: state.selected, photos: null, failed: false };
    loadOrderPhotos(photosPanel);
  } else if (photosPanel.photos === null) {
    loadOrderPhotos(photosPanel);
  } else {
    hydrateOrderPhotos(photosPanel);
  }
}

function detail(entry, data) {
  const { order } = entry, { esc } = C;
  const linked = linkedRecords(entry, data);
  const numbers = Object.entries(order.num).map(([label, value]) => '<dt>' + esc(label) + '</dt><dd>' + codeButton(value) + '</dd>');
  const fields = Object.entries(order.fields).filter(([, value]) => present(value))
    .map(([label, value]) => '<dt>' + esc(label) + '</dt><dd>' + esc(value) + '</dd>');
  return `<div class="order-detail">
    <div class="row">
      <button class="btn" type="button" data-act="ord-back" data-icon="chevron-left">${tr('ord.back')}</button>
      <button class="btn" type="button" data-act="ord-copy" data-icon="copy">${tr('ord.copy')}</button>
    </div>
    <section class="card">
      <div class="meta"><span class="tag">${typeLabel(order.type)}</span>
        ${statusChip(order)}${order.date ? '<time>' + esc(order.date) + '</time>' : ''}</div>
      <h1 class="mt">${codeButton(order.primary)}</h1>
      ${order.title ? '<p>' + esc(order.title) + '</p>' : ''}
      ${numbers.length || fields.length ? '<dl class="order-fields">' + numbers.concat(fields).join('') + '</dl>' : ''}
    </section>
    ${linked.length ? `<section class="card"><h2>${tr('ord.linked')}</h2><ul class="order-links">
      ${linked.map(record => '<li><span class="tag">' + typeLabel(record.type) + '</span> ' + codeButton(record.primary) + '</li>').join('')}
    </ul></section>` : ''}
    <section class="card" id="ord-photos">${photosInner(order.id)}</section>
    ${lineCount(order) ? lineTable(order) : ''}
  </div>`;
}

function lookupView() {
  const data = orderIndex();
  if (!data) return '<p id="ord-loading" class="note" role="status">' + tr('ord.loading') + '</p>';
  const selected = data.entries.get(state.selected);
  if (selected) return detail(selected, data);
  const meta = db.get('orders_meta/meta');
  return `<div class="row note"><span>${tr('ord.records', { 0: data.entries.size })}</span>
      ${meta?.generated ? '<span>' + tr('ord.generated', { 0: C.esc(meta.generated) }) + '</span>' : ''}</div>
    ${data.entries.size ? controls(data) + '<div id="ord-list" class="list">' + list(data) + '</div>'
      : '<p class="empty">' + tr('ord.empty') + '</p>'}`;
}

function ordersView() {
  const tabs = ['lookup', 'approved'].map(key => `<button type="button" id="orders-tab-${key}"
    data-act="ord-tab" data-k="${key}" aria-controls="orders-panel" aria-pressed="${tab === key}">${tr('quote.' + key)}</button>`).join('');
  return `<h1>${tr('ord.name')}</h1>
    <div class="tabs" role="group" aria-label="${tr('ord.name')}">${tabs}</div>
    <div id="orders-panel" class="mt" role="region" aria-labelledby="orders-tab-${tab}">
      ${tab === 'approved' ? QUOTE.view() : lookupView()}
    </div>`;
}

export const VIEWS = { orders: ordersView };
export const onSubmit = QUOTE.onSubmit;

function refreshList() {
  clearTimeout(timer);
  const root = document.getElementById('ord-list');
  if (!root) return;
  root.innerHTML = list(orderIndex());
  decorateIcons(root, 'orders');
}

function refreshLines() {
  clearTimeout(timer);
  const root = document.getElementById('ord-line-rows');
  const order = orderIndex().entries.get(state.selected)?.order;
  if (root && order) root.innerHTML = lineRows(order, lineColumns(order));
}

function show(focus) {
  clearTimeout(timer);
  C.render();
  scrollTo(0, 0);
  document.querySelector(focus)?.focus({ preventScroll: true });
}

function copyCode() {
  const code = orderIndex().entries.get(state.selected)?.order.primary;
  if (!code) return;
  const write = navigator.clipboard ? navigator.clipboard.writeText(code) : Promise.reject();
  write.then(() => C.toast(tr('ord.copied'))).catch(() => prompt(tr('ord.copy'), code));
}

export function onClick(action, element) {
  if (tab === 'approved' && QUOTE.onClick(action, element)) return true;
  const value = element.dataset.k;
  switch (action) {
    case 'ord-tab':
      tab = value;
      show('#orders-tab-' + tab);
      break;
    case 'ord-view':
      Object.assign(state, { selected: value, lineQuery: '', lineState: '' });
      show('[data-act="ord-back"]');
      break;
    case 'ord-back': {
      const previous = state.selected;
      state.selected = '';
      show('[data-act="ord-view"][data-k="' + CSS.escape(previous) + '"]');
      break;
    }
    case 'ord-copy':
      copyCode();
      break;
    case 'ord-code':
      // The destination may be a different type or status from the current selection.
      Object.assign(state, { selected: '', query: value, limit: FIRST_PAGE, type: '', status: '', open: false });
      show('#ord-query');
      break;
    case 'ord-type': {
      const data = orderIndex();
      state.type = value;
      state.limit = FIRST_PAGE;
      if (!data.statuses.get(value)?.has(state.status)) state.status = '';
      document.getElementById('ord-status').innerHTML = statusOptions(data);
      document.querySelectorAll('[data-act="ord-type"]').forEach(button =>
        button.setAttribute('aria-pressed', button === element));
      refreshList();
      break;
    }
    case 'ord-line-state':
      state.lineState = value;
      document.querySelectorAll('[data-act="ord-line-state"]').forEach(button =>
        button.setAttribute('aria-pressed', button === element));
      refreshLines();
      break;
    case 'ord-more': {
      const previous = state.limit;
      state.limit += PAGE_SIZE;
      refreshList();
      document.getElementById('ord-list').children[previous]?.focus();
      break;
    }
    case 'ord-photo-pick':
      document.getElementById('ord-photos-input')?.click();
      break;
    case 'ord-photo-view': {
      const panel = photosPanel;
      const idx = panel?.photos?.findIndex(p => p.id === value) ?? -1;
      if (idx < 0) break;
      viewer = { orderId: panel.orderId, index: idx };
      renderViewer();
      break;
    }
    case 'ord-photo-prev':
      if (viewer && photosPanel?.photos?.length > 1) {
        viewer.index = (viewer.index - 1 + photosPanel.photos.length) % photosPanel.photos.length;
        renderViewer();
      }
      break;
    case 'ord-photo-next':
      if (viewer && photosPanel?.photos?.length > 1) {
        viewer.index = (viewer.index + 1) % photosPanel.photos.length;
        renderViewer();
      }
      break;
    case 'ord-photo-close':
      closeViewer();
      break;
    case 'ord-photo-download': {
      const panel = photosPanel;
      const photo = panel?.photos?.find(p => p.id === value);
      if (photo) downloadOrderPhoto(panel.orderId, photo);
      break;
    }
    case 'ord-photo-remove': {
      const panel = photosPanel;
      const photo = panel?.photos?.find(p => p.id === value);
      if (!photo || !confirm(tr('ord.photoRemove'))) break;
      if (photoUrls.has(photo.id)) { URL.revokeObjectURL(photoUrls.get(photo.id)); photoUrls.delete(photo.id); }
      if (viewer?.orderId === panel.orderId) closeViewer();
      changeOrderPhotos(panel.orderId, () => db.orderPhotoRemove(panel.orderId, photo.id));
      break;
    }
    default: return false;
  }
  return true;
}

export function onInput({ target }) {
  if (target.id === 'ord-query') {
    state.query = target.value;
    state.limit = FIRST_PAGE;
    clearTimeout(timer);
    timer = setTimeout(refreshList, SEARCH_PAUSE);
  } else if (target.id === 'ord-line-query') {
    state.lineQuery = target.value;
    clearTimeout(timer);
    timer = setTimeout(refreshLines, SEARCH_PAUSE);
  } else return false;
  return true;
}

export function onChange({ target }) {
  if (tab === 'approved' && QUOTE.onChange({ target })) return true;
  if (target.id === 'ord-photos-input') {
    const orderId = state.selected;
    const rawFiles = [...target.files];
    target.value = '';
    if (!orderId || !rawFiles.length) return true;
    const valid = rawFiles.filter(file => {
      if (!isImageFile(file)) { C.toast(tr('ord.photoNotImage', { 0: file.name })); return false; }
      if (file.size > PHOTO_MAX) { C.toast(tr('att.big', { 0: file.name })); return false; }
      return true;
    });
    if (valid.length) {
      changeOrderPhotos(orderId, async () => {
        const prepared = [];
        for (const file of valid) {
          const blob = C.shrinkImage ? await C.shrinkImage(file) : file;
          prepared.push({
            blob,
            name: blob !== file ? file.name.replace(/\.[^.]+$/, '') + '.jpg' : file.name,
            type: blob.type || file.type || 'image/jpeg',
            size: blob.size,
          });
        }
        await db.orderPhotosAdd(orderId, prepared);
      });
    }
    return true;
  }
  switch (target.id) {
    case 'ord-open': state.open = target.checked; break;
    case 'ord-sort': state.sort = target.value; break;
    case 'ord-status': state.status = target.value; break;
    default: return false;
  }
  state.limit = FIRST_PAGE;
  refreshList();
  return true;
}

export function orderSheets() {
  if (tab === 'approved') return QUOTE.quoteSheets();
  const data = orderIndex();
  if (!data) return [];
  const headers = ['type', 'code', 'title', 'status', 'date', 'lines', 'category', 'supplier'];
  const sheets = [{ name: 'Orders', rows: [
    headers.map(key => tr('ord.' + key)),
    ...results(data).map(({ entry: { order } }) => {
      const fields = Object.fromEntries(Object.entries(order.fields).map(([key, value]) => [key.trim().toLowerCase(), value]));
      return [order.type, order.primary, order.title, statusOf(order), order.date, lineCount(order),
        fields.category, fields.supplier || fields.vendor || fields['supplier/vendor']];
    }),
  ] }];
  const selected = data.entries.get(state.selected)?.order;
  if (selected) sheets.push({ name: 'Lines', rows: [
    ITEM_COLUMNS.map(key => tr('ord.item.' + key)),
    ...(selected.items || []).map(item => ITEM_COLUMNS.map(key => item[key])),
  ] });
  return sheets;
}
