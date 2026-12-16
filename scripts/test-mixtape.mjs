// The weekly mixtape's ranking and blurb rules (assets/js/mixtape.js).
// Run: node scripts/test-mixtape.mjs
import { boostComment, buildMixtape, clip, pickBlurb } from '../assets/js/mixtape.js'

let fails = 0
function eq(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want)
  if (g === w) { console.log('ok   ' + name); return }
  fails++
  console.log('FAIL ' + name + '\n     got  ' + g + '\n     want ' + w)
}

// ── Comments out of each app's note shape ──
eq('Boostr / BoostMeBuddy header shape',
  boostComment('⚡ Boost ⚡\n\nEnjoyed the show, thanks fellas!\n\nWrathful-T boosted 1000 sats → V4V Music\n📻 v4vms 009\n\nhttps://tardbox.com/og/boost.png?x=1'),
  'Enjoyed the show, thanks fellas!')
eq('header shape: a GIF line inside the comment goes',
  boostComment('⚡ Boost ⚡\n\nNeed a boost button in the mail truck!\nhttps://media.giphy.com/media/x/giphy.gif\n\nT boosted 333 sats to 016 from Show via BoostMeBuddy\n\nwww.boostmebuddy.com/?podcast=a'),
  'Need a boost button in the mail truck!')
eq('header shape with no comment is empty',
  boostComment('⚡ Boost ⚡\n\nChadF and 33 others boosted 333 sats → Local Bitcoiners\n📻 Ep. 028'),
  '')
eq('"💬" line (OnlyBoosts), quotes off, mention shortened',
  boostComment('https://i.nostr.build/a.png\n⚡Just boosted 100 sats 📱 via onlyboosts.social\n💬 "Testing with nostr:npub177fz5zkm87jdmf0we2nz7mm7uc2e7l64uzqrv6rvdrsg8qkrg7yqx0aaq7 😎"\n\n🎙️ Show • 005\nhttps://onlyboosts.social/episode/7100'),
  'Testing with @npub177fz5z… 😎')
eq('"💬" line (show bot)',
  boostComment('⚡ New boost on Local Bitcoiners!\n💰 333 sats 📱 via Castamatic\n👤 ChadF\n💬 Great rip\n🎙️ Ep. 040\n🔗 https://localbitcoiners.com/ep040\n\n#LocalBitcoiners'),
  'Great rip')
eq('site share note: title line and links go',
  boostComment('Just boosted ⚡ 419 sats to nostr:npub1cvcg for Ep. 40\n\n"ATL BitLab | Ep. 040"\n\nAnother great show.\n\nhttps://blossom.primal.net/x.mp3\n\nhttps://localbitcoiners.com'),
  'Another great show.')
eq('a plain note is the comment, lines joined',
  boostComment('Need to check this out more. \nSounds like it could solve a real problem.'),
  'Need to check this out more. Sounds like it could solve a real problem.')
eq('empty and null', [boostComment(''), boostComment(null), boostComment('  \n ')], ['', '', ''])

// ── Clipping ──
eq('clip leaves short text alone', clip('short', 10), 'short')
eq('clip cuts on a word and adds an ellipsis', clip('one two three four five', 14), 'one two three…')
eq('clip counts code points', clip('😎😎😎😎', 3), '😎😎😎…')

// ── Which comment is the blurb ──
const b = (o) => ({ booster_pubkey: 'p1', sats: 100, created_at: 1000, message: '', ...o })
eq('biggest boost with a real comment wins',
  pickBlurb([
    b({ sats: 5000, message: 'Boost!' }),
    b({ sats: 200, message: 'Loved the part about soil.' }),
    b({ sats: 900, message: 'This one changed my mind about mushrooms.' }),
  ]).text,
  'This one changed my mind about mushrooms.')
eq('a short comment is used when it is all there is',
  pickBlurb([b({ sats: 5000, message: 'Boost!' }), b({ message: '' })]).text, 'Boost!')
