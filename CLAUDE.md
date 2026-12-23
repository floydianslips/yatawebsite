# YATA (You Are The Algo) — Claude Code Notes

This repo holds two related things:

- **Website** (root): the public youarethealgo.com site — `index.html`,
  `boosts.html`, `assets/`, `functions/`, `transcripts/`, etc.
- **Bots** (`bots/`): automated Nostr publishing bots that monitor incoming
  Lightning payments via Alby Hub and publish kind-1 notes to Nostr.

**This is a fork of the Local Bitcoiners site** (localbitcoiners.com),
rebranded for YATA, hosted by Permanerd (Oshi left the show 2026-12-16).
The dated notes below keep their upstream history: "Reed" and "Rev" are
Local Bitcoiners' hosts, and an "lb-vNN" is a service-worker version (the
`lb-` prefix was kept). Where a note names Reed as the person to ask, ask
Josh. Code identifiers still say `lb` / `reed_sats` / `rev_sats` in places;
`reed_sats` is Permanerd's column and `rev_sats` Oshi's. When a note here
disagrees with the code, the code is the YATA truth and the note is LB's.

## Working in this repo

Josh manages both the website and the bots from this directory. When asked
to make changes, look at the file paths in the request to figure out which
side you're on. Website changes don't need to know about the bots, and bot
changes don't need to know about the website — but you're free to work on
either side.

## ⚠️  Editing `bots/` is fine — but STOP before any publish or payment

You can freely edit bot code, configs, and refactors. The hard line is at
*execution that can't be undone*: the bots sign with real Nostr keys and
publish irreversible events to public relays, and they move real sats.

**Confirm with Josh before running anything that signs/publishes Nostr
events or sends payments** — that includes live bot runs, publish/send
commands, and the weekly leaderboard publish path. Code edits, dry runs,
and read-only inspection don't need a check-in.

Watch the subtle invariants that aren't always visible from the code
(sat-split divisors, episode-id key shapes, state-file conventions) — a
wrong publish can't be undone, so when a code change feeds the publish
path, double-check those before you let it run.

## The login/boost widget (post-OnlyBoosts-port, lb-v70)

The boost flow was ported back from the OnlyBoosts fork in 2026-08 (merge
`f7ea1e3`). Four invariants fail silently if missed:

- **Every widget change ends the same way**: `cd login-widget && npm run build`
  (three vite targets, including the edge signer
  `functions/_shared/nostr-sign.js`), bump `VERSION` in `sw.js`, commit the
  rebuilt bundle, then run the five test scripts from the repo root:
  `node scripts/test-sign-boost.mjs`, `test-boost-modal-render.mjs`,
  `test-keysend-upgrade.mjs`, `test-boostbox.mjs`, `test-payment-lookup.mjs`.
  They prove shapes, not rendering — after a structural change, open a modal
  in a browser.
- **`assets/css/theme.css` and the widget's `var()` fallbacks are mirrors.**
  Every `var()` in `login-widget/src` carries a literal fallback equal to its
  token (a stale cached theme.css against a fresh bundle otherwise renders the
  modal transparent). `test-boost-modal-render.mjs` fails on drift; edit the
  token and re-mirror the fallbacks in one commit.
- **`functions/api/sign-boost.js` signs with the SHOW KEY** (`LB_SIGN_NSEC`
  secret + `SIGN_RATELIMIT` KV, set on Preview and Production). Its validators
  restate constants from the widget builders (banner URLs, feed guid, the
  amount cap) — change both sides in one commit; `test-sign-boost.mjs` feeds
  the validators from the shipped builders and fails on drift. If a builder
  emits a new tag, add it to that family's allowlist in the same change.
- **The site-signed show note must stay byte-identical to the bots' standalone
  note** (`bots/shared/boost_formatter.py#format_note_from_info` +
  `build_boost_claim_tags`): the bots skip their own standalone when the
  receipt's `share_note` author is the show pubkey, precisely because the
  site's note is theirs. Change the bot's note format and
  `buildShowSiteNoteTemplate` in `login-widget/src/lib/boostagram.js`
  together, or the texts drift apart on the show's own profile. Since
  2026-11-25 (lb-v105) both sides' 🔗 line is `https://youarethealgo.com/ep###`,
  never the Fountain page, so the feed's `<link>` is free to point here.

Two payment-path rules ported from OnlyBoosts on 2026-09-04 (their 1f673bd5
and 18d0febb), applied to BOTH boost paths here, since the show's own leg
runner (`payAllLegs.js`) restates the keysend leg rather than importing it:

