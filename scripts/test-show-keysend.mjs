// The show's own boost leg, as the receiving Alby Hub sees it (2026-12-17).
//
//   - formatBoostComment: the LNURL comment is "YATAEpNNN | From: … | message",
//     tag first, and the bots' regex (feeds.py#website_comment_re, restated
//     below) still finds the tag in it.
//   - truncateComment: cuts to commentAllowed in UTF-8 bytes, never inside a
//     code point (a lone surrogate makes encodeURIComponent throw).
//   - buildBoostagram: the keysend leg's TLV carries yata_tag, feedID, the feed
//     url and the episode page as boost_link; the external path's shape is
//     unchanged when those are not passed.
//   - payAllLegs.js (source scan): the own-leg keysend is gated on the
//     allowlist, requires the routing record, and keys the 30078 on the hash
//     it settled under.
//
//   node scripts/test-show-keysend.mjs

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatBoostComment, truncateComment, formatEpisodeComment } from '../login-widget/src/lib/episodeData.js'
import { buildBoostagram, toTlvHex, toWeblnRecords } from '../login-widget/src/lib/externalBoostagram.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
let failed = 0
async function ok(label, fn) {
  try { await fn(); console.log(`  ok    ${label}`) } catch (e) { failed++; console.log(`  FAIL  ${label}\n        ${e.message}`) }
}

// feeds.py: rf"^{prefix}(?:Ep(\d{3})|Show)(?:\s*\|.*)?$" with re.DOTALL
const BOT_RE = /^YATA(?:Ep(\d{3})|Show)(?:\s*\|[\s\S]*)?$/

console.log('formatBoostComment')
await ok('tag alone when there is nothing else', () => {
  assert.equal(formatBoostComment({ episodeNumber: 24 }), 'YATAEp024')
  assert.equal(formatBoostComment({}), 'YATAShow')
})
await ok('tag, From, message, one line', () => {
  assert.equal(
    formatBoostComment({ episodeNumber: 24, senderName: ' Josh ', message: 'great\n\nshow‮' }),
    'YATAEp024 | From: Josh | great show',
  )
  assert.equal(formatBoostComment({ episodeNumber: null, message: 'hi' }), 'YATAShow | hi')
})
await ok('the bots read the episode out of every shape', () => {
  for (const c of [
    formatBoostComment({ episodeNumber: 24 }),
    formatBoostComment({ episodeNumber: 24, senderName: 'A', message: 'b | c' }),
    truncateComment(formatBoostComment({ episodeNumber: 24, message: 'x'.repeat(400) }), 255),
    truncateComment(formatBoostComment({ episodeNumber: 24, senderName: 'Josh' }), 11),
  ]) {
    const m = BOT_RE.exec(c)
    assert.ok(m && m[1] === '024', `not matched: ${JSON.stringify(c)}`)
  }
  assert.equal(BOT_RE.exec('YATAEp0241'), null)
})

console.log('\ntruncateComment')
await ok('byte budget, code-point boundaries, never a lone surrogate', () => {
  assert.equal(truncateComment('abc', 0), '')
  assert.equal(truncateComment('abcdef', 3), 'abc')
  const t = truncateComment('YATAEp024 | 🎉🎉', 18)   // 12 + 4 bytes fit, the second 🎉 does not
  assert.equal(t, 'YATAEp024 | 🎉')
  assert.doesNotThrow(() => encodeURIComponent(truncateComment('a🎉'.repeat(100), 255)))
  assert.ok(new TextEncoder().encode(truncateComment('é'.repeat(300), 255)).length <= 255)
})

