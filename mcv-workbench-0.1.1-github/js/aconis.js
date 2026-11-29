import * as db from './store.js';

const PREFIX = 'aconis/';
const HOUR = 3600000;
const PAGE_SIZE = 40;
const format = new Intl.NumberFormat('en', { maximumSignificantDigits: 5 });
const selected = new Set();
const series = new WeakMap();
const state = { tab: 'trends', tagSearch: '', group: '', trendFrom: '', trendTo: '',
  alarmSearch: '', severity: '', alarmFrom: '', alarmTo: '', page: 0 };
let ctx, catalog, alarms;

export function init(context) {
  ctx = context;
  db.on(paths => {
    if (paths.some(path => path.startsWith(PREFIX + 'hi-tags-'))) catalog = null;
    if (paths.some(path => path.startsWith(PREFIX + 'hi-alarm-'))) alarms = null;
  });
}

const esc = value => ctx.esc(value);
const timestamp = value => Date.parse(value + 'Z'); // Use the source clock for display, with UTC arithmetic.
const clock = value => new Date(value).toISOString().slice(0, 19);
const day = value => (value || '').slice(0, 10);
const option = (value, label, current) =>
  `<option value="${esc(value)}"${value === current ? ' selected' : ''}>${esc(label)}</option>`;

function getCatalog(index) {
  if (catalog?.index === index) return catalog;
  const tags = new Map();
  for (let page = 0; page < index.tagPages; page++) {
    const doc = db.get(PREFIX + 'hi-tags-' + String(page).padStart(2, '0'));
    for (const [tag, meta] of Object.entries(doc?.tags || {})) tags.set(tag, meta);
  }
  const groups = [...new Set([...tags.values()].map(meta => meta.Alm_Grp)
    .filter(group => group != null && group !== '').map(String))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  return catalog = { index, tags, groups };
}

function getAlarms() {
  if (alarms) return alarms;
  const rows = db.all('aconis').filter(doc => doc.kind === 'alarmEvents').flatMap(doc => doc.events.map(event => {
    const tag = event.Tag_Name || event.TAG_NAME || '';
    const text = event.Descript || event.DESCRIPT || '';
    const type = event.Alm_Level && event.Alm_Level !== 'NULL' ? event.Alm_Level : event.Alm_Type || doc.table;
    const severity = event.Severity || '';
    const when = event.Alm_Time;
    return { tag, text, type, severity, when,
      search: [tag, text, type, event.Rsrc_Name, event.StrValue].join(' ').toLowerCase() };
  })).filter(row => row.when).sort((a, b) => b.when.localeCompare(a.when));
  return alarms = { rows, severities: [...new Set(rows.map(row => row.severity).filter(Boolean))].sort() };
}

function dateField(key, label, value, first, last) {
  return `<label class="aconis-field"><span>${label}</span><input type="date" id="aconis-${key}" data-aconis="${key}"
    value="${esc(value)}" min="${esc(first)}" max="${esc(last)}"></label>`;
}

function trendDates(index) {
  const first = day(index.first), last = day(index.last);
  return {
    first, last,
    from: state.trendFrom || day(clock(Math.max(timestamp(index.first), timestamp(index.last) - 48 * HOUR))),
    to: state.trendTo || last
  };
}

function tagList(tags) {
  const query = state.tagSearch.trim().toLowerCase();
  const visible = [...tags].filter(([tag, meta]) => (!state.group || String(meta.Alm_Grp) === state.group)
    && `${tag} ${meta.DESCRIPTION || ''} ${meta.Alm_Grp ?? ''}`.toLowerCase().includes(query));
  return visible.map(([tag, meta]) => {
    const active = selected.has(tag);
    return `<button type="button" class="aconis-tag" data-act="aconis-tag" data-tag="${esc(tag)}"
      aria-pressed="${active}"${!active && selected.size === 4 ? ' disabled' : ''}>
      <span><strong>${esc(tag)}</strong><span class="small">${esc(meta.DESCRIPTION || '')}</span></span>
      <span class="small">${esc(meta.EGU || '—')}</span></button>`;
  }).join('') || '<p class="note">No matching tags.</p>';
}

function alarmLimits(meta) {
  const fields = [
    ['HIHI', 'HHSV', 'High high'], ['HIGH', 'HSV', 'High'], ['LOWA', 'LSV', 'Low'],
    ['LOLO', 'LLSV', 'Low low'], ['AlarmHigh', 'ADAlarm', 'High'], ['AlarmLow', 'ADAlarm', 'Low']
  ];
  const limits = new Map();
  for (const source of Object.values(meta.sourceLimits || {})) {
    for (const [field, flag, label] of fields) {
      const raw = source[field];
      if (source[flag] === 0 || source[flag] === false || source[flag] === '0') continue;
      if (raw == null || (typeof raw === 'string' && !raw.trim()) || !Number.isFinite(Number(raw))) continue;
      const value = Number(raw);
      limits.set(label + ' ' + value, { label, value });
    }
  }
  return [...limits.values()];
}

async function unpack(doc) {
  const bytes = Uint8Array.from(atob(doc.values), char => char.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).json();
}

function trendSeries(tag, index) {
  const doc = db.get(PREFIX + 'hi-hourly-tag-' + encodeURIComponent(tag));
  if (doc?.encoding !== 'gzip-base64') return { error: 'No hourly data for this tag.' };
  let entry = series.get(doc);
  if (entry) return entry;
  entry = {};
  series.set(doc, entry);
  unpack(doc).then(values => { entry.values = values }).catch(() => {
    entry.error = 'Unable to read hourly trend data in this browser.';
  }).finally(() => {
    const panel = document.getElementById('aconis-charts');
    if (panel && selected.has(tag) && db.get(PREFIX + 'hi-hourly-index') === index) {
      panel.innerHTML = trendCharts(index, getCatalog(index).tags);
      ctx.decorate(panel);
    }
  });
  return entry;
}

function chart(tag, meta, values, start, first, last, color) {
  const runs = [];
  const limits = alarmLimits(meta);
  let run = [], floor = Infinity, ceiling = -Infinity, count = 0;
  for (let offset = first; offset <= last; offset++) {
    const value = values[offset];
    if (value == null) {
      if (run.length) runs.push(run);
      run = [];
      continue;
    }
    run.push([offset, ...value]);
    floor = Math.min(floor, value[1]);
    ceiling = Math.max(ceiling, value[2]);
    count++;
  }
  if (run.length) runs.push(run);
  const title = `<div class="aconis-chart-heading"><h2>${esc(tag)}${meta.EGU ? ' · ' + esc(meta.EGU) : ''}</h2>
    <span class="small">${esc(meta.DESCRIPTION || '')}</span></div>`;
  if (!count) return `<section class="card">${title}<p class="note">No readings in this range.</p></section>`;
  for (const { value } of limits) {
    floor = Math.min(floor, value);
    ceiling = Math.max(ceiling, value);
  }
  const padding = (ceiling - floor) * 0.05 || Math.max(Math.abs(floor) * 0.05, 0.1);
  floor -= padding;
  ceiling += padding;
  const y = value => (140 * (ceiling - value) / (ceiling - floor)).toFixed(2);
  const x = offset => first === last ? '360' : (720 * (offset - first) / (last - first)).toFixed(2);
  const ticks = [ceiling, (ceiling + floor) / 2, floor];
  const points = (rows, column) => rows.map(row => `${x(row[0])},${y(row[column])}`).join(' ');
  const traces = runs.map(rows => {
    if (rows.length === 1) {
      const [offset, avg, min, max] = rows[0], at = x(offset);
      return `<path class="aconis-range-line" d="M${at},${y(min)} V${y(max)}"/>
        <path class="aconis-average aconis-dot" d="M${at},${y(avg)} h0.01"/>`;
    }
    return `<polygon class="aconis-band" points="${points(rows, 3)} ${points(rows.slice().reverse(), 2)}"/>
      <polyline class="aconis-average" points="${points(rows, 1)}"/>`;
  }).join('');
  const timeLabel = offset => clock(start + offset * HOUR).slice(5, 16).replace('T', ' ');
  const timeTicks = first === last ? [first] : [...new Set([first, Math.floor((first + last) / 2), last])];
  return `<section class="card aconis-chart aconis-series-${color}">${title}
    <div class="aconis-chart-frame">
      <div class="aconis-y" aria-hidden="true">${ticks.map(tick => `<span>${format.format(tick)}</span>`).join('')}</div>
      <div>
        <svg viewBox="0 0 720 140" preserveAspectRatio="none" role="img"
          aria-label="${esc(tag)} hourly average and minimum to maximum range, ${count} hours">
          ${ticks.map(tick => `<path class="aconis-gridline" d="M0,${y(tick)} H720"/>`).join('')}
          ${traces}
          ${limits.map(limit => `<path class="aconis-limit" d="M0,${y(limit.value)} H720"><title>${limit.label} ${format.format(limit.value)}</title></path>`).join('')}
        </svg>
        <div class="aconis-x" aria-hidden="true">${timeTicks.map(offset => `<span>${timeLabel(offset)}</span>`).join('')}</div>
      </div>
    </div>
    ${limits.length ? `<div class="small aconis-limit-note">Alarm limits · ${limits.map(limit =>
      `${limit.label} ${format.format(limit.value)}`).join(' · ')}</div>` : ''}
  </section>`;
}

function trendCharts(index, tags) {
  if (!selected.size) return '<section class="card note">Select up to four tags to plot their hourly readings.</section>';
  const dates = trendDates(index);
  if (dates.from > dates.to) return '<section class="card note">Choose an end date on or after the start date.</section>';
  const start = timestamp(index.first);
  const first = Math.max(0, (timestamp(dates.from) - start) / HOUR);
  const last = (Math.min(timestamp(index.last), timestamp(dates.to) + 23 * HOUR) - start) / HOUR;
  if (last < first) return '<section class="card note">No trend data in this range.</section>';
  return [...selected].map((tag, color) => {
    const entry = trendSeries(tag, index);
    return entry.values ? chart(tag, tags.get(tag), entry.values, start, first, last, color)
      : `<section class="card note"><h2>${esc(tag)}</h2>${entry.error || 'Loading hourly readings…'}</section>`;
  }).join('');
}

function trends(index) {
  const { tags, groups } = getCatalog(index);
  for (const tag of selected) if (!tags.has(tag)) selected.delete(tag);
  const { from, to, first, last } = trendDates(index);
  return `<section class="card aconis-filters">
    ${dateField('trendFrom', 'From', from, first, last)}${dateField('trendTo', 'To', to, first, last)}
    <div class="aconis-legend small"><span class="avg">Average</span><span class="range">Min–max</span><span class="limit">Alarm limit</span></div>
  </section>
  <div class="aconis-trend">
    <section class="card aconis-picker" aria-label="Trend tags">
      <div class="row between"><h2>Tags</h2><span class="small">${selected.size} / 4 selected</span></div>
      <div class="chips">${[...selected].map(tag => `<button class="chip" data-act="aconis-tag" data-tag="${esc(tag)}"
        aria-label="Remove ${esc(tag)}">${esc(tag)} ×</button>`).join('')}</div>
      <label class="aconis-field"><span>Search tags</span><input type="search" id="aconis-tagSearch" data-aconis="tagSearch"
        placeholder="Tag or description" value="${esc(state.tagSearch)}"></label>
      <label class="aconis-field"><span>Group</span><select id="aconis-group" data-aconis="group">${option('', 'All groups', state.group)}
        ${groups.map(group => option(group, 'Group ' + group, state.group)).join('')}</select></label>
      <div class="aconis-tag-list" id="aconis-tags">${tagList(tags)}</div>
    </section>
    <div class="aconis-charts" id="aconis-charts">${trendCharts(index, tags)}</div>
  </div>`;
}

function alarmResults(index) {
  const { rows } = getAlarms();
  const from = state.alarmFrom || day(index.alarmFirst), to = state.alarmTo || day(index.alarmLast);
  if (from > to) return '<p class="note">Choose an end date on or after the start date.</p>';
  const query = state.alarmSearch.trim().toLowerCase();
  const matches = rows.filter(row => day(row.when) >= from && day(row.when) <= to
    && (!state.severity || row.severity === state.severity) && row.search.includes(query));
  if (!matches.length) {
    state.page = 0;
    return '<p class="note">No alarms or events match these filters.</p>';
  }
  state.page = Math.min(state.page, Math.ceil(matches.length / PAGE_SIZE) - 1);
  const offset = state.page * PAGE_SIZE;
  return `<table class="aconis-alarms">
    <thead><tr><th scope="col" aria-sort="descending">Source time</th><th scope="col">Tag / event</th><th scope="col">Severity</th></tr></thead>
    <tbody>${matches.slice(offset, offset + PAGE_SIZE).map(row => `<tr>
      <td><time datetime="${esc(row.when)}">${esc(day(row.when))}<br>${esc(row.when.slice(11, 19))}</time></td>
      <td><strong>${esc(row.tag || row.type)}</strong>${row.tag && row.type ? ` <span class="small">${esc(row.type)}</span>` : ''}
        ${row.text ? `<div>${esc(row.text)}</div>` : ''}</td>
      <td><span class="aconis-severity${row.severity === 'HEAVY' ? ' severe' : ''}">${esc(row.severity || '—')}</span></td>
    </tr>`).join('')}</tbody></table>
    <div class="row between aconis-pages"><span class="small">${offset + 1}–${Math.min(offset + PAGE_SIZE, matches.length)} of ${matches.length}</span>
      <div class="row"><button class="btn" data-act="aconis-page" data-step="-1"${offset ? '' : ' disabled'}>Previous</button>
      <button class="btn" data-act="aconis-page" data-step="1"${offset + PAGE_SIZE < matches.length ? '' : ' disabled'}>Next</button></div></div>`;
}

function alarmView(index) {
  const { severities } = getAlarms();
  const first = day(index.alarmFirst), last = day(index.alarmLast);
  if (!first) return '<section class="card note">No alarms or events in this import.</section>';
  return `<section class="card aconis-filters">
    ${dateField('alarmFrom', 'From', state.alarmFrom || first, first, last)}
    ${dateField('alarmTo', 'To', state.alarmTo || last, first, last)}
    <label class="aconis-field"><span>Search alarms</span><input type="search" id="aconis-alarmSearch" data-aconis="alarmSearch"
      placeholder="Tag or event text" value="${esc(state.alarmSearch)}"></label>
    <label class="aconis-field"><span>Severity</span><select id="aconis-severity" data-aconis="severity">
      ${option('', 'All severities', state.severity)}${severities.map(value => option(value, value, state.severity)).join('')}</select></label>
  </section>
  <section class="card" id="aconis-alarm-results">${alarmResults(index)}</section>`;
}

function view() {
  const index = db.get(PREFIX + 'hi-hourly-index');
  const header = '<div><h1>ACONIS</h1><div class="sub">Trends and alarms · ACONIS source clock</div></div>';
  if (!index) return header + `<section class="card">Import an hourly ACONIS backup to see trends and alarms.
    <a href="#sync">Open Sync</a></section>`;
  return header + `<div class="tabs aconis-tabs" role="group" aria-label="ACONIS views">
    <button id="aconis-show-trends" data-act="aconis-tab" data-tab="trends" aria-pressed="${state.tab === 'trends'}">Trends</button>
    <button id="aconis-show-alarms" data-act="aconis-tab" data-tab="alarms" aria-pressed="${state.tab === 'alarms'}">Alarms &amp; events</button>
  </div>` + (state.tab === 'trends' ? trends(index) : alarmView(index));
}

export const VIEWS = { aconis: view };

export function onClick(action, el) {
  if (action === 'aconis-tab') {
    state.tab = el.dataset.tab;
    ctx.render();
  } else if (action === 'aconis-tag') {
    const tag = el.dataset.tag;
    if (!selected.delete(tag) && selected.size < 4) selected.add(tag);
    const scroll = document.getElementById('aconis-tags').scrollTop;
    ctx.render();
    document.getElementById('aconis-tags').scrollTop = scroll;
  } else if (action === 'aconis-page') {
    state.page += Number(el.dataset.step);
    document.getElementById('aconis-alarm-results').innerHTML = alarmResults(db.get(PREFIX + 'hi-hourly-index'));
    document.getElementById('aconis-alarm-results').scrollIntoView({ block: 'start' });
  } else return false;
  return true;
}

export function onInput({ target }) {
  const key = target.dataset.aconis;
  if (key !== 'tagSearch' && key !== 'alarmSearch') return false;
  state[key] = target.value;
  const index = db.get(PREFIX + 'hi-hourly-index');
  if (key === 'tagSearch') {
    const list = document.getElementById('aconis-tags');
    list.innerHTML = tagList(getCatalog(index).tags);
    list.scrollTop = 0;
  } else {
    state.page = 0;
    document.getElementById('aconis-alarm-results').innerHTML = alarmResults(index);
  }
  return true;
}

export function onChange({ target }) {
  const key = target.dataset.aconis;
  if (!key) return false;
  if (key === 'tagSearch' || key === 'alarmSearch') return true;
  state[key] = target.value;
  const index = db.get(PREFIX + 'hi-hourly-index');
  if (key === 'group') {
    const list = document.getElementById('aconis-tags');
    list.innerHTML = tagList(getCatalog(index).tags);
    list.scrollTop = 0;
  } else if (key.startsWith('trend')) {
    const panel = document.getElementById('aconis-charts');
    panel.innerHTML = trendCharts(index, getCatalog(index).tags);
    ctx.decorate(panel);
  } else {
    state.page = 0;
    document.getElementById('aconis-alarm-results').innerHTML = alarmResults(index);
  }
  return true;
}