- **The wallet is the second source of truth for an unconfirmed leg.**
  `paymentLookup.js` (pure) + `nwc.js#lookupPayment` (NIP-47 `lookup_invoice`
  by payment hash, through the raw `executeNip47Request` because the SDK's
  `lookupInvoice` rejects a keysend's empty invoice) +
  `externalBoost.js#confirmLegSettled` (wallet and LUD-21 under one deadline).
  A keysend stamps sha256(preimage) on the leg *before* the pay call so a lost
  reply still leaves something to look up. Every ambiguous-payment site goes
  through `confirmLegSettled`: the external leg loop and its watcher / Check
  again, `payAllLegs.js`, the retry guard in `MultiLegBoostForm.jsx`, and
  `payInvoiceVerified`. ⚠️ Only the wallet's explicit `state: "failed"` moves
  UNCERTAIN to FAILED (the status that offers a re-pay); it is never inferred
  from NOT_FOUND, a missing `settled_at`, or an error. `test-payment-lookup.mjs`
  is red on each of those inferences and scans the call sites.
- **A node address is not always a pubkey.** A value block's `type: "node"`
  recipient may be the whole connection string `<pubkey>@<host>:<port>`, and
  a wallet refuses it. `keysendLookup.js#nodePubkeyOf` takes the head under
  the strict compressed-pubkey test; all four keysend call sites (both paths,
  NWC and WebLN) pay what it returns and fail cleanly before any wallet is
  asked when it returns null. `leg.recipient.address` stays as published.
  `test-keysend-upgrade.mjs` scans the call sites.

## The show's own leg is a keysend when it can be (lb-v153, 2026-12-17)

Josh's ask: a site boost showed in the show's Alby Hub as only
`{"app_id":35,"comment":"YATAEp024"}`. Now `payAllLegs.js#prepareOwnKeysend`
pays the show's own address (`META_PUBLISH_ALLOWLIST`) as a keysend with a
Podcasting 2.0 boostagram (TLV 7629169) when the wallet can keysend and
`/.well-known/keysend/yatapermanerd` (via `/api/keysend`) names the node AND
its `696969` routing record (`"35"`, the ingest sub-wallet; no record, no
keysend). Every other leg, and every wallet that cannot keysend, pays by
invoice as before, with the comment now `YATAEp024 | From: <name> | <message>`
(`formatBoostComment`, cut by `truncateComment` in UTF-8 bytes). Things that
fail silently if missed:

- **The bots route the keysend by `yata_tag` in the RAW TLV.** Alby Hub's
  `boostagram` field is a typed struct that drops unknown fields; the raw
  record is in `metadata.tlv_records` (`raw_boostagram_from_tx`,
  `website_keysend_match` in `boost_formatter.py`), checked before every other
  dispatch, then `_classify_website` as for an invoice leg. With no 30078 on
  the relays the TLV stands in (`_website_event_from_tlv`). Without
  `metadata` the leg would classify as an ordinary keysend.
- **The 30078 is keyed on the hash the keysend settled under.** NWC is
  handed our preimage, so presign signs over sha256 of it; if the wallet
  settles under another (or it is WebLN, which takes none) the leg's
  `paymentHash` is replaced and a burner 30078 is published for it.
- **The show's invoice leg carries a Helipad link after the tag** (lb-v154):
  `YATAEp024 | rss::payment::boost https://tardbox.com/boost/… | From: … | …`
  (`showLegComment` → `fetchBoostDescriptor`, first the site's own store
  `/api/rss-payment`, served at `/boostagram/<id>` as an `x-rss-payment`
  header (lb-v157; KV `BOOST_META`, else `SIGN_RATELIMIT`, prefix `rsspay:`;
  Helipad must list the site's host in its metadata whitelist), then
  `/api/boostbox` (tardbox.com, needs `BOOSTBOX_API_KEY`); with neither the
  link is left out). `scripts/test-rss-payment.mjs` holds the store.
  Helipad finds the link anywhere in the memo and, with its fetch-metadata
  setting on, files the boost under YATA. The link goes whole or not at
  all; From / message are trimmed first.
- **`website_comment_re` accepts the tag bare or followed by ` |…`**
  (`feeds.py`); the tag always leads the comment. `scripts/test-show-keysend.mjs`
  and `bots/shared/test_feed_gate.py` (`test_website_keysend`) hold both.

## "Pay with any wallet" on show and episode boosts (lb-v175, episodes lb-v176, 2026-12-22)

Josh: "it is for the show, it can be from any wallet". Under the Boost button,
an invoice as a QR code and an "Open in wallet" link, for a wallet that can't
connect (Wallet of Satoshi). Offered only while the whole boost goes to the
show's one address (`canPayWithAnyWallet`), or to the Splits wallet (next
section). A Feature boost never offers it. Episodes whose feed value block pays
someone else (1, 2, 21, 22 and 23 on 2026-12-22) pay the Splits wallet (lb-v177).
Things that fail silently if missed:

- **The 30078 is on a relay before the code is on the screen**
  (`prepareShowInvoice`, payAllLegs.js), and no relay means no code. The donor
  may pay and never come back, and the bots skip a payment with no 30078.
- **"Paid" comes only from the invoice's LUD-21 verify URL**
  (`invoiceWatch.js`, `AnyWalletInvoice.jsx`), which getalby.com returns. The
  paid boost then goes through `submitBoost` with `PAID_ELSEWHERE_WALLET`,
  which sends nothing, so the note and receipt are the usual ones (receipt
  `wallet` = `invoice`). Closed early: no receipt, and the bots post the note.
- **Waiting is never an in-flight boost**: that arms a beforeunload prompt on
  the tap that opens the wallet app. `scripts/test-any-wallet.mjs` holds all this.

## Splits: one code on an episode that shares its boosts (lb-v176, 2026-12-23)

Josh: "is there any way to split them?", then "a hard stop so nobody else can
break in and spend more?". The QR code pays the WHOLE boost to an Alby Hub
sub-wallet, "Splits", and `bots/splits/splits.py` pays each guest from it, then
moves the rest to the show. Setup and commands: `bots/splits/README.md`. The
wallet is yatasplits@getalby.com, Hub id 64: `SPLITS_LN_ADDRESS`
(`recipientOverrides.js`; empty it and rebuild to take the button off those
episodes) and `SPLITS_APP_ID` (`bots/shared/feeds.py`, on the server first);
`test-any-wallet.mjs` fails on the address without the id. Things that fail
silently if missed:

- **The bot's connection is the Splits sub-wallet's own**, never the show's:
  that wallet's balance is the hard stop. The bot also refuses a payment whose
  `metadata.app_id` is not `SPLITS_APP_ID`.
- **Who and how much come from the feed and the wallet**, never the comment,
  the 30078 or the boost record, which the payer writes. The `YATAEpNNN` tag
  only picks which episode's split applies.
- **⚠️ `--pay` moves real sats** and also needs `SPLITS_LIVE=yes`. The ledger is
  saved before each send; an uncertain send is never repeated (`--mark-paid` /
  `--mark-unpaid`); no boost sends out more than it brought in, counting Alby
  Hub's fee reserve (1%, at least 10 sats) for every payment still unsettled.
- **One boost, one row.** `classify_lb_tx` reads a boost in Splits as exactly
  what landed (`is_splits_tx`). The show's share must never carry a `YATAEp`
  tag or an `rss::payment` link, or it becomes a second boost.
  `test_splits.py` and `test_feed_gate.py` hold these.

## Pausing the site's boost notes (lb-v158, 2026-12-17)

Josh: "can the nostr posting be paused while trying to sort out helipad?"
The kind 1 boost notes (the booster's own, and the show-key one from
`/api/sign-boost`) are paused when the Cloudflare variable
`BOOST_NOTES_PAUSED` is `true`/`1`/`yes`, and ALWAYS on a `*.pages.dev`
host, so a preview deployment never posts (`functions/_shared/boost-notes-pause.js`,
`/api/boost-notes`, the widget's `notePause.js`). `/api/sign-boost` refuses
while paused (a cached older widget cannot post through it). Payments, the
hidden 30078 records and the boost receipts go on; a paused note reads as
`share_status: failed` on the receipt, so the bots post their own standalone
when they run. Every boost note goes through `publishBoostNote`;
`scripts/test-note-pause.mjs` holds it. Event announcements are not paused.

## After the Primal worm (security-port, ported from upstream Local Bitcoiners 2026-12-15)

On 2026-12-09 a worm spread through primal.net (PrimalHQ/primal-web-app
#253): a note token like `javascript:...//HTTPs://player.twitch.tv/abc`
passed a client's unanchored embed regex, became an iframe src, stole keys
and NWC strings and reposted itself. The Coordinator reviewed this site and
the bots read-only (no live hole of that kind here); these are the site's
fixes, ported to YATA on 2026-12-15. Things that fail silently if missed:

- **An invoice must demand exactly what was asked for.** The zap
  (`boost-actions.js`) and the merch checkout (`merch.js#fetchInvoice`) ask a
  stranger's LNURL endpoint for an invoice and the wallet pays whatever the
  bolt11 says, silently over NWC. Both refuse, before any pay call, an
  invoice whose amount is not the one asked for, has none, or cannot be read
  (`assets/js/bolt11-amount.js`, `scripts/test-bolt11-amount.mjs`, which
  scans the call sites). The widget's boost legs refused a mismatch already
  and now refuse an amountless invoice (`isAmountlessBolt11` in
  `fetchLnurlInvoice`); an unreadable amount still passes there, by its own
  documented rule.
- **Feed HTML is read through DOMParser, never innerHTML on the page**
  (`stripHtml` in `index.html` and `episodes.html`; `<img onerror>` in a
  description ran). The public CORS proxies (allorigins, corsproxy) are
  gone: they chose the XML these pages render and cache in localStorage.
  `/api/rss` is the only source.
- **The show key signs only text the untrusted-text rule leaves unchanged.**
  `login-widget/src/lib/untrustedText.js` is the JavaScript copy of the bots'
  `bots/shared/untrusted_text.py` (its docstring is the rule: line breaks to
  LF, invisible, bidi and control characters removed, an unsafe scheme
  glued to its next character given a space, names one line of 40 code
  points). The show, Podcast Boosts and donation builders apply it to every
  stranger's string (another podcast's titles included), and
  `/api/sign-boost` refuses content that is not a fixed point
  (`untrustedTextClean`), importing the rule through the edge bundle
  (`nostr-sign-entry.js`), so there is no third copy. No lookbehind in the
  JS copy: a regex literal with one is a SyntaxError on Safari before 16.4
  and would stop the whole bundle. `scripts/test-untrusted-text.mjs` runs
  it against the bots' vectors where the bots keep them
  (`bots/shared/fixtures/untrusted_text_vectors.json`, never a copy); the
  show note and the bots' standalone stay byte-identical only while both
  sides apply one rule, so change both in step.
  The 🎙️ title is one line cut at 199 code points and "…" past 200, as the
  bots cut it.
- **`window.LBLogin` never hands out the signer** (any script on the origin
  can reach it). `getNDK` only throws "This page is out of date. Reload it"
  (kept one release for a page script cached from before; delete it after);
  `getUser()` and `onChange` give a frozen `{ pubkey, npub, profile }` copy
  (`publicUser`, through `pageListeners`), because the NDKUser's
  `.ndk.signer` holds the NIP-46 client secret. **There is no nsec login**
  (Josh, 2026-12-22, lb-v175): the login screen offers an extension or a
  signer app only. Don't port upstream's paste-a-key option back. The wallet and
  login screens speak plainly (Josh, same day): "connection code", "login app",
  "login code", never NWC, signer or NIP-anything. The wallet steps name only
  wallets that can hand out a connection code. The widget's own
  components (`useSharedUser`, through `listeners`) keep the NDKUser: they
  read stub flags off it, and handing them the copy made a restoring
  session look signed in (the Coordinator's predeploy check). Pages use
  `fetchOwnEvents(kinds)` (the like and repost bars) and
  `encryptFor(hex, text, 'nip44' | 'nip04')` (the merch seal, the legacy
  DM); their `getNDK` calls remain only as the fallback for a cached older
  widget. `signEvent` / `signAndPublish` sign only `PAGE_SIGN_KINDS`
  (1, 4, 6, 7, 13, 16, 9734); a page needing another kind adds it there.
  A remote signer is asked for `sign_event:<kind>` (`NC_SIGN_KINDS` in
  `LoginScreen.jsx`, every kind the site signs with the member's key), never
  `sign_event` wholesale; a kind missing there is not refused, the signer
  asks the member. `scripts/test-widget-api.mjs` holds all of this. Upstream's
  call (Reed, 2026-12-10), kept here: no widget confirmation on every payment and no per-session
  sat cap (a worse experience for little gain once these are in place).
- **The service worker deletes every cache not named by its VERSION,
  exactly** (`CURRENT_CACHES`); a prefix test kept `lb-v127-…` under
  `lb-v12`. The widget stays stale-while-revalidate (upstream, 2026-12-10: the
  VERSION bump on every deploy already replaces it).
- **Not done yet: the Content Security Policy** (`'unsafe-inline'` and
  `'unsafe-eval'` in every page's meta tag and the `/ep###` head). Upstream
  planned it as a separate branch, Report-Only first; not ported.

## Dark mode (lb-v119, 2026-12-15)

- `<html data-theme="light|dark">` is set before paint by the THEME block that
  `scripts/sync-partials.js` keeps last in every page's `<head>` (boot script +
  `/assets/css/dark.css`). The /ep### and 404 templates in
  `functions/_middleware.js` carry a hand-copied block; update them with it.
- Saved choice is localStorage `yata-theme`; with none, the site follows
  `prefers-color-scheme` live. The sun/moon button is in `partials/nav.html`,
  its logic at the end of `assets/js/nav.js` (also swaps `theme-color`).
- `dark.css` only re-maps tokens under `:root[data-theme="dark"]` (outranks
  every `:root` block). Surfaces go dark, ink goes light, so navy-on-cream
  pairs invert. The dark bands (`#top-nav`, `#hero`, `.page-header`,
  `#site-footer`, `#links`) re-scope the light values so they stay dark. A new
  hard-coded colour needs a dark override at the bottom of `dark.css`.
- It re-maps the widget tokens too but never touches `theme.css` or the
  widget's `var()` fallbacks, so the mirror test is unaffected.

## The sticky nav and its icons (lb-v138, 2026-12-16)

- **The bar is sticky only because of `overflow-x: clip`.** Every page sets
  `html, body { overflow-x: hidden }`, which made `<body>` a scroll container
  and the bar scrolled away. `nav.css` overrides it with `:root, :root > body
  { overflow-x: clip }` under `@supports` (Safari < 16 keeps a scrolling
  bar), plus `scroll-padding-top: 76px` for anchors. Put `hidden` back on
  html/body anywhere and the bar silently stops sticking.
- **Every small icon on the site is a linocut print from the show's world,
  drawn once in `assets/js/yata-icons.js`** (Josh, lb-v140 the menu: "make
  them more unique"; lb-v142 the rest: "the other small icons on the site
  match"): the Explore menu, the footer's links, the homepage quick links,
  Subscribe, and the cards' Reply / Repost / Like / Zap (`boost-actions.js`,
  `calendar-events.js`, via `yataIcon(name)`). Each shape takes a print
  colour class (`.r .o .b .m .p .n`) and is gouged in the ground's colour
  (`.c`/`.cf`, `--ni-cut`); the colours, deep on light grounds and bright on
  dark ones, are in `nav.css` (on every page). The static copies (an
  `<svg data-yi="<name>">` in the partials, `index.html`, `episodes.html`
  and the `/ep###` template) are generated: edit the drawing in
  `yata-icons.js`, then `node scripts/apply-yata-icons.mjs && node
  scripts/sync-partials.js`; `scripts/test-yata-icons.mjs` fails on a drift
  or a returning emoji. Like's heart fills from `aria-pressed`, so nothing
  swaps the icon's text any more (a `textContent` there would erase the SVG).
  Note TEXT (the bots' ⚡ 💰 👤 lines) is the booster's and the bots', not an
  icon: never restyle it.

## The linocut print look (yata-print, lb-v125, 2026-12-16)

To stop the homepage reading as Local Bitcoiners, `assets/css/yata-print.css`
dresses it in the mushroom logo's print: `#latest-hero` (the brand and the
latest episode's card in one navy band with the logo's rays and a torn
edge; it replaced `#hero` + `#featured`), `.yata-rule` hand-cut dividers
with a small mushroom, paper grain on the grounds, and a per-episode
accent, `data-accent` = episode number mod 5, on the featured card
(`index.html`) and the Top Episodes tiles (`tileEl`'s `accent` in
`home-rails.js`). The hero is NOT `id="hero"` on purpose: dark.css
re-scopes `#hero` to light ink and the card would go cream at night. All
colours are `--yata-*` / `--acc-*` tokens with dark values at the bottom
of the file; it never touches theme.css or the widget fallbacks.

## The homepage is rails, the feeds are pages (rails-homepage, lb-v95; headings and Top Episodes lb-v100)

Since 2026-11-07 (Reed, after the OnlyBoosts homepage's feedback: "nobody
likes the tabs") `index.html` is the hero, the latest-episode card, the
Episodes / Boosts / Stats row, then one sideways row of tiles per
community section, the OnlyBoosts discovery homepage's shape: "Meet the Community" (the top ten supporters, round tiles, name alone, on the white
full-width band `#community-band`), then under `#feeds` "Shop with YATA", "What Our Producers Are Listening To" (Josh, 2026-12-16, lb-v126; was "What Our Listeners Are Boosting") and "Read Articles from the Community", each heading linking its own page: `market.html`,
`podcasts.html`, `articles.html`. **YATA (Josh, 2026-12-15, lb-v124):** the
"Find Upcoming Events" rail is off the homepage (LB was a meetup show; `/events`
still works and `RAILS.events` in `home-rails.js` is unused), and the podcasts
rail (was "Discover New Podcasts") has `hideWhenEmpty`: no snapshot or no boosted
episodes hides the whole section instead of an empty or error row. **Every rail heading is a
call to action, not a label, in Title Case** (Rev on the 2026-11-08 call, Reed agreed; the wording is Reed's own, 2026-11-09:
the site's purpose is discovery and "Community Events" told a first-time
visitor nothing about what to do there; it replaced the one-day "Community
<Feed>" labels of lb-v99). Keep them accurate: the events and marketplace
rails are everything community members posted, not a curated pick, so no
heading promises curation. Under each of the four's heading, on its own
left-aligned line (`.rail-cta`), sits "Feature an event / item / episode /
article", a link to the same page dressed as the featured tiles are (gold
ring, gold circle with the white bolt). Reed, 2026-11-10: nothing is
featured FROM the homepage, the pill sends them to the page's gold box and
the cards' Feature buttons, its dress teaches what the gold-ringed tiles
are, and it is a subtitle row rather than a pill at the heading's right,
which fought the left-aligned heading on a phone. See all stays at the
heading's right and wraps under it where it no longer fits. Then "Check
Out Our Top Episodes", the last
rail (Reed and Rev, 2026-11-08; it was Latest Episodes for a day: the top
episodes are where new listeners are told to start, "latest" reads as the
one you already heard): the stats page's Episode Leaderboard in its
opening Overall view, the first ten, the rule in `episode-rank.js` (a NEW
pure module, `scripts/test-episode-rank.mjs`; `renderLeaderboard` in
`stats.js` is the classic-script copy, change both), each tile the show's
cover with the episode's city or meetup across its top (`.rt-cap`, the
place parsed from the title by `episodeTileParts`: after the colon in the
" w/<Guest>: <Place>" part, else a colon segment that does not say
"Meetups", else episode 1's "| <Place>" tail; Reed does NOT want
per-episode art, "the same background with the location on it"), the rank
chip (`#1`, `T#1` on a tie) on its corner, the title cut at " w/", ": " and
" | Ep.", the sub line "w/ <name>" ("&" between two names) or nothing
(YATA, Josh 2026-12-15: LB's "Solo rip" fallback is gone, and the caption
on the art is "Ep. N" alone, no city; YATA titles are "#14 Microwave Me"), a tile is a LINK to `/ep###`, the heading links
`/stats#episode-leaderboard`; the inline RSS script publishes the parsed
items as `window.__lbEpisodeItems` + the `lb:episodes` event, and
`supporters.js` publishes the ledger rows it fetched for the Community
rail as `window.__lbSatsRows` + the `lb:sats` event (null on a failure),
so the rail fetches neither twice (it fetches `/api/sats` itself only when
no `lb:sats` comes inside 15 s). Latest Boosts keeps its name (Rev: the
endless boost feed is right as it is). The page ends in Latest Boosts
(`#home-boosts`, `home-boosts.js`, 2026-11-08):
the boost wall's cards newest first as a sideways carousel (Josh, 2026-12-17, lb-v142) that drifts continuously at 41 px/s (lb-v151, Josh: "20% slower again", twice; 51 in lb-v150, 64 in lb-v149, Josh: "slow the slider down 20%"; 80 in lb-v148, 100 in lb-v147; lb-v148 drew the cards at 80% with `zoom` and 80% as wide, and cut each note's body at 14rem with a fade, `.hb-clamped` from `markClamped`, because the row is as tall as its tallest card and one 1,150px note left a band under every other; lb-v147, Josh: "just scroll continuously, same speed"; it stepped a card every 3 s in lb-v143–146), scroll-snap held off while it drifts and put back when it stops; a mouse resting over the row slows it to 8 px/s, never a stop (lb-v144: a stop under a resting mouse read as broken); held 8 s after a tap, swipe, sideways wheel, key or arrow; stopped while a reply is typed, off screen, in a hidden tab, by its Pause button, and entirely under reduced motion (the Pause button hides). Cards are drawn 25 at a time, the next 25 while two screens are still ahead, so no end shows and there is no Load more tile (lb-v147; the cards are already fetched); once every boost is drawn, the front card moves to the back as it leaves the view, the scroll shifted by its width in the same frame (`state.rot` keeps that order across repaints): an endless loop. A back-to-start button (⏮, `#home-boosts-rewind`, before the arrows; Josh, 2026-12-17, lb-v164) puts the newest boost back at the left edge: a glide before the loop has turned, a redraw in wall order with `state.rot = 0` after. arrows by the heading, in the
page's own `--feed-track` column, without the boosts page's sort and
range and without the New Member badge; `fetchBoostThread` +
`renderChildCards` + `configureBoostActions` exactly as `boosts.html`, and
the login widget is kicked when the section loads so the action bar works. A tile is the picture, the title and one line (date, price,
show, author); featured items come first with a gold ring and the bolt; a
click opens the page's own card in a modal (an event card with the whole
event: `renderEventCard(…, { description: true })` adds the picture across
the card and the NIP-52 content as paragraphs, Reed 2026-11-08; an episode
card; the article reader; a listing opens merch.js's product modal). The tabs,
the Featured / All sub-row and the `?feed=` URL state are gone. Things that
fail silently if missed:

- **The rails read the pages' own data, never their own.** `home-rails.js`
  calls `loadEventRail` + `renderEventCard` (feeds.js), `loadMarketItems` +
  `priceText` + `openListing` (feeds-market.js), `loadPodcastItems` +
  `railEpisodes` + `openEpisodeCard` (feeds-podcasts.js), `loadArticleItems`
  + `openArticleReader` + `articleAuthorName` (feeds-articles.js),
  and the featured sets from the `featured-*` modules, so a rail and its
  page agree on what is featured and in what order. `loadEventRail`'s state
  must keep the SAME SHAPE as `loadEvents`'s (`featuredCoords`, `featuredBy`,
  `featuredAt` included): the two share the localStorage cache and its
  hydrator writes every field (the rail went blank on a second visit before
  that). The Community rail is `supporters.js`'s rail mode (`renderRail`,
  `RAIL_SIZE` 10, `#community-root`), the wall's cards restyled as tiles by
  `home-rails.css`; `/supporters` keeps the wall. WHO is on it is the
  stats page's Supporter Leaderboard in its opening "Episodes Supported"
  view (Reed, 2026-11-08: the hosts read that list off on the show), the
  rule restated in `leaderboardPeople` (hosts out, npub else name,
  distinct `episode_num`, stable sort, ten); change `renderIdentityBoard`
  in `stats.js` and change it too.
