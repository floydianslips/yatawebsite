// The Like'um Jar's rules (Josh, 2026-12-20: "an um jar … like a swear jar",
// then "the total broken down by speaker" and "a like'um jar page that has a
// breakdown", counting filler "like" too). Pure, no DOM: um-jar-section.js
// draws what these return, and scripts/test-um-jar.mjs holds them. The data
// is /api/um-jar, written by bots/um-jar/um_jar.py (build_output is the shape).

// How full the jar looks: the sats in it against the next milestone, so it
// is never empty-looking at 300 sats nor overflowing at 300,000.
export const MILESTONES = [1000, 2100, 5000, 10000, 21000, 50000, 100000, 210000, 500000, 1000000, 2100000]

export function nextMilestone(sats) {
  for (const m of MILESTONES) if (sats < m) return m
  const top = MILESTONES[MILESTONES.length - 1]
  return Math.ceil((sats + 1) / top) * top
}

// 0..1, with a sliver showing as soon as anything is in.
export function fillFraction(sats) {
  if (!(sats > 0)) return 0
  return Math.max(0.04, Math.min(1, sats / nextMilestone(sats)))
}

const LN_ADDRESS_RE = /^[a-z0-9._+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i

export function isLightningAddress(s) {
  return typeof s === 'string' && LN_ADDRESS_RE.test(s.trim())
}

const nonNeg = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.floor(Number(v)) : 0)
const str = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '')
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {})

// A speaker's counts. An older file (before likes) has a bare number of ums.
function counts(v) {
  if (typeof v === 'number' || typeof v === 'string') return { ums: nonNeg(v), uhs: 0, likes: 0, words: 0 }
  const o = obj(v)
  const ums = nonNeg(o.ums)
  // uhs are part of ums (both pay the um rate); kept apart for show.
  return { ums, uhs: Math.min(nonNeg(o.uhs), ums), likes: nonNeg(o.likes), words: nonNeg(o.words) }
}

// Fillers as a share of the words said (Josh, 2026-12-20: "the total words
// and percentage of words that are fillers"). null when no words were
// counted (an older file, or a silent episode), never a divide by zero.
export function fillerPct(fillers, words) {
  return words > 0 ? Math.min(100, (fillers / words) * 100) : null
}

export function pctLabel(p) {
  if (p == null) return '–'
  return `${p < 10 ? p.toFixed(2) : p.toFixed(1)}%`
}

// "one filler every 96 words"
export function everyLabel(fillers, words) {
  if (!(fillers > 0) || !(words > 0)) return null
  const n = Math.round(words / fillers)
  return n <= 1 ? 'a filler every word (!)' : `one filler every ${fmt(n)} words`
}

// Where the filler-o-meter needle points, and what it calls you. The scale
// runs to 3%: past that the needle pins.
export const METER_MAX = 3
export const METER_BANDS = [
  { upTo: 0.5, label: 'Smooth operator' },
  { upTo: 1, label: 'Perfectly human' },
  { upTo: 1.5, label: 'Thinking out loud' },
  { upTo: 2.25, label: 'Um-believable' },
  { upTo: Infinity, label: 'Like, totally um' },
]

// How often people um and uh in everyday conversation, for comparison (Josh,
// 2026-12-21: "I want to put the average on the site"). Bortfeld, Leon,
// Bloom, Schober & Brennan (2001), "Disfluency rates in conversation", Table 2:
// 2.56 fillers (uh, um) per 100 words, from 48 pairs, about 192,000 words.
// A fixed figure from a published study: nothing updates it.
export const EVERYDAY_UMS = {
  per100: 2.56,
  source: 'Bortfeld et al., 2001',
  url: 'https://researchconnect.stonybrook.edu/en/publications/disfluency-rates-in-conversation-effects-of-age-relationship-topi/',
}

// Ums and uhs (not likes) per 100 words: the figure the study counted.
export function umsPer100(ums, words) {
  return words > 0 ? (ums / words) * 100 : null
}

