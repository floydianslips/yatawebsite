/**
 * The pause switch for the site's PUBLIC boost notes (2026-12-17, Josh: "can
 * the nostr posting be paused while trying to sort out helipad?").
 *
 * Paused when the Cloudflare variable BOOST_NOTES_PAUSED is "1" / "true" / "yes",
 * or ALWAYS on a *.pages.dev host (every preview deployment), so testing on a
 * preview never posts to the show's or a tester's Nostr feed. Payments, the
 * hidden kind 30078 boost records and the boost receipts are not touched: the
 * bots need them to match the payment.
 */
export function boostNotesPaused(env, host) {
  const flag = String(env?.BOOST_NOTES_PAUSED ?? '').trim().toLowerCase()
  if (flag === '1' || flag === 'true' || flag === 'yes') return true
  return /\.pages\.dev$/i.test(String(host || '').split(':')[0])
}
