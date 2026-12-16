// Friends of the Show (/friends): the rules for the hand-edited partner list
// in data/friends.json. Pure, so scripts/test-friends.mjs can run it in Node;
// assets/js/friends-page.js draws what it returns.
//
// An entry needs a name and an https URL or it is dropped (a typo in the file
// must not put a dead or javascript: link on the page). code, blurb and
// payment are optional; an unknown payment value shows no tag rather than a
// wrong one.

export const PAYMENT_TAGS = ['Bitcoin', 'Fiat', 'Fiat or Bitcoin']

const str = (v) => (typeof v === 'string' ? v.trim() : '')

export function safeHttpsUrl(u) {
  const s = str(u)
  if (!s) return null
  try {
    const url = new URL(s)
    return url.protocol === 'https:' && url.hostname ? url.href : null
  } catch {
    return null
  }
}

export function normalizeFriend(raw) {
  if (!raw || typeof raw !== 'object') return null
  const name = str(raw.name)
  const url = safeHttpsUrl(raw.url)
  if (!name || !url) return null
  const payment = PAYMENT_TAGS.includes(str(raw.payment)) ? str(raw.payment) : ''
  return { name, url, code: str(raw.code), blurb: str(raw.blurb), payment }
}

export function normalizeFriends(data) {
  const list = Array.isArray(data) ? data : (data && Array.isArray(data.friends) ? data.friends : [])
  return list.map(normalizeFriend).filter(Boolean)
}
