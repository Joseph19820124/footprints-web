// Turns one day of raw positions into lines, stays and moves. No DOM access here.
export const DAY = 86400;
const STAY_RADIUS = 60; // metres
const STAY_SECONDS = 300;
const GAP_SECONDS = 600; // a gap must be this long and this far to count as an interruption
const GAP_METERS = 500;
const MIN_MOVE = 10;

const rad = Math.PI / 180;
export function distance(a, b) {
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lon - a.lon) * rad / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function findStays(points) {
  const out = [];
  let i = 0;
  while (i < points.length) {
    let { lat, lon } = points[i], j = i;
    while (j + 1 < points.length && distance({ lat, lon }, points[j + 1]) < STAY_RADIUS) {
      j++;
      lat += (points[j].lat - lat) / (j - i + 1);
      lon += (points[j].lon - lon) / (j - i + 1);
    }
    const next = points[j + 1];
    // The phone sends nothing while it is still, so silence before a nearby point is a stay too.
    const quiet = next && next.t - points[j].t > STAY_SECONDS && distance(points[j], next) < GAP_METERS;
    const to = quiet ? next.t : points[j].t;
    if (to - points[i].t < STAY_SECONDS) { out.push(points[i++]); continue; }
    const last = out.at(-1);
    if (last?.stay && distance(last, { lat, lon }) < STAY_RADIUS * 2) last.to = to;
    else out.push({ stay: true, from: points[i].t, to, lat, lon });
    i = j + 1;
  }
  return out;
}

// rows: [seconds since epoch, lat, lon, accuracy], ordered by time
export function analyze(rows) {
  const points = rows
    .filter(r => r[3] == null || (r[3] >= 0 && r[3] <= 100))
    .map(([t, lat, lon]) => ({ t, lat, lon }));
  const items = [], lines = [];
  let last = null, move = null;
  const add = p => {
    const step = distance(move.points.at(-1), p);
    if (step >= MIN_MOVE) { move.points.push(p); move.distance += step; }
    move.to = p.t;
  };
  const begin = p => { move = { type: 'move', from: p.t, to: p.t, distance: 0, points: [p] }; };
  const close = () => {
    if (move && move.points.length > 1) { lines.push(move.points); items.push(move); }
    move = null;
  };
  for (const node of findStays(points)) {
    const at = { t: node.stay ? node.from : node.t, lat: node.lat, lon: node.lon };
    if (last && at.t - last.t > GAP_SECONDS && distance(last, at) > GAP_METERS) {
      close();
      items.push({ type: 'gap', from: last.t, to: at.t });
      last = null;
    }
    if (last && !move) begin(last);
    if (move) add(at); else begin(at);
    last = at;
    if (node.stay) {
      close();
      items.push({ type: 'stay', from: node.from, to: node.to, lat: node.lat, lon: node.lon });
      last = { ...at, t: node.to };
    }
  }
  close();
  const frames = items.flatMap(i => i.type === 'move' ? i.points
    : i.type === 'stay' ? [{ t: i.from, lat: i.lat, lon: i.lon }, { t: i.to, lat: i.lat, lon: i.lon }] : []);
  if (!frames.length && points.length) frames.push(points[0]);
  return {
    items, lines, frames, count: rows.length,
    start: points[0]?.t ?? null, end: points.at(-1)?.t ?? null,
    distance: items.reduce((sum, i) => sum + (i.distance ?? 0), 0),
  };
}

// Adds newly stored points to a day. They can be older than the ones already there.
export function merge(data, extra) {
  const devices = [...data.devices];
  const index = extra.devices.map(d => { if (!devices.includes(d)) devices.push(d); return devices.indexOf(d); });
  const points = [...data.points, ...extra.points.map(p => [...p.slice(0, 4), index[p[4]]])].sort((a, b) => a[0] - b[0]);
  return { devices, points, last: extra.last };
}

// How long ago something was, in words.
export function ago(seconds, now) {
  const m = Math.floor((now - seconds) / 60);
  if (m < 1) return '刚刚';
  if (m < 60) return `${m} 分钟前`;
  if (m < 24 * 60) return `${Math.floor(m / 60)} 小时前`;
  return `${Math.floor(m / 1440)} 天前`;
}

export function positionAt(frames, t) {
  if (!frames.length) return null;
  let lo = 0, hi = frames.length - 1;
  if (t <= frames[0].t) return frames[0];
  if (t >= frames[hi].t) return frames[hi];
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (frames[mid].t <= t) lo = mid; else hi = mid; }
  const a = frames[lo], b = frames[hi], k = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t);
  return { t, lat: a.lat + (b.lat - a.lat) * k, lon: a.lon + (b.lon - a.lon) * k };
}

// The colour of the sky, roughly, for each hour.
const SKY = [[0, 0x4a4fb5], [5, 0x7b5bc6], [7, 0xef7d52], [10, 0xe5a11a], [13, 0x25a08a],
  [16, 0x2c8bd0], [18.5, 0xe4536c], [21, 0x8c50c2], [24, 0x4a4fb5]];
export function colorAt(hour) {
  const h = Math.min(24, Math.max(0, hour));
  const i = Math.max(1, SKY.findIndex(s => s[0] >= h));
  const [h0, a] = SKY[i - 1], [h1, b] = SKY[i], k = (h - h0) / (h1 - h0);
  const mix = s => Math.round(((a >> s) & 255) * (1 - k) + ((b >> s) & 255) * k);
  return `rgb(${mix(16)},${mix(8)},${mix(0)})`;
}

// Days are Asia/Shanghai calendar days, written yyyy-mm-dd. China has no daylight saving time.
export const dayStart = day => Date.parse(`${day}T00:00:00+08:00`) / 1000;
export const dayOf = seconds => new Date((seconds + 8 * 3600) * 1000).toISOString().slice(0, 10);
export const addDays = (day, n) => dayOf(dayStart(day) + n * DAY);
export const mondayOf = day => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

export const clock = seconds => new Date((seconds + 8 * 3600) * 1000).toISOString().slice(11, 16);
export function span(seconds) {
  const m = Math.max(1, Math.round(seconds / 60));
  return m < 60 ? `${m} 分钟` : `${Math.floor(m / 60)} 小时${m % 60 ? ` ${m % 60} 分` : ''}`;
}
export const length = m => m < 1000 ? [String(Math.round(m)), '米'] : [(m / 1000).toFixed(1), '公里'];
