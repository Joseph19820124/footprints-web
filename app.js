import { analyze, merge, ago, positionAt, colorAt, dayStart, dayOf, addDays, mondayOf, clock, span, length, DAY } from './track.js';
import demo from './demo.js';

const API = 'https://vgvvvyelfojpopguvmcc.supabase.co/functions/v1/footprints-api';
const STYLE = 'https://tiles.openfreemap.org/styles/';
const STORE = 'footprints.session';
const PHONES = 'footprints.phones';
const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};
const today = () => dayOf(Date.now() / 1000);
const dark = matchMedia('(prefers-color-scheme: dark)');
const calm = matchMedia('(prefers-reduced-motion: reduce)');

// ---- API ----
class SignedOut extends Error {}
let session = null;
try { session = JSON.parse(localStorage.getItem(STORE)); } catch { /* storage may be unavailable */ }
function keep(value) {
  session = value;
  try { value ? localStorage.setItem(STORE, JSON.stringify(value)) : localStorage.removeItem(STORE); } catch { /* same */ }
}
async function post(body, token) {
  const res = await fetch(API, {
    method: 'POST', signal: AbortSignal.timeout(30000), body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
  });
  if (res.status === 401) throw new SignedOut();
  if (res.status === 429) throw new Error('尝试太频繁，请稍后再试');
  if (!res.ok) throw new Error(`服务器返回错误 ${res.status}`);
  return res.json();
}
let refreshing = null;
async function call(body) {
  if (!session) throw new SignedOut();
  if (session.expires_at - Date.now() / 1000 < 60) {
    // A refresh token works once, so simultaneous calls share one refresh.
    refreshing ??= post({ action: 'refresh', refresh_token: session.refresh_token }).then(keep).finally(() => { refreshing = null; });
    await refreshing;
  }
  return post(body, session.access_token);
}

// ---- State ----
let isDemo = false, day = today(), track = null, time = 0, playing = 0, request = 0;
const counts = new Map();
// `device` is the one whose track is on screen. Hidden ones stay out of the overview in this browser.
let hidden = [], device = null, data = { devices: [], points: [] };
try { hidden = JSON.parse(localStorage.getItem(PHONES))?.hidden ?? []; } catch { /* storage may be unavailable */ }
let view = 'track'; // or 'family', the overview of everyone
function keepHidden() { try { localStorage.setItem(PHONES, JSON.stringify({ hidden })); } catch { /* same */ } }
const clockTime = () => dayStart(day) + time;