- **Rail orders are Reed's (2026-11-07).** Events: featured first, then
  soonest; in-person only like the page's default, except a featured event
  of any type; and only events that have NOT STARTED (`startMs > now`,
  2026-11-08: a weekend event on its second day printed its start date and
  read as past), where the page keeps events in progress. Marketplace: paid features and the house store's listings
  first (a house listing displays as featured), then the page's Buy-Now-first
  order. Podcast Boosts: features first, then "most boosters over the
  narrowest air-date window with something in it", the page's opening sort.
  Articles: features first, then the page's order, and ONLY ARTICLES WITH
  A COVER (2026-11-08, featured ones included; the avatar fallback made a
  row of faces; the page lists them all). Pictures: the event's image else
  the organizer's avatar; the article's cover.
- **The feed pages are one panel each, hydrated by `feeds.js` off
  `<body data-active-feed>`**, with `data-feed-view="page"`: the gold box
  first, then the list, and an item appears ONCE: all four renderers leave
  a featured item out of the list again (the 2026-09-06 "All includes the
  featured items" rule is reversed; the `visible` sets do the exclusion).
  The Events panel head's Create button is hidden on the page (the box's
  copy shows). `feed-page.js` carries what the homepage's inline block
  carried for the feeds (the widget loader, Create, the Find modal, the
  nav's Boost / Log in) and the page's URL: the controls are plain query
  params (`/events?range=1m&type=virtual`, `/market?cart=1`), written from
  `lb:feed-params`; `initialFeedParams` accepts the body's feed when the
  URL names none. `feed-page.css` is the pages' scaffold; `feeds.css` is
  the former inline block of `index.html` (panels, cards, boxes, modals,
  the per-feed accents), linked by the pages AND the homepage (the modals
  need the card styles); its tab-chrome rules are dead.
- **The pre-rails URLs still route.** `index.html`'s head script forwards
  `/?feed=<tab>…`, `/#<tab>` and `/#market-cart` (published notes carry
  them) to the pages, keeping `range/sort/type/short` and `cart`.
  `_redirects`: `/feeds` → `/#feeds` (the rails), `/meetups`, `/newevent` →
  `/events`, `/merch` → `/market`. The note templates (three
  `FEATURE_TEMPLATE`s, `PROMOTE_TEMPLATE`, the three in the widget's
  `eventAnnouncement.js`) print `https://youarethealgo.com/<page>`.
  `nav.js`'s cart rule keys on `/market` (and the old homepage test for
  cached copies); the nav partial's Community group links the four pages.
