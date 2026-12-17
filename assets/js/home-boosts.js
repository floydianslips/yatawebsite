// The homepage's tail: the boost wall, newest first, as a sideways carousel
// that advances on its own (Josh, 2026-12-17), 5 cards at a time with a Load more tile at the end of
// the track (Reed, 2026-11-08: the boosts page without its
// sort and range, "that way the homepage kind of never ends"). The cards
// are boosts-thread.js's (the booster's own note when the wall record has
// one, the show's otherwise), the action bar boost-actions.js's; sort and
// window read the record's settled time through boost-record.js, never the
// shown note's. No New Member badge: that is the boosts page's by design.
import { fetchBoostThread, renderChildCards, getBoostMeta } from '/assets/js/boosts-thread.js'
import { boostTimeOf } from '/assets/js/boost-record.js'
import { configureBoostActions } from '/assets/js/boost-actions.js'

const PAGE = 5

const $section = document.getElementById('home-boosts')
const $loading = document.getElementById('home-boosts-loading')
const $error = document.getElementById('home-boosts-error')
const $list = document.getElementById('home-boosts-list')
const $more = document.getElementById('home-boosts-more')
const $arrows = document.getElementById('home-boosts-arrows')

const state = { rootEvent: null, childrenOf: new Map(), shown: PAGE }

function boostTime(ev) { return boostTimeOf(ev, getBoostMeta(ev.id)) }

function paint() {
  if (!state.rootEvent) return
  const all = (state.childrenOf.get(state.rootEvent.id) || []).slice().sort((a, b) => boostTime(b) - boostTime(a))
  $loading.style.display = 'none'
  // A repaint (more cards, a like, a new boost) rebuilds the track: keep
  // the reader where they were in it.
  const scrolledTo = track()?.scrollLeft || 0
  $list.innerHTML = ''
  if (!all.length) {
    $list.appendChild(Object.assign(document.createElement('p'), { className: 'home-boosts-note', textContent: 'No boosts yet. Send one and it shows up here.' }))
    $more.hidden = true
    return
  }
  // renderChildCards reads its list from a Map keyed by the parent id; the
  // cards are cached by boosts-thread.js, so a repaint reuses the DOM.
  const page = all.slice(0, state.shown)
  renderChildCards(state.rootEvent.id, new Map([[state.rootEvent.id, page]]), $list)
  // The track's last tile: Load more while there is more, else the way to
  // the whole wall.
  const t = track()
  if (t) {
    const end = document.createElement('li')
    end.className = 'hb-end'
    if (page.length < all.length) {
      $more.hidden = false
      end.appendChild($more)
    } else {
      $more.hidden = true
      end.appendChild(Object.assign(document.createElement('a'), { className: 'home-boosts-more', href: '/boosts', textContent: 'See all boosts →' }))
    }
    t.appendChild(end)
    t.scrollLeft = scrolledTo
    if (!t.dataset.hbBound) {
      t.dataset.hbBound = '1'
      t.addEventListener('scroll', syncArrows, { passive: true })
    }
  }
  syncArrows()
}

// The carousel is renderChildCards' own list, laid out sideways by
// home-rails.css; the cards inside it are the boosts page's.
function track() { return $list.querySelector(':scope > .reply-children') }

function syncArrows() {
  const t = track()
  if (!$arrows) return
  const overflow = t && t.scrollWidth > t.clientWidth + 4
  $arrows.hidden = !overflow
  if (!overflow) return
  const [prev, next] = $arrows.querySelectorAll('.hb-arrow')
  prev.disabled = t.scrollLeft <= 4
  next.disabled = t.scrollLeft + t.clientWidth >= t.scrollWidth - 4
}

$arrows?.addEventListener('click', (e) => {
  const btn = e.target.closest('.hb-arrow')
  const t = track()
  if (!btn || !t) return
  // A card's width at a time, so a card is never cut off by the step.
  const card = t.querySelector(':scope > li')
  const step = card ? card.getBoundingClientRect().width + 16 : t.clientWidth * 0.9
  t.scrollBy({ left: Number(btn.dataset.dir) * step, behavior: 'smooth' })
})
window.addEventListener('resize', syncArrows, { passive: true })