// ---- Map ----
const map = new maplibregl.Map({
  container: 'map', style: STYLE + (dark.matches ? 'dark' : 'positron'), center: [121.472, 31.232], zoom: 12.3,
  attributionControl: { compact: true }, dragRotate: false, pitchWithRotate: false,
});
map.touchZoomRotate.disableRotation();
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
const dot = el('div', {}, el('div', { className: 'dot' }));
const marker = new maplibregl.Marker({ element: dot });
let mapReady = false;
map.once('load', () => document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'));
const collection = features => ({ type: 'FeatureCollection', features });

map.on('style.load', () => {
  for (const layer of map.getStyle().layers) {
    if (layer.type === 'symbol' && JSON.stringify(layer.layout?.['text-field'] ?? '').includes('name')) {
      map.setLayoutProperty(layer.id, 'text-field',
        ['coalesce', ['get', 'name:zh-Hans'], ['get', 'name:zh'], ['get', 'name']]);
      if (dark.matches) map.setPaintProperty(layer.id, 'text-color', '#9a978f');
    }
  }
  const width = k => ['interpolate', ['linear'], ['zoom'], 10, 3 * k, 14, 5.5 * k, 18, 10 * k];
  const round = { 'line-cap': 'round', 'line-join': 'round' };
  // Each step is only metres long. Without tolerance 0 the map drops them all when zoomed out.
  map.addSource('steps', { type: 'geojson', data: collection([]), tolerance: 0 });
  map.addSource('lines', { type: 'geojson', data: collection([]) });
  map.addSource('stays', { type: 'geojson', data: collection([]) });
  map.addLayer({ id: 'casing', type: 'line', source: 'lines', layout: round,
    paint: { 'line-color': dark.matches ? '#0c0c0e' : '#fff', 'line-width': width(1.9) } });
  map.addLayer({ id: 'ahead', type: 'line', source: 'steps', // butt caps: overlapping see-through caps look like beads
   
    paint: { 'line-color': ['get', 'color'], 'line-width': width(1), 'line-opacity': 0.22 } });
  map.addLayer({ id: 'done', type: 'line', source: 'steps', layout: round,
    paint: { 'line-color': ['get', 'color'], 'line-width': width(1) } });
  map.addLayer({ id: 'stays', type: 'circle', source: 'stays', paint: {
    'circle-radius': ['interpolate', ['linear'], ['get', 'minutes'], 5, 6, 60, 9, 480, 14],
    'circle-color': dark.matches ? '#1b1b1f' : '#fff', 'circle-stroke-color': ['get', 'color'], 'circle-stroke-width': 4 } });
  mapReady = true;
  drawTrack();
});
// Load the whole new style: by default MapLibre patches the old one, which drops the track layers
// without firing style.load. iOS flips the scheme back and forth in the background, hence the delay.
let styledDark = dark.matches, restyle = 0;
function loadStyle() {
  styledDark = dark.matches;
  mapReady = false;
  map.setStyle(STYLE + (styledDark ? 'dark' : 'positron'), { diff: false });
}
dark.addEventListener('change', () => {
  clearTimeout(restyle);
  restyle = setTimeout(() => { if (dark.matches !== styledDark) loadStyle(); }, 300);
});
// Phones reclaim graphics memory from background pages, which also loses the track layers.
map.on('webglcontextrestored', loadStyle);

const hourOf = t => (t - dayStart(day)) / 3600;
const xy = p => [p.lon, p.lat];
function drawTrack() {
  if (!mapReady) return;
  const lines = track?.lines ?? [];
  map.getSource('lines').setData(collection(lines.map(l => (
    { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: l.map(xy) } }))));
  map.getSource('steps').setData(collection(lines.flatMap(l => l.slice(1).map((p, i) => ({
    type: 'Feature', properties: { t: p.t, color: colorAt(hourOf(p.t)) },
    geometry: { type: 'LineString', coordinates: [xy(l[i]), xy(p)] } })))));
  map.getSource('stays').setData(collection((track?.items ?? []).filter(i => i.type === 'stay').map(i => ({
    type: 'Feature', properties: { minutes: (i.to - i.from) / 60, color: colorAt(hourOf((i.from + i.to) / 2)) },
    geometry: { type: 'Point', coordinates: xy(i) } }))));
  drawTime();
}
function padding() {
  const h = innerHeight;
  if ($('panel').hidden) return 60;
  return innerWidth <= 760
    ? { top: 50, left: 36, right: 56, bottom: Math.round(h * 0.56) + 32 }
    : { top: 80, bottom: 80, right: 90, left: 392 + 16 + 80 };
}
function fit() {
  if (!track?.frames.length) return;
  const box = new maplibregl.LngLatBounds();
  for (const p of track.frames) box.extend(xy(p));
  map.fitBounds(box, { padding: padding(), maxZoom: 16, duration: calm.matches ? 0 : 900 });
}