eq('no comment at all → no blurb', pickBlurb([b({}), b({ message: '⚡ Boost ⚡\n\nX boosted 1 sats → Y' })]), null)

// ── The ranking ──
const NOW = 2_000_000_000
const DAY = 86400
const ev = (guid) => ({ item_guid: guid, podcast_guid: 'show', title: 'Ep ' + guid })
const data = {
  episodes: { A: ev('A'), B: ev('B'), C: ev('C'), D: ev('D'), OLD: ev('OLD') },
  shows: { show: { title: 'Show' } },
  boosts: [
    // A: 2 people
    b({ item_guid: 'A', booster_pubkey: 'p1', sats: 100, created_at: NOW - DAY }),
    b({ item_guid: 'A', booster_pubkey: 'p2', sats: 100, created_at: NOW - DAY }),
    // B: 3 people, wins
    b({ item_guid: 'B', booster_pubkey: 'p1', sats: 10, created_at: NOW - 2 * DAY }),
    b({ item_guid: 'B', booster_pubkey: 'p2', sats: 10, created_at: NOW - 2 * DAY }),
    b({ item_guid: 'B', booster_pubkey: 'p3', sats: 10, created_at: NOW - 2 * DAY }),
    // C: 2 people, more sats than A → ahead of A
    b({ item_guid: 'C', booster_pubkey: 'p1', sats: 900, created_at: NOW - 3 * DAY }),
    b({ item_guid: 'C', booster_pubkey: 'p4', sats: 900, created_at: NOW - 3 * DAY }),
    // D: one person boosting five times is still one booster
    ...[1, 2, 3, 4, 5].map((i) => b({ item_guid: 'D', booster_pubkey: 'p9', sats: 1, created_at: NOW - i * 3600 })),
    // OLD: four people, but eight days ago
    ...['p1', 'p2', 'p3', 'p4'].map((p) => b({ item_guid: 'OLD', booster_pubkey: p, created_at: NOW - 8 * DAY })),
    // no episode record → skipped
    b({ item_guid: 'GONE', booster_pubkey: 'p5', created_at: NOW - DAY }),
    b({ item_guid: 'GONE', booster_pubkey: 'p6', created_at: NOW - DAY }),
    b({ item_guid: 'GONE', booster_pubkey: 'p7', created_at: NOW - DAY }),
    b({ item_guid: 'GONE', booster_pubkey: 'p8', created_at: NOW - DAY }),
  ],
}
const tape = buildMixtape(data, NOW)
eq('order: boosters, then sats; old and unrenderable left out', tape.map((t) => t.guid), ['B', 'C', 'A', 'D'])
eq('booster counts', tape.map((t) => t.boosters), [3, 2, 2, 1])
eq('size cap', buildMixtape(data, NOW, { size: 2 }).map((t) => t.guid), ['B', 'C'])
eq('show attached', tape[0].show, { title: 'Show' })

// The same boost relayed by two apps counts its sats once; a second,
// separate boost an hour later counts again.
const dup = {
  episodes: { E: ev('E') }, shows: {},
  boosts: [
    b({ item_guid: 'E', sats: 777, created_at: NOW - 100, message: '⚡ Boost ⚡\n\nHi\n\nT boosted 777 sats → S' }),
    b({ item_guid: 'E', sats: 777, created_at: NOW - 40, message: '⚡ Boost ⚡\n\nHi\n\nT boosted 777 sats to E from S via BoostMeBuddy' }),
    b({ item_guid: 'E', sats: 777, created_at: NOW - 100 + 3600, message: '⚡ Boost ⚡\n\nHi\n\nT boosted 777 sats → S' }),
  ],
}
eq('relayed duplicate counted once', buildMixtape(dup, NOW + 7200)[0].sats, 1554)
eq('empty snapshot', buildMixtape({}, NOW), [])

if (fails) { console.log(`\n${fails} failing`); process.exit(1) }
console.log('\nall passing')