- **Every column is `--feed-track`** (defined in `feeds.css`): 60rem, and
  72rem from 1100px up, OnlyBoosts' `--page-track` of its favorites-recommend
  branch (Reed, 2026-11-08: "that's what I want the width of our page to
  be"; the @media rule sits right after the base `:root` so it wins). It is
  `.featured-wrap`, `.home-module`, `.rail`, the pages' `.feeds-shell-wrap`;
  the nav bar is OB's 1240px. Rails show 4 tiles from 640px, 5 from 900px
  and 10 from 1100px (OB's counts), scrolling for the rest. `/supporters`
  keeps its own 60rem wall.

## The weekly mixtape (lb-v128, homepage lb-v129, 2026-12-16)

Josh's ask: "This Week's Mixtape", five episodes the community boosted
most, each with one booster's own words as its liner notes. It heads
`podcasts.html` and sits on the homepage right under "What Our Producers
Are Listening To" (Josh, 2026-12-16); the two pages carry the same markup
(`#mixtape`), change both. Since lb-v152 (Josh: "much smaller") it is compact, about 470px: a one-line spine without the sub line, one row per track, the liner note cut to one line (the compact block at the end of `mixtape.css`). The rules are `assets/js/mixtape.js`
(pure, `scripts/test-mixtape.mjs`); `mixtape-section.js` draws them and
opens the feed's own `openEpisodeCard` in a dialog. Things that fail
silently if missed:

- **The window is BOOST time, the last 7 days rolling**, not air date
  (the feed's 1W is air date). Rank: distinct boosters, then sats, then
  latest boost. An episode with no episode record is skipped before the cut.
- **One boost can arrive twice** (Boostr_Bot and BoostMeBuddy relay the same
  payment minutes apart): people are counted by pubkey, and sats drop a
  same-booster, same-sats, same-comment repeat inside 30 minutes.
- **The blurb is the comment only** (`boostComment`): each app's template
  ("⚡ Boost ⚡ … X boosted N sats", "💬", the site's "Just boosted" note)
  comes off; a new app's template shows up as junk in the liner notes, so
  add its shape with a test. No comment at all prints "No liner notes.
  Just sats.", never an invented line. Text goes in through textContent.

## Support the Algorithm (lb-v131, 2026-12-16)

Josh's ask: the show's partners, with their referral links and promo
codes, as the homepage's last section (`#support-band`, just above the
footer) and, since lb-v135, its own page `/support` (`support.html`), both
drawn by `partners-section.js` from the one list; linked from the nav's Show
group since lb-v136 (Josh); no Nostr feed (a `/friends` page was tried in lb-v130 and removed in lb-v132). Edit `data/partners.json`
(name, https url, optional code, blurb, payment: "Bitcoin" / "Fiat" /
"Fiat or Bitcoin" or empty for no tag), then run
`node scripts/test-partners.mjs`: an entry without a name or an https URL
is dropped by `assets/js/partners.js`, and the test fails on that. Links
carry `rel="sponsored"`; keep the disclosure line.

## The Like'um Jar (lb-v170, 2026-12-20)

Josh's asks: "an um jar that links to another alby subwallet. the jar gets
added to every time a host says um. like a swear jar", "the total broken
down by speaker", then "a like'um jar page that has a breakdown. also the use
of 'like' when it is out of context and used as a filler word". He chose
both ways in: the bot pays per filler from a payer wallet, and listeners can
tip the jar's lightning address from the page. Page `/likeum-jar` (`/um-jar`
and `/umjar` 301 there); code and data keep the `um-jar` names. Setup is in
`bots/um-jar/README.md`.

- **Podhome's transcripts have NO ums.** All 24 episodes were checked on
  2026-12-20: not one. They keep filler likes (717) and name the speakers.
  So the likes come from the feed transcript and the ums from
  `bots/um-jar/audio_pass.py` (faster-whisper on the MP3, prompted with
  fillers and `condition_on_previous_text=False` so it keeps them) in
  `bots/um-jar/audio/yata-ep###.vtt` (gitignored). `load_episode_transcript`
  merges the two: feed segments count only likes, audio segments only ums,
  and each audio um gets the speaker the feed transcript has at that moment
  (`label_by_time`).
- **"uh" counts as an um** (Josh, 2026-12-20: "use the uhs as well"), but
  not the "uh" of "uh-huh" or "uh-oh" (`UM_RE`).
- **`count_likes` is a punctuation rule, not grammar.** A like counts when
  a comma or dash follows it, when it sits next to an um or uh, or when it
  is doubled. It never counts after a subject, modal or "to" ("I like",
  "I'd like", "to like"). Change it with a case in
  `test_filler_likes`.
- **Speakers:** `UM_JAR_HOSTS` (default Permanerd) count on every episode;
  anyone else (Oshi, guest hosts, guests) only on the episodes the feed's
  `<podcast:person>` credits them on (Josh, 2026-12-20). `UM_JAR_ALIASES`
  maps credit names to transcript names (default `Normie Eric=Eric Veal`).
  A generic label ("Unknown", "Speaker 2") or no label goes to the one
  credited person the transcript never names, if exactly one; else to a
  `name: null` bucket the page shows as "Speaker not named". `hosts[].role`
  is the best credit (Host, Guest Host, Guest). Counts come from the final
  mixed MP3 only, never per-host tracks (Josh, 2026-12-20). Every episode is
  heard by large-v3-turbo, int8 (audio_pass.py default): medium.en dropped
  nearly every um (ep 21: 8 vs 146), turbo matched large-v3 (153). The VPS
  runs it nightly (`yata-umjar.timer`, MemoryMax=1200M plus a 4 GB swap file).
- **On the home page (lb-v171):** one strip under the quick links
  (`.home-umjar`, styles beside `.quick-link` in index.html's own style
  block), the nav's jar icon, a line that reads fine with no data, and
  `assets/js/home-umjar.js` filling in the live count, filler % and the
  hosts' tab plus a small meter from `/api/um-jar` through `um-jar.js`.
- **Who pays:** only `UM_JAR_PAYERS` (default Permanerd,Oshi) are billed, at
  `UM_JAR_SATS_PER_UM` (default 20; likes default to the same). Each count's
  `billed` part is theirs, plus the unnamed lines when everyone the episode
  credits is a payer; `owed_sats` and `--pay` use only that. Everyone else's
  fillers are "on the house" (`hosts[].pays` false); the page lets a
  listener cover them with an invoice from the jar's address, through
  `/api/lnurl`, its comment naming who ("Like'um Jar: for X's ums"), the
  amount checked with `bolt11-amount.js`.
- **Chipped in (`chipped_in`):** boosts in `sats.json` whose message names the
  jar (`JAR_MENTION_RE`: um jar, like'um jar, #umjar, um tax, like & um, "for
  X's ums") plus the jar wallet's incoming payments when `UM_JAR_NWC` may
  `list_transactions` (the bot's own payments left out; a tip's comment is read
  for whom it covers but never published). npub-only boosters are named from
  Primal's cache. Credited per person, and per speaker in `for`.
- **⚠️ `--pay` moves real sats** (confirm with Josh before a live run, as for
  any bot payment). It refuses to bill until `UM_JAR_PAY_FROM_EPISODE` is set,
  holds an episode over `UM_JAR_MAX_SATS_PER_EPISODE`, pays each episode once
  (a later recount never re-bills), and saves a payment as `pending` with its
  invoice BEFORE asking the wallet. An unconfirmed payment is never retried,
  and it blocks further paying until `--mark-paid EP` or `--clear-pending EP`.
  The payer and the jar have separate NWC strings; the payer's carries a
  budget in Alby Hub. NIP-47 over NIP-04 with pynostr (`nwc_request`).
- **The data:** `data/um-jar.json` (gitignored) is rsynced to the VPS like
  sats.json, or written in place with `--no-push --out <dir>` when the bot
  runs on the VPS. `/api/um-jar` proxies it. Caddy answers a missing .json
  with the relay's plain-text 200, so the proxy turns a non-JSON body into
  a 404, which the page shows as "the jar opens soon".
- **The page** is `likeum-jar.html`, `assets/js/um-jar.js` (pure rules,
  `scripts/test-um-jar.mjs`), `um-jar-section.js` and `um-jar.css` (tokens
  only, except the dark ink on the orange "Open in wallet" button, which is
  the same in both themes). The nav's jar icon is `ICONS.jar` in
  `yata-icons.js`, so the nav now has 14 icons.

## Voice boosts, held for review (lb-v165, 2026-12-18)

Josh's ask: upstream LB's voice boosts (their lb-v120, record up to 3:00 in
the show and episode boost forms), but hosted on the show's VPS instead of
Primal's Blossom, deletable, and private until he approves each clip. Only
the voice parts were ported (no @mentions, GIFs or phone login). The
server is `voice-server/` (its README has the layout and commands). Things
that fail silently if missed:

- **Since lb-v167 the message carries no link** (Josh, 2026-12-19: "just
  says there is a voice boost (voost) and to listen to the next YATA episode
  to hear it"). Its last line is `voostLine(sha)`: "🎤 Voost! Listen to the
  next YATA episode to hear nostr:<Permanerd's npub> play it. (clip <first
  12 hex>)" (the mention since lb-v168). The server's
  `ledger_by_hash` expands that code to the stored clip (review page, purge;
  `CLIP_CODE_LEN` = `VOICE_CODE_LENGTH`). Older boosts carry the full link,
  which the rules below still describe.
- **The link rides in the MESSAGE, last, and the text yields to it**
  (`composeVoiceMessage` in `login-widget/src/lib/voiceMessage.js`): the
  show note cuts at 1,500, so the words are cut, never the 100-character
  link. No bots change was needed, and the byte-identical show-note rule
  holds. The show's invoice-leg comment (`formatBoostComment`) may cut it;
  the TLV and the 30078 carry it whole.
- **The upload happens on the Boost press, before any payment**, with no
  Nostr auth (`voiceUpload.js`; an anonymous boost must not put an npub on
  its upload). The answer must be `https://voice.youarethealgo.com/<sha256
  of our bytes>.mp3` (`voiceClipHash`) or it never reaches a payment. A
  failed upload stops the press with nothing paid. No Primal fallback: it
  would skip the approval and cannot delete.
- **A clip plays only once approved.** The server answers 404 for a held
  clip and 410 for a deleted one; `voice-player.js` turns those into
  "Voice message awaiting review" / "Voice message removed" for links on
  `VOICE_HOST`, and other audio links fall back to a plain link as upstream.
  The host is restated in `voiceMessage.js`, `voice-player.js` and the
  server's `PUBLIC_BASE`; change all three together.
- **Every page's CSP needs `blob:` in media-src** (the review player plays
  an object URL); `scripts/test-voice-message.mjs` scans all eleven.
- **Three static files under `/assets/widgets/`** (`voice-capture-worklet.js`,
  `voice-encoder-worker.js`, vendored `lamejs.js`, LGPL-3.0, unmodified
  apart from its header), loaded with `?v=1` from `voiceRecorder.js`: bump
  it when their messages change. iOS: `startVoiceRecording` stays the first
  call in the click handler.
- **The server only keeps a 64 kbps mono layer III MP3 of 3:01 or less**
  (`mp3_info` walks every frame), 10 uploads an hour per IP, 500 MB pending
  at most; unpaid uploads (no ledger row names them) are purged after 7
  days. Tests: `python3 -I voice-server/test_yata_voice.py`.
- **The email alert says only how many clips wait** (Josh, 2026-12-18):
  `alert_soon` batches uploads into one email (60 s after the first, at
  most one per 10 min), configured from `/etc/yata-voice/alert.env`; no
  clip link, message or listener address goes in it, and a failed send
  never fails an upload.

## Permanerd is p-tagged on every show boost note (lb-v168, 2026-12-19)

Josh's ask: a tag on voosts "and regular boosts as well", so he is notified.
One `["p", <Permanerd hex>]` goes on the site-signed show note
(`buildShowSiteNoteTemplate`), the booster's own share notes (beside the show
key's p) and the bots' STANDALONE note (`host_mention_tags` in
`boost_formatter.py`, live and dry run; never the boost-board reply, which
would notify him twice). `/api/sign-boost` accepts exactly that one p
(`SHOW_HOST_PUBKEY`, two items, at most one) and refuses any other, or the
show key would notify whoever a caller named. The hex lives in three places
(`HOST_PUBKEY_HEX` in `boostagram.js` and `boost_formatter.py`,
`SHOW_HOST_PUBKEY` in `sign-boost.js`); `scripts/test-sign-boost.mjs` fails
on drift. Podcast Boosts and donation notes are not tagged.

## @mentions in the boost forms (lb-v169, 2026-12-19)

Josh: "The booster should be able to tag others as well." Upstream LB's port
of OnlyBoosts' @mentions, show and episode forms only (`MultiLegBoostForm`;
the Podcast Boosts form has none). `assets/js/mention-search.js` and
`MentionAutocomplete.jsx` are upstream's files, copied whole (the lookup is
Primal's `user_search` on cache1.primal.net, most followed first). Things
that fail silently if missed:

- **`expandedMessage` is the message.** The field shows `@Name`; every copy
  sent (TLV, receipts, show note, the booster's note, a retry) carries
  `nostr:npub1…`. A read of the raw field would publish a mention of nobody;
  `scripts/test-mentions.mjs` scans for one.
- **Only the booster's own note p-tags a mention** (`mentionPubkeys` on
  `buildEpisodeBoostShareTemplate`, read off the composed text). The show
  note carries the mention as text; `/api/sign-boost` accepts no p but the
  host's.
- **No cut lands inside a mention**: the show note's 1,500 and the voost
  line's room use `sliceOutsideMentions`. The show-leg invoice comment
  (`formatBoostComment`) still cuts plainly in bytes.

## Known names on name-only boosts (lb-v137, 2026-12-16)

Josh's ask: Havok's and Reed's keysend boosts (OnlyBoosts, BoostMeBuddy,
BoostMeBitch) reach the ledger with a typed name and no npub, so the wall had
no picture for them and Reed showed twice. `/api/sats` now fills in
`sender_npub` on rows whose npub is empty and whose `sender_name` matches a
name in `functions/_shared/supporter-aliases.js` (trimmed, case ignored),
never overwriting an npub; `scripts/test-supporter-aliases.mjs` holds it.
Every page that reads `/api/sats` sees the filled npub, so this also moves
the "New Member" rule's "name-only never counts" for these names. List only
people Josh has confirmed: anyone can type a name. The bots' ledger and follow
packs are unchanged.

