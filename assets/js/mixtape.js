// The weekly mixtape (Podcasts page, 2026-12-16): the five episodes the
// community boosted most in the last seven days, each with one booster's
// own words as its blurb. Pure on purpose, so it runs in Node
// (scripts/test-mixtape.mjs); the page side is assets/js/mixtape-section.js.
//
// It reads the same community_boosts.json snapshot as the Podcast Boosts
// feed: { boosts: [...], episodes: { guid: ep }, shows: { podcast_guid: show } }.
// Rules, each of which changes what the section says if loosened:
//   • The window is BOOST time (`created_at`), the last 7 days rolling, not
//     air date: an old episode the algorithm found this week belongs here.
//   • Rank by distinct boosters (people, not payments: one boost can arrive
//     twice, once per app that relayed it), then sats, then latest boost.
//   • An episode with no episode record can't render, so it's skipped
//     before the cut, as the feed does.
//   • The blurb is the booster's comment only. App templating ("⚡ Boost ⚡",
//     "X boosted N sats → Show", "💬", listen links, share cards) comes off.
//     The longest-enough comment from the biggest boost wins; a track with
//     no comment at all gets none rather than a made-up line.

import { stripBoilerplate } from './note-media.js'

export const MIXTAPE_DAYS = 7
export const MIXTAPE_SIZE = 5
export const BLURB_MAX = 220   // code points, "…" past it
const SUBSTANTIAL = 12         // a comment shorter than this ("Boost!") loses to a longer one

const URL_LINE_RE = /^\s*(?:https?:\/\/|www\.)\S+\s*$/i
const BOOST_HEAD_RE = /^\s*⚡\s*Boost\s*⚡\s*$/u
// "Wrathful-T boosted 1000 sats → Show" / "rev.hodl boosted 321 sats to Ep from Show via App"
// / "ChadF and 33 others boosted 333 sats → Show": where the comment ends.
const BOOSTED_LINE_RE = /\bboosted\s+[\d,]+\s+sats?\b/i
// The site's own share note: "Just boosted ⚡ 419 sats to nostr:npub… for Ep. 40" + quoted title.
const JUST_BOOSTED_RE = /^\s*(?:⚡\s*)?Just boosted\b/i
const QUOTED_LINE_RE = /^\s*["“].*["”]\s*$/
// Template lines from show-bot style notes; "💬" carries the comment.
const TEMPLATE_LINE_RE = /^\s*(?:💰|📱|👤|🎙️|🎙|🔗|📻|🎧|#\w+\s*$)/u
const NEW_BOOST_RE = /^\s*⚡\s*New boost\b/i
const COMMENT_LINE_RE = /^\s*💬\s*(.*)$/u

function unquote(s) {
  const t = s.trim()
  const m = t.match(/^["“](.*)["”]$/s)
  return m ? m[1].trim() : t
}

function tidy(lines) {
  return lines
    .filter((l) => !URL_LINE_RE.test(l))
    .join('\n')
    .replace(/nostr:(npub1[a-z0-9]{6})[a-z0-9]+/gi, '@$1…')
    .replace(/nostr:(nprofile1[a-z0-9]{6})[a-z0-9]+/gi, '@$1…')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, ' ')
    .trim()
}

