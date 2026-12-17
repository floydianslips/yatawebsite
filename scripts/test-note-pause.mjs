// The pause switch for the site's public boost notes (2026-12-17).
//   node scripts/test-note-pause.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { boostNotesPaused as serverRule } from '../functions/_shared/boost-notes-pause.js'
import { onRequestGet } from '../functions/api/boost-notes.js'
import { onRequestPost as signBoost } from '../functions/api/sign-boost.js'
import { isPreviewHost, boostNotesPaused, resetBoostNotesPaused } from '../login-widget/src/lib/notePause.js'

let failed = 0
async function ok(label, fn) {
  try { await fn(); console.log(`  ok    ${label}`) } catch (e) { failed++; console.log(`  FAIL  ${label}\n        ${e.message}`) }
}
const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

console.log('boost-notes pause')
await ok('the rule: the variable, or any pages.dev host', () => {
  assert.equal(serverRule({}, 'youarethealgo.com'), false)
  assert.equal(serverRule({ BOOST_NOTES_PAUSED: 'true' }, 'youarethealgo.com'), true)
  assert.equal(serverRule({ BOOST_NOTES_PAUSED: '1' }, 'youarethealgo.com'), true)
  assert.equal(serverRule({ BOOST_NOTES_PAUSED: 'false' }, 'youarethealgo.com'), false)
  assert.equal(serverRule({}, 'keysend-preview.yata-abc.pages.dev'), true)
  assert.equal(serverRule({}, 'pages.dev.example.com'), false)
  assert.equal(isPreviewHost('abc123.x.pages.dev'), true)
  assert.equal(isPreviewHost('youarethealgo.com'), false)
})
await ok('/api/boost-notes answers it', async () => {
  const r = await onRequestGet({ env: { BOOST_NOTES_PAUSED: 'yes' }, request: new Request('https://youarethealgo.com/api/boost-notes') })
  assert.deepEqual(await r.json(), { paused: true })
  const r2 = await onRequestGet({ env: {}, request: new Request('https://youarethealgo.com/api/boost-notes') })
  assert.deepEqual(await r2.json(), { paused: false })
})
await ok('/api/sign-boost signs nothing while paused', async () => {
  const req = (host) => new Request(`https://${host}/api/sign-boost`, { method: 'POST', body: '{}' })
  const r = await signBoost({ env: { BOOST_NOTES_PAUSED: '1' }, request: req('youarethealgo.com') })
  assert.equal(r.status, 503)
  assert.match((await r.json()).error, /paused/)
  const p = await signBoost({ env: {}, request: req('x.y.pages.dev') })
  assert.match((await p.json()).error, /paused/)
})
await ok('the widget asks the endpoint once, and a failure reads as not paused', async () => {
  const realFetch = globalThis.fetch
  let calls = 0
  try {
    resetBoostNotesPaused()
    globalThis.fetch = async () => { calls++; return { ok: true, json: async () => ({ paused: true }) } }
    assert.equal(await boostNotesPaused(), true)
    assert.equal(await boostNotesPaused(), true)
    assert.equal(calls, 1)
    resetBoostNotesPaused()
    globalThis.fetch = async () => { throw new Error('offline') }
    assert.equal(await boostNotesPaused(), false)
  } finally {
    globalThis.fetch = realFetch
    resetBoostNotesPaused()
  }
})
await ok('every boost note goes through publishBoostNote', () => {
  for (const f of ['login-widget/src/lib/boostQueue.js', 'login-widget/src/components/ExternalBoostModal.jsx']) {
    const s = src(f)
    assert.ok(!/publishSignedKindOne\(/.test(s), `${f} calls publishSignedKindOne directly`)
    assert.ok(/publishBoostNote\(/.test(s), `${f} does not use publishBoostNote`)
  }
  assert.match(src('login-widget/src/lib/boostQueue.js'), /await boostNotesPaused\(\)/)
  assert.match(src('functions/api/sign-boost.js'), /if \(boostNotesPaused\(env, new URL\(request\.url\)\.host\)\)/)
})

if (failed) { console.log(`\n${failed} FAILED`); process.exit(1) }
console.log('\nall note-pause checks passed')