// Auto-advance (Josh, 2026-12-17): one card every AUTO_MS while the row is
// on screen and nobody is using it. It stops while the pointer is over the
// section or focus is inside it (a reply being typed), for RESUME_MS after
// any touch, wheel, key or arrow press, in a hidden tab, and never runs
// under prefers-reduced-motion. It never scrolls into the Load more / See
// all tile: at the last card it goes back to the newest.
const AUTO_MS = 6000
const RESUME_MS = 12000
const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
const auto = { hovering: false, focused: false, visible: false, pausedUntil: 0 }
const holdAuto = () => { auto.pausedUntil = Date.now() + RESUME_MS }

function autoAdvance() {
  if (reduceMotion?.matches || auto.hovering || auto.focused || !auto.visible) return
  if (document.hidden || Date.now() < auto.pausedUntil) return
  const t = track()
  if (!t || t.scrollWidth <= t.clientWidth + 4) return
  const cards = [...t.querySelectorAll(':scope > li:not(.hb-end)')]
  if (!cards.length) return
  const last = cards[cards.length - 1]
  // The furthest the row may go with the end tile still out of view.
  const stop = Math.max(0, t.scrollLeft + last.getBoundingClientRect().right - t.getBoundingClientRect().left - t.clientWidth)
  const step = cards[0].getBoundingClientRect().width + 16
  const left = t.scrollLeft >= stop - 4 ? 0 : Math.min(t.scrollLeft + step, stop)
  t.scrollTo({ left, behavior: 'smooth' })
}

if ($section && $list) {
  $section.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') auto.hovering = true })
  $section.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') auto.hovering = false })
  $section.addEventListener('focusin', () => { auto.focused = true })
  $section.addEventListener('focusout', (e) => { if (!$section.contains(e.relatedTarget)) auto.focused = false })
  for (const type of ['pointerdown', 'touchstart', 'wheel', 'keydown']) {
    $section.addEventListener(type, holdAuto, { passive: true })
  }
  if ('IntersectionObserver' in window) {
    new IntersectionObserver((entries) => {
      auto.visible = entries.some((en) => en.isIntersecting)
    }, { threshold: 0.4 }).observe($list)
  }
  setInterval(autoAdvance, AUTO_MS)
}

$more.addEventListener('click', () => {
  state.shown += PAGE
  paint()
  // Bring the first of the new cards into view.
  const first = track()?.children[state.shown - PAGE]
  first?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'start' })
})

async function load() {
  // The action bar's Reply / Like / Zap need the login widget, which the
  // homepage loads lazily; start it alongside the thread fetch so it is up
  // by the time the cards paint (boost-actions polls for it for 10 s).
  try { window.__lbEnsureWidgetLoaded?.()?.catch?.(() => {}) } catch {}
  let painted = false
  try {
    const { rootEvent, childrenOf, error } = await fetchBoostThread({
      onPartial: ({ rootEvent: r, childrenOf: c }) => {
        state.rootEvent = r
        state.childrenOf = c
        configureBoostActions({ rootEvent: r, childrenOf: c, rerender: paint })
        paint()
        painted = true
      },
    })
    if (error || !rootEvent) {
      // No boost-board root configured yet: say so rather than report an outage.
      if (error === 'invalid-root') { $loading.style.display = 'none'; $list.innerHTML = '<p class="replies-empty">No boosts yet.</p>'; return }
      if (!painted) showError()
      return
    }
    state.rootEvent = rootEvent
    state.childrenOf = childrenOf
    configureBoostActions({ rootEvent, childrenOf, rerender: paint })
    paint()
  } catch (e) {
    console.error('[home-boosts] failed', e)
    if (!painted) showError()
  }
}

function showError() {
  $loading.style.display = 'none'
  $error.style.display = 'block'
}

// Load as the section nears the viewport, like the rails above it.
if ($section && $list && $more) {
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      if (entries.some((en) => en.isIntersecting)) { io.disconnect(); load() }
    }, { rootMargin: '600px 0px' })
    io.observe($section)
  } else {
    load()
  }
}
