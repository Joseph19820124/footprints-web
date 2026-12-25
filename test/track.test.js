import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, merge, pickDevice, positionAt, colorAt, dayStart, dayOf, addDays, mondayOf, clock, span, length } from '../track.js';

const T = dayStart('2026-12-25') + 9 * 3600;
const at = (s, m, acc = 5) => [T + s, 31.23 + m / 111194.9, 121.47, acc];
const kinds = r => r.items.map(i => i.type);

test('jitter in one place is one stay with no distance', () => {
  const r = analyze(Array.from({ length: 900 }, (_, i) => at(i, i % 2 ? 12 : -12)));
  assert.deepEqual(kinds(r), ['stay']);
  assert.equal(r.distance, 0);
});
test('stay, walk, stay', () => {
  const rows = [];
  for (let s = 0; s <= 600; s += 10) rows.push(at(s, 0));
  for (let s = 610; s <= 1600; s += 10) rows.push(at(s, (s - 600) * 1.4));
  for (let s = 1610; s <= 2400; s += 10) rows.push(at(s, 1400));
  const r = analyze(rows);
  assert.deepEqual(kinds(r), ['stay', 'move', 'stay']);
  assert.ok(Math.abs(r.distance - 1400) < 60, String(r.distance));
  assert.equal(r.lines.length, 1);
});
test('silence before a nearby point is a stay', () => {
  const r = analyze([at(0, 0), at(7200, 200), at(7260, 300)]);
  assert.equal(r.items[0].type, 'stay');
  assert.equal(r.items[0].to - r.items[0].from, 7200);
});
test('silence before a far point is a gap, not distance', () => {
  const r = analyze([at(0, 0), at(60, 100), at(7200, 9000), at(7260, 9100)]);
  assert.deepEqual(kinds(r), ['move', 'gap', 'move']);
  assert.ok(Math.abs(r.distance - 200) < 1);
  assert.equal(r.lines.length, 2);
});
test('drops inaccurate points; empty and single-point days work', () => {
  const r = analyze([at(0, 0), at(1, 5000, 900), at(2, 5000, -1), at(60, 100)]);
  assert.ok(Math.abs(r.distance - 100) < 1);
  assert.equal(r.count, 4);
  assert.equal(analyze([]).start, null);
  assert.equal(analyze([at(0, 0)]).frames.length, 1);
});
test('interpolates positions', () => {
  const f = [{ t: 0, lat: 0, lon: 0 }, { t: 10, lat: 1, lon: 2 }];
  assert.deepEqual(positionAt(f, 5), { t: 5, lat: 0.5, lon: 1 });
  assert.equal(positionAt(f, 99), f[1]);
  assert.equal(positionAt([], 1), null);
});
test('Shanghai days, weeks and formats', () => {
  assert.equal(dayOf(Date.parse('2026-12-24T16:00:00Z') / 1000), '2026-12-25');
  assert.equal(dayOf(Date.parse('2026-12-24T15:59:59Z') / 1000), '2026-12-24');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(mondayOf('2026-12-27'), '2026-12-21');
  assert.equal(mondayOf('2026-12-21'), '2026-12-21');
  assert.equal(clock(T), '09:00');
  assert.equal(span(3600), '1 小时');
  assert.equal(span(5400), '1 小时 30 分');
  assert.deepEqual(length(12345), ['12.3', '公里']);
  for (const h of [0, 5, 12.3, 24]) assert.match(colorAt(h), /^rgb\(\d+,\d+,\d+\)$/);
});
test('picks the phone to show', () => {
  const pts = [[1, 0, 0, 5, 0], [2, 0, 0, 5, 1]];
  assert.equal(pickDevice(['a', 'b'], pts, 'a'), 'a');
  assert.equal(pickDevice(['a', 'b'], pts, 'old'), 'b');
  assert.equal(pickDevice(['a', 'b'], pts, null), 'b');
  assert.equal(pickDevice([], [], 'old'), 'old');
  assert.equal(pickDevice([], [], null), null);
});
test('merges late and new points by time', () => {
  const day = { devices: ['a'], points: [[10, 0, 0, 5, 0], [30, 0, 0, 5, 0]], last: 2 };
  const all = merge(day, { devices: ['b', 'a'], points: [[20, 0, 0, 5, 0], [40, 0, 0, 5, 1]], last: 4 });
  assert.deepEqual(all.devices, ['a', 'b']);
  assert.deepEqual(all.points.map(p => [p[0], p[4]]), [[10, 0], [20, 1], [30, 0], [40, 0]]);
  assert.equal(all.last, 4);
});
