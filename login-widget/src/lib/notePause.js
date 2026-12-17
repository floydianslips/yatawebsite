/**
 * Whether the site's public boost notes are paused (2026-12-17, Josh: "can the
 * nostr posting be paused while trying to sort out helipad?").
 *
 * Paused on every *.pages.dev host (preview deployments) without asking, else
 * whatever /api/boost-notes says (the BOOST_NOTES_PAUSED variable; the rule is
 * functions/_shared/boost-notes-pause.js). Asked once per page load. A failed
 * answer reads as NOT paused: the server's own /api/sign-boost refuses while
 * paused anyway, and a user-signed note is the user's own choice.
 *
 * Only the kind 1 boost notes stop. Payments, the hidden 30078 boost records
 * and the boost receipts go on: the bots match payments by them.
 */
export const BOOST_NOTES_PAUSED_MESSAGE =
  'Posting boost notes to Nostr is paused right now. Your boost still went through.'

let answer = null

export function isPreviewHost(host) {
  return /\.pages\.dev$/i.test(String(host || '').split(':')[0])
}

export function boostNotesPaused() {
  if (answer) return answer
  answer = (async () => {
    try {
      if (typeof location !== 'undefined' && isPreviewHost(location.host)) return true
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), 3000)
      try {
        const res = await fetch('/api/boost-notes', { signal: ctrl.signal, credentials: 'omit' })
        if (!res.ok) return false
        const body = await res.json()
        return body?.paused === true
      } finally {
        clearTimeout(timer)
      }
    } catch {
      return false
    }
  })()
  return answer
}

/** Tests only. */
export function resetBoostNotesPaused() { answer = null }
