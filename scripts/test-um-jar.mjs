// The Like'um Jar's page rules (assets/js/um-jar.js). Run: node scripts/test-um-jar.mjs
import {
  normalizeJar, fillFraction, nextMilestone, isLightningAddress, ummiest, minuteLabel, speakerName, UNNAMED, describeCounts,
  fillerPct, pctLabel, everyLabel, meter, awards, MIN_WORDS_FOR_AWARD, BUBBLE_WORDS, normalizeChipIns, chipperName, coverComment,
  EVERYDAY_UMS, umsPer100, compareRows,
} from '../assets/js/um-jar.js'

let fails = 0
const ok = (name, cond, detail = '') => {
  if (cond) { console.log('ok   ' + name); return }
  fails++
  console.log('FAIL ' + name + (detail ? '\n     ' + detail : ''))
}

// The shape bots/um-jar/um_jar.py#build_output writes.
const raw = {
  generated_at: '2026-12-20T01:00:00Z',
  sats_per_um: 21,
  sats_per_like: 10,
  lightning_address: 'likeum@getalby.com',
  balance_sats: 1234,
  totals: { ums: 13, likes: 4, episodes: 2, owed_sats: 313, paid_sats: 230 },
  hosts: [
    { name: 'Permanerd', ums: 10, likes: 2, sats: 230 },
    { name: null, ums: 3, likes: 2, sats: 83 },
    { name: '', ums: 4, likes: 0 },
    { name: 'Zero', ums: 0, likes: 0 },
  ],
  episodes: [
    { episode: '023', title: 'Soil', date: '2026-12-08', ums: 10, likes: 2, speakers: true,
      by_speaker: { Permanerd: { ums: 10, likes: 2 } }, per_minute: { minute: 4, fillers: 3 }, owed_sats: 230, paid_sats: 230 },
    { episode: '024', title: 'Sats', date: 'nope', ums: 3, likes: 2, speakers: false, by_speaker: {},
      per_minute: { minute: 5, fillers: 1 }, owed_sats: 83, paid_sats: 0 },
    { episode: '../x', ums: 99 },
    null,
  ],
}
const j = normalizeJar(raw)
ok('sats in the jar is the balance when known', j.jarSats === 1234 && j.balanceKnown)
ok('falls back to what was paid in', normalizeJar({ ...raw, balance_sats: null }).jarSats === 230)
ok('totals by word', j.ums === 13 && j.likes === 4)
ok('the breakdown by word, at each rate', JSON.stringify(j.byWord) === '[{"word":"um","count":13,"sats":273},{"word":"like","count":4,"sats":40}]')
ok('a like costs an um when no like rate', normalizeJar({ sats_per_um: 5, totals: { likes: 2 } }).byWord[1].sats === 10)
ok('bad episodes dropped, newest first', j.episodes.map((e) => e.episode).join() === '024,023')
ok('a bad date is dropped', j.episodes[0].date === null)
ok('a one-filler peak is not a peak', j.episodes[0].peak === null && j.episodes[1].peak.fillers === 3)
ok('unnamed flagged', j.anyUnnamed === true)
ok('by speaker: named, unnamed, no blanks or zeros',
  JSON.stringify(j.hosts.map((h) => [h.name, h.ums, h.likes, h.sats])) === '[["Permanerd",10,2,230],[null,3,2,83]]')
ok('by speaker: shares add up', Math.abs(j.hosts.reduce((s, h) => s + h.share, 0) - 1) < 1e-9 && Math.round(j.hosts[0].share * 100) === 71)
ok('by speaker: sats default to the rates', normalizeJar({ ...raw, hosts: [{ name: 'A', ums: 2, likes: 1 }] }).hosts[0].sats === 52)
ok('an older file (ums only) still reads', normalizeJar({ hosts: [{ name: 'A', ums: 2 }], episodes: [{ episode: '1', ums: 2, by_speaker: { A: 2 }, per_minute: { minute: 1, ums: 2 } }] }).episodes[0].bySpeaker[0].ums === 2)
ok('unnamed label', speakerName(null) === UNNAMED && speakerName('Permanerd') === 'Permanerd')
ok('episode by speaker', j.episodes[1].bySpeaker[0].name === 'Permanerd' && j.episodes[1].bySpeaker[0].likes === 2)
ok('garbage never throws', normalizeJar(null).ums === 0 && normalizeJar('x').episodes.length === 0 && normalizeJar({ hosts: 'x', episodes: {} }).hosts.length === 0)
ok('negative and string numbers cleaned', normalizeJar({ balance_sats: -5, totals: { ums: '7' } }).jarSats === 0 && normalizeJar({ totals: { ums: '7' } }).ums === 7)