## Featured sections on the feeds (lb-v71 → lb-v75)

Every tab has the same gold Featured box (`featuredHead()` and the credit
builders in `featured-shared.js` are the only place its chrome lives; the
Events card keeps its own credit builder in `calendar-events.js`, kept in
step by hand). An item is featured when a show boost's
message references it: an naddr (calendar event 31922/31923, article 30023,
listing 30402) or the OnlyBoosts episode URL
(`https://onlyboosts.social/episode/<item guid>`). The sats-log bot scans
messages into the boosted-item log the site reads at `/api/meetups`; each tab
filters that one file to its kind (`assets/js/featured-*.js`, shared parts in
`featured-shared.js`). Two things fail silently if missed:

- **The Feature boost pays the maker the show's reassignable leg** (34%,
  the show's wallet, YATA's `yatapermanerd@getalby.com`; 32% until the Podhome feed of
  2026-11-25 dropped Fountain's 2%) via `openShowBoost({ feature })`; see
  `login-widget/src/lib/featureSplit.js` and `BoostModal.splitsForFeature`.
  Host legs are never reassignable. A podcast episode's leg becomes the
  podcast's value block (proportional, keysend nodes included). A feature
  with a pubkey and no address is resolved in the widget before the modal
  opens; self-features fall back to standard splits.