// ---- Panel ----
let lastFilter = 0;
function drawTime(force = true) {
  const at = track && positionAt(track.frames, clockTime());
  $('scrub').value = time;
  if (!at) { marker.remove(); $('now').textContent = ''; $('scrub').ariaValueText = ''; return; }
  const color = colorAt(time / 3600);
  dot.style.setProperty('--c', color);
  dot.classList.toggle('live', !isDemo && day === today() && clockTime() >= track.end);
  marker.setLngLat(xy(at)).addTo(map);
  const t = clockTime();
  const item = track.items.find(i => t >= i.from && t <= i.to);
  const state = t < track.start ? '还没有记录' : t > track.end ? '最后的位置'
    : { stay: '停留中', move: '移动中', gap: '没有记录' }[item?.type] ?? '';
  $('now').textContent = `${clock(Math.min(t, dayStart(day) + DAY - 1))}  ${state}`;
  $('scrub').ariaValueText = $('now').textContent;
  // Filtering makes the map rebuild its lines, so limit how often playback does it.
  if (mapReady && (force || performance.now() - lastFilter > 60)) {
    lastFilter = performance.now();
    map.setFilter('done', ['<=', ['get', 't'], t]);
  }
}
function drawPanel() {
  const [n, unit] = length(track?.distance ?? 0);
  $('km').textContent = track ? n : '–';
  $('unit').textContent = track ? unit : '';
  const items = track?.items ?? [];
  const stays = items.filter(i => i.type === 'stay');
  const moving = items.filter(i => i.type === 'move').reduce((s, i) => s + i.to - i.from, 0);
  $('facts').textContent = !track ? '' : track.start == null ? (track.count ? `有 ${track.count} 个记录，但定位精度太低（超过 100 米），请打开手机的“精确位置”` : '这一天没有位置记录')
    : [`${clock(track.start)} 至 ${clock(track.end)}`, stays.length && `停留 ${stays.length} 处`, moving && `移动 ${span(moving)}`].filter(Boolean).join('，');
  $('play').disabled = $('scrub').disabled = !track?.frames.length;
  $('bands').replaceChildren(...items.filter(i => i.type !== 'gap').map(i => {
    const a = i.from - dayStart(day), b = i.to - dayStart(day);
    const band = el('i', { className: i.type });
    band.style.left = `${a / DAY * 100}%`;
    band.style.width = `${(b - a) / DAY * 100}%`;
    const stops = Array.from({ length: 9 }, (_, k) => colorAt((a + (b - a) * k / 8) / 3600));
    band.style.background = `linear-gradient(90deg,${stops})`;
    return band;
  }));
  $('list').hidden = !items.length;
  $('list').replaceChildren(...items.map(i => {
    // Today's last stay may still be going on: say how far the data reaches.
    const open = !isDemo && day === today() && i === items.at(-1);
    const text = i.type === 'stay' ? (open ? `已停留 ${span(i.to - i.from)}，截至 ${clock(i.to)}` : `停留 ${span(i.to - i.from)}`)
      : i.type === 'move' ? `移动 ${length(i.distance).join(' ')}，${span(i.to - i.from)}` : `${span(i.to - i.from)}没有记录`;
    const button = el('button', { onclick: () => focusItem(i) },
      el('time', { textContent: clock(i.from) }), el('span', { className: 'rail' }), el('span', { className: 'what', textContent: text }));
    const li = el('li', { className: i.type }, button);
    li.style.setProperty('--c', colorAt(hourOf((i.from + i.to) / 2)));
    return li;
  }));
}
function focusItem(item) {
  stop();
  time = (item.type === 'move' ? item.to : item.from) - dayStart(day);
  drawTime();
  if (item.type === 'stay') map.flyTo({ center: xy(item), zoom: 15.5, padding: padding(), duration: calm.matches ? 0 : 900 });
  else if (item.type === 'move') {
    const box = new maplibregl.LngLatBounds();
    for (const p of item.points) box.extend(xy(p));
    map.fitBounds(box, { padding: padding(), maxZoom: 16, duration: calm.matches ? 0 : 900 });
  }
}
function drawWeek() {
  const monday = mondayOf(day), days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const [y, m] = day.split('-').map(Number);
  $('month').textContent = `${y}年${m}月`;
  $('next').disabled = addDays(monday, 7) > today();
  $('today').hidden = isDemo || day === today();
  $('prev').disabled = isDemo;
  $('week').replaceChildren(...days.map((d, i) => {
    const has = isDemo ? d === day : counts.get(d) > 0;
    const button = el('button', { disabled: d > today() || (isDemo && d !== day), onclick: () => open(d) },
      el('small', { textContent: '一二三四五六日'[i] }), el('b', { textContent: Number(d.slice(8)) }), el('i', { className: has ? 'has' : '' }));
    button.ariaPressed = String(d === day);
    button.ariaLabel = `${Number(d.slice(5, 7))}月${Number(d.slice(8))}日，${has ? '有记录' : '没有记录'}`;
    return button;
  }));
}