ok('address check', isLightningAddress('likeum@getalby.com') && !isLightningAddress('javascript:alert(1)@x.com') && !isLightningAddress('a@b') && !isLightningAddress(null))
ok('a bad address is dropped', normalizeJar({ lightning_address: 'lightning:x' }).address === null)

ok('milestones', nextMilestone(0) === 1000 && nextMilestone(1000) === 2100 && nextMilestone(2100000) === 4200000)
ok('fill: empty is empty', fillFraction(0) === 0 && fillFraction(-3) === 0 && fillFraction(NaN) === 0)
ok('fill: a sliver shows', fillFraction(1) === 0.04)
ok('fill: never over full', fillFraction(999) <= 1 && fillFraction(999) > 0.9)

ok('busiest episode', ummiest(j.episodes, 1)[0].episode === '023')
ok('counts read aloud', describeCounts({ ums: 1, likes: 2 }) === '1 um, 2 likes' && describeCounts({ likes: 1 }) === '1 like' && describeCounts({}) === 'none counted')
ok('the title loses its leading number', normalizeJar({ episodes: [{ episode: '24', title: '#24 Beautiful Community' }, { episode: '3', title: '003. Soil' }, { episode: '5', title: '50 Ways' }] }).episodes.map((e) => e.title).join('|') === 'Beautiful Community|50 Ways|Soil')
ok('minute labels', minuteLabel(4) === '4:00' && minuteLabel(75) === '1:15:00')

// Words and the filler share.
const w = normalizeJar({
  sats_per_um: 21,
  totals: { ums: 30, likes: 10, words: 4000 },
  hosts: [
    { name: 'Permanerd', ums: 10, likes: 5, words: 3000 },
    { name: 'Oshi', ums: 20, likes: 5, words: 1000 },
    { name: null, ums: 1, likes: 0, words: 50 },
  ],
  episodes: [
    { episode: '1', ums: 20, likes: 5, words: 1000, per_minute: { minute: 3, fillers: 6 } },
    { episode: '2', ums: 10, likes: 5, words: 3000 },
    { episode: '3', ums: 0, likes: 0, words: 20 },
  ],
})
ok('total words and filler %', w.words === 4000 && w.pct === 1)
ok('a speaker\'s filler %', w.hosts[0].pct === 0.5 && w.hosts[1].pct === 2.5)
ok('an episode\'s filler %', w.episodes.find((e) => e.episode === '001').pct === 2.5)
ok('no words, no percentage', fillerPct(5, 0) === null && pctLabel(null) === '–' && normalizeJar({ totals: { ums: 3 } }).pct === null)
ok('percent labels', pctLabel(1.03864) === '1.04%' && pctLabel(12.345) === '12.3%' && pctLabel(0) === '0.00%')
ok('one filler every N words', everyLabel(40, 4000) === 'one filler every 100 words' && everyLabel(0, 10) === null && everyLabel(5, 5) === 'a filler every word (!)')
ok('the meter', meter(0.2).label === 'Smooth operator' && meter(1).label === 'Thinking out loud' && meter(9).at === 1 && meter(9).label === 'Like, totally um' && meter(null).at === 0)
const aw = awards(w)
const byKey = Object.fromEntries(aw.map((a) => [a.key, a]))
ok('award: the champion is the highest share, not the most fillers', byKey.champion.who === 'Oshi')
ok('award: the unnamed bucket never wins', !aw.some((a) => a.who === UNNAMED))
ok('award: thickest and smoothest', byKey.thick.episode === '001' && byKey.smooth.episode === '002')
ok('award: a short episode never wins smoothest', MIN_WORDS_FOR_AWARD === 1000 && byKey.smooth.episode !== '003')
ok('award: busiest minute', byKey.minute.line === '6 fillers in 60 seconds')
ok('awards: nothing to give, none given', awards(normalizeJar({})).length === 0)
ok('by speaker: role kept, Host by default', (() => { const hs = normalizeJar({ hosts: [{ name: 'A', ums: 1 }, { name: 'B', role: 'Guest', ums: 1 }, { name: null, ums: 1 }] }).hosts; return hs[0].role === 'Host' && hs[1].role === 'Guest' && hs[2].role === null })())
ok('uhs: kept apart inside ums', (() => { const u = normalizeJar({ sats_per_um: 10, totals: { ums: 10, uhs: 4, likes: 1 }, episodes: [{ episode: '1', ums: 10, uhs: 4, likes: 1 }] }); return u.uhs === 4 && JSON.stringify(u.byWord.map((w) => [w.word, w.count, w.sats])) === '[["um",6,60],["uh",4,40],["like",1,10]]' && u.episodes[0].uhs === 4 })())
ok('uhs: an older file has none', normalizeJar({ totals: { ums: 3 } }).uhs === 0 && normalizeJar({ totals: { ums: 3 } }).byWord.length === 2)
ok('uhs: never more than ums', normalizeJar({ totals: { ums: 2, uhs: 9 } }).uhs === 2)
ok('describeCounts: ums, uhs, likes', describeCounts({ ums: 10, uhs: 3, likes: 2 }) === '7 ums, 3 uhs, 2 likes' && describeCounts({ ums: 1, uhs: 1 }) === '1 uh')
ok('bubbles: every counted filler takes a turn', ['um', 'uh', 'like', 'umm', 'uhh', 'uhm'].every((w) => BUBBLE_WORDS.includes(w)))