// Other podcasts heard and counted the same way (bots/um-jar/compare.py), with
// YATA and everyday talk among them, most ums per 100 words first.
export function compareRows(raw, yata) {
  const shows = (raw && Array.isArray(raw.shows) ? raw.shows : [])
    .filter((s) => s && typeof s.name === 'string' && s.name.trim() && nonNeg(s.words) > 0)
    .map((s) => ({ name: str(s.name, 80), per100: umsPer100(nonNeg(s.ums), nonNeg(s.words)), episodes: nonNeg(s.episodes), words: nonNeg(s.words) }))
  if (!shows.length) return []
  const rows = [...shows, { name: 'Everyday conversation', per100: EVERYDAY_UMS.per100, everyday: true }]
  const ours = yata && umsPer100(nonNeg(yata.ums), nonNeg(yata.words))
  if (ours != null) rows.push({ name: 'YATA', per100: ours, yata: true, episodes: nonNeg(yata.episodes), words: nonNeg(yata.words) })
  return rows.sort((a, b) => b.per100 - a.per100)
}

export function meter(p) {
  if (p == null) return { at: 0, label: 'Not counted yet' }
  const band = METER_BANDS.find((b) => p < b.upTo) || METER_BANDS[METER_BANDS.length - 1]
  return { at: Math.min(1, p / METER_MAX), label: band.label }
}

// The awards: only among speakers and episodes with enough words to mean
// something, so a two-minute trailer never wins "smoothest".
export const MIN_WORDS_FOR_AWARD = 1000

export function awards(j) {
  const out = []
  const named = j.hosts.filter((h) => h.name != null && h.words >= MIN_WORDS_FOR_AWARD && h.pct != null)
  if (named.length > 1) {
    const champ = [...named].sort((a, b) => b.pct - a.pct)[0]
    out.push({ key: 'champion', title: 'Filler champion', who: champ.name, line: `${pctLabel(champ.pct)} of every word` })
  }
  const eps = j.episodes.filter((e) => e.words >= MIN_WORDS_FOR_AWARD && e.pct != null)
  if (eps.length) {
    const most = [...eps].sort((a, b) => b.pct - a.pct || Number(b.episode) - Number(a.episode))[0]
    out.push({ key: 'thick', title: 'Thickest with fillers', episode: most.episode, who: `Ep ${Number(most.episode)}`, line: `${pctLabel(most.pct)}, ${describeCounts(most)}` })
    const least = [...eps].sort((a, b) => a.pct - b.pct || Number(b.episode) - Number(a.episode))[0]
    if (least !== most) {
      out.push({ key: 'smooth', title: 'Smoothest episode', episode: least.episode, who: `Ep ${Number(least.episode)}`, line: `only ${pctLabel(least.pct)}` })
    }
  }
  const liked = [...j.episodes].filter((e) => e.likes > 0).sort((a, b) => b.likes - a.likes)[0]
  if (liked) out.push({ key: 'likest', title: 'Most, like, likes', episode: liked.episode, who: `Ep ${Number(liked.episode)}`, line: plural(liked.likes, 'like') })
  const peak = [...j.episodes].filter((e) => e.peak).sort((a, b) => b.peak.fillers - a.peak.fillers)[0]
  if (peak) out.push({ key: 'minute', title: 'Busiest minute', episode: peak.episode, who: `Ep ${Number(peak.episode)} at ${minuteLabel(peak.peak.minute)}`, line: `${peak.peak.fillers} fillers in 60 seconds` })
  return out
}

