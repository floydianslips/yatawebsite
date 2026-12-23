/**
 * "Pay with any wallet": the parts that know about the invoice and nothing
 * about the boost, so they run in Node (scripts/test-any-wallet.mjs).
 *
 * The donor pays from an app this page has no connection to, so the only word
 * we get on the payment is the recipient's LUD-21 verify URL. It can say
 * "settled" and it can say "not yet"; it can never say "failed" (see the
 * warning over confirmInvoiceSettled). The one honest end to waiting is the
 * invoice's own expiry, after which it cannot be paid.
 */

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
const DEFAULT_EXPIRY_S = 3600        // BOLT11's, when there is no `x` field
export const POLL_MS = 3000
// A payment can land in the invoice's last second and show up a moment later.
export const EXPIRY_GRACE_MS = 10000

/** When a bolt11 stops being payable, in ms since the epoch, or null. */
export function bolt11ExpiresAt(invoice) {
  const str = String(invoice || '').toLowerCase()
  const sep = str.lastIndexOf('1')
  if (sep < 0 || !str.startsWith('ln')) return null
  const words = []
  for (const c of str.slice(sep + 1, str.length - 6)) {
    const v = CHARSET.indexOf(c)
    if (v < 0) return null
    words.push(v)
  }
  if (words.length < 7) return null
  const num = (ws) => ws.reduce((n, w) => n * 32 + w, 0)
  const created = num(words.slice(0, 7))
  let expiry = DEFAULT_EXPIRY_S
  const end = words.length - 104     // the signature is the last 104 words
  let i = 7
  while (i + 3 <= end) {
    const len = words[i + 1] * 32 + words[i + 2]
    if (words[i] === 6) { expiry = num(words.slice(i + 3, i + 3 + len)); break }
    i += 3 + len
  }
  return (created + expiry) * 1000
}

/**
 * Ask until the invoice is paid, it expires, or `signal` aborts.
 *
 * @param {object} p
 * @param {() => Promise<string>} p.check   one question; 'settled' is the only
 *        answer that means anything. A throw is "not yet".
 * @param {number|null} p.expiresAt         ms; null waits for the abort.
 * @param {AbortSignal} [p.signal]
 * @returns {Promise<'settled'|'expired'|'aborted'>}
 */
export async function watchInvoice({ check, expiresAt = null, signal = null, intervalMs = POLL_MS, graceMs = EXPIRY_GRACE_MS, now = Date.now }) {
  while (true) {
    if (signal?.aborted) return 'aborted'
    // Read the clock BEFORE asking: the last question must be put after the
    // deadline, or a payment in the final seconds reads as expired.
    const last = expiresAt != null && now() >= expiresAt + graceMs
    let state = 'unknown'
    try { state = await check() } catch {}
    if (signal?.aborted) return 'aborted'
    if (state === 'settled') return 'settled'
    if (last) return 'expired'
    await pause(intervalMs, signal)
  }
}

// Also ends early when the tab comes back to the front: on a phone the donor
// returns from their wallet app to a tab whose timers were frozen.
function pause(ms, signal) {
  return new Promise((resolve) => {
    const doc = typeof document === 'undefined' ? null : document
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      doc?.removeEventListener('visibilitychange', onVis)
      resolve()
    }
    const onVis = () => { if (doc.visibilityState === 'visible') done() }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done)
    doc?.addEventListener('visibilitychange', onVis)
  })
}
