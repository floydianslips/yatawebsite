#!/usr/bin/env node
/* Tests the @mention machinery in the show and episode boost forms
 * (lb-v169, Josh 2026-12-19: "The booster should be able to tag others"):
 * `assets/js/mention-search.js` (upstream Local Bitcoiners' module, from
 * OnlyBoosts, copied whole), the `p` tags the booster's own note owes a
 * mention, the cuts that must keep a mention whole, and the form wiring a
 * text scan can hold. The pure-module sections are upstream's
 * `scripts/test-mentions.mjs`, unchanged; the rest is YATA's.
 *
 *   - EVERY COPY OF THE MESSAGE CARRIES `nostr:npub1…`, never the label the
 *     editor shows. The form's `expandedMessage` is the message.
 *   - THE SHOW KEY'S NOTE CARRIES NO MENTION `p` TAG. /api/sign-boost accepts
 *     only the host's p (Permanerd), so a stranger cannot make the show key
 *     notify whoever they typed. The booster's own note tags each mention.
 *   - NO CUT LANDS INSIDE A MENTION: the voost line's room, the show note's
 *     1500.
 *
 * Run: node scripts/test-mentions.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import {
  npubEncode, pubkeyFromNpub, mentionQueryAt, insertMention, mentionLabel, createMentionMap,
  normaliseNpubs, mentionedPubkeys, rankSearchEvents, formatFollowers, matchesSpacedQuery, SEARCH_LIMIT,
  sliceOutsideMentions,
} from '../assets/js/mention-search.js'
import { nip19 } from '../functions/_shared/nostr-sign.js'
import {
  buildShowSiteNoteTemplate, buildEpisodeBoostShareTemplate, SHOW_NOTE_MAX_MESSAGE, RECIPIENT_PUBKEY_HEX, HOST_PUBKEY_HEX,
} from '../login-widget/src/lib/boostagram.js'
import { composeVoiceMessage, voostLine, VOICE_TEXT_MAX } from '../login-widget/src/lib/voiceMessage.js'
import { validateShowBoostTemplate } from '../functions/api/sign-boost.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (f) => readFileSync(join(ROOT, f), 'utf8')
let passed = 0
function ok(label, fn) { fn(); passed++; console.log(`  ✓ ${label}`) }

const SHOW_HEX = RECIPIENT_PUBKEY_HEX
const SHOW_NPUB = 'npub17c3n7erer9l3v8s5jxzenylc9cy6fnpcr4mncayg3cfr5hrch3wq74hu73'
const A_HEX = '9edbee5534cba129e9c1a89a50e2b29f5abdff9d9a6fb521e61906d477d9f18c'
const A_NPUB = 'npub1nmd7u4f5ewsjn6wp4zd9pc4jnadtmluanfhm2g0xryrdga7e7xxq0as4ck'
const B_HEX = '3a87a19c801d57111b0905569225d2b20b39d154fc93bef5a8f2860c409b84d9'
const B_NPUB = npubEncode(B_HEX)
const URI_A = `nostr:${A_NPUB}`
const HASH = '2973aed99108267b2b1c4cd1e4749b8edb1fe62d1c96a0cf2b152cb6926e23bb'
const CLIP = `https://voice.youarethealgo.com/${HASH}.mp3`
const SESSION = '7d0f1a52-3c43-4b0e-9a55-1d1b2f0c9e11'
const EPISODE = { number: 24, title: 'YATA • #24 Something', guid: 'abc-123' }
const SITE = 'https://youarethealgo.com'

/** Does `text` hold a person URI that fails to decode (a cut one)? */
function hasBrokenMention(text) {
  for (const m of String(text).matchAll(/nostr:((?:npub|nprofile)1[0-9a-z]*)/gi)) {
    if (!pubkeyFromNpub(m[1])) return true
  }
  const last = String(text).split(/\s/).pop().toLowerCase()
  return last.length > 0 && ['nostr:npub1', 'nostr:nprofile1'].some((u) => u.startsWith(last))
}
console.log('\nbech32, both ways:')
ok('an npub round-trips, and agrees with nostr-tools', () => {
  assert.equal(npubEncode(A_HEX), A_NPUB)
  assert.equal(pubkeyFromNpub(A_NPUB), A_HEX)
  assert.equal(npubEncode(SHOW_HEX), SHOW_NPUB)
  assert.equal(npubEncode(B_HEX), nip19.npubEncode(B_HEX))
  for (let i = 0; i < 20; i++) {
    const hex = Array.from({ length: 64 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('')
    assert.equal(npubEncode(hex), nip19.npubEncode(hex), hex)
    assert.equal(pubkeyFromNpub(nip19.npubEncode(hex)), hex)
  }
})
ok('a bad checksum, a wrong length and a non-npub decode to null', () => {
  assert.equal(pubkeyFromNpub(A_NPUB.slice(0, -1) + 'q'), null)
  assert.equal(pubkeyFromNpub('npub1abc'), null)
  assert.equal(pubkeyFromNpub(nip19.noteEncode(A_HEX)), null)
  assert.equal(npubEncode('nothex'), '')
})
ok('an nprofile decodes to its pubkey', () => {
  const nprofile = nip19.nprofileEncode({ pubkey: A_HEX, relays: ['wss://relay.primal.net'] })
  assert.equal(pubkeyFromNpub(nprofile), A_HEX)
})

console.log('\nthe trigger:')
ok('`@` at the start, after a space, after a bracket or a quote opens the menu', () => {
  assert.deepEqual(mentionQueryAt('@re', 3), { query: 're', start: 0, end: 3 })
  assert.deepEqual(mentionQueryAt('hi @re', 6), { query: 're', start: 3, end: 6 })
  assert.deepEqual(mentionQueryAt('(@re', 4), { query: 're', start: 1, end: 4 })
  assert.deepEqual(mentionQueryAt('"@re', 4), { query: 're', start: 1, end: 4 })
  assert.deepEqual(mentionQueryAt('line\n@re', 8), { query: 're', start: 5, end: 8 })
})
ok('an email address is not a trigger, and neither is an `@` mid-word', () => {
  assert.equal(mentionQueryAt('reed@nostrplebs.com', 19), null)
  assert.equal(mentionQueryAt('lb_v4v@getalby.com', 18), null)
  assert.equal(mentionQueryAt('foo@bar', 7), null)
})
ok('a bare `@` reports an empty query; the caller decides whether to search', () => {
  assert.deepEqual(mentionQueryAt('@', 1), { query: '', start: 0, end: 1 })
})
ok('the lead-in runs past a space (a display name has them), to three spaces and forty characters', () => {
  assert.deepEqual(mentionQueryAt('@rev hodl', 9), { query: 'rev hodl', start: 0, end: 9 })
  assert.deepEqual(mentionQueryAt('@sir tj the w', 13), { query: 'sir tj the w', start: 0, end: 13 })
  assert.equal(mentionQueryAt('@a b c d e', 10), null, 'a fourth space is prose')
  assert.equal(mentionQueryAt('@' + 'x'.repeat(41), 42), null)
  assert.ok(mentionQueryAt('@' + 'x'.repeat(40), 41))
})
ok('a space straight after the `@`, a line break and a second `@` close it', () => {
  assert.equal(mentionQueryAt('@ foo', 5), null)
  assert.equal(mentionQueryAt('@reed\nhi', 8), null)
  assert.equal(mentionQueryAt('@reed@x', 7), null)
})
ok('a picked label, alone or followed by prose, does not re-open the menu', () => {
  const isPicked = (l) => l === 'RevHodl' || l === 'Sir TJ'
  assert.equal(mentionQueryAt('@RevHodl', 8, { isPicked }), null)
  assert.equal(mentionQueryAt('@RevHodl ', 9, { isPicked }), null)
  assert.equal(mentionQueryAt('@RevHodl great show', 19, { isPicked }), null)
  assert.equal(mentionQueryAt('@Sir TJ rocks', 13, { isPicked }), null)
  assert.deepEqual(mentionQueryAt('@RevHodlx', 9, { isPicked }), { query: 'RevHodlx', start: 0, end: 9 }, 'a label is matched whole')
  assert.deepEqual(mentionQueryAt('@Sir T', 6, { isPicked }), { query: 'Sir T', start: 0, end: 6 }, 'typing toward a picked label still searches')
  assert.deepEqual(mentionQueryAt('@RevHodl', 8), { query: 'RevHodl', start: 0, end: 8 }, 'without a map nothing is picked')
})
ok('a spaced query matches the letters in order with spaces ignored, on handle, display name or NIP-05', () => {
  assert.equal(matchesSpacedQuery({ name: 'manbyt', displayName: 'Sir Double T' }, 'sir d'), true)
  assert.equal(matchesSpacedQuery({ name: 'sirtj', displayName: '' }, 'Sir TJ'), true)
  assert.equal(matchesSpacedQuery({ name: '', displayName: '', nip05: 'sir.tj@example.com' }, 'sir tj'), false, 'the dot is kept; only spaces are ignored')
  assert.equal(matchesSpacedQuery({ name: 'Iris' }, 'sir t'), false)
  assert.equal(matchesSpacedQuery({ name: 'x' }, '  '), false)
})
ok('the caret, not the end of the text, is what is examined', () => {
  assert.deepEqual(mentionQueryAt('@re and more', 3), { query: 're', start: 0, end: 3 })
  assert.deepEqual(mentionQueryAt('@re and more', 12), { query: 're and more', start: 0, end: 12 })
  assert.equal(mentionQueryAt('@re and more and so', 19), null)
})

console.log('\nthe token:')
ok('a pick replaces the lead-in and leaves a space to type on', () => {
  assert.deepEqual(insertMention('hi @re', { start: 3, end: 6 }, 'RevHodl'), { text: 'hi @RevHodl ', caret: 12 })
  assert.deepEqual(insertMention('@re there', { start: 0, end: 3 }, 'reed'), { text: '@reed there', caret: 6 })
  assert.deepEqual(insertMention('@re, ok', { start: 0, end: 3 }, 'reed'), { text: '@reed , ok', caret: 6 })
})
ok('the label is the handle, then the display name, then twelve characters of npub', () => {
  assert.equal(mentionLabel({ name: 'reed', displayName: 'Reed L', npub: A_NPUB }), 'reed')
  assert.equal(mentionLabel({ name: '', displayName: 'Docta  Reed', npub: A_NPUB }), 'Docta Reed')
  assert.equal(mentionLabel({ name: '', displayName: '', npub: A_NPUB }), A_NPUB.slice(0, 12))
  assert.equal(mentionLabel({ pubkey: A_HEX }), A_NPUB.slice(0, 12))
})

console.log('\nthe map:')
ok('a registered label expands to nostr:npub1…, whole-token only', () => {
  const m = createMentionMap()
  assert.equal(m.label({ name: 'reed', pubkey: A_HEX }), 'reed')
  assert.equal(m.expand('hi @reed and @reedbtc, @reed!'), `hi ${URI_A} and @reedbtc, ${URI_A}!`)
  assert.equal(m.expand('email me@reed.com'), 'email me@reed.com')
})
ok('two people with one handle get distinct labels; one person always gets the same label', () => {
  const m = createMentionMap()
  const a = m.label({ name: 'reed', pubkey: A_HEX })
  const b = m.label({ name: 'reed', pubkey: B_HEX })
  assert.equal(a, 'reed')
  assert.equal(b, `reed_${B_NPUB.slice(5, 9)}`)
  assert.equal(m.label({ name: 'reed', pubkey: A_HEX }), 'reed')
  assert.equal(m.size, 2)
  assert.equal(m.expand(`@${b} @${a}`), `nostr:${B_NPUB} ${URI_A}`)
})
ok('the longer label wins when one is a prefix of another', () => {
  const m = createMentionMap()
  m.label({ name: 'reed', pubkey: A_HEX })
  m.label({ name: 'reedbtc', pubkey: B_HEX })
  assert.equal(m.expand('@reedbtc @reed'), `nostr:${B_NPUB} ${URI_A}`)
})
ok('a label with regex characters or a space is matched literally', () => {
  const m = createMentionMap()
  const l = m.label({ name: 'r.e+e(d)', pubkey: A_HEX })
  assert.equal(m.expand(`@${l} x`), `${URI_A} x`)
  const m2 = createMentionMap()
  const l2 = m2.label({ name: '', displayName: 'Docta Reed', pubkey: B_HEX })
  assert.equal(m2.expand(`yo @${l2} yo`), `yo nostr:${B_NPUB} yo`)
})
ok('the expansion is never shorter than the field (why `maxLength` can stay as an outer bound)', () => {
  const m = createMentionMap()
  const long = m.label({ name: 'x'.repeat(60), pubkey: A_HEX })   // cut to 40
  const dupe = m.label({ name: 'x'.repeat(60), pubkey: B_HEX })   // 40 + `_` + 4
  for (const t of [`@${long}`, `@${dupe}`, `@${A_NPUB}`, A_NPUB, 'plain']) assert.ok(m.expand(t).length >= t.length, t)
})

console.log('\npasted npubs:')
ok('`@npub1…` and a bare `npub1…` become `nostr:npub1…`; an existing URI is untouched', () => {
  assert.equal(normaliseNpubs(`see @${A_NPUB}`), `see ${URI_A}`)
  assert.equal(normaliseNpubs(`see ${A_NPUB}`), `see ${URI_A}`)
  assert.equal(normaliseNpubs(`see ${URI_A}`), `see ${URI_A}`)
  assert.equal(normaliseNpubs(`${A_NPUB}`), URI_A)
})
ok('an npub inside a URL, and one with a bad checksum, are left as typed', () => {
  const url = `https://njump.me/${A_NPUB}`
  assert.equal(normaliseNpubs(url), url)
  const bad = `@${A_NPUB.slice(0, -1)}q`
  assert.equal(normaliseNpubs(bad), bad)
})
ok('the map applies the same normalisation on its way out', () => {
  const m = createMentionMap()
  assert.equal(m.expand(`@${B_NPUB}`), `nostr:${B_NPUB}`)
})
ok('a Feature boost’s prefilled naddr is not touched', () => {
  const naddr = nip19.naddrEncode({ kind: 31923, pubkey: A_HEX, identifier: 'meetup-1' })
  const m = createMentionMap()
  assert.equal(m.expand(`Featuring nostr:${naddr}`), `Featuring nostr:${naddr}`)
  assert.equal(m.expand(`Featuring ${naddr}`), `Featuring ${naddr}`)
})

console.log('\nthe p tags a text owes:')
ok('every valid nostr:npub / nostr:nprofile, once each, in order', () => {
  const nprofile = nip19.nprofileEncode({ pubkey: B_HEX, relays: [] })
  const text = `a ${URI_A} b nostr:${nprofile} c ${URI_A} d nostr:${A_NPUB.slice(0, -1)}q`
  assert.deepEqual(mentionedPubkeys(text), [A_HEX, B_HEX])
  assert.deepEqual(mentionedPubkeys(''), [])
  assert.deepEqual(mentionedPubkeys(`nostr:${nip19.noteEncode(A_HEX)}`), [])
})

console.log('\nranking:')
const k0 = (pk, meta) => ({ kind: 0, pubkey: pk, content: JSON.stringify(meta) })
const A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64), D = 'd'.repeat(64)
ok('most followed first, Primal order among equals, no count last', () => {
  const rows = rankSearchEvents([
    k0(A, { name: 'a' }), k0(B, { name: 'b' }), k0(C, { name: 'c' }), k0(D, { name: 'd' }),
    { kind: 10000133, tags: [], content: JSON.stringify({ [A]: 5, [B]: 50, [C]: 50 }) },
  ])
  assert.deepEqual(rows.map((r) => `${r.name}:${r.followers}`), ['b:50', 'c:50', 'a:5', 'd:null'])
})
ok('the per-user count shape (a `p` tag) and the nested shape are read too', () => {
  const rows = rankSearchEvents([
    k0(A, { name: 'a' }), k0(B, { name: 'b' }),
    { kind: 10000133, tags: [['p', A]], content: JSON.stringify({ followers_count: 7 }) },
    { kind: 10000133, tags: [], content: JSON.stringify({ [B]: { followers_count: 70 } }) },
  ])
  assert.deepEqual(rows.map((r) => `${r.name}:${r.followers}`), ['b:70', 'a:7'])
})
ok('a duplicate pubkey, a malformed pubkey and an unsafe picture are dropped', () => {
  const rows = rankSearchEvents([
    k0(A, { name: 'a', picture: 'javascript:alert(1)' }), k0(A, { name: 'a2' }), k0('nope', { name: 'x' }),
    { kind: 10000133, tags: [], content: 'not json' },
  ])
  assert.equal(rows.length, 1)
  assert.equal(rows[0].name, 'a')
  assert.equal(rows[0].picture, null)
  assert.equal(rows[0].npub, npubEncode(A))
})
ok('follower counts are shortened the way a menu row wants', () => {
  assert.equal(formatFollowers(38), '38')
  assert.equal(formatFollowers(2233), '2.2k')
  assert.equal(formatFollowers(1000), '1k')
  assert.equal(formatFollowers(1_500_000), '1.5M')
  assert.equal(formatFollowers(null), '')
})
ok('the menu asks for a bounded page', () => { assert.ok(SEARCH_LIMIT >= 5 && SEARCH_LIMIT <= 10) })

console.log('\nnothing inside a link is a mention (the Coordinator’s review, 2026-12-06):')
ok('an npub in a link’s query or fragment, or after a URL’s slash, is left as typed', () => {
  for (const t of [
    `https://nostr.band/?q=${A_NPUB}`, `https://x.com/#${A_NPUB}`, `see https://x.com/?a=1&p=@${A_NPUB} ok`,
    `nostr.band/?q=${A_NPUB}`, `primal.net/p/${A_NPUB}`, `reed@${A_NPUB}`,
  ]) assert.equal(normaliseNpubs(t), t, t)
  // Still a mention beside the link.
  assert.equal(normaliseNpubs(`https://x.com/?q=${A_NPUB} and ${A_NPUB}`), `https://x.com/?q=${A_NPUB} and ${URI_A}`)
  assert.equal(normaliseNpubs(`(${A_NPUB})`), `(${URI_A})`)
})
ok('a picked label inside a link is not expanded; beside it, it is', () => {
  const m = createMentionMap()
  const label = m.label({ pubkey: A_HEX, name: 'reed' })
  assert.equal(m.expand(`https://primal.net/@${label} and @${label}`), `https://primal.net/@${label} and ${URI_A}`)
  assert.equal(m.expand(`me@${label}.com`), `me@${label}.com`)
})
ok('a URI inside a link earns no p tag', () => {
  assert.deepEqual(mentionedPubkeys(`https://njump.me/${URI_A}`), [])
  assert.deepEqual(mentionedPubkeys(`https://njump.me/${URI_A} and ${URI_A}`), [A_HEX])
})
ok('a pick on trial registers nothing; label() commits it', () => {
  const m = createMentionMap()
  const t = m.trial({ pubkey: A_HEX, name: 'reed' })
  assert.equal(t.label, 'reed')
  assert.equal(t.expand('hi @reed'), `hi ${URI_A}`)
  assert.equal(m.has('reed'), false)
  assert.equal(m.expand('hi @reed'), 'hi @reed', 'a declined pick leaves no mention behind')
  assert.equal(m.label({ pubkey: A_HEX, name: 'reed' }), 'reed')
  assert.equal(m.expand('hi @reed'), `hi ${URI_A}`)
  // A second person with the same handle gets the suffixed label on trial too.
  assert.equal(m.trial({ pubkey: B_HEX, name: 'reed' }).label, `reed_${B_NPUB.slice(5, 9)}`)
})

console.log('\nno cut lands inside a mention (YATA):')
ok('the show note’s 1500 keeps a mention whole or drops it', () => {
  for (let pad = SHOW_NOTE_MAX_MESSAGE - URI_A.length - 2; pad <= SHOW_NOTE_MAX_MESSAGE + 2; pad++) {
    const tpl = buildShowSiteNoteTemplate({
      paidSats: 100, intendedSats: 100, legsFailed: 0, message: `${'y'.repeat(pad)} ${URI_A}`, senderName: '',
      episode: EPISODE, pageUrl: SITE, boostSession: SESSION,
    })
    assert.equal(hasBrokenMention(tpl.content), false, `pad=${pad}`)
  }
  assert.equal(sliceOutsideMentions(`ab ${URI_A}`, 10), 'ab')
})
ok('the voost line’s room keeps a mention whole or drops it', () => {
  for (let pad = VOICE_TEXT_MAX - URI_A.length - 2; pad <= VOICE_TEXT_MAX + 2; pad++) {
    const out = composeVoiceMessage(`${'z'.repeat(pad)} ${URI_A}`, CLIP)
    assert.ok(out.endsWith(`\n${voostLine(HASH)}`), `pad=${pad}`)
    assert.ok(out.length <= SHOW_NOTE_MAX_MESSAGE)
    assert.equal(hasBrokenMention(out.slice(0, -voostLine(HASH).length)), false, `pad=${pad}`)
  }
})

console.log('\nthe show’s boost notes:')
ok('the show note carries the expanded mention, only the host’s p, and the signer accepts it', () => {
  const m = createMentionMap()
  const label = m.label({ name: 'Oshi', pubkey: A_HEX })
  const message = m.expand(`Great one @${label}!`).trim()
  const tpl = buildShowSiteNoteTemplate({
    paidSats: 2100, intendedSats: 2100, legsFailed: 0, message, senderName: '',
    episode: EPISODE, pageUrl: SITE, boostSession: SESSION,
  })
  assert.ok(tpl.content.split('\n').includes(`💬 Great one ${URI_A}!`))
  assert.equal(tpl.content.includes('@Oshi'), false, 'the label never reaches a note')
  assert.deepEqual(tpl.tags.filter((t) => t[0] === 'p' || t[0] === 'P'), [['p', HOST_PUBKEY_HEX]])
  const signed = validateShowBoostTemplate({ ...tpl, created_at: Math.floor(Date.now() / 1000) })
  assert.equal(signed.content, tpl.content)
})
ok('⚠️ a show note p-tagging a mentioned person is refused', () => {
  const tpl = buildShowSiteNoteTemplate({
    paidSats: 2100, intendedSats: 2100, legsFailed: 0, message: `hi ${URI_A}`, senderName: '',
    episode: EPISODE, pageUrl: SITE, boostSession: SESSION,
  })
  const noHost = tpl.tags.filter((t) => t[0] !== 'p')
  assert.throws(() => validateShowBoostTemplate({ ...tpl, tags: [...noHost, ['p', A_HEX]] }), /unsupported tag/)
})
ok('the booster’s own note tags each mentioned pubkey once, after the show’s and the host’s, junk dropped', () => {
  const tpl = buildEpisodeBoostShareTemplate({
    amountSats: 1000, message: `hi ${URI_A} and nostr:${B_NPUB}`, episode: EPISODE,
    pageUrl: SITE, boostSession: SESSION,
    mentionPubkeys: [A_HEX.toUpperCase(), A_HEX, B_HEX, SHOW_HEX, HOST_PUBKEY_HEX, 'junk', null],
  })
  assert.deepEqual(tpl.tags.filter((t) => t[0] === 'p'), [['p', SHOW_HEX], ['p', HOST_PUBKEY_HEX], ['p', A_HEX], ['p', B_HEX]])
  assert.deepEqual(tpl.tags.at(-1), ['p', B_HEX], 'mention tags come last')
})
ok('with no mentions the booster’s note is exactly what it was', () => {
  const args = { amountSats: 1000, message: 'hi', episode: EPISODE, pageUrl: SITE, boostSession: SESSION }
  assert.deepEqual(buildEpisodeBoostShareTemplate(args).tags, buildEpisodeBoostShareTemplate({ ...args, mentionPubkeys: [] }).tags)
})

console.log('\nwiring, by text scan:')
const form = read('login-widget/src/components/MultiLegBoostForm.jsx')
ok('the form sends the expanded message, never the field', () => {
  assert.ok(form.includes('let trimmedMessage = expandedMessage.trim()'))
  assert.equal((form.match(/sentMessageRef\.current \|\| expandedMessage\.trim\(\)/g) || []).length, 2, 'both retry reads')
  assert.equal(/message\.trim\(\)/.test(form.replace(/expandedMessage\.trim\(\)/g, '')), false, 'no read of the raw field')
})
ok('the booster’s note gets the mentions, read off the composed text', () => {
  assert.ok(form.includes('mentionPubkeys: mentionedPubkeys(trimmedMessage)'))
})
ok('the menu is mounted on the message field', () => {
  assert.ok(form.includes('<MentionAutocomplete textareaRef={messageRef} value={message} caret={caret}'))
  assert.ok(form.includes('ref={messageRef}'))
})
ok('the show note and the voost cut keep mentions whole', () => {
  assert.ok(read('login-widget/src/lib/boostagram.js').includes('sliceOutsideMentions(sanitizeUntrusted(message), SHOW_NOTE_MAX_MESSAGE)'))
  assert.ok(read('login-widget/src/lib/voiceMessage.js').includes('sliceOutsideMentions(body, room)'))
})

console.log(`\n${passed} checks passed`)