// ---- Family overview ----
const LATE = 30 * 60; // seconds without a report before someone is marked
const FACES = ['#c9482a', '#1f8a70', '#2c6fbb', '#8c50c2', '#b8790f', '#c23d78', '#4a7a2b', '#5a5fc7'];
let people = [], pins = [], managing = false;
const nameOf = id => id || '未命名设备';
const initial = id => [...nameOf(id)][0].toUpperCase();
// Colours go by name order, so no two of the first eight devices share one.
const faceOf = id => FACES[people.map(p => p.id).sort().indexOf(id) % FACES.length];

function setView(next) {
  view = next;
  $('panel').dataset.view = next;
  $('back').hidden = isDemo || next === 'family';
  $('title').textContent = isDemo ? '足迹' : next === 'family' ? '家人' : nameOf(device);
  $('panel').scrollTop = 0;
  if (next !== 'family') { managing = false; dropPins(); }
}
function dropPins() { for (const p of pins) { p.spot.remove(); p.label.remove(); } pins = []; }
function openPerson(id) { device = id; counts.clear(); setView('track'); open(today()); }

function drawFamily() {
  const now = Date.now() / 1000;
  const shown = people.filter(p => !hidden.includes(p.id));
  $('people').replaceChildren(...(managing ? people : shown).map(p => {
    const off = hidden.includes(p.id), late = now - p.seen > LATE;
    const vague = !(p.accuracy >= 0 && p.accuracy <= 100);
    const known = p.battery > 0 && p.battery <= 1, level = Math.round(p.battery * 100);
    const button = el('button', { className: 'person', onclick: () => openPerson(p.id) },
      el('span', { className: 'face', textContent: initial(p.id) }),
      el('span', {}, el('strong', { textContent: nameOf(p.id) }),
        el('small', { textContent: `${ago(p.seen, now)}更新${p.accuracy == null ? '，精度未知' : vague ? '，位置不准' : ''}` })),
      el('span', { className: `power${known && level <= 20 ? ' low' : ''}`, textContent: known ? `电量 ${level}%` : '' }));
    const li = el('li', { className: [late && 'late', off && 'off'].filter(Boolean).join(' ') }, button);
    li.style.setProperty('--c', faceOf(p.id));
    if (managing) li.append(el('button', { className: 'toggle', textContent: off ? '显示' : '隐藏', ariaLabel: `${off ? '显示' : '隐藏'}${nameOf(p.id)}`, onclick: () => {
      hidden = off ? hidden.filter(h => h !== p.id) : [...hidden, p.id];
      keepHidden();
      drawFamily();
    } }));
    return li;
  }));
  $('manage').hidden = !people.length;
  $('manage').textContent = managing ? '完成' : hidden.length ? `管理设备（已隐藏 ${people.length - shown.length} 台）` : '管理设备';
  $('message').textContent = people.length ? '' : '还没有设备上报位置';
  dropPins();
  pins = shown.map(p => {
    const label = el('div', { className: `pin${now - p.seen > LATE ? ' late' : ''}`, onclick: () => openPerson(p.id) },
      el('b', { textContent: initial(p.id) }), nameOf(p.id));
    const spot = el('div', { className: 'spot' });
    for (const node of [label, spot]) node.style.setProperty('--c', faceOf(p.id));
    // MapLibre owns the marker element's transform, so the label moves inside a wrapper.
    return { label: new maplibregl.Marker({ element: el('div', {}, label), anchor: 'bottom', offset: [0, -12] }).setLngLat(xy(p)).addTo(map),
      spot: new maplibregl.Marker({ element: spot }).setLngLat(xy(p)).addTo(map), node: label, at: xy(p) };
  });
  spreadPins();
}
// People at the same place would cover each other, so their labels are stacked.
function spreadPins() {
  const placed = [];
  for (const pin of pins) {
    const { x, y } = map.project(pin.at), w = pin.node.offsetWidth;
    let top = y;
    while (placed.some(b => Math.abs(b.x - x) < (b.w + w) / 2 + 4 && Math.abs(b.y - top) < 38)) top -= 38;
    placed.push({ x, y: top, w });
    pin.node.style.setProperty('--lift', `${top - y}px`);
  }
}
map.on('zoom', spreadPins);

