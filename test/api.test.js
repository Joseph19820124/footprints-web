import test from 'node:test';
import assert from 'node:assert/strict';

// Runs the edge function with a fake Deno and a fake Supabase.
let handler;
globalThis.Deno = { env: { get: k => ({ SUPABASE_URL: 'https://x.test', SUPABASE_ANON_KEY: 'k' })[k] }, serve: h => { handler = h; } };
const T0 = Date.parse('2026-12-24T16:00:00Z');
const all = Array.from({ length: 2300 }, (_, i) => ({ id: i + 1, ts: new Date(T0 + i * 1000).toISOString(), lat: 31, lon: 121, accuracy: null, device_id: i % 2 ? 'B' : 'A' }));
globalThis.fetch = async (url, init) => {
  if (String(url).includes('/location_latest')) {
    return new Response(JSON.stringify([{ device_id: '妈妈', seen_at: '2026-12-26T04:00:00.5+00:00', located_at: '2026-12-26T03:00:00+00:00', lat: 31, lon: 121, accuracy: 9, battery_level: 0.5 }]));
  }
  const q = new URL(url).searchParams, o = Number(q.get('offset'));
  assert.deepEqual(q.getAll('ts'), ['gte.2026-12-24T16:00:00.000Z', 'lt.2026-12-25T16:00:00.000Z']);
  assert.equal(init.headers.Authorization, 'Bearer t');
  const only = q.get('device_id')?.slice(3);
  const list = all.filter(r => (only == null || r.device_id === only) && r.id > Number(q.get('id')?.slice(3) ?? 0));
  return new Response(JSON.stringify(list.slice(o, o + Number(q.get('limit')))), { headers: { 'content-range': `0-0/${list.length}` } });
};
await import('../supabase/functions/footprints-api/index.ts');
const post = async (body, auth = 'Bearer t') => {
  const res = await handler(new Request('https://f.test', { method: 'POST', body: JSON.stringify(body), headers: { authorization: auth } }));
  return [res.status, await res.json()];
};

test('returns every page in order with the phone of each point', async () => {
  const [status, body] = await post({ action: 'points', day: '2026-12-25' });
  assert.equal(status, 200);
  assert.deepEqual(body.devices, ['A', 'B']);
  assert.equal(body.points.length, 2300);
  assert.deepEqual(body.points[2299], [T0 / 1000 + 2299, 31, 121, null, 1]);
});
test('returns only what was stored after an id', async () => {
  const [, some] = await post({ action: 'points', day: '2026-12-25', after: 2298 });
  assert.deepEqual([some.points.length, some.last], [2, 2300]);
  assert.deepEqual((await post({ action: 'points', day: '2026-12-25', after: 2300 }))[1], { devices: [], points: [], last: 2300 });
});
test('can be limited to one device', async () => {
  const [, body] = await post({ action: 'points', day: '2026-12-25', device: 'B' });
  assert.deepEqual([body.devices, body.points.length], [['B'], 1150]);
  assert.deepEqual((await post({ action: 'counts', days: ['2026-12-25'], device: '' }))[1], { counts: [0] });
});
test('lists the latest position of each device', async () => {
  const at = Date.parse('2026-12-26T04:00:00Z') / 1000;
  const [, body] = await post({ action: 'latest' });
  assert.deepEqual(body.devices, [{ id: '妈妈', seen: at + 1, at: at - 3600, lat: 31, lon: 121, accuracy: 9, battery: 0.5 }]);
  assert.equal((await post({ action: 'latest' }, ''))[0], 401);
});
test('counts days and rejects bad calls', async () => {
  assert.deepEqual(await post({ action: 'counts', days: ['2026-12-25'] }), [200, { counts: [2300] }]);
  assert.equal((await post({ action: 'points', day: 'x' }))[0], 400);
  assert.equal((await post({ action: 'points', day: '2026-12-25' }, ''))[0], 401);
});
