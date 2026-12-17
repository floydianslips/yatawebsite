/**
 * The site's own BoostBox-style store, for the SHOW'S OWN invoice leg
 * (2026-12-17, Josh: "can boostbox be integrated into the site?").
 *
 * An invoice boost reaches the show's Helipad as "Lightning Invoice", no
 * podcast, unless its memo carries `rss::payment::boost <url>`: Helipad then
 * HEADs the url and reads the boost from an `x-rss-payment` header
 * (Podcastindex-org/helipad src/metadata.rs#fetch_rss_payment_url). tardbox.com
 * (/api/boostbox) needs an API key the site does not have, so this stores the
 * record in KV and serves it from this site: functions/boostagram/[id].js.
 *
 * ⚠️ HELIPAD FETCHES ONLY FROM ALLOWED HOSTS. Its built-in list is fountain.fm,
 * castamatic.com and tardbox.com; `youarethealgo.com` must be added to the
 * podcaster's own Helipad setting ("metadata whitelist"), with fetch metadata
 * on. That suits the show's own leg, whose Helipad is ours, and no other: the
 * external path keeps /api/boostbox.
 *
 * Same record rules as /api/boostbox (buildRecord: an allowlist of fields,
 * control characters stripped, 512 chars a string, amounts bounded) and the
 * same rate limit, in the same KV namespace. Records live under `rsspay:` with
 * a year's expiry; the id is 128 random bits. Fails closed with no KV: the
 * caller drops the link and the leg pays as before.
 */
import { buildRecord, overRateLimit } from './boostbox.js';

const REQUEST_MAX_BYTES = 16 * 1024;
const RECORD_TTL_SECS = 365 * 24 * 60 * 60;
export const RECORD_PREFIX = 'rsspay:';
export const ID_RE = /^[0-9a-f]{32}$/;

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export function recordKv(env) {
  const kv = env?.BOOST_META || env?.SIGN_RATELIMIT;
  return kv && typeof kv.get === 'function' && typeof kv.put === 'function' ? kv : null;
}

function newId() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export async function onRequestPost({ request, env }) {
  const kv = recordKv(env);
  if (!kv) return json({ error: 'boost metadata storage not configured' }, 503);

  const ip = request.headers.get('CF-Connecting-IP') || '0.0.0.0';
  if (await overRateLimit(kv, ip)) return json({ error: 'rate limited' }, 429);

  const raw = await request.text();
  if (raw.length > REQUEST_MAX_BYTES) return json({ error: 'request too large' }, 413);

  let record;
  try {
    record = buildRecord(JSON.parse(raw));
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'bad request' }, 400);
  }

  const id = newId();
  await kv.put(RECORD_PREFIX + id, JSON.stringify(record), { expirationTtl: RECORD_TTL_SECS });
  const url = new URL(`/boostagram/${id}`, request.url);
  return json({ url: `https://${url.host}${url.pathname}`, id }, 200);
}