async function openFamily({ quiet = false } = {}) {
  if (!quiet) {
    stop();
    track = null;
    data = { devices: [], points: [] };
    setView('family');
    drawPanel();
    drawTrack();
    drawFamily();
    $('message').textContent = people.length ? '' : '正在读取…';
  }
  const id = ++request;
  try {
    const { devices } = await call({ action: 'latest' });
    if (id !== request) return;
    people = devices.sort((a, b) => b.seen - a.seen);
    drawFamily();
    showFresh();
    if (!quiet) fitFamily();
  } catch (error) {
    if (id !== request) return;
    if (error instanceof SignedOut) { leave('登录已失效，请重新登录'); return; }
    showFresh(true);
    if (!people.length) $('message').textContent = '读取失败，正在重试';
  }
}
function fitFamily() {
  if (!pins.length) return;
  const box = new maplibregl.LngLatBounds();
  for (const p of pins) box.extend(p.at);
  const pad = padding();
  map.fitBounds(box, { padding: { ...pad, top: pad.top + 60, left: pad.left + 40, right: pad.right + 40 }, maxZoom: 15, duration: calm.matches ? 0 : 900 });
}

// ---- Loading ----
function show(rows, { refit }) {
  const atEnd = !track || track.end == null || clockTime() >= track.end;
  track = analyze(rows);
  if (refit || atEnd) time = track.end == null ? 0 : Math.min(DAY, track.end - dayStart(day));
  drawPanel();
  drawTrack();
  if (refit) fit();
}
const CHECK_EVERY = 30000; // phones upload about every five minutes, so this adds little delay
const RELOAD_EVERY = 15 * 60000;
let loadedAt = 0, checking = false, following = today();
function showFresh(failed = false) {
  $('fresh').hidden = isDemo || (view === 'track' && day !== today());
  $('fresh').classList.toggle('failed', failed);
  $('fresh').textContent = failed ? '更新失败，正在重试' : '自动更新';
}
function receive(latest, quiet) {
  data = latest;
  counts.set(day, data.points.length);
  show(data.points, { refit: !quiet });
  drawWeek();
}
// Asks only for points stored since the last answer, which is usually an empty reply.
async function check() {
  if (!watching() || playing || checking) return;
  if (view === 'family') { openFamily({ quiet: true }); return; }
  if (day !== today()) { if (day === following) { following = today(); open(following); } return; } // midnight passed
  following = day;
  if (!data.last || Date.now() - loadedAt > RELOAD_EVERY) { open(day, { quiet: true }); return; }
  checking = true;
  const id = request;
  try {
    const extra = await call({ action: 'points', day, device, after: data.last });
    if (id !== request) return;
    if (extra.points.length && !playing) receive(merge(data, extra), true);
    showFresh();
  } catch (error) {
    if (id !== request) return;
    if (error instanceof SignedOut) leave('登录已失效，请重新登录'); else showFresh(true);
  } finally { checking = false; }
}
async function open(next, { quiet = false } = {}) {
  if (!quiet) { stop(); day = next; track = null; data = { devices: [], points: [] }; $('message').textContent = '正在读取…'; drawPanel(); drawTrack(); }
  drawWeek();
  if (isDemo) return;
  const id = ++request;
  const week = Array.from({ length: 7 }, (_, i) => addDays(mondayOf(next), i)).filter(d => d <= today());
  try {
    const [latest, totals] = await Promise.all([call({ action: 'points', day: next, device }), call({ action: 'counts', days: week, device })]);
    if (id !== request) return;
    week.forEach((d, i) => counts.set(d, totals.counts[i]));
    $('message').textContent = '';
    loadedAt = Date.now();
    receive(latest, quiet);
    showFresh();
  } catch (error) {
    if (id !== request) return;
    if (error instanceof SignedOut) { leave('登录已失效，请重新登录'); return; }
    if (quiet) { showFresh(true); return; }
    $('fresh').hidden = true;
    $('message').textContent = `读取失败：${error.name === 'TypeError' || error.name === 'TimeoutError' ? '网络连接有问题' : error.message}`;
  }
}
const watching = () => !isDemo && session && !$('panel').hidden && !document.hidden;
setInterval(check, CHECK_EVERY);
document.addEventListener('visibilitychange', check);

