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

// The slide (Josh, 2026-12-17: "2x faster and smoother"): our own eased
// glide rather than the browser's smooth scroll, which fights the row's
// mandatory scroll-snap and stutters. Snap is held off while it moves and
// put back when it lands on a card; a touch, wheel or key stops it where
// it is. Under prefers-reduced-motion it is a cut.
const GLIDE_MS = 650
let glide = null
const easeInOut = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2)
function stopGlide() {
  if (!glide) return
  cancelAnimationFrame(glide.raf)
  glide.t.style.scrollSnapType = ''
  glide = null
}
function glideTo(t, left) {
  stopGlide()
  const max = t.scrollWidth - t.clientWidth
  left = Math.max(0, Math.min(left, max))
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { t.scrollLeft = left; return }
  const from = t.scrollLeft
  if (Math.abs(left - from) < 1) return
  const start = performance.now()
  t.style.scrollSnapType = 'none'
  glide = { t, raf: 0 }
  const frame = (now) => {
    const p = Math.min(1, (now - start) / GLIDE_MS)
    t.scrollLeft = from + (left - from) * easeInOut(p)
    if (p < 1) glide.raf = requestAnimationFrame(frame)
    else { t.style.scrollSnapType = ''; glide = null }
  }
  glide.raf = requestAnimationFrame(frame)
}

// The scroll position that puts card i at the row's left edge.
function cardLeft(t, card) {
  return t.scrollLeft + card.getBoundingClientRect().left - t.getBoundingClientRect().left - 4
}

$arrows?.addEventListener('click', (e) => {
  const btn = e.target.closest('.hb-arrow[data-dir]')
  const t = track()
  if (!btn || !t) return
  // Card to card, by the cards' own positions, so none is cut off.
  const cards = [...t.querySelectorAll(':scope > li')]
  const box = t.getBoundingClientRect()
  const current = Math.max(0, cards.findIndex((c) => c.getBoundingClientRect().left >= box.left - 2))
  const target = cards[Math.max(0, Math.min(cards.length - 1, current + Number(btn.dataset.dir)))]
  if (target) glideTo(t, cardLeft(t, target))
})
window.addEventListener('resize', syncArrows, { passive: true })

// Auto-advance (Josh, 2026-12-17; every 3 s since lb-v146): one card every AUTO_MS while the row is
// on screen. It holds for RESUME_MS after someone uses the row (a tap, a
// swipe, a sideways wheel, a key, an arrow), stops while a reply is being
// typed in it, in a hidden tab, and for good once the Pause button is
// pressed. It does NOT pause on hover: a mouse left over the section after
// scrolling down to it kept it still forever (Josh: "it doesn't auto
// move"). Under prefers-reduced-motion it still advances, but as a cut, not
// a slide. It never scrolls into the Load more / See all tile: from the
// last card it goes back to the newest.
const AUTO_MS = 3000
const RESUME_MS = 8000
const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
const auto = { typing: false, stopped: false, pausedUntil: 0 }
const holdAuto = () => { auto.pausedUntil = Date.now() + RESUME_MS }
const $toggle = document.getElementById('home-boosts-autoplay')
const PAUSE_SVG = '<svg viewBox="0 0 12 12" width="11" height="11" fill="currentColor" aria-hidden="true"><path d="M2.2 1.6h2.7v8.8H2.2zM7.1 1.6h2.7v8.8H7.1z"/></svg>'
const PLAY_SVG = '<svg viewBox="0 0 12 12" width="11" height="11" fill="currentColor" aria-hidden="true"><path d="M3 1.4l7.4 4.6L3 10.6z"/></svg>'

// Why the last tick did not move, for anyone checking a still carousel:
// type __hbAuto in the console (or load the page with ?hbdebug to log it).
const hbDebug = /[?&]hbdebug\b/.test(location.search)
window.__hbAuto = { reason: 'not started', ticks: 0, moves: 0, reducedMotion: !!reduceMotion?.matches }
function report(reason) {
  const st = window.__hbAuto
  st.ticks++
  if (reason === 'moved') st.moves++
  if (hbDebug && reason !== st.reason) console.info('[home-boosts] auto-advance:', reason)
  st.reason = reason
}

// On screen, measured at each tick (no observer to miss an event): some of
// the row lies in the middle 60% of the window.
function rowOnScreen() {
  const r = $list.getBoundingClientRect()
  const top = innerHeight * 0.2, bottom = innerHeight * 0.8
  return r.height > 0 && r.bottom > top && r.top < bottom
}

function autoAdvance() {
  if (auto.stopped) return report('paused by the Pause button')
  if (auto.typing) return report('a reply is being typed')
  if (document.hidden) return report('tab hidden')
  if (Date.now() < auto.pausedUntil) return report('held after someone used the row')
  if (!rowOnScreen()) return report('off screen')
  const t = track()
  if (!t) return report('no boosts yet')
  if (t.scrollWidth <= t.clientWidth + 4) return report('everything fits, nothing to scroll')
  const cards = [...t.querySelectorAll(':scope > li:not(.hb-end)')]
  if (!cards.length) return report('no boosts yet')
  // Go card to card by the cards' own positions (the scroll-snap points),
  // never by an estimated step: a target between snap points snaps back.
  const box = t.getBoundingClientRect()
  const last = cards[cards.length - 1]
  let left
  if (last.getBoundingClientRect().right <= box.right + 2) {
    left = 0                                  // the last card is in view: back to the newest
  } else {
    const current = cards.findIndex((c) => c.getBoundingClientRect().left >= box.left - 2)
    const next = cards[Math.min(cards.length - 1, (current < 0 ? 0 : current) + 1)]
    left = cardLeft(t, next)
    // Never far enough to bring the Load more / See all tile into view.
    const stop = t.scrollLeft + last.getBoundingClientRect().right - box.left - t.clientWidth
    left = Math.max(0, Math.min(left, stop))
  }
  glideTo(t, left)
  report('moved')
}

const isTextEntry = (el) => !!el?.matches?.('textarea, input, [contenteditable="true"]')

if ($section && $list) {
  $section.addEventListener('focusin', (e) => { auto.typing = isTextEntry(e.target) })
  $section.addEventListener('focusout', (e) => { if (!isTextEntry(e.relatedTarget) || !$section.contains(e.relatedTarget)) auto.typing = false })
  for (const type of ['pointerdown', 'touchstart', 'keydown']) {
    $list.addEventListener(type, () => { stopGlide(); holdAuto() }, { passive: true })
  }
  $arrows?.addEventListener('pointerdown', holdAuto, { passive: true })
  // A sideways wheel or trackpad swipe is using the row; scrolling the page
  // down past it is not.
  $list.addEventListener('wheel', (e) => { if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) { stopGlide(); holdAuto() } }, { passive: true })
  $toggle?.addEventListener('click', () => {
    auto.stopped = !auto.stopped
    $toggle.setAttribute('aria-pressed', auto.stopped ? 'true' : 'false')
    $toggle.setAttribute('aria-label', auto.stopped ? 'Play the boosts carousel' : 'Pause the boosts carousel')
    $toggle.innerHTML = auto.stopped ? PLAY_SVG : PAUSE_SVG
    auto.pausedUntil = 0
  })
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
