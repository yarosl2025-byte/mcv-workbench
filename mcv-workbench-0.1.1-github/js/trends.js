import { fileGet, fileSet, fileDel } from './store.js';
import { t as tr } from './i18n.js';

const FILE_KEY = 'mcv-trends-file';
const DATA_IDS = ['INFO', 'VALS', 'TIMES', 'ALARMS'];
const PREF_KEYS = ['r', 'customRange', 'tab', 'flt', 'sm', 'grp', 'sel', 'rel', 'cys'].map(key => 'mcvtr_' + key);
let panel, frame, displayed, current, busy = false, error = '';

window.addEventListener('message', event => {
  const { type, key, value } = event.data ?? {};
  if (!frame || event.source !== frame.contentWindow || event.origin !== 'null' ||
      type !== 'mcv-trends-preference' || !PREF_KEYS.includes(key) ||
      typeof value !== 'string' || value.length > 8192) return;
  try { localStorage.setItem(key, value) } catch {}
});

function frameSource(html) {
  const prefs = {};
  for (const key of PREF_KEYS) {
    try {
      const value = localStorage.getItem(key);
      if (value !== null) prefs[key] = value;
    } catch {}
  }
  // An uploaded HTML file can run scripts, so give it only the viewer's preferences.
  const bootstrap = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <script>
      (() => {
        const prefs = ${JSON.stringify(prefs).replaceAll('<', '\\u003c')};
        Object.defineProperty(window, 'localStorage', { value: {
          getItem(key) { return Object.hasOwn(prefs, key) ? prefs[key] : null },
          setItem(key, value) {
            prefs[key] = String(value);
            parent.postMessage({ type: 'mcv-trends-preference', key, value: prefs[key] }, '*');
          }
        }});
      })();
    </script>`;
  const head = html.match(/^\s*(?:<!doctype html>\s*)?<html(?:\s[^>]*)?>\s*<head(?:\s[^>]*)?>/i);
  return head ? html.slice(0, head[0].length) + bootstrap + html.slice(head[0].length) : bootstrap + html;
}

function updateFrame() {
  if (displayed === current) return;
  frame?.remove();
  frame = null;
  displayed = current;
  if (!current) return;
  frame = document.createElement('iframe');
  frame.title = tr('trends.title');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.srcdoc = frameSource(current.html);
  panel.append(frame);
}

export function unmount() {
  if (!panel) return;
  panel.remove();
  panel = frame = displayed = undefined;
}

async function readTrends(file) {
  const source = await file.text();
  let html, info, vals, times, alarms;
  if (/\.json$/i.test(file.name)) {
    const data = JSON.parse(source);
    if (data?.kind !== 'mcv-trends-data') throw new Error();
    ({ info, vals, times, alarms } = data);
  } else if (/\.html$/i.test(file.name)) {
    const documentTemplate = document.createElement('template');
    documentTemplate.innerHTML = source;
    const [infoText, values, offsets, events] = DATA_IDS.map(id =>
      documentTemplate.content.querySelector('script#' + id)?.textContent.trim());
    info = JSON.parse(infoText);
    [vals, times, alarms] = [values, offsets, events];
    html = source;
  } else {
    throw new Error();
  }

  if (!Number.isFinite(info?.t0) || !Number.isSafeInteger(info.n) || info.n < 1 ||
      !Array.isArray(info.tags) || typeof info.built !== 'string' ||
      ![vals, times, alarms].every(value => typeof value === 'string' && value.startsWith('H4sI'))) {
    throw new Error();
  }
  const bytes = Uint8Array.from(atob(times), char => char.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const offsets = new Int32Array(await new Response(stream).arrayBuffer());
  if (offsets.length !== info.n) throw new Error();
  const date = offset => new Date((info.t0 + offset) * 1000).toISOString().slice(0, 10);
  const period = [date(offsets[0]), date(offsets[offsets.length - 1])];

  if (html === undefined) {
    const response = await fetch('trends/template.html');
    if (!response.ok) throw new Error();
    const template = await response.text();
    const blocks = [JSON.stringify(info).replaceAll('<', '\\u003c'), vals, times, alarms];
    if (!blocks.slice(1).every(block => /^[A-Za-z0-9+/]+={0,2}$/.test(block))) throw new Error();
    html = template.replace(/__(INFO|VALS|TIMES|ALARMS)__/g, (_, id) => blocks[DATA_IDS.indexOf(id)]);
  }

  return { html, period, built: info.built, size: file.size };
}

function updatePanel() {
  if (!panel) return;
  const size = current?.size;
  panel.querySelector('.trends-meta').textContent = current
    ? tr('trends.meta', { 0: current.period[0], 1: current.period[1], 2: current.built,
      3: size >= 1048576 ? (size / 1048576).toFixed(1) + ' MB' : (size / 1024).toFixed(1) + ' KB' })
    : tr('trends.empty');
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
  main.innerHTML = `<section class="trends-panel">
    <header class="row between">
      <div><h1>${tr('trends.title')}</h1><div class="sub trends-meta"></div></div>
      <div class="row">
        <button class="btn pri" type="button">${tr('trends.load')}</button>
        <input type="file" accept=".json,.html" aria-label="${tr('trends.load')}" hidden>
        <button class="btn" type="button" data-remove>${tr('trends.remove')}</button>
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
      const trends = await readTrends(file);
      await fileSet(FILE_KEY, file);
      return trends;
    }, 'trends.loadError');
  };
  panel.querySelector('[data-remove]').onclick = () => updateFile(async () => {
    await fileDel(FILE_KEY);
    return null;
  }, 'trends.storageError');
  if (current === undefined && !busy) {
    updateFile(async () => {
      const file = await fileGet(FILE_KEY);
      return file ? readTrends(file) : null;
    }, 'trends.storageError');
  } else {
    updatePanel();
  }
}