- **The site-signed show note mirrors the bot's web-link lines**
  (`webLinksForMessage` in `boostagram.js` ↔ `_WEB_LINK_BY_KIND` in
  `bots/shared/boost_formatter.py`): 📅 plektos, 📄 mynostr, 🛒 shopstr, one
  line per naddr, after 💬. Adding a featurable kind means both sides plus
  `FEATURABLE_KINDS` in the bot. The episode URL needs no extra line.
- **Episode rows in `meetups.csv` have no naddr and no `event_kind`**
  (`extract_meetup_rows` in `bots/sats-log/local_bitcoiners_satslog.py`):
  their key is `coordinate = podcast:item:guid:<guid>`, the guid urldecoded
  from the OnlyBoosts URL path *whole* — item guids are opaque, some contain
  slashes, some are full URLs. Split on `/` or treat a blank `event_kind` as
  malformed and the Podcasts tab silently empties.
- **An anonymous feature is credited by name, not by profile.** A boost paid
  without a Nostr identity reaches the log with `sender_npub` empty and
  `sender_name` carrying whatever the booster typed (the boost form stamps
  "A Local Bitcoiner" when that field is blank, and the sats-log side keeps the
  two columns mutually exclusive). Both credit builders render that name as
  plain text with no avatar, falling back to the literal for rows written
  before the `sender_name` tag existed; `ANON_BOOSTER_NAME` in
  `calendar-events.js` is the single definition.
- **A feature lives 33 days** (`FEATURE_TTL_DAYS` in `featured-shared.js`,
  enforced by `inFeaturedRange`), then the item rejoins its feed with the
  Feature button back; re-boosting renews. Events are exempt (`ttlDays: 0` in
  `feeds.js`): featured until the event happens.

## Stats, supporters and boosts pages (lb-v76, 2026-08-29)

`/stats` is tiles and ranked lists; `/supporters` is the OnlyBoosts community
wall (podium of 5, 21 visible, Show more / fewer); `/boosts.html` has a
Sort + 1W/1M/All head. Things that fail silently if missed:

- **`COSTS` in `assets/js/stats.js` is hand-maintained.** One entry per
  monthly bill. YATA has none entered yet (LB's Fountain/Riverside rows were
  removed 2026-12-13); while it is empty the host tile drops "(Net)". Once
  bills exist they are subtracted from the host's tile, prorated across the
  bill's calendar month, so a missing month quietly overstates the host.
  Josh supplies the numbers.
- **Sat tiers are retired.** No 100k/69k/21k buckets, rings or labels
  anywhere; `supporter-set.js` unions every kind-39089 pack the show
  publishes, so a stale tier or coders pack left on relays re-adds its
  members. The bot must delete retired packs, not just stop updating them.
  Done 2026-08-29: the four tier packs and the coders pack were published
  empty, and `RETIRED_PACKS` in the follow-packs bot keeps re-asserting that,
  so only `lb-supporters-all` and `lb-supporters-guests` carry members.
- **Stream rows in `sats.json` are per-(episode, supporter) aggregates**
  stamped with last activity, not payments. A 1W/1M window on streamers
  means "who streamed in it", and their sats can include earlier listens of
  the same episode; boost and zap rows are per payment. Say so in any new
  subline, do not present a stream window as exact.
