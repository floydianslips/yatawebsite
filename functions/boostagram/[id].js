/**
 * Serves a record /api/rss-payment stored, the way Helipad reads it: an
 * `x-rss-payment` header holding the URL-encoded JSON, on HEAD (what Helipad
 * sends) and GET. Helipad maps feed_title → podcast, item_title → episode,
 * plus sender_name, message, app_name, action, value_msat_total
 * (src/metadata.rs#RssPayment).
 *
 * The body is the same JSON as application/json with nosniff, never HTML:
 * every string in it is a stranger's.
 */
import { RECORD_PREFIX, ID_RE, recordKv } from '../api/rss-payment.js';

function notFound() {
  return new Response('not found', {
    status: 404,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export async function onRequest({ request, env, params }) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  const id = String(params?.id || '').toLowerCase();
  if (!ID_RE.test(id)) return notFound();
  const kv = recordKv(env);
  if (!kv) return notFound();
  const stored = await kv.get(RECORD_PREFIX + id);
  if (!stored) return notFound();

  let record;
  try { record = JSON.parse(stored); } catch { return notFound(); }
  const body = JSON.stringify(record);
  return new Response(request.method === 'HEAD' ? null : body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'x-rss-payment': encodeURIComponent(body),
      'Cache-Control': 'public, max-age=86400',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'x-rss-payment',
    },
  });
}
