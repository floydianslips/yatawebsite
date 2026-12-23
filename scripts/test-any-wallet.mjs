/**
 * "Pay with any wallet" on the show boost: node scripts/test-any-wallet.mjs
 *
 * The invoice clock and the wait are run for real. The rules that live inside
 * the widget (record before code, paid only on proof) are held by reading the
 * source, as test-show-keysend.mjs does.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { bolt11ExpiresAt, watchInvoice } from '../login-widget/src/lib/invoiceWatch.js'

let n = 0
const ok = (m) => { n++; console.log(`  ✓ ${m}`) }
const src = (p) => readFileSync(new URL(`../login-widget/src/${p}`, import.meta.url), 'utf8')

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
const words = (v, len) => Array.from({ length: len }, (_, i) => Math.floor(v / 32 ** (len - 1 - i)) % 32)
const field = (tag, ws) => [tag, ws.length >> 5, ws.length & 31, ...ws]
const invoice = (created, ...fields) => 'lnbc4200n1'
  + [...words(created, 7), ...fields.flat(), ...Array(104).fill(6)].map((w) => CHARSET[w]).join('') + 'qqqqqq'
const HASH = field(1, Array(52).fill(3))
const T = 1_800_000_000

console.log('\nWhen the invoice expires')
assert.equal(bolt11ExpiresAt(invoice(T, HASH, field(6, words(86400, 4)))), (T + 86400) * 1000)
ok('the x field is read')
assert.equal(bolt11ExpiresAt(invoice(T, HASH)), (T + 3600) * 1000)
ok('no x field is the BOLT11 default, one hour, and the signature is not read as one')
assert.equal(bolt11ExpiresAt(invoice(T, HASH, field(6, words(60, 2))).toUpperCase()), (T + 60) * 1000)
ok('an upper-case invoice reads the same')
for (const bad of ['', null, 'hello', 'lnbc1!!!!!!!!!!!!!!']) assert.equal(bolt11ExpiresAt(bad), null)
ok('garbage has no expiry')

console.log('\nThe wait')
const run = (o) => watchInvoice({ intervalMs: 1, graceMs: 0, ...o })
let asked = 0
assert.equal(await run({ check: async () => (++asked === 3 ? 'settled' : 'unknown') }), 'settled')
assert.equal(asked, 3)
ok('keeps asking until it is paid')
asked = 0
assert.equal(await run({ check: async () => { if (++asked < 3) throw new Error('offline'); return 'settled' } }), 'settled')
ok('a dropped connection is "not yet", never an answer')
assert.equal(await run({ check: async () => 'unknown', expiresAt: 100, now: () => 101 }), 'expired')
ok('an unpaid invoice ends at its expiry')
assert.equal(await run({ check: async () => 'settled', expiresAt: 100, now: () => 101 }), 'settled')
ok('a payment in the last second is still seen')
const ctrl = new AbortController()
const waiting = watchInvoice({ check: async () => 'unknown', intervalMs: 60000, signal: ctrl.signal })
setTimeout(() => ctrl.abort(), 5)
assert.equal(await waiting, 'aborted')
ok('closing the screen stops the wait at once')

console.log('\nThe rules in the widget')
const pay = src('lib/payAllLegs.js')
const prep = /export async function prepareShowInvoice\([\s\S]*?\n\}\n/.exec(pay)[0]
assert.match(prep, /if \(!published\) throw/)
assert.ok(prep.indexOf('publishSignedBoostagram') < prep.indexOf('return {'))
ok('no code is handed out until a relay holds the boost record')
assert.equal(/prepareOwnKeysend|walletCanKeysend/.test(prep), false)
ok('it is always an invoice, whatever wallet is connected')
assert.match(pay, /paidElsewhere = wallet === PAID_ELSEWHERE_WALLET && payRes\?\.settled === true/)
ok('only the paid-elsewhere adapter is believed without a preimage')
const form = src('components/MultiLegBoostForm.jsx')
assert.match(form, /onPaid=\{pendingInvoice\.finish\}/)
assert.match(src('components/AnyWalletInvoice.jsx'), /end === 'settled'\) onPaidRef/)
ok('the boost reaches the queue only once the invoice is settled')
assert.match(form, /setAwaitingWallet\(false\)\n    await runBoost\(\{[\s\S]{0,260}viaInvoice: true/)
ok('a wallet connecting later cannot pay the same boost again')
assert.match(src('components/BoostModal.jsx'), /allowAnyWallet=\{!feature\}/)
assert.equal(/allowAnyWallet/.test(src('components/EpisodeBoostModal.jsx')), false)
ok('offered on the show boost only')

console.log(`\n${n} passed`)