const tabRaw = {
  sats_per_um: 20,
  totals: { ums: 10, uhs: 2, likes: 4, billed: { ums: 6, uhs: 1, likes: 2, sats: 160 } },
  payers: ['Permanerd', 'Oshi'],
  hosts: [{ name: 'Permanerd', pays: true, ums: 6, likes: 2, sats: 160 }, { name: 'Eric Veal', role: 'Guest', ums: 4, likes: 2, sats: 120 }],
  chipped_in: { total_sats: 150, count: 2, people: [{ name: 'Kade', npub: 'npub1kadexyz', sats: 100, count: 1, for: ['Eric Veal'] }, { name: '', sats: 50, count: 1 }],
    for: { 'Eric Veal': 100 }, recent: [{ name: 'Kade', sats: 100, date: '2026-12-19', message: 'for Eric', for: ['Eric Veal'] }] },
}
const tj = normalizeJar(tabRaw)
ok('tab: billed part read', tj.billed.ums === 6 && tj.billed.sats === 160 && tj.payers.join() === 'Permanerd,Oshi')
ok('tab: an older file bills everything', (() => { const o = normalizeJar({ sats_per_um: 20, totals: { ums: 3, likes: 1 } }); return o.billed.ums === 3 && o.billed.sats === 80 })())
ok('tab: payers flagged, guests left to cover', tj.hosts[0].pays === true && tj.hosts[0].paidIn === 0 && tj.hosts[0].left === 160 && tj.hosts[1].pays === false && tj.hosts[1].covered === 100 && tj.hosts[1].left === 20)
ok('tab: a payer who paid in is paid up', (() => {
  const o = normalizeJar({ ...tabRaw, hosts: [{ ...tabRaw.hosts[0], paid_in: 160 }, { ...tabRaw.hosts[1], paid_in: 999 }] })
  return o.hosts[0].paidIn === 160 && o.hosts[0].left === 0 && o.hosts[1].left === 20 // a guest's paid_in is not their cover
})())
ok('tab: part paid leaves the rest', normalizeJar({ ...tabRaw, hosts: [{ ...tabRaw.hosts[0], paid_in: 60 }] }).hosts[0].left === 100)
ok('everyday ums: the study figure, with a link', EVERYDAY_UMS.per100 === 2.56 && EVERYDAY_UMS.url.startsWith('https://'))
ok('umsPer100', umsPer100(1736, 227846).toFixed(2) === '0.76' && umsPer100(5, 0) === null)
ok('compare: none is empty', compareRows(null, { ums: 1, words: 100 }).length === 0 && normalizeJar({}).compare.length === 0)
ok('compare: YATA and everyday talk ranked in', (() => {
  const r = compareRows({ shows: [{ name: 'Big Show', ums: 300, words: 10000, episodes: 3 }, { name: '', ums: 1, words: 9 }, { name: 'Nowords', ums: 5, words: 0 }] },
    { ums: 76, words: 10000, episodes: 24 })
  return r.map((x) => x.name).join() === 'Big Show,Everyday conversation,YATA' && r[2].yata === true && r[1].everyday === true && r[0].per100 === 3
})())
ok('chip-ins: read and ranked', tj.chippedIn.totalSats === 150 && tj.chippedIn.people[0].name === 'Kade' && tj.chippedIn.people[1].name === null && tj.chippedIn.recent[0].via === 'boost')
ok('chip-ins: none known is null', normalizeChipIns(null) === null && normalizeJar({}).chippedIn === null)
ok('chip-ins: a bad npub is dropped', normalizeChipIns({ people: [{ npub: 'javascript:x', sats: 5 }] }).people[0].npub === null)
ok('chipperName', chipperName({ name: 'Kade' }) === 'Kade' && chipperName({ npub: 'npub1abcdefghijklmnop' }) === 'npub1abcdefg…' && chipperName({}) === 'Someone')
ok('coverComment', coverComment('Eric Veal') === "Like'um Jar: for Eric Veal's ums" && coverComment(null) === "Like'um Jar")

if (fails) { console.log(`\n${fails} failed`); process.exit(1) }
console.log('\nall passed')
