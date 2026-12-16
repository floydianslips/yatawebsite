// node scripts/test-supporter-aliases.mjs
// /api/sats fills in the npub on known people's name-only rows.
import assert from 'node:assert/strict'
import { SUPPORTER_ALIASES, aliasNpubFor, applySupporterAliases } from '../functions/_shared/supporter-aliases.js'

let n = 0
const ok = (name, fn) => { fn(); n++; console.log('  ✓ ' + name) }
const REED = SUPPORTER_ALIASES.reed

ok('every listed npub is a well-formed npub, keys lower-case', () => {
  for (const [k, v] of Object.entries(SUPPORTER_ALIASES)) {
    assert.equal(k, k.trim().toLowerCase())
    assert.ok(aliasNpubFor(k), k)
    assert.match(v, /^npub1[02-9ac-hj-np-z]{58}$/)
  }
})
ok('name match is exact after trim, case ignored', () => {
  assert.equal(aliasNpubFor(' Reed '), REED)
  assert.equal(aliasNpubFor('REED'), REED)
  assert.equal(aliasNpubFor('Reed 2'), null)
  assert.equal(aliasNpubFor('Reedy'), null)
  assert.equal(aliasNpubFor(null), null)
  assert.equal(aliasNpubFor('constructor'), null)
})
ok('only rows with an empty npub are filled, never overwritten', () => {
  const other = 'npub1' + 'q'.repeat(58)
  const rows = [
    { sender_name: 'Reed', sender_npub: '' },
    { sender_name: 'Reed', sender_npub: null },
    { sender_name: 'Reed', sender_npub: other },
    { sender_name: 'Someone', sender_npub: '' },
  ]
  const out = applySupporterAliases({ rows, generated: 1 })
  assert.equal(out.generated, 1)
  assert.deepEqual(out.rows.map((r) => r.sender_npub), [REED, REED, other, ''])
  assert.equal(rows[0].sender_npub, '', 'input not mutated')
})
ok('a bare array works, other shapes pass through', () => {
  assert.equal(applySupporterAliases([{ sender_name: 'havok', sender_npub: '' }])[0].sender_npub, SUPPORTER_ALIASES.havok)
  assert.equal(applySupporterAliases('x'), 'x')
  const o = { nope: 1 }
  assert.equal(applySupporterAliases(o), o)
})
console.log(`\n${n} passed`)