// "#24 Beautiful Community" → "Beautiful Community" on episode 24 only, so a
// title that starts with another number ("50 Ways") keeps it.
function dropOwnNumber(title, num) {
  const m = title.match(/^\s*(?:ep(?:isode)?\.?\s*)?#?(\d{1,4})[.:]?\s+(?=\S)/i)
  return m && Number(m[1]) === num ? title.slice(m[0].length) : title
}

// The bot's JSON, cleaned: every number a non-negative whole number, every
// string a string, an unusable address dropped. Never throws.
export function normalizeJar(raw) {
  const d = obj(raw)
  const t = obj(d.totals)
  const umRate = nonNeg(d.sats_per_um)
  const likeRate = d.sats_per_like == null ? umRate : nonNeg(d.sats_per_like)
  const episodes = (Array.isArray(d.episodes) ? d.episodes : [])
    .filter((e) => e && typeof e === 'object' && /^\d{1,4}$/.test(String(e.episode || '')))
    .map((e) => {
      const { ums, uhs, likes, words } = counts(e)
      const peak = obj(e.per_minute)
      const peakN = nonNeg(peak.fillers ?? peak.ums)
      return {
        episode: String(e.episode).padStart(3, '0'),
        // The feed's titles open with their own number ("#24 Beautiful…"); the row shows it already.
        title: dropOwnNumber(str(e.title), Number(e.episode)),
        date: /^\d{4}-\d{2}-\d{2}$/.test(e.date || '') ? e.date : null,
        ums,
        uhs,
        likes,
        fillers: ums + likes,
        words,
        pct: fillerPct(ums + likes, words),
        speakers: e.speakers === true,
        bySpeaker: Object.entries(obj(e.by_speaker))
          .filter(([k]) => k.trim())
          .map(([k, v]) => { const c = counts(v); return { name: str(k, 60), ...c, pct: fillerPct(c.ums + c.likes, c.words) } })
          .filter((p) => p.ums + p.likes > 0)
          .sort((a, b) => b.ums + b.likes - (a.ums + a.likes)),
        owedSats: nonNeg(e.owed_sats),
        paidSats: nonNeg(e.paid_sats),
        peak: peakN > 1 ? { minute: nonNeg(peak.minute), fillers: peakN } : null,
      }
    })
    .sort((a, b) => Number(b.episode) - Number(a.episode))

  // The total by speaker. A null name is the fillers from transcripts that
  // name no one.
  const hostRows = (Array.isArray(d.hosts) ? d.hosts : [])
    .filter((h) => h && (h.name === null || (typeof h.name === 'string' && h.name.trim())))
    .map((h) => {
      const c = counts(h)
      return {
        name: h.name === null ? null : str(h.name, 60),
        // Host, Guest Host or Guest: how the feed credits them at most.
        role: h.name === null ? null : (str(h.role, 30) || 'Host'),
        // On the tab: they agreed to pay for their own fillers.
        pays: h.pays === true,
        // What they have paid into the jar toward their own tab.
        paidIn: nonNeg(h.paid_in),
        ...c,
        fillers: c.ums + c.likes,
        pct: fillerPct(c.ums + c.likes, c.words),
        sats: h.sats == null ? c.ums * umRate + c.likes * likeRate : nonNeg(h.sats),
      }
    })
    .filter((h) => h.fillers > 0)
  const all = hostRows.reduce((s, h) => s + h.fillers, 0)
  const chippedIn = normalizeChipIns(d.chipped_in)
  const hosts = hostRows.map((h) => {
    const covered = h.name != null ? nonNeg(chippedIn?.for[h.name]) : 0
    return { ...h, share: all ? h.fillers / all : 0, covered, left: Math.max(0, h.sats - (h.pays ? h.paidIn : covered)) }
  })

  const ums = nonNeg(t.ums) || episodes.reduce((s, e) => s + e.ums, 0)
  const likes = nonNeg(t.likes) || episodes.reduce((s, e) => s + e.likes, 0)
  const uhs = Math.min(ums, nonNeg(t.uhs) || episodes.reduce((s, e) => s + e.uhs, 0))
  const words = nonNeg(t.words) || episodes.reduce((s, e) => s + e.words, 0)
  const balance = d.balance_sats == null ? null : nonNeg(d.balance_sats)
  const paid = nonNeg(t.paid_sats)
  return {
    generatedAt: str(d.generated_at, 40),
    satsPerUm: umRate,
    satsPerLike: likeRate,
    address: isLightningAddress(d.lightning_address) ? d.lightning_address.trim() : null,
    // What is in the jar: the wallet's own balance when the bot could read
    // it (that includes listeners' tips), else what the bot has paid in.
    jarSats: balance != null ? balance : paid,
    balanceKnown: balance != null,
    ums,
    uhs,
    likes,
    words,
    pct: fillerPct(ums + likes, words),
    // The breakdown by word: how many, and what they cost at today's rates.
    byWord: [
      { word: 'um', count: ums - uhs, sats: (ums - uhs) * umRate },
      ...(uhs ? [{ word: 'uh', count: uhs, sats: uhs * umRate }] : []),
      { word: 'like', count: likes, sats: likes * likeRate },
    ],
    owedSats: nonNeg(t.owed_sats),
    // The payers' tab, and what is on the house (anyone else's fillers).
    billed: (() => {
      const b = obj(t.billed)
      const has = t.billed != null
      const bu = has ? nonNeg(b.ums) : ums
      const bl = has ? nonNeg(b.likes) : likes
      return { ums: bu, uhs: has ? Math.min(nonNeg(b.uhs), bu) : uhs, likes: bl, sats: has ? nonNeg(b.sats) : bu * umRate + bl * likeRate }
    })(),
    payers: (Array.isArray(d.payers) ? d.payers : []).map((p) => str(p, 60)).filter(Boolean),
    chippedIn,
    paidSats: paid,
    hosts,
    episodes,
    compare: compareRows(d.compare, { ums, words, episodes: episodes.length }),
    anyUnnamed: hosts.some((h) => h.name === null) || episodes.some((e) => !e.speakers && e.fillers > 0),
  }
}

// Listeners' sats for the fillers: boosts that name the jar, and tips to its
// address. null when the bot couldn't look.
export function normalizeChipIns(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const names = (v) => (Array.isArray(v) ? v : []).map((n) => str(n, 60)).filter(Boolean)
  const person = (p) => ({
    name: str(p.name, 60).trim() || null,
    npub: /^npub1[02-9ac-hj-np-z]{6,}$/.test(p.npub || '') ? p.npub : null,
    sats: nonNeg(p.sats),
    count: nonNeg(p.count),
    for: names(p.for),
  })
  const people = (Array.isArray(raw.people) ? raw.people : []).filter((p) => p && typeof p === 'object').map(person)
    .filter((p) => p.sats > 0).sort((a, b) => b.sats - a.sats)
  const recent = (Array.isArray(raw.recent) ? raw.recent : []).filter((r) => r && typeof r === 'object').map((r) => ({
    ...person(r),
    date: /^\d{4}-\d{2}-\d{2}$/.test(r.date || '') ? r.date : null,
    message: str(r.message, 280) || null,
    via: r.via === 'tip' ? 'tip' : 'boost',
  })).filter((r) => r.sats > 0)
  const forWhom = {}
  for (const [k, v] of Object.entries(obj(raw.for))) if (str(k, 60)) forWhom[str(k, 60)] = nonNeg(v)
  return {
    totalSats: nonNeg(raw.total_sats) || people.reduce((s, p) => s + p.sats, 0),
    count: nonNeg(raw.count),
    people,
    recent,
    for: forWhom,
  }
}

// What a chip-in says about the person: "Kade" / "someone".
export const chipperName = (p) => p.name || (p.npub ? `${p.npub.slice(0, 12)}…` : 'Someone')

// The comment a listener's payment carries, so the bot credits it to them.
export const coverComment = (name) => name ? `Like'um Jar: for ${name}'s ums` : "Like'um Jar"

// The episodes ranked by fillers (ums and likes), then newest.
export function ummiest(episodes, n = 3) {
  return [...episodes].filter((e) => e.fillers > 0)
    .sort((a, b) => b.fillers - a.fillers || Number(b.episode) - Number(a.episode))
    .slice(0, n)
}

export const fmt = (n) => Number(n || 0).toLocaleString('en-US')

export function plural(n, one, many = one + 's') {
  return `${fmt(n)} ${n === 1 ? one : many}`
}

// "7 ums, 3 uhs, 2 likes" (uhs are part of ums; a zero is left out; all
// zero is "none counted").
export function describeCounts({ ums = 0, uhs = 0, likes = 0 }) {
  const parts = []
  const uh = Math.min(uhs, ums)
  if (ums - uh) parts.push(plural(ums - uh, 'um'))
  if (uh) parts.push(plural(uh, 'uh'))
  if (likes) parts.push(plural(likes, 'like'))
  return parts.join(', ') || 'none counted'
}

// Every filler the jar counts, in the order they take turns falling in: the
// bot's um rule (um, umm, uhm, uh, uhh) and the filler like.
export const BUBBLE_WORDS = ['um', 'uh', 'like', 'umm', 'uhh', 'uhm']

export const UNNAMED = 'Speaker not named'
export const speakerName = (name) => name == null ? UNNAMED : name

export function minuteLabel(m) {
  const h = Math.floor(m / 60)
  const mm = String(m % 60).padStart(2, '0')
  return h ? `${h}:${mm}:00` : `${m}:00`
}
