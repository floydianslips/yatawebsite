/**
 * Voice boosts: the rules for where a recorded clip goes in the boost, kept
 * pure so `scripts/test-voice-message.mjs` can hold them in Node. Ported from
 * upstream Local Bitcoiners (voice-boosts, lb-v120) without their @mentions
 * and GIFs, and hosted on the show's own server instead of Primal's Blossom.
 *
 * A voice message is an MP3 on voice.youarethealgo.com (the show's VPS,
 * `voice-server/` in this repo) whose link rides in the boost MESSAGE. That
 * one choice is why nothing else had to change: the message already reaches
 * every place a boost lands (the keysend TLV, the kind 30078 receipt the bots
 * read, the ledger's message column, the site-signed show note, the donor's
 * own note and the bots' fallback standalone), and the boost cards turn a
 * link to an audio file into a player (note-media.js#mediaKindOf → 'audio').
 *
 * ⚠️ A CLIP PLAYS ONLY AFTER JOSH APPROVES IT. The server holds every upload
 * in `pending/` and answers 404 for it until it is approved on the review
 * page; a deleted clip answers 410. The link is in the payment either way, so
 * the player says "awaiting review" or "removed" instead of playing.
 *
 * ⚠️ THE LINK GOES LAST AND THE TEXT YIELDS TO IT. The show note cuts its
 * message at SHOW_NOTE_MAX_MESSAGE, so a long text with the link after it
 * would lose the link and the clip with it. `composeVoiceMessage` cuts the
 * TEXT instead.
 *
 * ⚠️ SINCE lb-v167 THE MESSAGE CARRIES NO LINK (Josh, 2026-12-19: "just says
 * there is a voice boost (voost) and to listen to the next YATA episode to
 * hear it"). The last line is `voostLine(sha)`: the invitation plus a
 * 12-hex "(clip …)" code, the clip's sha256 prefix, which the server's
 * `ledger_by_hash` matches to the stored clip (review page, purge). Clips are
 * for the show, not the site. Messages sent before lb-v167 carry the full
 * link and the player still handles them.
 */
import { SHOW_NOTE_MAX_MESSAGE, HOST_NPUB } from './boostagram.js'
import { sliceOutsideMentions } from '../../../assets/js/mention-search.js'

// The recorder stops itself here and an attached file longer than this (plus
// the slack below) is refused. The server holds the same limit.
export const VOICE_MAX_SECONDS = 180
// A file a few hundred milliseconds over is a three-minute recording made
// elsewhere, not a longer one.
export const VOICE_FILE_SLACK_SECONDS = 1

export const VOICE_SERVER = 'https://voice.youarethealgo.com'

// What the server answers for an upload: the server, the blob's sha256,
// ".mp3". Checked before the link goes into a payment, so a changed or
// hostile answer can never put some other URL into the boost.
const VOICE_URL_RE = /^https:\/\/voice\.youarethealgo\.com\/([0-9a-f]{64})\.mp3$/

export function voiceClipHash(url) {
  const m = VOICE_URL_RE.exec(String(url || ''))
  return m ? m[1] : ''
}

export function voiceClipUrl(sha256) {
  return `${VOICE_SERVER}/${sha256}.mp3`
}

// The server, a slash, 64 hex characters and ".mp3".
export const VOICE_URL_LENGTH = VOICE_SERVER.length + 1 + 64 + 4

// How many hex characters of the sha256 the message carries; the server
// matches the same prefix length (CLIP_CODE_LEN in yata_voice.py).
export const VOICE_CODE_LENGTH = 12
// Permanerd, as a `nostr:` mention clients draw as @Permanerd (Josh,
// 2026-12-19). Already prefixed, so the bots' nostrify_mentions leaves it as
// it is and the show note stays byte-identical to their standalone. The notes
// carry his p tag (HOST_PUBKEY_HEX in boostagram.js), so he is notified.
export const PERMANERD_NPUB = HOST_NPUB
export const VOOST_TEXT = `🎤 Voost! Listen to the next YATA episode to hear nostr:${PERMANERD_NPUB} play it.`

export function voostLine(sha256) {
  return `${VOOST_TEXT} (clip ${String(sha256 || '').slice(0, VOICE_CODE_LENGTH)})`
}

// In UTF-16 units, as the show note's slice counts (the 🎤 is two).
export const VOOST_LINE_LENGTH = VOOST_TEXT.length + ' (clip '.length + VOICE_CODE_LENGTH + 1
export const VOICE_TEXT_MAX = SHOW_NOTE_MAX_MESSAGE - VOOST_LINE_LENGTH - 1

// `url` is the server's answer for the upload; the message gets the voost
// line for it, never the link itself.
export function composeVoiceMessage(text, url) {
  const sha = voiceClipHash(String(url || '').trim())
  const clip = sha ? voostLine(sha) : ''
  const body = String(text || '').trim()
  if (!clip) return body
  if (!body) return clip
  const room = Math.max(0, SHOW_NOTE_MAX_MESSAGE - clip.length - 1)
  // Measured in UTF-16 units, as the show note's slice counts, and never
  // left ending in half of a surrogate pair (half an emoji).
  // An @mention is kept whole or dropped (`sliceOutsideMentions`).
  let kept = body.length > room ? sliceOutsideMentions(body, room) : body
  if (/[\uD800-\uDBFF]$/.test(kept)) kept = kept.slice(0, -1)
  kept = kept.trimEnd()
  return kept ? `${kept}\n${clip}` : clip
}

// "1:05", seconds floored. The recorder's countdown passes Math.ceil(left), so
// it reads 3:00 through the first second and 0:00 only at the cut.
export function formatClock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

// The name a saved copy gets: the episode when there is one, else the show.
export function voiceFilename(episodeNumber) {
  const n = Number(episodeNumber)
  const ep = Number.isInteger(n) && n > 0 ? `-ep${String(n).padStart(3, '0')}` : ''
  return `yata-voice-boost${ep}.mp3`
}

// The loudness of each ~85 ms batch, bucketed into `bars` values between 0
// and 1 for the review player's waveform. The loudest bar is 1; silence stays
// a sliver so the shape still reads as a recording.
export function bucketPeaks(levels, bars = 48) {
  const src = Array.isArray(levels) ? levels : Array.from(levels || [])
  if (!src.length) return Array(bars).fill(0.06)
  const out = []
  for (let b = 0; b < bars; b++) {
    const from = Math.floor((b * src.length) / bars)
    const to = Math.max(from + 1, Math.floor(((b + 1) * src.length) / bars))
    let peak = 0
    for (let i = from; i < to && i < src.length; i++) peak = Math.max(peak, Number(src[i]) || 0)
    out.push(peak)
  }
  const top = Math.max(...out)
  return out.map(v => Math.max(0.06, top > 0 ? v / top : 0))
}
