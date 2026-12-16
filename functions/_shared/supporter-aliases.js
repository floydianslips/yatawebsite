// Name-only boosts from people we know (Josh, 2026-12-16).
//
// A keysend boost from OnlyBoosts, BoostMeBuddy or BoostMeBitch can reach
// the ledger with a typed name and no npub, so the supporters wall has no
// profile to draw a picture from, and a person who also boosts with their
// npub shows up twice. /api/sats fills in the npub for the names listed
// here, on rows whose sender_npub is empty and whose sender_name matches
// exactly (trimmed, case ignored).
//
// Anyone can type a name, so list only people Josh has confirmed, and only
// names unlikely to be someone else's. Every page that reads /api/sats sees
// the filled-in npub (wall, stats, homepage rail, episode pages, New Member).
// The bots' ledger and follow packs are unchanged.
export const SUPPORTER_ALIASES = Object.freeze({
  reed: 'npub1xgyjasdztryl9sg6nfdm2wcj0j3qjs03sq7a0an32pg0lr5l6yaqxhgu7s',
  havok: 'npub1dyxgmmqzjvxcmzlu92qahr7gxml4kaec64a6xzfyk0ty6rjs4v9qmn2yuy',
})

const NPUB_RE = /^npub1[02-9ac-hj-np-z]{58}$/

export function aliasNpubFor(name, aliases = SUPPORTER_ALIASES) {
  if (typeof name !== 'string') return null
  const npub = aliases[name.trim().toLowerCase()]
  return typeof npub === 'string' && NPUB_RE.test(npub) ? npub : null
}

// Returns the payload with aliased rows copied (never mutated in place).
// Accepts { rows: [...] } or a bare array; anything else passes through.
export function applySupporterAliases(payload, aliases = SUPPORTER_ALIASES) {
  const fix = (rows) => rows.map((r) => {
    if (!r || typeof r !== 'object' || (r.sender_npub && String(r.sender_npub).trim())) return r
    const npub = aliasNpubFor(r.sender_name, aliases)
    return npub ? { ...r, sender_npub: npub } : r
  })
  if (Array.isArray(payload)) return fix(payload)
  if (payload && typeof payload === 'object' && Array.isArray(payload.rows)) {
    return { ...payload, rows: fix(payload.rows) }
  }
  return payload
}
