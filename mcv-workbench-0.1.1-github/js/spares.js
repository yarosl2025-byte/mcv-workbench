import { fileGet, fileSet, fileDel } from './store.js';
import { t as tr } from './i18n.js';

// Spares catalogue: the user's own catalogue file is kept on this device only
// (IndexedDB attachment store, not synced, not in the JSON backup).
// Only the data table is taken from a loaded file; the viewer code is always spares/template.html.
const FILE_KEY = 'mcv-spares-file';
const NEED = ['Article No.', 'Product Name'];
let panel, frame, displayed, current, busy = false, error = '';

function updateFrame() {
  if (displayed === current) return;
  frame?.remove();
  frame = null;
  displayed = current;
  if (!current) return;
  frame = document.createElement('iframe');
  frame.title = tr('sp.title');
  // Same origin so part photos persist in this device's IndexedDB; the page code is ours, data is escaped JSON.
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-downloads');
  frame.setAttribute('allow', 'web-share');
  frame.srcdoc = current.html;
  panel.append(frame);
}

export function unmount() {
  if (!panel) return;
  panel.remove();
  panel = frame = displayed = undefined;
}

async function readSpares(file) {
  const source = await file.text();
  let data;
  if (/\.json$/i.test(file.name)) {
    data = JSON.parse(source);
  } else if (/\.html?$/i.test(file.name)) {
    const doc = new DOMParser().parseFromString(source, 'text/html');
    data = JSON.parse(doc.querySelector('script#data-block')?.textContent ?? '');
  } else {
    throw new Error();
  }
  const { headers, rows, label } = data ?? {};
  if (!Array.isArray(headers) || !Array.isArray(rows) || !NEED.every(h => headers.includes(h)) ||
      !rows.every(r => Array.isArray(r))) throw new Error();
  const response = await fetch('spares/template.html');
  if (!response.ok) throw new Error();
  const template = await response.text();
  const block = JSON.stringify({ headers, rows, label: typeof label === 'string' ? label : '' })
    .replaceAll('<', '\\u003c').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
  const html = template.replace('__SPARES__', () => block);
  return { html, count: rows.length, size: file.size, date: new Date(file.lastModified || Date.now()).toISOString().slice(0, 10) };
}

function updatePanel() {
  if (!panel) return;
  const size = current?.size;
  panel.querySelector('.trends-meta').textContent = current
    ? tr('sp.meta', { 0: current.count.toLocaleString('en-GB'), 1: current.date,
      2: size >= 1048576 ? (size / 1048576).toFixed(1) + ' MB' : (size / 1024).toFixed(1) + ' KB' })
    : tr('sp.empty');
  panel.querySelector('.trends-status').textContent = error ? tr(error) : busy ? tr('s1224') : '';
  panel.querySelector('button').disabled = busy;
  panel.querySelector('input').disabled = busy;
  panel.querySelector('[data-remove]').disabled = busy || !current;
  updateFrame();
}

async function updateFile(action, errorKey) {
  busy = true;
  error = '';
  updatePanel();
  try {
    current = await action();
  } catch {
    error = errorKey;
  } finally {
    busy = false;
    updatePanel();
  }
}

export function mount(main) {
  if (panel?.parentElement === main) return;
  main.innerHTML = `<section class="trends-panel spares-panel">
    <header class="row between">
      <div><h1>${tr('sp.title')}</h1><div class="sub trends-meta"></div></div>
      <div class="row">
        <button class="btn pri" type="button">${tr('sp.load')}</button>
        <input type="file" accept=".json,.html,.htm" aria-label="${tr('sp.load')}" hidden>
        <button class="btn" type="button" data-remove>${tr('sp.remove')}</button>
      </div>
    </header>
    <div class="sub trends-status" role="status"></div>
  </section>`;
  panel = main.firstElementChild;
  const input = panel.querySelector('input');
  panel.querySelector('button').onclick = () => input.click();
  input.onchange = () => {
    const file = input.files[0];
    input.value = '';
    if (file && !busy) updateFile(async () => {
      const spares = await readSpares(file);
      await fileSet(FILE_KEY, file);
      return spares;
    }, 'sp.loadError');
  };
  panel.querySelector('[data-remove]').onclick = () => updateFile(async () => {
    await fileDel(FILE_KEY);
    return null;
  }, 'sp.storageError');
  if (current === undefined && !busy) {
    updateFile(async () => {
      const file = await fileGet(FILE_KEY);
      return file ? readSpares(file) : null;
    }, 'sp.storageError');
  } else {
    updatePanel();
  }
}
