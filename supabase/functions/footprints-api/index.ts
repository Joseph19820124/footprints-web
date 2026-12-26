// Backend for the footprints page. Signs the owner in and reads location_points as that user, so
// row level security decides what is visible. The project's API key stays here, not in the page.
const BASE = Deno.env.get('SUPABASE_URL')!;
const KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const PAGE = 1000; // row cap of the Supabase API
const cors = {
  'Access-Control-Allow-Origin': '*', // safe: there are no cookies, every call carries its own token
  'Access-Control-Allow-Headers': 'authorization, content-type',
  'Access-Control-Max-Age': '86400',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
class Failure extends Error { constructor(public status: number, message: string) { super(message); } }

async function token(grant: string, body: unknown) {
  const res = await fetch(`${BASE}/auth/v1/token?grant_type=${grant}`, {
    method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if ([400, 401, 403].includes(res.status)) throw new Failure(401, 'rejected');
  if (res.status === 429) throw new Failure(429, 'too many attempts');
  if (!res.ok) throw new Failure(502, 'auth unavailable');
  const s = await res.json();
  return { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at };
}

async function rows(auth: string, day: string, device: string | null, offset: number, limit: number, count: boolean, after = 0) {
  const from = Date.parse(`${day}T00:00:00+08:00`);
  const q = new URLSearchParams({ select: 'id,ts,lat,lon,accuracy,device_id', order: 'ts,id', offset: `${offset}`, limit: `${limit}` });
  q.append('ts', `gte.${new Date(from).toISOString()}`);
  q.append('ts', `lt.${new Date(from + 86400000).toISOString()}`);
  if (device !== null) q.append('device_id', `eq.${device}`);
  if (after) q.append('id', `gt.${after}`);
  const res = await fetch(`${BASE}/rest/v1/location_points?${q}`, {
    headers: { apikey: KEY, Authorization: auth, ...(count ? { Prefer: 'count=exact' } : {}) },
  });
  if (res.status === 401) throw new Failure(401, 'signed out');
  if (!res.ok) { console.error(res.status, await res.text()); throw new Failure(502, 'database error'); }
  const list = (await res.json()) as { id: number; ts: string; lat: number; lon: number; accuracy: number | null; device_id: string }[];
  return {
    total: Number(res.headers.get('content-range')?.split('/')[1]) || 0,
    list: list.map(r => [Math.round(Date.parse(r.ts) / 1000), r.lat, r.lon, r.accuracy, r.device_id, r.id] as const),
  };
}

async function latest(auth: string) {
  const res = await fetch(`${BASE}/rest/v1/location_latest?select=*`, { headers: { apikey: KEY, Authorization: auth } });
  if (res.status === 401) throw new Failure(401, 'signed out');
  if (!res.ok) { console.error(res.status, await res.text()); throw new Failure(502, 'database error'); }
  const seconds = (text: string) => Math.round(Date.parse(text) / 1000);
  return (await res.json()).map((r: any) => ({
    id: r.device_id, seen: seconds(r.seen_at), at: seconds(r.located_at), lat: r.lat, lon: r.lon,
    accuracy: r.accuracy, battery: r.battery_level,
  }));
}

const isDay = (v: unknown): v is string =>
  typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

async function handle(req: Request) {
  const body = await req.json().catch(() => { throw new Failure(400, 'bad json'); });
  switch (body?.action) {
    case 'login':
      if (typeof body.email !== 'string' || typeof body.password !== 'string') throw new Failure(400, 'bad request');
      return token('password', { email: body.email, password: body.password });
    case 'refresh':
      if (typeof body.refresh_token !== 'string') throw new Failure(400, 'bad request');
      return token('refresh_token', { refresh_token: body.refresh_token });
  }
  const auth = req.headers.get('authorization') ?? '';
  if (!/^Bearer \S+$/.test(auth)) throw new Failure(401, 'signed out');
  if (body?.action === 'latest') return { devices: await latest(auth) };
  // Without a device, all of them.
  const device = typeof body?.device === 'string' ? body.device : null;
  if (body?.action === 'points' && isDay(body.day)) {
    // With `after`, only points stored since that id. Late uploads count as new, whatever their time.
    const after = Number.isSafeInteger(body.after) && body.after > 0 ? body.after : 0;
    const first = await rows(auth, body.day, device, 0, PAGE, true, after);
    const pages = [first.list];
    const offsets: number[] = [];
    for (let o = PAGE; o < first.total; o += PAGE) offsets.push(o);
    while (offsets.length) {
      pages.push(...await Promise.all(offsets.splice(0, 8).map(async o => (await rows(auth, body.day, device, o, PAGE, false, after)).list)));
    }
    // Each point ends with an index into devices, which is shorter than repeating the name.
    const devices: string[] = [];
    let last = after;
    const points = pages.flat().map(([t, lat, lon, accuracy, device, id]) => {
      last = Math.max(last, id);
      if (!devices.includes(device)) devices.push(device);
      return [t, lat, lon, accuracy, devices.indexOf(device)];
    });
    return { devices, points, last };
  }
  if (body?.action === 'counts' && Array.isArray(body.days) && body.days.length <= 7 && body.days.every(isDay)) {
    const totals = await Promise.all(body.days.map(async (d: string) => (await rows(auth, d, device, 0, 1, true)).total));
    return { counts: totals };
  }
  throw new Failure(400, 'bad request');
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  try { return json(await handle(req)); } catch (e) {
    if (e instanceof Failure) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: 'server error' }, 500);
  }
});
