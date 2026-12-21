// The Like'um Jar's strip under the home page's quick links (Josh,
// 2026-12-21: "add the jar to the home page at the top somewhere. make it
// fit in well"). The strip ships with a line that needs no data; this fills
// in the live numbers from /api/um-jar through the page's own rules
// (um-jar.js), and leaves that line alone if the jar can't be read.
import { normalizeJar, fmt, pctLabel, METER_MAX } from '/assets/js/um-jar.js'

async function paint() {
  const line = document.getElementById('home-umjar-line')
  if (!line) return
  let j
  try {
    const res = await fetch('/api/um-jar', { headers: { Accept: 'application/json' } })
    if (!res.ok) return
    j = normalizeJar(await res.json())
  } catch {
    return
  }
  const fillers = j.ums + j.likes
  if (!fillers) return
  const parts = [`${fmt(fillers)} ums, uhs and likes so far`]
  if (j.pct != null) parts.push(`${pctLabel(j.pct)} of every word`)
  if (j.payers.length && j.billed.sats) parts.push(`${fmt(j.billed.sats)} sats on the hosts’ tab`)
  line.textContent = parts.join(' · ')
  const fill = document.getElementById('home-umjar-fill')
  if (fill && j.pct != null) {
    fill.style.width = `${Math.min(100, (j.pct / METER_MAX) * 100)}%`
    fill.parentElement.hidden = false
  }
}

paint()
