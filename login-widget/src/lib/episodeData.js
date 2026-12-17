/**
 * Episode-related helpers used by the multi-leg boost flow.
 *
 * Note on parsing: there used to be a `parseSplits` / `parseEpisodeMeta`
 * pair here that mirrored the inline parser in `index.html`. They were
 * never wired (the home page does its own parsing because it runs
 * before the widget bundle loads, and `payAllLegs.js` only consumes
 * already-parsed splits via the LBLogin API). Removed to avoid
 * carrying two copies of the same logic that could drift over time.
 *
 * `formatEpisodeComment` lives here rather than in `payAllLegs.js`
 * because the format is part of the wire contract with the receiving
 * bot — keeping it in a small, named helper makes the contract easy
 * to find and update.
 */

/**
 * Format the episode tag we send in the LNURL comment. Bots can
 * match on a fixed regex:
 *   /^YATA(Show|Ep\d{3})$/
 *
 * Examples:
 *   8       -> "YATAEp008"
 *   42      -> "YATAEp042"
 *   null    -> "YATAShow"   (show-level boost from the
 *              site's "Boost the Show" button; no episode context)
 */
export function formatEpisodeComment(episodeNumber) {
  if (episodeNumber == null) return 'YATAShow'
  const n = parseInt(episodeNumber, 10)
  if (!Number.isFinite(n) || n <= 0) return 'YATAShow'
  return `YATAEp${String(n).padStart(3, '0')}`
}

// Control, zero-width and bidi characters: never useful in a one-line comment.
const COMMENT_STRIP_RE = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤⁦-⁩﻿]/g

function oneLine(s) {
  return String(s || '').replace(COMMENT_STRIP_RE, ' ').replace(/\s+/g, ' ').trim()
}

/**
 * The LNURL comment a boost leg sends: the episode tag FIRST, then who sent it
 * and their message, so the receiver's wallet (Alby Hub shows the comment as
 * the payment's metadata) reads like any other podcast app's boost:
 *
 *   "YATAEp024 | From: Josh | great show"
 *
 * ⚠️ THE TAG LEADS AND IS NEVER CUT. The bots read only `^YATA(EpNNN|Show)`
 * followed by the end or ` |` (feeds.py#website_comment_re); a truncation for
 * the endpoint's `commentAllowed` cuts from the right, so it eats the message,
 * never the tag. Everything after the tag is the payee's to read, not ours.
 */
//
// `descriptorUrl` (the show's own leg only, since 2026-12-17) puts a BoostBox
// link right after the tag, `rss::payment::boost <url>`, which Helipad finds
// anywhere in an invoice memo and fetches the whole boost from (when its
// fetch-metadata setting is on), so the show's Helipad files the boost under
// YATA. With `allowed` the comment is fitted to it here: the tag always; the
// link whole or not at all (a cut link is a dead fetch); then From / message,
// trimmed from the right.
export function formatBoostComment({ episodeNumber, senderName, message, descriptorUrl, allowed } = {}) {
  const tag = formatEpisodeComment(episodeNumber)
  const rest = []
  const name = oneLine(senderName)
  if (name) rest.push(`From: ${name}`)
  const msg = oneLine(message)
  if (msg) rest.push(msg)
  const url = oneLine(descriptorUrl)
  const link = /^https:\/\/\S+$/.test(url) ? `rss::payment::boost ${url}` : ''

  if (allowed == null) return [tag, link, ...rest].filter(Boolean).join(' | ')
  const max = Number(allowed) || 0
  if (max <= 0) return ''
  let head = tag
  if (link && utf8Length(`${tag} | ${link}`) <= max) head = `${tag} | ${link}`
  if (!rest.length) return truncateComment(head, max)
  const cut = truncateComment(`${head} | ${rest.join(' | ')}`, max)
  // Never leave a dangling separator, and never cut into the head.
  const out = cut.replace(/\s*\|\s*$/, '')
  return out.length >= head.length ? out : truncateComment(head, max)
}

function utf8Length(s) {
  return new TextEncoder().encode(s).length
}

/**
 * Cut a comment to an endpoint's `commentAllowed`, counted in UTF-8 BYTES and
 * on code-point boundaries. Bytes are the strictest reading of LUD-12's limit,
 * so the result passes an endpoint that counts characters too; and a cut in
 * the middle of an emoji leaves a lone surrogate, which makes
 * `encodeURIComponent` throw and the whole leg fail.
 */
export function truncateComment(comment, allowed) {
  const max = Number(allowed) || 0
  if (max <= 0) return ''
  const enc = new TextEncoder()
  let out = ''
  let bytes = 0
  for (const ch of String(comment || '')) {
    const n = enc.encode(ch).length
    if (bytes + n > max) break
    out += ch
    bytes += n
  }
  return out.trimEnd()
}