// The booster's own words out of a boost note, or '' when there are none.
export function boostComment(message) {
  const src = String(message == null ? '' : message).replace(/\r\n?/g, '\n')
  if (!src.trim()) return ''
  const lines = src.split('\n')

  // "💬 …" (show-bot and OnlyBoosts notes): that line is the comment.
  const c = lines.map((l) => l.match(COMMENT_LINE_RE)).find(Boolean)
  if (c) return tidy([unquote(c[1])])

  // "⚡ Boost ⚡" (Boostr, BoostMeBuddy, BoostMeBitch): the lines between
  // the header and the "… boosted N sats …" line.
  const head = lines.findIndex((l) => BOOST_HEAD_RE.test(l))
  if (head !== -1) {
    const rest = lines.slice(head + 1)
    const end = rest.findIndex((l) => BOOSTED_LINE_RE.test(l))
    return tidy(end === -1 ? [] : rest.slice(0, end))
  }

  // "Just boosted ⚡ N sats … for Ep. N" + the quoted title, then the comment.
  if (JUST_BOOSTED_RE.test(lines[0])) {
    const body = lines.slice(1).filter((l) => !QUOTED_LINE_RE.test(l))
    return tidy(body.map((l) => l))
  }

  // Anything else: the note is the comment, less app boilerplate and
  // template lines.
  const kept = stripBoilerplate(src).split('\n')
    .filter((l) => !TEMPLATE_LINE_RE.test(l) && !NEW_BOOST_RE.test(l) && !BOOSTED_LINE_RE.test(l))
  return tidy(kept)
}

export function clip(text, max = BLURB_MAX) {
  const cps = Array.from(text)
  if (cps.length <= max) return text
  const cut = cps.slice(0, max).join('')
  const sp = cut.lastIndexOf(' ')
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s.,;:!?—–-]+$/u, '') + '…'
}

// The blurb for one episode's boosts: { text, boost } or null.
export function pickBlurb(boosts) {
  const withText = []
  for (const b of boosts || []) {
    const text = boostComment(b && b.message)
    if (text) withText.push({ text, boost: b })
  }
  if (!withText.length) return null
  const long = withText.filter((w) => Array.from(w.text).length >= SUBSTANTIAL)
  const pool = long.length ? long : withText
  pool.sort((a, b) =>
    (b.boost.sats || 0) - (a.boost.sats || 0) ||
    (b.boost.created_at || 0) - (a.boost.created_at || 0))
  return { text: clip(pool[0].text), boost: pool[0].boost }
}

// The mixtape: up to MIXTAPE_SIZE tracks, best first. `nowSec` is injectable for tests.
// Each track: { guid, ep, show, boosts, boosters, sats, latest, blurb }.
export function buildMixtape(data, nowSec = Date.now() / 1000, { days = MIXTAPE_DAYS, size = MIXTAPE_SIZE } = {}) {
  const { boosts = [], episodes = {}, shows = {} } = data || {}
  const cutoff = nowSec - days * 86400
  const byGuid = new Map()
  for (const b of boosts) {
    if (!b || !b.item_guid || !episodes[b.item_guid]) continue
    if (!((b.created_at || 0) > cutoff && (b.created_at || 0) <= nowSec + 3600)) continue
    const arr = byGuid.get(b.item_guid)
    if (arr) arr.push(b)
    else byGuid.set(b.item_guid, [b])
  }
  const tracks = []
  for (const [guid, list] of byGuid) {
    const ep = episodes[guid]
    const people = new Set(list.map((b) => b.booster_pubkey || b.booster_npub || b.event_id))
    tracks.push({
      guid,
      ep,
      show: shows[ep.podcast_guid] || shows[list[0].podcast_guid] || null,
      boosts: list,
      boosters: people.size,
      sats: dedupedSats(list),
      latest: Math.max(...list.map((b) => b.created_at || 0)),
      blurb: pickBlurb(list),
    })
  }
  tracks.sort((a, b) => b.boosters - a.boosters || b.sats - a.sats || b.latest - a.latest)
  return tracks.slice(0, size)
}

// One boost relayed by two apps shows up twice (same booster, same sats,
// same comment, minutes apart). Count those sats once.
const DUP_WINDOW_SEC = 30 * 60
function dedupedSats(list) {
  const kept = []
  let total = 0
  for (const b of [...list].sort((x, y) => (x.created_at || 0) - (y.created_at || 0))) {
    const key = [b.booster_pubkey, b.sats, boostComment(b.message)].join('|')
    if (kept.some((k) => k.key === key && (b.created_at || 0) - k.at <= DUP_WINDOW_SEC)) continue
    kept.push({ key, at: b.created_at || 0 })
    total += b.sats || 0
  }
  return total
}
