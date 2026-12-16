// "This Week's Mixtape" on /podcasts (2026-12-16): the five episodes the
// community boosted most in the last seven days, one booster's own words
// under each. The rules are in assets/js/mixtape.js (pure, tested by
// scripts/test-mixtape.mjs); this file only draws them.
//
// It reads the same /api/community-boosts snapshot as the feed below it
// (HTTP-cached for five minutes, so the second read is usually free) and a
// click opens the feed's own episode card (openEpisodeCard) in a dialog, so
// the mixtape and the feed never disagree about an episode. A failed fetch
// or a quiet week leaves the section hidden; the feed is still there.
// Everything from the snapshot is a stranger's text: textContent only.

import { buildMixtape } from '/assets/js/mixtape.js'

const API_URL = '/api/community-boosts'

function h(tag, attrs = {}, children = []) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue
    if (k === 'class') el.className = v
    else if (k === 'text') el.textContent = v
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v)
    else el.setAttribute(k, v)
  }
  for (const c of [].concat(children)) {
    if (c == null) continue
    el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c)
  }
  return el
}

const fmt = (n) => Number(n || 0).toLocaleString('en-US')
const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many}`

function isSafeImg(u) {
  try { const p = new URL(u).protocol; return p === 'https:' || p === 'http:' } catch { return false }
}

function shortNpub(npub) {
  return npub ? npub.slice(0, 12) + '…' : 'a listener'
}

// ── The dialog ───────────────────────────────────────────────────────
let modalEl = null
let lastTrigger = null
function onKey(e) { if (e.key === 'Escape') closeModal() }
function closeModal() {
  if (!modalEl) return
  modalEl.remove()
  modalEl = null
  document.body.style.overflow = ''
  document.removeEventListener('keydown', onKey)
  if (lastTrigger && document.contains(lastTrigger)) { try { lastTrigger.focus() } catch {} }
}
function openModal(card, label) {
  closeModal()
  const close = h('button', { class: 'mix-modal-close', type: 'button', 'aria-label': 'Close', onclick: closeModal }, '×')
  const dialog = h('div', { class: 'mix-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': label }, [
    close, h('div', { class: 'mix-modal-body' }, [card]),
  ])
  const backdrop = h('div', { class: 'mix-modal-backdrop' }, [dialog])
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeModal() })
  document.body.appendChild(backdrop)
  modalEl = backdrop
  document.body.style.overflow = 'hidden'
  document.addEventListener('keydown', onKey)
  try { close.focus({ preventScroll: true }) } catch {}
}

// ── A track ──────────────────────────────────────────────────────────
function trackEl(track, i, onOpen) {
  const { ep, show, boosters, sats, blurb } = track
  const title = ep.title || 'Untitled episode'
  const art = isSafeImg(ep.image)
    ? h('img', { class: 'mix-art', src: ep.image, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' })
    : h('span', { class: 'mix-art mix-art--none', 'aria-hidden': 'true', text: '🎙' })

  const open = h('button', {
    class: 'mix-open', type: 'button',
    'aria-label': `Track ${i + 1}: ${title}. Open the episode`,
    onclick: (e) => onOpen(track, e.currentTarget),
  }, [
    art,
    h('span', { class: 'mix-what' }, [
      h('span', { class: 'mix-title', text: title }),
      show?.title ? h('span', { class: 'mix-show', text: show.title }) : null,
      h('span', { class: 'mix-meta', text: `${plural(boosters, 'booster', 'boosters')} · ${plural(sats, 'sat', 'sats')}` }),
    ]),
  ])

  let notes
  if (blurb) {
    const who = h('cite', { class: 'mix-who', 'data-pubkey': blurb.boost.booster_pubkey || '' },
      shortNpub(blurb.boost.booster_npub))
    notes = h('blockquote', { class: 'mix-notes' }, [
      h('p', { text: `“${blurb.text}”` }),
      h('footer', {}, ['— ', who]),
    ])
  } else {
    notes = h('p', { class: 'mix-notes mix-notes--none', text: 'No liner notes. Just sats.' })
  }

  return h('li', { class: 'mix-track' }, [
    h('span', { class: 'mix-num', 'aria-hidden': 'true', text: String(i + 1).padStart(2, '0') }),
    h('div', { class: 'mix-body' }, [open, notes]),
  ])
}

// ── Mount ────────────────────────────────────────────────────────────
async function mount(root) {
  let data
  try {
    const resp = await fetch(API_URL, { headers: { Accept: 'application/json' } })
    if (!resp.ok) throw new Error('HTTP ' + resp.status)
    data = await resp.json()
  } catch (e) {
    console.warn('[mixtape] community boosts unavailable', e)
    return
  }
  const tracks = buildMixtape(data)
  if (!tracks.length) return

  // The feed's own module draws the card; loaded on first click, then kept.
  let modP = null
  const feedMod = () => (modP ||= import('/assets/js/feeds-podcasts.js'))
  let itemsByGuid = null
  async function onOpen(track, trigger) {
    lastTrigger = trigger
    trigger.setAttribute('aria-busy', 'true')
    try {
      const mod = await feedMod()
      // The card shows every boost the episode ever got, as the feed does,
      // not just this week's.
      itemsByGuid ||= new Map(mod.buildEpisodes(data).map((it) => [it.guid, it]))
      const item = itemsByGuid.get(track.guid) || mod.itemFromRecords(track.ep, track.show)
      const card = await mod.openEpisodeCard(item)
      openModal(card, track.ep.title || 'Episode')
    } catch (e) {
      console.error('[mixtape] could not open the episode', e)
    } finally {
      trigger.removeAttribute('aria-busy')
    }
  }

  const list = root.querySelector('[data-mixtape-list]')
  list.replaceChildren(...tracks.map((t, i) => trackEl(t, i, onOpen)))
  root.hidden = false

  // Names for the liner-note credits, through the feed's profile lookup.
  const pks = [...new Set(tracks.map((t) => t.blurb?.boost.booster_pubkey).filter(Boolean))]
  if (!pks.length) return
  try {
    const mod = await feedMod()
    await mod.fetchProfilesInto(pks)
    for (const cite of list.querySelectorAll('cite[data-pubkey]')) {
      const p = mod.profileFor(cite.dataset.pubkey)
      const name = (p?.name || p?.display_name || '').trim()
      if (name) cite.textContent = name
    }
  } catch { /* npub stubs stay */ }
}

const root = document.getElementById('mixtape')
if (root) mount(root)
