// The site's own BoostBox-style store (2026-12-17): /api/rss-payment stores a
// boost record in KV, /boostagram/<id> serves it as Helipad reads it (HEAD,
// `x-rss-payment` header, URL-encoded JSON; Podcastindex-org/helipad
// src/metadata.rs). Fake KV, no network.
//
//   node scripts/test-rss-payment.mjs

import assert from 'node:assert/strict'
import { onRequestPost } from '../functions/api/rss-payment.js'
import { onRequest as serve } from '../functions/boostagram/[id].js'

let failed = 0
async function ok(label, fn) {
  try { await fn(); console.log(`  ok    ${label}`) } catch (e) { failed++; console.log(`  FAIL  ${label}\n        ${e.message}`) }
}

function fakeKv() {
  const m = new Map()
  return { m, get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v) } }
}
const post = (env, body, ip = '1.2.3.4') => onRequestPost({
  env,
  request: new Request('https://youarethealgo.com/api/rss-payment', {
    method: 'POST', headers: { 'CF-Connecting-IP': ip, 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }),
})
const get = (env, id, method = 'HEAD') => serve({
  env, params: { id }, request: new Request(`https://youarethealgo.com/boostagram/${id}`, { method }),
})

const BODY = {
  value_msat: 99000, value_msat_total: 100000, split: 99,
  message: 'great show\u0007', sender_name: 'Josh',
  feed_title: 'YATA - You Are The Algorithm', item_title: '#24 Beautiful Community',
  feed_guid: 'cb8c973f-ed99-4658-b0d8-51524529a31d', item_guid: 'ig',
  app_name: 'not settable', evil: '<script>',
}

console.log('/api/rss-payment + /boostagram/<id>')
await ok('stores and serves the record the way Helipad reads it', async () => {
  const env = { SIGN_RATELIMIT: fakeKv() }
  const res = await post(env, BODY)
  assert.equal(res.status, 200)
  const { url, id } = await res.json()
  assert.match(url, /^https:\/\/youarethealgo\.com\/boostagram\/[0-9a-f]{32}$/)
  const head = await get(env, id, 'HEAD')
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')
  // Helipad: url_decode the header, then RssPayment::from_json
  const rec = JSON.parse(decodeURIComponent(head.headers.get('x-rss-payment')))
  assert.equal(rec.action, 'boost')
  assert.equal(rec.app_name, 'YATA')
  assert.equal(rec.feed_title, 'YATA - You Are The Algorithm')
  assert.equal(rec.item_title, '#24 Beautiful Community')
  assert.equal(rec.sender_name, 'Josh')
  assert.equal(rec.message, 'great show')
  assert.equal(rec.value_msat_total, 100000)
  assert.equal(rec.evil, undefined)
  assert.match(head.headers.get('x-rss-payment'), /^[\x21-\x7e]+$/, 'header is plain ASCII')
  const g = await get(env, id, 'GET')
  assert.equal(g.headers.get('content-type'), 'application/json; charset=utf-8')
  assert.equal(JSON.parse(await g.text()).feed_title, 'YATA - You Are The Algorithm')
})
await ok('a separate BOOST_META namespace is preferred when bound', async () => {
  const env = { SIGN_RATELIMIT: fakeKv(), BOOST_META: fakeKv() }
  const { id } = await (await post(env, BODY)).json()
  assert.ok(env.BOOST_META.m.has(`rsspay:${id}`))
  assert.ok(![...env.SIGN_RATELIMIT.m.keys()].some((k) => k.startsWith('rsspay:')))
})
await ok('no KV: 503, so the widget leaves the link out', async () => {
  assert.equal((await post({}, BODY)).status, 503)
})
await ok('bad bodies are refused', async () => {
  const env = { SIGN_RATELIMIT: fakeKv() }
  assert.equal((await post(env, '{')).status, 400)
  assert.equal((await post(env, { ...BODY, value_msat: 200000 })).status, 400)
  assert.equal((await post(env, 'x'.repeat(17000))).status, 413)
})
await ok('rate limited per address', async () => {
  const env = { SIGN_RATELIMIT: fakeKv() }
  let last
  for (let i = 0; i < 61; i++) last = await post(env, BODY, '9.9.9.9')
  assert.equal(last.status, 429)
})
await ok('unknown, malformed ids and other methods', async () => {
  const env = { SIGN_RATELIMIT: fakeKv() }
  assert.equal((await get(env, 'a'.repeat(32))).status, 404)
  assert.equal((await get(env, '../x')).status, 404)
  assert.equal((await get(env, 'a'.repeat(32), 'POST')).status, 405)
})

if (failed) { console.log(`\n${failed} FAILED`); process.exit(1) }
console.log('\nall rss-payment checks passed')