console.log('\nthe Helipad link on the show\'s invoice leg')
// Helipad, src/metadata.rs#find_payment_url: anywhere in the memo
const HELIPAD_RE = /rss::payment::\w+ (https:\/\/\S+)/
const URL = 'https://tardbox.com/boost/01JABCDEFGHJKMNPQRSTVWXYZ0'
await ok('tag, then the link, then From and message; bots and Helipad both read it', () => {
  const c = formatBoostComment({ episodeNumber: 24, senderName: 'Josh', message: 'great show', descriptorUrl: URL, allowed: 255 })
  assert.equal(c, `YATAEp024 | rss::payment::boost ${URL} | From: Josh | great show`)
  assert.equal(BOT_RE.exec(c)[1], '024')
  assert.equal(HELIPAD_RE.exec(c)[1], URL)
})
await ok('a long message is trimmed before the link is dropped, and the link is never cut', () => {
  const c = formatBoostComment({ episodeNumber: 24, senderName: 'Josh', message: 'x'.repeat(500), descriptorUrl: URL, allowed: 255 })
  assert.ok(new TextEncoder().encode(c).length <= 255)
  assert.equal(HELIPAD_RE.exec(c)[1], URL)
  assert.equal(BOT_RE.exec(c)[1], '024')
  // too small for the link: the link goes whole, the tag stays
  const s = formatBoostComment({ episodeNumber: 24, senderName: 'Josh', message: 'hi', descriptorUrl: URL, allowed: 40 })
  assert.equal(HELIPAD_RE.exec(s), null)
  assert.ok(!s.includes('rss::payment'))
  assert.equal(BOT_RE.exec(s)[1], '024')
  // exactly the head: no dangling separator
  const head = `YATAEp024 | rss::payment::boost ${URL}`
  assert.equal(formatBoostComment({ episodeNumber: 24, senderName: 'Josh', descriptorUrl: URL, allowed: head.length + 2 }), head)
})
await ok('no descriptor, or a non-https one, is the comment without a link', () => {
  assert.equal(formatBoostComment({ episodeNumber: 24, message: 'hi', descriptorUrl: '', allowed: 255 }), 'YATAEp024 | hi')
  assert.equal(formatBoostComment({ episodeNumber: 24, message: 'hi', descriptorUrl: 'javascript:x', allowed: 255 }), 'YATAEp024 | hi')
  assert.equal(formatBoostComment({ episodeNumber: 24, descriptorUrl: URL, allowed: 0 }), '')
})

console.log('\nbuildBoostagram')
await ok('the show leg carries yata_tag, feedID, the feed url and the episode page', () => {
  const b = buildBoostagram({
    legMsats: 21000, totalMsats: 21000, message: 'great show', senderName: 'Josh',
    showTitle: 'YATA - You Are The Algorithm', episodeTitle: '#24 Thing',
    podcastGuid: 'g', itemGuid: 'ig', feedId: 7778954,
    url: 'https://serve.podhome.fm/rss/x', boostLink: 'https://youarethealgo.com/ep024',
    recipientName: 'Permanerd', boostUuid: 'u', yataTag: formatEpisodeComment(24),
  })
  assert.equal(b.action, 'boost')
  assert.equal(b.yata_tag, 'YATAEp024')
  assert.equal(b.feedID, 7778954)
  assert.equal(b.url, 'https://serve.podhome.fm/rss/x')
  assert.equal(b.boost_link, 'https://youarethealgo.com/ep024')
  assert.equal(b.sender_name, 'Josh')
  assert.equal(b.message, 'great show')
  assert.equal(b.episode, '#24 Thing')
  assert.equal(b.value_msat_total, 21000)
  const tlv = toTlvHex(b, { customKey: '696969', customValue: '35' })
  assert.equal(tlv.length, 2)
  assert.equal(Buffer.from(tlv[1].value, 'hex').toString(), '35')
  assert.equal(JSON.parse(Buffer.from(tlv[0].value, 'hex').toString()).yata_tag, 'YATAEp024')
  assert.equal(toWeblnRecords(b, { customKey: '696969', customValue: '35' })['696969'], '35')
})
await ok('without the new fields the shape is what the external path always sent', () => {
  const b = buildBoostagram({ legMsats: 1, totalMsats: 1, url: 'https://e.example/ep' })
  assert.deepEqual(Object.keys(b).sort(), ['action', 'app_name', 'boost_link', 'ts', 'url', 'value_msat', 'value_msat_total'])
  assert.equal(b.boost_link, 'https://e.example/ep')
})