// ---- Playback: every stay takes half a second, all moves together fourteen ----
function stop() { cancelAnimationFrame(playing); playing = 0; $('play').classList.remove('playing'); $('play').ariaLabel = '播放这一天'; }
function play() {
  if (!track?.frames.length) return;
  if (clockTime() >= track.end) time = track.start - dayStart(day);
  const moving = track.items.filter(i => i.type === 'move').reduce((s, i) => s + i.to - i.from, 0) || 1;
  $('play').classList.add('playing');
  $('play').ariaLabel = '暂停';
  let before = performance.now();
  const tick = stamp => {
    const passed = Math.max(0, Math.min(0.1, (stamp - before) / 1000));
    before = stamp;
    const t = clockTime(), item = track.items.find(i => t >= i.from && t < i.to);
    time += passed * (item?.type === 'move' ? moving / 14 : (item ? item.to - item.from : 600) * 2);
    if (clockTime() >= track.end) { time = track.end - dayStart(day); stop(); drawTime(); return; }
    drawTime(false);
    playing = requestAnimationFrame(tick);
  };
  playing = requestAnimationFrame(tick);
}

// ---- Screens ----
function enter() {
  document.body.classList.remove('booting');
  $('login').hidden = true;
  $('panel').hidden = false;
  $('badge').hidden = !isDemo;
  $('fresh').hidden = true;
  $('exit').textContent = isDemo ? '登录' : '退出登录';
}
function showDemo() {
  const start = dayStart(day);
  show(demo.map(([s, lat, lon]) => [start + s, lat, lon, 8]), { refit: true });
  drawWeek();
  $('message').textContent = '';
}
function leave(reason = '') {
  stop();
  request++;
  keep(null);
  counts.clear();
  device = null;
  data = { devices: [], points: [] };
  people = [];
  setView('track');
  isDemo = true;
  day = addDays(today(), -1);
  $('panel').hidden = true;
  $('login').hidden = false;
  $('loginError').textContent = reason;
  showDemo(); // The sample day is the backdrop of the sign-in form.
}
$('login').onsubmit = async event => {
  event.preventDefault();
  $('submit').disabled = true;
  $('loginError').textContent = '';
  try {
    keep(await post({ action: 'login', email: $('email').value.trim(), password: $('password').value }));
    $('password').value = '';
    isDemo = false;
    enter();
    openFamily();
  } catch (error) {
    $('loginError').textContent = error instanceof SignedOut ? '邮箱或密码不正确'
      : error.name === 'TypeError' || error.name === 'TimeoutError' ? '网络连接有问题，请重试' : error.message;
  }
  $('submit').disabled = false;
};
$('sample').onclick = () => { isDemo = true; setView('track'); enter(); showDemo(); };
$('back').onclick = () => openFamily();
$('manage').onclick = () => { managing = !managing; drawFamily(); };
$('exit').onclick = () => leave();
$('prev').onclick = () => open(addDays(day, -7));
$('next').onclick = () => { const d = addDays(day, 7); open(d > today() ? today() : d); };
$('today').onclick = () => open(today());
$('play').onclick = () => (playing ? stop() : play());
$('scrub').oninput = event => { stop(); time = Number(event.target.value); drawTime(); };

if (session) { enter(); openFamily(); } else leave();