- **The Episode Leaderboard ranks by the wall's chart rule** (since
  2026-09-22): Overall (default), Most Sats, Most Boosts, Most Supporters.
  Overall is each episode's competition rank in the three summed, lowest
  first, ties supporters → sats → boosts, ranked over every episode before
  the top-10 cut. It is a ranked list, not bars (the OnlyBoosts chart-board
  row): `#`-prefixed position (T# on a shared place), title linking to the
  episode page, and at the right the view's total or, on Overall, the three
  component ranks as sats / boosts / supporters under a "rank in" head.
  `compRanks` is duplicated in `stats.js` (classic script),
  `supporters.js` (module) and `assets/js/episode-rank.js` (the pure module
  the homepage's Top Episodes rail ranks by, since 2026-11-09, whose
  `overallOrder` restates `renderLeaderboard`'s Overall step for step), and
  the weekly episodesats note ranks by the same rule (`eps_rank` in
  `bots/leaderboards/local_bitcoiners_leaderboards.py`, since 2026-09-22);
  change the rule in all four. The "My Stats" view is
  gone; Episodes You've Supported covers it.
- **By App tiles are data-driven** from `row.app`; a new app appears on its
  own the first time it boosts. Colors are a fixed map (`appColorVar`);
  add one when a new app shows up grey.
- **Two range windows are intentionally off by design; do not "fix" them.**
  The 1M on the stats page's Biggest Boosts - Notes section is 33 days
  (`MONTH_WINDOW_DAYS` in `stats-boosts.js`, an easter egg), and the 1W on
  `boosts.html` is 8 days (`WEEK_WINDOW_DAYS`, one day of overlap so Reed and
  Rev can find where they left off reading boosts on the show). Every other
  1W / 1M on the site is 7 / 30 days. The 33-day subline is now stated on the
  page, in `stats.html`'s static copy and in `updateSub` (Reed's call,
  2026-09-01) — keep both in step; the 1M pill's own "Last 30 days" label is
  the bucket's shorthand and stays. The 8-day 1W is still unadvertised.
- **The top-boosts leaderboard bot uses that same 33 days**
  (`TB_WINDOW_DAYS` in `bots/leaderboards/local_bitcoiners_leaderboards.py`,
  measured back from the moment the bot fires). It used to rank all time.
  The bot's weekly note and the site's Biggest Boosts section are meant to
  show the same set — change one window and change the other.
- **The range/sort widgets exist twice on purpose**: `assets/js/head-controls.js`
  for module pages (boosts.html), a classic-script copy inside `stats.js`.
  The `.pcast-range` / `.pcast-sort` CSS is copied per page (feeds, stats,
  boosts, supporters) with `--accent` / `--accent-d` / `--tint` set locally.

## The boost wall shows the booster's own note (lb-v86, 2026-10-17)

The OnlyBoosts model, Reed's call: one card per boost, the booster's OWN
kind-1 (Fountain, the site's episode flow, BullishBoosts, …) when the wall
record carries it, the show bot's note otherwise. Same cards on `boosts.html`,
every `/ep###` and the stats page's Biggest Boosts. The bots side stores the
donor note on the wall record (`donor_event`, `donor_note_id`, `donor_match`,
`message`; the bot's `boost_wall.py` is the schema) and the weekly topboosts
note embeds it. Things that fail silently if missed:

- **The show note is still the key.** Thread position, `EXCLUDED_NOTE_IDS`,
  the card cache, `getBoostMeta`, the New Member payment-hash join and the
  `childrenOf` map all key on the record's `event`. `renderNoteCard(ev)`
  takes the thread event and swaps `displayEventFor(ev)` in for the author,
  body, Nostr link and action bar; the card's time is `boostTimeOf` (the
  payment's `settled_at`), the clock the Latest sort and the range windows
  use, so a list sorted by Latest reads monotonic. Never put the donor event into the
  thread; it is not a reply to the root and `buildThread` would drop it.
- **Nothing reads the shown note's text or time.** A Fountain donor note is
  the comment only: no sats, no app, no episode. Sats, settled time and
  episode come from the record through `assets/js/boost-record.js`
  (`boostSatsOf`, `boostTimeOf`, `episodeNumMatches`), a NEW module on
  purpose so it is testable in Node (`scripts/test-boost-record.mjs`) and
  so `boosts-thread.js` grows no new export. The 💰 and 🎙️ regexes are
  fallbacks for events without a record only. Sort and range windows use
  `settled_at`: donor notes land anywhere from 13 min before to 15 min after
  the payment, and the show note's `created_at` is the bot's publish time.
- **The meta row** (`.note-meta`: ⚡ sats, "via app", the episode TITLE
  linking to `/ep###`; since lb-v90 the OnlyBoosts card, Reed's call
  2026-10-29) prints on every card whose record carries `sats`, including
  show cards whose text already says it (the pre-ledger records have no sats
  and get no row). The parts and the link live in
  `assets/js/boost-card-meta.js` (`metaRowOf`; a NEW module on purpose, the
  same reason as `boost-record.js`, whose `metaStripParts` stays for stale
  importers and is no longer read), tested by
  `scripts/test-boost-card-meta.mjs`. The title is the record's
  `episode_title` with the `YATA •` prefix cut; the number alone
  is the fallback, "Show boost" for show-level records. The episode's own
  page passes `hideEpisode: true` (sats and app only; the title would restate
  the heading).
- **The author is clickable on a person's note, never on the show bot's**
  (`renderNoteCard`, keyed off the root nevent's author TLV): the site-wide
  rule from `assets/js/onlyboosts.js`, their OnlyBoosts page when they have
  one (blue dot on the avatar) or a copy of their npub (toast via
  `.lb-toast`). The NAME is the control (`<a>` or `<button>`), the avatar
  wrapper a mouse-only duplicate (`aria-hidden`, `tabindex=-1`). The link-or-
  copy choice is made at render and never revised, so `fetchBoostThread`
  awaits `ready()` (2.5 s cap, resolves on failure) before `onPartial` and
  before returning; `onlyboosts.css` must be linked on every page that
  renders these cards (`boosts.html`, `stats.html`, the `/ep###` head in
  `functions/_middleware.js`).
- **A donor note is verified three times**: signature (same chunked pass as
  the show note), signer == the record's `sender_npub` (a named sender that
  does not decode as an npub refuses the note; only a blank sender admits any
  signer), and, on a Fountain
  record, comment == the record's `message` (`donorEventProblem`;
  `normalizeComment` folds the ledger's literal `\n` pairs, Fountain's
  trailer in either form and the no-comment sentinel). The third catches the
  bots' npub-only tier pairing one booster's note with their other boost
  minutes apart (Reed found one on 2026-10-19). Any failure drops the donor
  note and renders the show note; the record is never dropped. A record with `donor_note_id` but no `donor_event` is
  "known, not fetched" and renders the show note too.
- **Fountain's trailer is stripped at render only** (`stripFountainTrailer`,
  the bot's rule, no-op unless the trailing nevent is a kind-9735 zap
  receipt, with or without Fountain's episode URL before it since
  BoostMeBitch appends the receipt alone). The signed event is never rewritten; `finishBoostThread` scans
  the stripped text so the receipt is not fetched as a quoted note.
- **Replies to a donor card are top-level replies to the booster's note**
  (`buildReplyTags`: a parent that does not reference the thread root gets
  `['e', parent.id, '', 'root']` and nothing else). Like, repost and zap act
  on the shown note and its author's lud16.

## Links inside a note paint what they point at (boost-media-previews, lb-v92)

Reed's ask, 2026-11-07: people share GIFs in boosts now, and a note full of
bare URLs read as a block of blue text. `renderSegmentsInto` in
`boosts-thread.js` (the one tokenizer behind the boost wall, `/ep###`, the
stats page's Biggest Boosts and the Podcast Boosts feed's messages) now
treats a `link` token three ways: a picture or clip renders inline, a page
link renders as a shortened anchor with an Open Graph card under it, and
anything else stays an anchor. Things that fail silently if missed:

- **App boilerplate comes off at render** (`stripBoilerplate` in
  `note-media.js`, OnlyBoosts' rule of the same day, called in
  `renderContentInto`, the embed snippet and the Podcast Boosts feed): a
  listen link ALONE on its line (the bot's `🔗 https://fountain.fm/episode/…`,
  Fountain's donor-note footer, BoostMeBuddy / BoostMeBitch `?podcast=`,
  Podcast Index, pod.link, OnlyBoosts, this site's bare domain
  and `/ep###`), a share-card image (`/og/boost.png`) and the three app
  banners anywhere. A link inside the booster's sentence stays, and so do
  the 📅 / 📄 / 🛒 feature lines. Measured 2026-11-07: 597 of 616 wall
  records carried a URL, almost all of them these. The strip is display
  only; `finishBoostThread` scans the unstripped text for quoted notes.
  Widen `LISTEN_LINK_RE` when a new app's footer shows up as blue text.
- **What a URL is lives in `assets/js/note-media.js`** (a NEW module on
  purpose, pure, tested by `scripts/test-note-media.mjs`): image / video by
  extension, else by the note's NIP-92 `imeta` tag (`m image/png` beside the
  url; the renderer passes the SHOWN event's tags, so a donor note's imeta
  is read, not the show note's). `linkLabel` is the anchor text (host and
  path, 48 chars; the href keeps the whole URL), `splitTrailingPunct` keeps
  a sentence's full stop out of the href. OnlyBoosts rejected inline images
  on 2026-08-21 as making the cards too tall and brought them back on
  2026-11-07 in a 280×200 box; `.note-media` in `boosts-thread.css` is that
  same box (OB's `a.msg-media`), so a card reads alike on both sites.
- **Preview cards come from `/api/link-preview?url=`**, a Pages Function
  that fetches the page at the edge (8 s, 256 KB, public http(s) hosts only;
  `previewTargetProblem` in `functions/_shared/link-preview-parse.js` refuses
  loopback, private ranges, odd ports) and answers `{kind: page | image |
  none}` with a day of cache. The parse is pure and tested beside
  note-media. The browser side (`assets/js/link-preview.js`, NEW) appends a
  hidden slot after the anchor, fetches once the slot is within 400 px of
  the viewport, memoises per URL in memory and sessionStorage, and swaps in
  the card, or inline media when the URL served an image, or nothing on a
  miss. Three cards per body (`PREVIEWS_PER_BODY`); quoted notes (`inEmbed`)
  get none unless the caller sets `previews: true`, which the Podcast
  Boosts feed does because its messages are top-level.
- **Everything from the endpoint is untrusted**: text through textContent,
  image URLs through the http(s) check before `<img>`, never innerHTML.
- **A block inside a pre-wrap body eats one newline on each side**
  (`trimTrailingNewline` and the `afterBlock` flag), or every GIF carries a
  blank line above and below it. A preview that later misses leaves the
  shorter gap; that is accepted.

## "New Member!" badge on the boost wall (lb-v84, 2026-10-08)

`boosts.html` marks a supporter's first boost with a gold "🎉 New Member!"
line above the note body and a brand-orange left edge on the card, so the
hosts can welcome newcomers as they read boosts off. The rule lives in
`assets/js/new-member.js` (a NEW module on purpose; `boosts-thread.js` is
shared and cached) and `scripts/test-new-member.mjs` covers it. Reed's
calls, each of which fails silently if loosened:

- **Npubs only.** Identity is `sender_npub`; a name-only boost (Fountain
  username, keysend boostagram name, the site's "A Local Bitcoiner" default)
  never gets the badge and does not spend the npub's. Names vary by app and
  a regular boosting without their npub attached looked like a newcomer.
- **Hosts and past guests are never new.** `HOST_NPUBS` in the module plus
  every npub from `/api/guests`, whichever came first, the episode or the
  boost. The guest list is required: if it cannot be read, no card gets a
  badge, rather than a guest welcomed by mistake.
- **Only `kind: "boost"` rows count; streams and zaps neither earn nor
  block.** Stream rows are stamped with last activity (see below), so a
  prior stream cannot be ordered against a boost. A long-time streamer's
  first boost is flagged, and that is the intended meaning.
- **The join is by payment hash.** Every boost-wall record matches a ledger
  row by `payment_hash` with the same `settled_at` (466 of 466 on
  2026-10-08). A card the ledger has not seen gets no badge; unknown is
  never new. The page pairs cards with events by list position after
  `renderChildCards`, and the pass is idempotent because cards are cached.
- Boosts page only; the episode and stats pages render the same cards
  without it.

## Donor notes on the boost wall (donor-notes-wall, 2026-10-17)

The wall shows the booster's OWN kind-1 note when one exists and the show's
note otherwise (Reed: "the onlyboosts model"). `data/boost_wall.json` records
carry `donor_event` (the donor's raw signed kind-1), `donor_note_id`,
`donor_match` and `message` beside the unchanged `event`; the site tests
`"donor_event" in rec`, and `event` is always present. The rules live in
`bots/shared/donor_notes.py` and `bots/shared/test_donor_notes.py` pins them.
Things that fail silently if missed:

- **Six rules decide whether a note is the donor's.** The signer must be a
  person (the show key and every OnlyBoosts publisher account are out, and a
  `P` tag is never read); when the ledger knows the npub the note's pubkey
  must be it; a sats-only match suppresses our claim but never attributes;
  an npub-only match with a second note from that npub in the ±15 min
  window is a burst and is paired by episode (the note's NIP-73 item guid
  through the RSS index, else its "for Ep. N" line, then time order inside
  an episode; a note that contradicts itself or names an episode the burst
  lacks is left out and listed); and a Fountain boost's note must carry the
  boost's comment (rule 5, 2026-10-19: the note's text with Fountain's
  trailer stripped contains the ledger `message`, or both are empty; an
  empty note is a different boost, not "no signal", and a same-size note
  that says something else is refused). Only the donor's notes that pass
  are candidates, nearest first; two passing is still a burst. Rule 6
  (2026-10-29, `app_match`): a payment with no npub (a BoostMeBuddy /
  BoostMeBitch / OnlyBoosts keysend) attributes as `sats+app` only on exact
  sats, the note's app equal to the payment's, the note's episode
  POSITIVELY equal (silence is no match), the payment's message however
  short contained in the note (a `nostr:` mention stands for an "@Name"),
  and exactly one person's note passing; it runs after find_match's tiers
  fail, so the publisher's claim decision never sees it. `donor_text`
  / `comment_agrees` in `donor_notes.py` are the one normalisation: the
  ledger keeps newlines as the two characters `\n` and pre-2026-05-10 rows
  keep the whole trailer. Website share notes never carry the message, so
  the rule is Fountain's alone. `set_donor_note` refuses a mismatched
  pair, so a wrong `donor_event` cannot reach the file through any writer.
  After a rule change, `backfill_donor_notes.py --redo` re-pairs the whole
  wall (the plain run only fills records that have no note yet).
- **Three writers, one join.** The publisher captures the note live (the
  receipt's share note when donor-signed, `decide()`'s index match via
  `match_out`, or the claim veto note); `build_boost_wall.py` runs a 7-day
  reconcile for the late cases (`--donor-days`); `backfill_donor_notes.py`
  walks the whole wall once (dry run by default, `--apply` to write). All
  three record `donor_note_id` / `donor_match` / `donor_pubkey` in
  `published_events.json`, which is what the wall is rebuilt from; a
  `donor_note_id` without `donor_event` means "known, not fetched yet".
- **The wall sorts by `settled_at`**, falling back to the show note's
  `created_at` only for the bare records. Never by the donor note's
  `created_at`: it lands anywhere from 13 min before settlement to 15 min
  after.
- **The weekly topboosts note embeds the donor's note** when the record has
  one (`tb_resolve_event_ids`, nevent authored by `donor_pubkey`), our
  standalone otherwise. Reed's call, 2026-10-17.
- **Website donor notes carry the message; Fountain's carry a trailer.**
  `message` on the meta is the ledger's clean copy for the site to use under
  a Fountain note; the signed `donor_event.content` is never rewritten.

## Transcripts: the feed's SRT, or a repo .txt if one is posted

`transcripts/` holds no YATA transcripts yet (the 20 inherited
`localbitcoiners-ep###.txt` files were LB's and were deleted 2026-12-15).
The Download Transcript button, in all three places
(`functions/_middleware.js` for `/ep###`, the inline episode script in
`index.html` and `episodes.html`), uses `transcripts/yata-ep###.txt` when it
exists and otherwise the item's `<podcast:transcript>` SRT from the feed,
fetched to a blob and saved as `yata-ep###.srt` (`[data-lb-download-file]`
in `episode-enhance.js`, the MP3 button's trick; the host ignores `download`
cross-origin but allows CORS). The MP3 saves as `yata-ep###.mp3`. Two things that fail silently if missed:

- **There is no `404.html`, so a missing path is the homepage with a 200.**
  "Does the .txt exist" must test for `text/plain`, never `res.ok` alone;
  before this rule the button on ep021+ downloaded `index.html` under a
  `.txt` name. Adding a `404.html` later is fine, the check still holds.
- **The edge check is `env.ASSETS.fetch` (HEAD).** Without the binding
  (a unit harness) it answers "no" and the button falls through to the feed.

## What a Stranger Wrote, Under the Show's Key (bots hardening, ported 2026-12-15)

Ported from upstream Local Bitcoiners (their bots-hardening of 2026-12-10,
after the Primal worm): a note token that a client's unanchored regex took
for a Twitch link (`javascript:...//HTTPs://player.twitch.tv/…`) spread a
worm. The show's notes carry a booster's words under the show's key, so the
bots stop relaying such text and stop trusting what a payment states. Things
that fail silently if missed:

- **One untrusted-text rule, two copies.** `bots/shared/untrusted_text.py`
  (its docstring is the rule) and the widget's `untrustedText.js` must agree
  character for character, because the site-signed show note and the bots'
  standalone must read alike. `bots/shared/fixtures/untrusted_text_vectors.json`
  is the contract: `test_hardening.py` and the site's
  `scripts/test-untrusted-text.mjs` both read that file. Change the rule, add a
  vector, and change both copies in one go. In short: line breaks become LF;
  control, bidi and zero-width characters go (ZWJ and ZWNJ stay); a scheme
  outside http, https, nostr, lightning and bitcoin gets a space after its
  colon, never inside an http(s) link; names are one line of 40 code points.
  It is applied where text is PRINTED (`format_note_from_info`); the ledger,
  the wall and the donor-note matching keep the raw text, or rule 5's comment
  match breaks. No message cap is in the rule.
- **The 🔗 line prints only what the bots build** (`/ep###`, else a
  `fountain.fm/episode|show/<id>` URL), never a keysend's boostLink. A sender
  or guest prints as `nostr:` only when it decodes as an npub. A bare
  nevent/naddr in a message is no longer rewritten (the site never did). An
  item guid is tagged only when the YATA feed lists it, and a website boost's
  🎙️ title is the feed's, not its 30078 tag.
- **A claimed total is bounded by what landed** (`bound_claimed_total`): it is
  refused only when our leg is under a third of the share the episode's split
  gives us, and rebuilt from our leg. Stream totals have the same bound
  against the flat `DIVISOR_V3`. Tighten it only after measuring.
- **Zap receipts count only from the show's zap server** (`KNOWN_ZAP_SERVERS`
  in sats-log: getalby.com's, plus the lud16's `nostrPubkey` read at each
  run). A new wallet provider's receipts are refused and logged until it
  resolves or is listed.
- **Every URL a payment names is fetched through `safe_fetch.safe_get`**:
  public addresses only (the bots' host can reach the Hub and private
  addresses), default ports, exact host or subdomain (`host_is`, never a
  substring), redirects checked hop by hop, a size cap. Tests stub
  `bf.safe_get`, not `requests.get`. DNS rebinding is not covered.
- **The boost publisher publishes at most 25 boosts a regular live run**
  (`MAX_PUBLISH_PER_RUN` in `local_bitcoiners_boosts.py`; each signs one or
  two notes) and exits 1 when it hits that, the rest held for the next run;
  `--backfill` is not capped. Its zap splits are the booster, the guests and
  the show (`build_zap_splits_for_boost`), never npubs read off the note;
  `follow_all` publishes nothing when no relay returned the account's kind 3,
  and a kind 3 or kind 0 is used only when signed by the account
  (`verify_event`).
- **The bug-watcher files only a validly signed kind 1 with our tag**
  (`isFileable` in `bots/bug-watcher/watcher.js`, nostr-tools' `verifyEvent`
  on a fresh copy of the fields, never the relay's object: the library caches a
  pass on it), at most five issues a run. Without it a forged event could name
  any npub as an issue's Reporter. `test-watcher.mjs` holds it. Issue bodies
  stay untrusted text for any agent that reads them.

## Backfilled rows in the sats ledger

Some `data/sats.csv` rows record boosts that were **sent but never arrived** —
a value-split leg failed at the payer's wallet, so our node never saw the
money and only Nostr proves the boost happened. They are marked by a
`total_sats_method` beginning `nostr backfill (`, and they carry `our_sats=0`
with the donor's Nostr note id as the `payment_hash`.

Their five split columns hold the **intended** RSS split, not sats actually
received — the columns must sum to `total_sats` (`apply_value_splits` rescales
them otherwise, and the stats-page split chart assumes that conservation), so
the failed recipient's bucket over-credits by the unpaid leg. Anything
reasoning about *money received* rather than *boosts sent* should exclude
these rows; supporter counts and episode totals are meant to include them.

## Bot infrastructure documentation

The detailed bot infrastructure notes live in `bots/CLAUDE.md` (gitignored,
machine-local only) and `bots/nostr bots/bots-config.md` (also gitignored).
The public `bots/README.md` covers what the bots do at a high level.