console.log('\npayAllLegs.js (source scan)')
const src = readFileSync(join(ROOT, 'login-widget/src/lib/payAllLegs.js'), 'utf8')
await ok('the own-leg keysend is gated on the allowlist and needs the routing record', () => {
  const fn = src.slice(src.indexOf('export async function prepareOwnKeysend'), src.indexOf('const FALL_BACK_TO_LNURL'))
  assert.ok(fn.includes('shouldPublishMetadata(address)'))
  assert.ok(fn.includes('walletCanKeysend()'))
  assert.ok(fn.includes('!target.customKey || !target.customValue'))
})
await ok('a settled keysend under another hash re-keys the 30078 and the leg', () => {
  const fn = src.slice(src.indexOf('async function payOwnLegViaKeysend'), src.indexOf('async function runLeg'))
  assert.ok(fn.includes('actual !== metaHash'))
  assert.ok(fn.includes('paymentHash: actual'))
  assert.ok(fn.includes('confirmLegSettled('))
  assert.ok(fn.includes('yataTag: formatEpisodeComment('))
})
await ok('invoices are fetched with the rich comment, cut by truncateComment', () => {
  assert.equal((src.match(/formatBoostComment\(/g) || []).length, 3)
  // the show's own invoice leg gets its comment from showLegComment, in
  // the presign, the run and the "Pay with any wallet" paths
  assert.equal((src.match(/await showLegComment\(/g) || []).length, 3)
  assert.ok(src.includes('fetchBoostDescriptor('))
  assert.ok(!/comment\.slice\(0, allowed\)/.test(src))
})

console.log('\nvalue-block parsers keep the routing record (source scan)')
await ok('the /ep### middleware, index.html and episodes.html carry customKey/customValue', () => {
  // boostr@getalby.com is a node leg with 696969 = 273; dropped, the keysend
  // reaches Alby's node with no account to credit.
  for (const rel of ['functions/_middleware.js', 'index.html', 'episodes.html']) {
    const text = readFileSync(join(ROOT, rel), 'utf8')
    const at = text.indexOf('function parseValueBlock')
    const body = text.slice(at, text.indexOf('function parseSplits', at))
    assert.ok(/rec\.customKey = customKey; rec\.customValue = customValue/.test(body), `${rel} drops the routing record`)
  }
})

console.log('\na node leg for a wallet that cannot keysend (verifiedNodeLnaddress)')
{
  const { verifiedNodeLnaddress } = await import('../login-widget/src/lib/payAllLegs.js')
  const { clearKeysendLookupCache } = await import('../login-widget/src/lib/keysendLookup.js')
  const NODE = '032870511bfa0309bab3ca1832ead69eed848a4abddbc4d50e55bb2157f9525e51'
  const BOOSTR = { name: 'boostr@getalby.com', address: NODE, splitWeight: 1, type: 'node', customKey: '696969', customValue: '273' }
  const realFetch = globalThis.fetch
  const serve = (doc) => { clearKeysendLookupCache(); globalThis.fetch = async () => ({ ok: !!doc, json: async () => doc }) }
  try {
    await ok('the address whose keysend document names this node and record is used', async () => {
      serve({ status: 'OK', tag: 'keysend', pubkey: NODE, customData: [{ customKey: '696969', customValue: '273' }] })
      assert.deepEqual(await verifiedNodeLnaddress(BOOSTR),
        { name: 'boostr@getalby.com', address: 'boostr@getalby.com', splitWeight: 1, type: 'lnaddress' })
    })
    await ok('another node, another account, no document, or a name that is not an address: null', async () => {
      serve({ pubkey: '02' + 'a'.repeat(64), customData: [{ customKey: '696969', customValue: '273' }] })
      assert.equal(await verifiedNodeLnaddress(BOOSTR), null)
      serve({ pubkey: NODE, customData: [{ customKey: '696969', customValue: '9' }] })
      assert.equal(await verifiedNodeLnaddress(BOOSTR), null)
      serve(null)
      assert.equal(await verifiedNodeLnaddress(BOOSTR), null)
      serve({ pubkey: NODE, customData: [{ customKey: '696969', customValue: '273' }] })
      assert.equal(await verifiedNodeLnaddress({ ...BOOSTR, name: 'Boostr' }), null)
    })
  } finally {
    globalThis.fetch = realFetch
    clearKeysendLookupCache()
  }
}

if (failed) { console.log(`\n${failed} FAILED`); process.exit(1) }
console.log('\nall show-keysend checks passed')
