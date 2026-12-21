// Intercepts /ep### URLs (e.g. /ep011) and returns a server-rendered
// HTML page for that episode. Everything else falls through via
// context.next() — middleware is path-agnostic by default in Cloudflare
// Pages, so the regex match is the gate.
//
// The page is rendered server-side at the edge so social-preview
// crawlers (Nostr, X, iMessage, etc.) read episode-specific OG tags
// from the raw HTML. Client-side rendering would have given every
// shared link the generic site preview, which defeats the whole point.

const RSS_URL = "https://serve.podhome.fm/rss/cb8c973f-ed99-4658-b0d8-51524529a31d";
const SITE_ORIGIN = "https://youarethealgo.com";
const OG_IMAGE = `${SITE_ORIGIN}/assets/yata-banner.png`;
const FETCH_TIMEOUT_MS = 10_000;
const RESPONSE_MAX_BYTES = 5 * 1024 * 1024;

// Single-segment /ep### where ### is 1–4 digits. Trailing slash tolerated.
const EP_PATH_RE = /^\/ep(\d{1,4})\/?$/;

// Hosts are stable across the series — render them server-side with
// fixed names + Nostr profile URLs that mirror the homepage's Hosts
// section. The `npub` is included so the client-side enhance script
// can upgrade the avatar (display name stays static since "Reed" /
// "Rev Hodl" are the brand-canonical labels regardless of Nostr
// kind-0 metadata).
// Subscribe-in-app dropdown URLs (show-level, not per-episode). Mirrors
// the SUBSCRIBE_LINKS array on the homepage card; keep in sync.
const SUBSCRIBE_LINKS = [
  { name: "Fountain",     url: "https://fountain.fm/show/nvzFSSD75uxqVmnchk6i" },
  { name: "Podverse",     url: "https://podverse.fm/podcast/9C0RMfS9uB" },
  { name: "Podcast Index", url: "https://podcastindex.org/podcast/7778954" },
  { name: "CurioCaster",  url: "https://curiocaster.com/podcast/pi7778954" },
  { name: "Castamatic",   url: "https://castamatic.com/guid/cb8c973f-ed99-4658-b0d8-51524529a31d" },
];

const HOSTS = [
  {
    name: "Permanerd",
    npub: "npub1zqdpzty2mshxncqqxy2078qax6mlehsxmpx5095wtxw4tpepkr0s2ce6fj",
    url: "https://primal.net/p/npub1zqdpzty2mshxncqqxy2078qax6mlehsxmpx5095wtxw4tpepkr0s2ce6fj",
  },
  {
    name: "Oshi",
    npub: "npub1uzt238htjzpq39dxmltlx60vxym9fetk9czz6kddq6fhvkf4z3usy9qtrh",
    url: "https://primal.net/p/npub1uzt238htjzpq39dxmltlx60vxym9fetk9czz6kddq6fhvkf4z3usy9qtrh",
  },
];

export async function onRequest(context) {
  const url = new URL(context.request.url);
  const match = url.pathname.match(EP_PATH_RE);
  if (!match) return context.next();

  if (context.request.method !== "GET" && context.request.method !== "HEAD") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: "GET, HEAD" },
    });
  }

  const epNum = parseInt(match[1], 10);
  if (!Number.isFinite(epNum) || epNum < 1) {
    return renderNotFound(epNum);
  }

  const xml = await fetchRss();
  if (!xml) {
    return new Response("Failed to load episode feed", {
      status: 502,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  const itemXml = findEpisodeItem(xml, epNum);
  if (!itemXml) {
    return renderNotFound(epNum);
  }

  // Channel-level <podcast:value> serves as fallback for episodes that
  // don't ship a per-item value block. Extract it once.
  const channelValueXml = matchChannelValue(xml);

  const ep = extractEpisode(itemXml, epNum, channelValueXml);
  // The episode's own cover (Podhome, since 2026-11-26): the item's
  // itunes:image when it is not the show's cover. Null keeps the page
  // and its link previews on the show banner, as before.
  const chanHead = xml.slice(0, Math.max(0, xml.indexOf("<item")));
  const showCover = matchAttr(chanHead, "itunes:image", "href");
  const art = safeHttpUrl(matchAttr(itemXml, "itunes:image", "href"));
  ep.artUrl = art && art !== showCover ? art : null;
  [ep.chapters, ep.hasLocalTranscript] = await Promise.all([
    fetchChapters(ep.chaptersUrl),
    hasLocalTranscript(context, epNum),
  ]);
  const html = renderEpisodePage(ep);

  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      // 10 min edge cache — new episodes show up within that window
      // after they land in the RSS, RSS itself isn't hammered.
      "Cache-Control": "public, max-age=600",
    },
  });
}

// Whether the repo ships a hand-posted transcript for this episode
// (/transcripts/yata-ep###.txt). None ship yet (the 20 inherited from
// the Local Bitcoiners clone were LB's and were removed, 2026-12-15), so
// the Download Transcript button links the feed's <podcast:transcript>
// SRT; drop a yata-ep###.txt into transcripts/ to override one. The
// static asset binding answers from the deploy itself, so this is a local
// lookup, not a network round trip. Without the binding (a unit harness)
// the answer is "no", which makes the button fall through to the feed.
async function hasLocalTranscript(context, epNum) {
  const assets = context?.env?.ASSETS;
  if (!assets || typeof assets.fetch !== "function") return false;
  try {
    const u = new URL(localTranscriptPath(epNum), context.request.url);
    const resp = await assets.fetch(new Request(u.toString(), { method: "HEAD" }));
    // No 404.html in the repo, so the asset server answers a missing path
    // with index.html and a 200; only a text/plain answer is the file.
    return resp.ok && /^text\/plain\b/i.test(resp.headers.get("content-type") || "");
  } catch {
    return false;
  }
}

function localTranscriptPath(epNum) {
  return `/transcripts/yata-ep${pad(epNum)}.txt`;
}

// ── RSS fetch (size-bounded, timeout-bounded — mirrors /api/rss.js) ──
async function fetchRss() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(RSS_URL, {
      headers: { "User-Agent": "YATA-EpPages/1.0" },
      cf: { cacheTtl: 600, cacheEverything: true },
      signal: ctrl.signal,
    });
    if (!resp.ok) return null;

    const cl = parseInt(resp.headers.get("content-length") || "", 10);
    if (Number.isFinite(cl) && cl > RESPONSE_MAX_BYTES) return null;

    const reader = resp.body?.getReader?.();
    if (!reader) {
      const text = await resp.text();
      return text.length > RESPONSE_MAX_BYTES ? null : text;
    }
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > RESPONSE_MAX_BYTES) {
        try { ctrl.abort(); } catch {}
        try { reader.cancel(); } catch {}
        return null;
      }
      chunks.push(value);
    }
    const buf = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
    return new TextDecoder("utf-8").decode(buf);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ── Chapters fetch (Podcasting 2.0 JSON chapters) ────────────────────
// Fetches the per-episode chapters JSON referenced by <podcast:chapters>
// and returns a normalized [{ startTime, title }] sorted by startTime.
// Returns [] on any failure (bad URL, timeout, oversized body, malformed
// JSON, no titled entries) — chapters are strictly additive, so the page
// must render fine without them. The file is tiny, so the cap is small.
const CHAPTERS_MAX_BYTES = 512 * 1024;
async function fetchChapters(chaptersUrl) {
  if (!chaptersUrl) return [];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(chaptersUrl, {
      headers: { "User-Agent": "YATA-EpPages/1.0" },
      cf: { cacheTtl: 600, cacheEverything: true },
      signal: ctrl.signal,
    });
    if (!resp.ok) return [];
    const cl = parseInt(resp.headers.get("content-length") || "", 10);
    if (Number.isFinite(cl) && cl > CHAPTERS_MAX_BYTES) return [];
    const text = await resp.text();
    if (text.length > CHAPTERS_MAX_BYTES) return [];
    const data = JSON.parse(text);
    const list = Array.isArray(data?.chapters) ? data.chapters : [];
    return list
      .map((c) => ({
        startTime: Number(c && c.startTime),
        title: typeof (c && c.title) === "string" ? c.title.trim() : "",
      }))
      // Drop untitled/"toc:false" markers and anything without a usable
      // start time — those are ad/segment boundaries, not real chapters.
      .filter(
        (c) => c.title && Number.isFinite(c.startTime) && c.startTime >= 0
      )
      .sort((a, b) => a.startTime - b.startTime);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

// ── Minimal XML field extraction ─────────────────────────────────────
// Workers don't ship a DOMParser, so we scrape the feed with regex. The
// shape is predictable (Fountain RSS is stable), the only foot-guns are
// CDATA wrappers and namespaced tags — both handled below. Not a
// general-purpose XML parser; do not reuse this elsewhere.

function findEpisodeItem(xml, epNum) {
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = itemRe.exec(xml)) !== null) {
    const itemXml = m[1];
    if (itemEpisodeNumber(itemXml) === epNum) {
      return itemXml;
    }
  }
  return null;
}

// Resolves the episode number for an <item>. Fountain's feed only sets
// the <itunes:episode> tag on some items; for the rest the canonical
// signal is "… | Ep. 010" in the title. Title parsing handles both
// "Ep. 10" and "Ep. 010" forms.
function itemEpisodeNumber(itemXml) {
  const tag = matchTag(itemXml, "itunes:episode") || matchTag(itemXml, "episode");
  if (tag) {
    const n = parseInt(tag, 10);
    if (Number.isFinite(n) && n > 0) return n;
  }
  const title = matchTag(itemXml, "title") || "";
  // LB's "… | Ep. 010", else YATA's "#14 Microwave Me".
  const t = title.match(/\bEp(?:isode)?\.?\s*0*(\d+)/i) || title.match(/#\s*0*(\d+)\b/);
  if (t) {
    const n = parseInt(t[1], 10);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

function matchTag(xml, tag) {
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`);
  const m = xml.match(re);
  if (!m) return null;
  return decodeXmlEntities(stripCdata(m[1])).trim();
}

// Fountain's feed XML-encodes element bodies (titles contain `&amp;`,
// descriptions are `&lt;p&gt;…&lt;/p&gt;`). Without decoding here the
// htmlEscape step on output would double-encode `&amp;` to `&amp;amp;`,
// and stripHtml wouldn't see the actual tags inside descriptions.
function decodeXmlEntities(s) {
  return String(s).replace(
    /&(amp|lt|gt|quot|apos|#x[0-9a-fA-F]+|#[0-9]+);/g,
    (whole, ent) => {
      const e = ent.toLowerCase();
      if (e === "amp") return "&";
      if (e === "lt") return "<";
      if (e === "gt") return ">";
      if (e === "quot") return '"';
      if (e === "apos") return "'";
      if (e.charAt(0) === "#") {
        const code = e.charAt(1) === "x"
          ? parseInt(e.slice(2), 16)
          : parseInt(e.slice(1), 10);
        if (Number.isFinite(code) && code > 0 && code < 0x10ffff) {
          try { return String.fromCodePoint(code); } catch {}
        }
      }
      return whole;
    }
  );
}

// Podhome (since 2026-11-25) publishes no <podcast:contentLink>; the
// Fountain page is the item's <link> instead. Only a fountain.fm episode
// URL counts (Ep. 001's <link> is a nostree.me page). The inline scripts
// in index.html / episodes.html and bots/shared apply the same rule.
function fountainLinkOf(link) {
  return link && link.startsWith("https://fountain.fm/episode/") ? link : null;
}

// For tags that occur multiple times where we want one matching a
// predicate on an attribute. Used for <podcast:contentLink href="…">
// where several entries exist (one per service) and we want fountain's.
function matchAttrFiltered(xml, tag, attr, valueFilter) {
  const re = new RegExp(`<${tag}\\b([^>]*?)\\/?>`, "g");
  let m;
  while ((m = re.exec(xml)) !== null) {
    const attrs = m[1];
    const am = attrs.match(new RegExp(`\\b${attr}=["']([^"']*)["']`));
    if (am) {
      const val = am[1];
      if (!valueFilter || valueFilter(val, attrs)) return val;
    }
  }
  return null;
}

function matchAttr(xml, tag, attr) {
  return matchAttrFiltered(xml, tag, attr, null);
}

function stripCdata(s) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
}

function stripHtml(s) {
  return s
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/\r/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function htmlEscape(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Turn bare http(s) URLs in plain text into clickable links. Input is
// plain text (stripHtml already ran on shownotes), so every segment is
// escaped — URL segments become anchors, the rest stays text. Trailing
// sentence punctuation is pulled back out of the match so "see x.com."
// doesn't link the period. Non-http(s) URLs fall back to plain text.
function linkifyText(text) {
  const urlRe = /https?:\/\/[^\s<]+/g;
  let out = "";
  let last = 0;
  let m;
  while ((m = urlRe.exec(text)) !== null) {
    out += htmlEscape(text.slice(last, m.index));
    let url = m[0];
    let trail = "";
    const trailMatch = url.match(/[.,;:!?]+$/);
    if (trailMatch) {
      trail = trailMatch[0];
      url = url.slice(0, -trail.length);
    }
    const safe = safeHttpUrl(url);
    out += safe
      ? `<a href="${htmlEscape(safe)}" target="_blank" rel="noopener noreferrer">${htmlEscape(url)}</a>`
      : htmlEscape(url);
    out += htmlEscape(trail);
    last = m.index + m[0].length;
  }
  out += htmlEscape(text.slice(last));
  return out;
}

// Guests are encoded in the shownotes as `[guests: npub1abc..., npub1def...]`.
// Same convention the boost bot uses for routing per-episode value splits.
// Case-insensitive on the prefix; comma-separated; only npub1 values pass.
function parseGuests(descriptionRaw) {
  const m = descriptionRaw.match(/\[guests:\s*([^\]]+)\]/i);
  if (!m) return [];
  return m[1]
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^npub1[02-9ac-hj-np-z]{58}$/.test(s));
}

function extractEpisode(itemXml, epNum, channelValueXml) {
  const title = matchTag(itemXml, "title") || `Episode ${epNum}`;
  const pubDate = matchTag(itemXml, "pubDate") || "";
  const guid = matchTag(itemXml, "guid") || "";
  const descRaw =
    matchTag(itemXml, "itunes:summary") ||
    matchTag(itemXml, "description") ||
    "";
  // Drop the [guests: …] bracket from visible body text — it's metadata
  // for the boost bot + guest enhancement, not part of the prose. The
  // dedicated Guests section below covers the same info more nicely.
  const descText = stripHtml(descRaw)
    .replace(/\[guests:[^\]]*\]/gi, "")
    .trim();
  const enclosureUrl = matchAttr(itemXml, "enclosure", "url");
  const fountainUrl = matchAttrFiltered(
    itemXml,
    "podcast:contentLink",
    "href",
    (v) => v && v.startsWith("https://fountain.fm/episode/")
  ) || fountainLinkOf(matchTag(itemXml, "link"));
  // Podcasting 2.0 chapters — the host writes a <podcast:chapters> tag per
  // item pointing at an external JSON file (type application/json+chapters).
  // We only keep the URL here; the JSON is fetched at the edge in onRequest.
  const chaptersUrl = matchAttr(itemXml, "podcast:chapters", "url");
  // The feed's per-item <podcast:transcript> (SRT captions, no speaker
  // labels). The button's fallback when the repo has no .txt; see
  // hasLocalTranscript.
  // An item may list several (Podhome's Ep. 031: HTML, SRT, VTT); the
  // button saves a .srt, so take the SubRip one, else the first.
  const transcriptUrl =
    matchAttrFiltered(itemXml, "podcast:transcript", "url", (v, attrs) =>
      /\btype=["']application\/x-subrip["']/.test(attrs)) ||
    matchAttr(itemXml, "podcast:transcript", "url");
  const guests = parseGuests(descRaw);
  const splits = parseSplits(itemXml, channelValueXml);

  return {
    number: epNum,
    title,
    pubDate,
    guid,
    description: descText,
    enclosureUrl: safeHttpUrl(enclosureUrl),
    fountainUrl: safeHttpUrl(fountainUrl),
    chaptersUrl: safeHttpUrl(chaptersUrl),
    transcriptUrl: safeHttpUrl(transcriptUrl),
    guests,
    splits,
    // Filled in by onRequest after the RSS parse — an array of
    // { startTime, title } sorted by startTime, or [] when the episode
    // has no chapters / the fetch fails.
    chapters: [],
  };
}

// ── Podcasting 2.0 value-block parsing ────────────────────────────
// Per-item <podcast:value> wins; falls back to channel-level. lnaddress
// AND node recipients are kept — the client redirects node legs to the
// guest's Lightning address (or skips them honestly) instead of dropping
// them. Mirrors index.html's parseSplitsFor + parseValueBlock.

function matchChannelValue(xml) {
  // Channel-level <podcast:value> lives outside any <item>. Grab the
  // first <podcast:value> that precedes the first <item>.
  const firstItemAt = xml.indexOf("<item");
  const haystack = firstItemAt >= 0 ? xml.slice(0, firstItemAt) : xml;
  const m = haystack.match(/<podcast:value\b[^>]*>([\s\S]*?)<\/podcast:value>/);
  return m ? m[0] : null;
}

function matchItemValue(itemXml) {
  const m = itemXml.match(/<podcast:value\b[^>]*>([\s\S]*?)<\/podcast:value>/);
  return m ? m[0] : null;
}

function parseValueBlock(valueXml, source) {
  if (!valueXml) return null;
  const recipients = [];
  const reciRe = /<podcast:valueRecipient\b([^>]*?)\/?>/g;
  let m;
  while ((m = reciRe.exec(valueXml)) !== null) {
    const attrs = m[1];
    const type = (attrs.match(/\btype=["']([^"']*)["']/) || [])[1] || "";
    // Keep lnaddress AND node recipients — the client redirects node legs to
    // the guest's Lightning address (or skips them honestly) rather than
    // dropping them, which used to silently renormalize their split.
    if (type !== "lnaddress" && type !== "node") continue;
    const address = (attrs.match(/\baddress=["']([^"']*)["']/) || [])[1] || "";
    const name = (attrs.match(/\bname=["']([^"']*)["']/) || [])[1] || address;
    const splitStr = (attrs.match(/\bsplit=["']([^"']*)["']/) || [])[1] || "";
    const splitWeight = parseFloat(splitStr);
    if (!address || !Number.isFinite(splitWeight) || splitWeight <= 0) continue;
    const rec = { name, address, splitWeight, type };
    // The record that routes a keysend to an account on a shared node
    // (boostr@getalby.com: 696969 = 273). Without it the node gets sats it
    // cannot credit to anyone. Key and value only together, key numeric.
    const customKey = ((attrs.match(/\bcustomKey=["']([^"']*)["']/) || [])[1] || "").trim();
    const customValue = ((attrs.match(/\bcustomValue=["']([^"']*)["']/) || [])[1] || "").trim();
    if (/^\d+$/.test(customKey) && customValue) { rec.customKey = customKey; rec.customValue = customValue; }
    recipients.push(rec);
  }
  if (recipients.length === 0) return null;
  const totalWeight = recipients.reduce((acc, r) => acc + r.splitWeight, 0);
  return { recipients, totalWeight, source };
}

function parseSplits(itemXml, channelValueXml) {
  const itemBlock = parseValueBlock(matchItemValue(itemXml), "item");
  if (itemBlock) return itemBlock;
  return parseValueBlock(channelValueXml, "channel");
}

// Reject any non-http(s) URL pulled from the feed — same defense as the
// homepage's renderCard. A tampered upstream could otherwise embed
// javascript: or data: into <audio src> or anchor hrefs.
function safeHttpUrl(u) {
  if (!u) return null;
  try {
    const parsed = new URL(u);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? u
      : null;
  } catch {
    return null;
  }
}

// ── HTML rendering ───────────────────────────────────────────────────

function fmtDate(iso) {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "UTC",
    });
  } catch {
    return iso;
  }
}

function pad(n, w = 3) {
  return String(n).padStart(w, "0");
}

function truncate(s, n) {
  if (!s) return "";
  return s.length > n ? s.slice(0, n).trimEnd() + "…" : s;
}

function toIsoDate(s) {
  if (!s) return null;
  try {
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return null;
    return d.toISOString();
  } catch {
    return null;
  }
}

// JSON for embedding inside <script type="application/ld+json">. Escape
// `<` to `<` so a feed value containing literal `</script>` can't
// close our script block.
function jsonForScript(v) {
  return JSON.stringify(v).replace(/</g, "\\u003c");
}

function renderEpisodePage(ep) {
  const epPad = pad(ep.number);
  const pageUrl = `${SITE_ORIGIN}/ep${epPad}`;
  // Download Transcript: the repo's .txt when the deploy has one, else the
  // feed's SRT through the same fetch-to-blob download the MP3 uses (the
  // host ignores `download` cross-origin but allows CORS), else nothing.
  const transcriptBtn = ep.hasLocalTranscript
    ? `<a class="btn btn-outline" href="${htmlEscape(localTranscriptPath(ep.number))}" download>↓ Download Transcript</a>`
    : ep.transcriptUrl
      ? `<button type="button" class="btn btn-outline" data-lb-download-file data-file-url="${htmlEscape(ep.transcriptUrl)}" data-file-name="${htmlEscape(`yata-ep${epPad}.srt`)}">↓ Download Transcript</button>`
      : "";
  const ogTitle = `Ep. ${ep.number} — ${ep.title} | YATA`;
  const ogDesc = truncate(ep.description, 200) ||
    `YATA episode ${ep.number}.`;
  const dateStr = fmtDate(ep.pubDate);
  const isoPubDate = toIsoDate(ep.pubDate);

  // Description text → paragraph array. The stripHtml output uses
  // blank-line separators between paragraphs. Paragraph 1 carries the
  // substantive episode summary; the rest are link blocks, donation
  // info, etc., which we tuck behind a Show-more toggle.
  const paragraphs = ep.description
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const shownotesDisclosure = renderShownotesDisclosure(paragraphs);
  const chaptersDisclosure = renderChaptersDisclosure(ep.chapters);

  const audioBlock = ep.enclosureUrl
    ? `<audio class="ep-player" controls preload="none" src="${htmlEscape(ep.enclosureUrl)}"></audio>`
    : "";

  // Subscribe-in-app dropdown — same SUBSCRIBE_LINKS the homepage card
  // uses. Native <details>/<summary> so the toggle is CSS-only; outside-
  // click closer is wired in episode-enhance.js.
  const subscribeDropdown = `<details class="ep-subscribe">
        <summary class="btn btn-subscribe"><svg class="nav-ico" data-yi="rss" viewBox="0 0 24 24" aria-hidden="true"><circle class="f o" cx="5.4" cy="18.6" r="2.4"/><path class="s o" d="M4.2 11.2c4.6-.2 8.6 3.8 8.5 8.6M4.3 4.6c8.4-.3 15.4 6.6 15.2 15.1"/><circle class="f r" cx="10.6" cy="6.2" r="1.1"/><circle class="f r" cx="15.8" cy="10.2" r="1"/><circle class="f r" cx="7.8" cy="13.2" r=".9"/></svg> Subscribe <span class="caret" aria-hidden="true">▾</span></summary>
        <div class="ep-subscribe-menu">
          ${SUBSCRIBE_LINKS.map(
            (s) =>
              `<a href="${htmlEscape(s.url)}" target="_blank" rel="noopener noreferrer">${htmlEscape(s.name)}</a>`
          ).join("\n          ")}
        </div>
      </details>`;

  // Boost CTA — server-renders only when we have parseable splits. Click
  // is wired in episode-enhance.js: lazy-loads the widget bundle, then
  // calls window.LBLogin.openEpisodeBoost with the episode metadata +
  // splits embedded in the inline JSON block below. Mirrors the homepage
  // card's per-episode boost flow.
  const boostBtn = ep.splits
    ? `<button type="button" class="btn btn-boost" data-lb-boost-trigger="episode">
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" width="14" height="14">
          <path fill-rule="evenodd" d="M14.615 1.595a.75.75 0 0 1 .359.852L12.982 9.75h7.268a.75.75 0 0 1 .548 1.262l-10.5 11.25a.75.75 0 0 1-1.272-.71l1.992-7.302H3.75a.75.75 0 0 1-.548-1.262l10.5-11.25a.75.75 0 0 1 .913-.143Z" clip-rule="evenodd"/>
        </svg>
        <span class="lb-boost-label">Boost this episode</span>
      </button>`
    : "";

  const guestsGroup = ep.guests.length > 0
    ? renderPeopleGroup(
        ep.guests.length > 1 ? "Guests" : "Guest",
        ep.guests.map((npub) => ({ npub, url: `https://mynostr.app/${npub}` }))
      )
    : "";

  const hostsGroup = renderPeopleGroup("Hosts", HOSTS);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />

  <meta http-equiv="Content-Security-Policy" content="
    default-src 'self';
    script-src 'self' 'unsafe-inline' 'unsafe-eval' https://static.cloudflareinsights.com;
    style-src 'self' 'unsafe-inline';
    img-src 'self' data: https:;
    font-src 'self' data:;
    connect-src 'self' https: wss:;
    media-src 'self' https: blob:;
    frame-ancestors 'none';
    base-uri 'self';
    form-action 'self';
    object-src 'none';
  " />

  <title>${htmlEscape(ogTitle)}</title>
  <meta name="description" content="${htmlEscape(ogDesc)}" />
  <link rel="canonical" href="${pageUrl}" />
  <link rel="icon" type="image/png" href="/assets/yata-favicon.png" />
  <link rel="alternate" type="application/rss+xml" title="YATA" href="${RSS_URL}" />

  <meta property="og:type" content="article" />
  <meta property="og:url" content="${pageUrl}" />
  <meta property="og:title" content="${htmlEscape(ogTitle)}" />
  <meta property="og:description" content="${htmlEscape(ogDesc)}" />
  <meta property="og:site_name" content="YATA" />
  <meta property="og:image" content="${htmlEscape(ep.artUrl || OG_IMAGE)}" />
  ${ep.enclosureUrl ? `<meta property="og:audio" content="${htmlEscape(ep.enclosureUrl)}" />` : ""}
  <meta name="twitter:card" content="${ep.artUrl ? "summary" : "summary_large_image"}" />
  <meta name="twitter:title" content="${htmlEscape(ogTitle)}" />
  <meta name="twitter:description" content="${htmlEscape(ogDesc)}" />
  <meta name="twitter:image" content="${htmlEscape(ep.artUrl || OG_IMAGE)}" />

  <script type="application/ld+json">
  ${jsonForScript({
    "@context": "https://schema.org",
    "@type": "PodcastEpisode",
    "name": ep.title,
    "episodeNumber": ep.number,
    "url": pageUrl,
    "image": ep.artUrl || OG_IMAGE,
    "description": ogDesc,
    ...(isoPubDate ? { "datePublished": isoPubDate } : {}),
    ...(ep.enclosureUrl ? { "associatedMedia": { "@type": "MediaObject", "contentUrl": ep.enclosureUrl } } : {}),
    "partOfSeries": {
      "@type": "PodcastSeries",
      "name": "YATA",
      "url": SITE_ORIGIN,
    },
  })}
  </script>

  <link rel="stylesheet" href="/assets/css/boosts-thread.css" />
  <link rel="stylesheet" href="/assets/css/boost-actions.css" />
  <link rel="stylesheet" href="/assets/css/onlyboosts.css" />
  <link rel="stylesheet" href="/assets/css/episode.css" />
  <link rel="stylesheet" href="/assets/css/nav.css" />
  <link rel="stylesheet" href="/assets/css/theme.css" />
  <link rel="stylesheet" href="/assets/css/footer.css" />
  <!-- THEME:START (generated by scripts/sync-partials.js) -->
  <script>(function(){try{var t=localStorage.getItem('yata-theme');if(t!=='light'&&t!=='dark')t=window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';document.documentElement.setAttribute('data-theme',t)}catch(e){}})();</script>
  <link rel="stylesheet" href="/assets/css/dark.css" />
  <!-- THEME:END -->
</head>
<body>

<script type="application/json" id="lb-ep-data">${jsonForScript({
    episode: { number: ep.number, title: ep.title, guid: ep.guid, fountainUrl: ep.fountainUrl, pubDate: isoPubDate, guests: ep.guests },
    splits: ep.splits,
  })}</script>

<!-- NAV:START (generated by scripts/sync-partials.js — edit the partial) -->
<!-- ══════════════════════════════ NAV ══════════════════════════════
     SHARED NAV — single source of truth. Do NOT edit the copies inside the
     page files; edit THIS file, then run scripts/sync-partials.js to
     push it into every page (between the NAV:START / NAV:END markers).
     Styles live in /assets/css/nav.css; behavior in /assets/js/nav.js. -->
<header id="top-nav">
  <div class="nav-inner">
    <a class="nav-logo" href="/" aria-label="YATA home">
      <img src="/assets/yata-logo.png" alt="YATA logo" />
    </a>
    <a class="nav-site-name" href="/">YATA</a>
    <nav aria-label="Main navigation">
      <!-- Single "Explore" menu = the whole site map. Grouped dropdown on
           desktop, full-screen overlay on mobile. -->
      <details class="nav-explore">
        <summary aria-label="Explore the site">
          <span class="nav-explore-glyph" aria-hidden="true"><svg class="nav-ico compass" data-yi="compass" viewBox="0 0 24 24" aria-hidden="true"><path class="ring" d="M12.2 2.6c5.4.1 9.4 4.2 9.2 9.6-.2 5.3-4.4 9.3-9.6 9.2-5.3-.1-9.2-4.3-9.1-9.6.1-5.2 4.2-9.3 9.5-9.2z"/><path class="needle" d="M16.6 7.2l-3.1 6.6-6.3 3.1 3.2-6.6z"/><path class="pin" d="M11.2 11.4l1.6.2-.2 1.5-1.5-.1z"/></svg></span>
          <span class="nav-explore-text">Explore</span>
          <span class="caret" aria-hidden="true">▾</span>
        </summary>
        <div class="nav-explore-panel">
          <div class="nav-explore-head">
            <span>Explore</span>
            <button type="button" class="nav-explore-close" aria-label="Close menu">✕</button>
          </div>
          <a class="nav-explore-home" href="/"><span class="nav-ico-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="home" viewBox="0 0 24 24" aria-hidden="true"><path class="f o" d="M5.4 12.2l13.3-.2.3 8.9-13.8.2z"/><path class="cf" d="M10.3 21.1l-.1-4.4c0-1 .8-1.8 1.8-1.8s1.7.8 1.7 1.8l.1 4.4z"/><path class="f r" d="M2.2 13C3 6.7 7.1 3.2 12.1 3.2c4.9 0 8.9 3.4 9.7 9.6z"/><circle class="f n" cx="7.6" cy="8.9" r="1.3"/><circle class="f n" cx="13.2" cy="6.2" r="1.1"/><circle class="f n" cx="17.4" cy="9.8" r="1.2"/></svg></span> Home</a>
          <div class="nav-explore-groups">
            <div class="nav-explore-group">
              <h4>Show</h4>
              <a href="/episodes.html"><span class="nav-ico-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="episodes" viewBox="0 0 24 24" aria-hidden="true"><path class="s o" d="M12 17.3v2.1M12 19.3c-1.6.2-3.1 1-4.1 2.1M12 19.3c1.6.3 3 1 4 2.2"/><path class="f n" d="M9.7 10.4h4.6l-.5 7.1H10.1z"/><path class="f r" d="M4.6 10.8C5 5.6 8.1 2.6 12 2.6s7 3 7.4 8.1z"/><path class="c" d="M7.6 9.2l.6-2.4M10.6 9.4l.2-3.6M13.6 9.4l-.1-3.6M16.5 9.2l-.6-2.4"/></svg></span> Episodes</a>
              <a href="/stats.html"><span class="nav-ico-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="stats" viewBox="0 0 24 24" aria-hidden="true"><path class="f o" d="M11.3 12.8V3.5c-4.9.2-8.6 4.3-8.5 9.2.2 5 4.2 8.7 9.2 8.6 4.8-.1 8.6-4 8.7-8.7z"/><path class="c" d="M11.4 8.2c-2.6.2-4.4 2.3-4.3 4.8.1 2.6 2.3 4.4 4.8 4.3 2.4-.1 4.2-1.9 4.4-4.3M11.4 10.9c-1.1.1-1.8 1-1.7 2 .1 1.1 1 1.8 2 1.7.9-.1 1.6-.8 1.7-1.7"/><path class="f r" d="M13.2 10.9V1.7c4.8.2 8.7 4.1 9 9.1z"/><path class="c" d="M13.3 6.1c2.4.1 4.3 2.1 4.6 4.6"/></svg></span> Stats</a>
              <a href="/market"><span class="nav-ico-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="market" viewBox="0 0 24 24" aria-hidden="true"><path class="f m" d="M8.1 2.8 2.3 6.3l2.5 5.1 2.5-1.2-.4 11.6 10.3.2-.2-11.7 2.6 1.3 2.5-5.2-5.9-3.5c-.7 1.8-2.2 2.8-4.1 2.8S8.8 4.6 8.1 2.8z"/><path class="f n" d="M11 14.5h2.1l0.3 3.1h-2.7z"/><path class="f r" d="M9 14.7Q11.8 9.2 15.2 14.4z"/></svg></span> Marketplace</a>
              <a href="/support"><span class="nav-ico-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="support" viewBox="0 0 24 24" aria-hidden="true"><path class="s m" d="M3.8 18.3c3.1-.9 4.6-4 8.2-4.4 3.5-.4 5.2 2.4 8.3 1.3M12 13.9c-.4-2.4.5-4.3.1-6.3M8.1 16.2c-1.2-1.9-3-2.5-4.5-4.3M15.9 15.6c.7 2.1 2.4 3.4 4.3 3.6"/><circle class="f o" cx="3.8" cy="18.3" r="1.7"/><circle class="f o" cx="3.6" cy="11.8" r="1.7"/><circle class="f o" cx="20.3" cy="15.2" r="1.7"/><circle class="f o" cx="20.3" cy="19.3" r="1.7"/><path class="f r" d="M7.9 8.1c.4-3 2-4.6 4.1-4.6s3.8 1.6 4.2 4.6z"/><circle class="f n" cx="10.6" cy="5.9" r=".8"/></svg></span> Support the Algorithm</a>
              <a href="/likeum-jar"><span class="nav-ico-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="jar" viewBox="0 0 24 24" aria-hidden="true"><path class="f o" d="M7.2 6.2c-2 1.4-3.3 3.3-3.4 6l-.1 6.4c0 2.3 1.6 3.2 8.3 3.2s8.3-.9 8.3-3.2l-.1-6.4c-.1-2.7-1.4-4.6-3.4-6z"/><path class="c" d="M6.6 11.2c-.3 1.6-.3 3.4 0 5M9 13.2c2.1-.2 4.2-.2 6.2 0M9.1 16.4c2 .2 4.1.2 6.1-.1"/><path class="f n" d="M6.4 2.6l11.1-.2.3 3.6-11.4.2z"/></svg></span> The Like’um Jar</a>
            </div>
            <div class="nav-explore-group">
              <h4>Community</h4>
              <a href="/events"><span class="nav-ico-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="events" viewBox="0 0 24 24" aria-hidden="true"><path class="s o" d="M2.6 16.6c.1-2.5 4.2-4.3 9.4-4.3 5.3 0 9.4 1.9 9.4 4.4s-4.2 4.3-9.4 4.3c-5.3 0-9.5-1.9-9.4-4.4z"/><path class="f n" d="M11.2 9.8h1.9l0.3 2.8h-2.5z"/><path class="f p" d="M9.4 10Q11.9 5 15 9.7z"/><path class="f n" d="M3.1 13.9h1.7l0.3 2.5h-2.2z"/><path class="f r" d="M1.4 14.1Q3.7 9.6 6.4 13.8z"/><path class="f n" d="M19.3 14h1.7l0.3 2.5h-2.2z"/><path class="f r" d="M17.6 14.2Q19.9 9.7 22.6 13.9z"/><path class="f n" d="M10.9 19h2.2l0.3 3.2h-2.8z"/><path class="f r" d="M8.8 19.2Q11.7 13.5 15.2 18.9z"/><circle class="f n" cx="10.8" cy="17.5" r="0.6"/><circle class="f n" cx="13.3" cy="17.9" r="0.4"/></svg></span> Events</a>
              <a href="/podcasts"><span class="nav-ico-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="podcasts" viewBox="0 0 24 24" aria-hidden="true"><path class="s p" d="M5.2 6.6c-1.5 1.5-2.3 3.4-2.3 5.5M18.8 6.6c1.5 1.5 2.3 3.4 2.3 5.5M7.6 8.6c-.9.9-1.4 2-1.4 3.3M16.4 8.6c.9.9 1.4 2 1.4 3.3"/><path class="f n" d="M10.1 16.3h3.7l0.6 5.5h-4.9z"/><path class="f r" d="M6.5 16.5Q11.5 6.9 17.5 16.2z"/><circle class="f n" cx="10" cy="13.8" r="1"/><circle class="f n" cx="14.2" cy="14.5" r="0.8"/></svg></span> Podcast Boosts</a>
              <a href="/articles"><span class="nav-ico-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="articles" viewBox="0 0 24 24" aria-hidden="true"><path class="f n" d="M4.6 2.6l10.5-.3 4.5 4.5-.3 14.8-14.6.2z"/><path class="c" d="M15 2.6v4.4l4.4-.1"/><path class="f p" d="M5.9 15.9c.2-3.4 2.9-6 6.1-6s5.9 2.6 6.1 6z"/><path class="c" d="M12 15.6l-.1-4.9M12 15.6 8.6 12.3M12 15.6l3.4-3.3M12 15.6l-5 -1.6M12 15.6l5-1.6"/><path class="s p" d="M8 18.7l7.9-.1"/></svg></span> Articles</a>
              <a href="/supporters"><span class="nav-ico-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="supporters" viewBox="0 0 24 24" aria-hidden="true"><path class="f n" d="M4.9 17.6h2.2l0.3 3.2h-2.8z"/><path class="f o" d="M2.8 17.8Q5.7 12.1 9.2 17.5z"/><path class="f n" d="M17.4 18.2h2l0.3 3h-2.7z"/><path class="f p" d="M15.4 18.4Q18.1 13.1 21.4 18.1z"/><path class="f n" d="M10.6 17h3.1l0.5 4.6h-4.1z"/><path class="f r" d="M7.6 17.2Q11.7 9.2 16.8 16.9z"/><circle class="f n" cx="10.5" cy="14.9" r="0.8"/><circle class="f n" cx="14" cy="15.5" r="0.6"/><path class="s m" d="M2.2 21.8c6.6-.5 13-.5 19.6 0"/></svg></span> Supporters</a>
              <a href="/boosts.html"><span class="nav-ico-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="boosts" viewBox="0 0 24 24" aria-hidden="true"><path class="f o" d="M14.2 1.4 4.6 12.4l6.4-.1-1.4 5.3 8.8-9.9-6.3.2z"/><path class="s m" d="M2.6 18.6c6.4-.5 12.6-.5 18.8.1"/><path class="s o" d="M9.7 17.8c.2 1.6-.6 2.8-2 3.8M10 18.6c1.3.9 2.9 1.2 4.3 2.7M9.8 19c0 1.3.3 2.3.9 3.2"/></svg></span> Boosts</a>
            </div>
            <div class="nav-explore-group">
              <h4>More</h4>
              <a href="/#site-footer"><span class="nav-ico-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="contact" viewBox="0 0 24 24" aria-hidden="true"><path class="f m" d="M2.3 5.2l19.4-.4.3 14-19.6.4z"/><path class="c" d="M3.1 6.2l9 7.1 9.1-7.4M3.4 18.2l6.2-5.3M20.8 18l-6.3-5.2"/><path class="f r" d="M12.1 9.6c2.3 0 4 1.7 4 3.9s-1.8 4-4.1 4-4-1.8-4-4 1.8-3.9 4.1-3.9z"/><path class="f n" d="M9.9 14c.3-1.6 1.1-2.5 2.2-2.5s1.9.9 2.2 2.5z"/><path class="f n" d="M11.5 14h1.2l.2 1.6h-1.6z"/></svg></span> Contact</a>
              <a href="#" data-lb-bug-trigger><span class="nav-ico-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="bug" viewBox="0 0 24 24" aria-hidden="true"><path class="s b" d="M7.4 12.3l-4.2-1.2M16.6 12.3l4.2-1.2M7.2 16.6l-3.6 2.6M16.8 16.6l3.6 2.6M10 5.2 8.2 2.6M14 5.2l1.8-2.6"/><path class="f b" d="M8.8 7.6c0-1.9 1.4-3 3.2-3s3.2 1.1 3.2 3z"/><path class="f r" d="M12 7.2c3.3 0 5.4 2.8 5.4 6.6s-2.4 7.6-5.4 7.6-5.4-3.6-5.4-7.6S8.7 7.2 12 7.2z"/><path class="c" d="M12 7.6v13.6"/><circle class="f n" cx="9.4" cy="11.4" r="1.1"/><circle class="f n" cx="14.8" cy="12.4" r="1.2"/><circle class="f n" cx="9.8" cy="16.4" r="1"/><circle class="f n" cx="14.4" cy="17.4" r=".9"/></svg></span> Report a bug</a>
            </div>
          </div>
        </div>
      </details>
    </nav>
    <!-- Light/dark toggle. The THEME boot script in <head> has already set
         <html data-theme>; nav.js flips it and saves the choice. Styles and
         the sun/moon swap live in /assets/css/dark.css. -->
    <button type="button" class="nav-theme-toggle" aria-label="Switch to dark mode" title="Switch to dark mode">
      <svg class="icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>
      </svg>
      <svg class="icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4.2"/>
        <path d="M12 2v2.2M12 19.8V22M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2 12h2.2M19.8 12H22M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6"/>
      </svg>
    </button>
    <div id="lb-boost-slot" aria-label="Boost the Show">
      <button
        type="button"
        class="lb-boost-placeholder"
        data-lb-boost-trigger="show"
        aria-label="Boost the Show"
      >
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path fill-rule="evenodd" d="M14.615 1.595a.75.75 0 0 1 .359.852L12.982 9.75h7.268a.75.75 0 0 1 .548 1.262l-10.5 11.25a.75.75 0 0 1-1.272-.71l1.992-7.302H3.75a.75.75 0 0 1-.548-1.262l10.5-11.25a.75.75 0 0 1 .913-.143Z" clip-rule="evenodd"/>
        </svg>
        <span class="lb-label-long">Boost the Show</span>
        <span class="lb-label-short">Boost</span>
      </button>
    </div>
    <!-- Cart icon → merch checkout cart. Hidden by nav.js until the cart
         (sessionStorage 'lb_merch_cart') has items, except on /market where
         it always shows. Click opens the cart modal in place once that page
         has hydrated (feeds-market.js exposes window.openMerchCart) or
         navigates to /market?cart=1, which feed-page.js consumes on arrival. -->
    <a id="nav-cart-link" class="nav-cart" href="/market?cart=1" aria-label="View cart" style="display:none">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/>
        <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/>
      </svg>
      <span id="nav-cart-badge" class="nav-cart-badge" aria-hidden="true"></span>
    </a>
    <div id="lb-identity-slot" aria-label="Account">
      <!-- Static placeholder swapped out by IdentityWidget once the
           bundle loads. Picks shimmer vs sign-in based on whether a
           saved session exists; populated by inline script below. -->
    </div>
  </div>
</header>
<!-- NAV:END -->

<main class="ep-main">
  <article class="ep-card ep-card-player">
    ${ep.artUrl ? `<div class="ep-head">
      <img class="ep-art" src="${htmlEscape(ep.artUrl)}" alt="" width="300" height="300" />
      <div class="ep-head-text">` : ""}
    <p class="ep-num">Ep. ${ep.number}</p>
    <h1 class="ep-title">${htmlEscape(ep.title)}</h1>
    <p class="ep-date">${htmlEscape(dateStr)}</p>
    ${ep.artUrl ? `</div>
    </div>` : ""}

    ${audioBlock}

    <div class="ep-actions">
      <!-- Download MP3 / Transcript are secondary: inline on desktop,
           tucked behind a ⋮ menu on mobile so Boost + Subscribe stay the
           only visible actions. Mirrors the episode cards on /episodes. -->
      <div class="ep-overflow">
        <button type="button" class="ep-overflow-btn" aria-label="More options" aria-expanded="false">⋮</button>
        <div class="ep-overflow-menu">
          ${ep.enclosureUrl ? `<button type="button" class="btn btn-primary" data-lb-download-mp3 data-mp3-url="${htmlEscape(ep.enclosureUrl)}" data-mp3-filename="${htmlEscape(`yata-ep${epPad}.mp3`)}">↓ Download MP3</button>` : ""}
          ${transcriptBtn}
        </div>
      </div>
      ${boostBtn}
      ${subscribeDropdown}
    </div>

    ${chaptersDisclosure}
    ${shownotesDisclosure}
  </article>

  ${(hostsGroup || guestsGroup) ? `<article class="ep-card ep-card-people">
    <div class="ep-people-row">
      ${hostsGroup}
      ${guestsGroup}
    </div>
  </article>` : ""}

  <!-- Per-episode sats-over-time chart. Ships hidden — ep-sats.js fetches
       /data/sats.json, and reveals the card only if this episode has
       boost/stream data to plot. -->
  <article class="ep-card ep-card-chart" data-ep-chart hidden></article>

  <!-- Stream supporters — who streamed sats to this episode and how
       much. Hydrated by ep-sats.js from /data/sats.json; ships hidden,
       revealed only for episodes that have stream rows. -->
  <section class="ep-supporter-section" data-ep-streams hidden></section>

  <section class="ep-boosts" data-ep-num="${ep.number}" aria-labelledby="ep-boosts-heading">
    <h2 class="ep-boosts-heading" id="ep-boosts-heading">Boosts on this episode</h2>
    <p class="ep-boosts-status" data-ep-boosts-status>Loading boosts…</p>
    <div class="ep-boosts-list" data-ep-boosts-list></div>
  </section>

  <!-- Pre-Nostr boost list — boosts that landed before the boost bot
       started publishing kind-1 notes, so they never made it into the
       thread above. Hydrated by ep-sats.js from /data/sats.json; ships
       hidden, revealed only for episodes that have such boosts. -->
  <section class="ep-supporter-section" data-ep-prenostr hidden></section>

  <p class="ep-back"><a href="/#episodes">← All episodes</a></p>
</main>

<!-- FOOTER:START (generated by scripts/sync-partials.js — edit the partial) -->
<!-- ══════════════════════════════ FOOTER ══════════════════════════════
     SHARED FOOTER — single source of truth. Do NOT edit the copies inside
     the page files; edit THIS file, then run scripts/sync-partials.js
     to push it into every page (between FOOTER:START / FOOTER:END markers).
     Styles live in /assets/css/footer.css. -->
<footer id="site-footer">
  <div class="footer-top">

    <div class="footer-col footer-about">
      <h3>YATA</h3>
      <p>A wandering, listener-funded podcast about whatever keeps coming up: soil, mycelium, Bitcoin, Nostr and the odd places they meet. No ads and no agenda. You decide what&rsquo;s worth a listen. Hosted by Permanerd.</p>
      <p>Got a topic, a story, or want to come on? Say hi at <a href="mailto:sayhi@youarethealgo.com">sayhi@youarethealgo.com</a></p>
      <div class="footer-hosts">
        <a class="footer-host" href="https://primal.net/p/npub1zqdpzty2mshxncqqxy2078qax6mlehsxmpx5095wtxw4tpepkr0s2ce6fj" target="_blank" rel="noopener"><span class="yi-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="zap" viewBox="0 0 24 24" aria-hidden="true"><path class="f o" d="M14.2 1.4 4.6 12.4l6.4-.1-1.4 5.3 8.8-9.9-6.3.2z"/><path class="s m" d="M2.6 18.6c6.4-.5 12.6-.5 18.8.1"/><path class="s o" d="M9.7 17.8c.2 1.6-.6 2.8-2 3.8M10 18.6c1.3.9 2.9 1.2 4.3 2.7M9.8 19c0 1.3.3 2.3.9 3.2"/></svg></span> Permanerd</a>
      </div>
    </div>

    <div class="footer-col">
      <h3>Listen &amp; Follow</h3>
      <ul>
        <li><a href="https://fountain.fm/show/nvzFSSD75uxqVmnchk6i" target="_blank" rel="noopener"><span class="yi-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="fountain" viewBox="0 0 24 24" aria-hidden="true"><path class="s o" d="M12 17.3v2.1M12 19.3c-1.6.2-3.1 1-4.1 2.1M12 19.3c1.6.3 3 1 4 2.2"/><path class="f n" d="M9.7 10.4h4.6l-.5 7.1H10.1z"/><path class="f r" d="M4.6 10.8C5 5.6 8.1 2.6 12 2.6s7 3 7.4 8.1z"/><path class="c" d="M7.6 9.2l.6-2.4M10.6 9.4l.2-3.6M13.6 9.4l-.1-3.6M16.5 9.2l-.6-2.4"/></svg></span> Fountain</a></li>
        <li><a href="https://podverse.fm/podcast/9C0RMfS9uB" target="_blank" rel="noopener"><span class="yi-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="app" viewBox="0 0 24 24" aria-hidden="true"><path class="s p" d="M5.2 6.6c-1.5 1.5-2.3 3.4-2.3 5.5M18.8 6.6c1.5 1.5 2.3 3.4 2.3 5.5M7.6 8.6c-.9.9-1.4 2-1.4 3.3M16.4 8.6c.9.9 1.4 2 1.4 3.3"/><path class="f n" d="M10.1 16.3h3.7l0.6 5.5h-4.9z"/><path class="f r" d="M6.5 16.5Q11.5 6.9 17.5 16.2z"/><circle class="f n" cx="10" cy="13.8" r="1"/><circle class="f n" cx="14.2" cy="14.5" r="0.8"/></svg></span> Podverse</a></li>
        <li><a href="https://podcastindex.org/podcast/7778954" target="_blank" rel="noopener"><span class="yi-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="app" viewBox="0 0 24 24" aria-hidden="true"><path class="s p" d="M5.2 6.6c-1.5 1.5-2.3 3.4-2.3 5.5M18.8 6.6c1.5 1.5 2.3 3.4 2.3 5.5M7.6 8.6c-.9.9-1.4 2-1.4 3.3M16.4 8.6c.9.9 1.4 2 1.4 3.3"/><path class="f n" d="M10.1 16.3h3.7l0.6 5.5h-4.9z"/><path class="f r" d="M6.5 16.5Q11.5 6.9 17.5 16.2z"/><circle class="f n" cx="10" cy="13.8" r="1"/><circle class="f n" cx="14.2" cy="14.5" r="0.8"/></svg></span> Podcast Index</a></li>
        <li><a href="https://curiocaster.com/podcast/pi7778954" target="_blank" rel="noopener"><span class="yi-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="app" viewBox="0 0 24 24" aria-hidden="true"><path class="s p" d="M5.2 6.6c-1.5 1.5-2.3 3.4-2.3 5.5M18.8 6.6c1.5 1.5 2.3 3.4 2.3 5.5M7.6 8.6c-.9.9-1.4 2-1.4 3.3M16.4 8.6c.9.9 1.4 2 1.4 3.3"/><path class="f n" d="M10.1 16.3h3.7l0.6 5.5h-4.9z"/><path class="f r" d="M6.5 16.5Q11.5 6.9 17.5 16.2z"/><circle class="f n" cx="10" cy="13.8" r="1"/><circle class="f n" cx="14.2" cy="14.5" r="0.8"/></svg></span> CurioCaster</a></li>
        <li><a href="https://castamatic.com/guid/cb8c973f-ed99-4658-b0d8-51524529a31d" target="_blank" rel="noopener"><span class="yi-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="app" viewBox="0 0 24 24" aria-hidden="true"><path class="s p" d="M5.2 6.6c-1.5 1.5-2.3 3.4-2.3 5.5M18.8 6.6c1.5 1.5 2.3 3.4 2.3 5.5M7.6 8.6c-.9.9-1.4 2-1.4 3.3M16.4 8.6c.9.9 1.4 2 1.4 3.3"/><path class="f n" d="M10.1 16.3h3.7l0.6 5.5h-4.9z"/><path class="f r" d="M6.5 16.5Q11.5 6.9 17.5 16.2z"/><circle class="f n" cx="10" cy="13.8" r="1"/><circle class="f n" cx="14.2" cy="14.5" r="0.8"/></svg></span> Castamatic</a></li>
        <li><a href="https://serve.podhome.fm/rss/cb8c973f-ed99-4658-b0d8-51524529a31d" target="_blank" rel="noopener"><span class="yi-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="rss" viewBox="0 0 24 24" aria-hidden="true"><circle class="f o" cx="5.4" cy="18.6" r="2.4"/><path class="s o" d="M4.2 11.2c4.6-.2 8.6 3.8 8.5 8.6M4.3 4.6c8.4-.3 15.4 6.6 15.2 15.1"/><circle class="f r" cx="10.6" cy="6.2" r="1.1"/><circle class="f r" cx="15.8" cy="10.2" r="1"/><circle class="f r" cx="7.8" cy="13.2" r=".9"/></svg></span> RSS Feed</a></li>
      </ul>
    </div>

    <div class="footer-col">
      <h3>Connect</h3>
      <ul>
        <li><a href="mailto:sayhi@youarethealgo.com"><span class="yi-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="email" viewBox="0 0 24 24" aria-hidden="true"><path class="f m" d="M2.3 5.2l19.4-.4.3 14-19.6.4z"/><path class="c" d="M3.1 6.2l9 7.1 9.1-7.4M3.4 18.2l6.2-5.3M20.8 18l-6.3-5.2"/><path class="f r" d="M12.1 9.6c2.3 0 4 1.7 4 3.9s-1.8 4-4.1 4-4-1.8-4-4 1.8-3.9 4.1-3.9z"/><path class="f n" d="M9.9 14c.3-1.6 1.1-2.5 2.2-2.5s1.9.9 2.2 2.5z"/><path class="f n" d="M11.5 14h1.2l.2 1.6h-1.6z"/></svg></span> Email</a></li>
        <li><a href="https://primal.net/p/npub17c3n7erer9l3v8s5jxzenylc9cy6fnpcr4mncayg3cfr5hrch3wq74hu73" target="_blank" rel="noopener"><span class="yi-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="nostr" viewBox="0 0 24 24" aria-hidden="true"><path class="s p" d="M8.6 21.6c.3-4.6 2.4-7.4 3-11.6"/><path class="f p" d="M10.2 5.6c.4-2 2-3.3 3.9-3.1 2 .2 3.3 1.8 3.1 3.8-.2 1.9-1.8 3.2-3.8 3.1-2.1-.1-3.6-1.7-3.2-3.8z"/><path class="f o" d="M16.8 4.7l4.6 1.4-4.5 1.6z"/><circle class="f n" cx="14.6" cy="4.9" r=".9"/><path class="s p" d="M6.2 21.6h6"/></svg></span> Show on Nostr</a></li>
        <li><a href="https://github.com/floydianslips/yatawebsite" target="_blank" rel="noopener"><span class="yi-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="source" viewBox="0 0 24 24" aria-hidden="true"><path class="f o" d="M2.4 6.4l19.1-.5.3 12.1-19.2.5z"/><path class="c" d="M8.3 9.6 5.6 12.1l2.8 2.5M15.8 9.4l2.7 2.6-2.8 2.5M13.1 8.8l-2.3 6.6"/><path class="c" d="M3.6 16.4c2.5-.4 4.2.2 6.1-.1"/></svg></span> Site Source</a></li>
      </ul>
    </div>

    <div class="footer-col">
      <h3>Value for Value</h3>
      <ul>
        <li><a href="lightning:yatapermanerd@getalby.com"><span class="yi-wrap" aria-hidden="true"><svg class="nav-ico" data-yi="zap" viewBox="0 0 24 24" aria-hidden="true"><path class="f o" d="M14.2 1.4 4.6 12.4l6.4-.1-1.4 5.3 8.8-9.9-6.3.2z"/><path class="s m" d="M2.6 18.6c6.4-.5 12.6-.5 18.8.1"/><path class="s o" d="M9.7 17.8c.2 1.6-.6 2.8-2 3.8M10 18.6c1.3.9 2.9 1.2 4.3 2.7M9.8 19c0 1.3.3 2.3.9 3.2"/></svg></span> Zap: yatapermanerd@getalby.com</a></li>
      </ul>
    </div>

  </div>
  <div class="footer-bottom">
    <p>© 2026 YATA - You Are the Algorithm &nbsp;·&nbsp; <a href="mailto:sayhi@youarethealgo.com">sayhi@youarethealgo.com</a></p>
  </div>
</footer>
<!-- FOOTER:END -->

<!-- Identity slot placeholder — populated synchronously so returning
     visitors see a shimmer instead of an empty box while the widget
     boots. Mirrors index.html / boosts.html. -->
<script>
(function () {
  var slot = document.getElementById('lb-identity-slot');
  if (!slot) return;
  var hasSession = false;
  try { hasSession = !!localStorage.getItem('lb_nostr_session'); } catch (e) {}
  if (hasSession) {
    slot.innerHTML = '<div class="lb-identity-restoring" aria-label="Loading account"></div>';
  } else {
    slot.innerHTML = '<button type="button" class="lb-identity-placeholder" aria-label="Log in to YATA"><img src="/assets/yata-favicon.png" alt="" aria-hidden="true" width="18" height="18">Log in</button>';
    var btn = slot.querySelector('button');
    btn.addEventListener('click', function () {
      if (window.LBLogin && typeof window.LBLogin.requestLogin === 'function') {
        window.LBLogin.requestLogin();
      }
    });
  }
})();
</script>

<!-- Nav "Boost the Show" placeholder handler — replaced by the
     IdentityWidget bundle once it loads; this is the fallback for the
     brief window before that happens. -->
<script>
(function () {
  var ph = document.querySelector('[data-lb-boost-trigger="show"]');
  if (!ph) return;
  ph.addEventListener('click', function () {
    if (window.LBLogin && typeof window.LBLogin.openShowBoost === 'function') {
      window.LBLogin.openShowBoost();
    }
  });
})();
</script>

<!-- Login widget bundle. Eager-loaded so the nav identity widget +
     boost-card action bar are responsive without a per-interaction
     spinner. Returning visitors with a saved session sign back in
     automatically as the bundle evaluates. -->
<script src="/assets/widgets/login-widget.js" defer></script>

<script src="/assets/js/episode-enhance.js" defer></script>
<script src="/assets/js/ep-sats.js" defer></script>
<script src="/assets/js/nav.js" defer></script>
<script type="module" src="/assets/js/ep-boosts.js"></script>

</body>
</html>`;
}

// Renders a label + inline pills for either Hosts or Guests. Returns a
// flat sequence of elements (label first, then one pill per person) so
// hosts and guests share a single flex row in .ep-people-row. When the
// row is too narrow, individual pills wrap rather than entire groups —
// keeping the "single line on desktop" feel intact for as long as
// possible. Hosts have a static `.name`; guests get a truncated npub
// that episode-enhance.js later upgrades from kind-0 metadata.
function renderPeopleGroup(label, people) {
  const items = people
    .map((p) => {
      const npubAttr = p.npub ? ` data-npub="${htmlEscape(p.npub)}"` : "";
      if (p.name) {
        return `<span class="person person-host"${npubAttr}>
          <a class="person-link" href="${htmlEscape(p.url)}" target="_blank" rel="noopener">
            <span class="person-avatar" aria-hidden="true"></span>
            <span class="person-name">${htmlEscape(p.name)}</span>
          </a>
        </span>`;
      }
      const short = `${p.npub.slice(0, 12)}…${p.npub.slice(-6)}`;
      return `<span class="person person-guest"${npubAttr}>
          <a class="person-link" href="${htmlEscape(p.url)}" target="_blank" rel="noopener">
            <span class="person-avatar" aria-hidden="true"></span>
            <code class="person-npub">${htmlEscape(short)}</code>
          </a>
        </span>`;
    })
    .join("\n        ");
  return `<span class="ep-people-label">${htmlEscape(label)}</span>
        ${items}`;
}

// Shownotes disclosure. Collapsed by default as a "Show notes" sub-banner
// at the bottom of the player card; expands inline to reveal all
// paragraphs. Native <details>/<summary> so toggling works without JS.
function renderShownotesDisclosure(paragraphs) {
  if (paragraphs.length === 0) return "";
  const body = paragraphs
    .map((p) => `<p>${linkifyText(p)}</p>`)
    .join("\n        ");
  return `<details class="ep-shownotes">
      <summary class="ep-shownotes-summary">
        <span class="ep-shownotes-title">Show notes</span>
        <span class="ep-shownotes-caret" aria-hidden="true">▾</span>
      </summary>
      <div class="ep-shownotes-body shownotes-body">
        ${body}
      </div>
    </details>`;
}

// Formats a chapter start time as h:mm:ss (drops the hour segment when the
// chapter starts under an hour in). Used for the timestamp column.
function fmtChapterTime(totalSecs) {
  const s = Math.max(0, Math.floor(totalSecs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(h > 0 ? String(m).padStart(2, "0") : m);
  return (h > 0 ? `${h}:` : "") + `${mm}:${String(sec).padStart(2, "0")}`;
}

// Chapters disclosure — a collapsible list inside the player card. Each
// row is a button carrying data-seconds; episode-enhance.js wires clicks
// to seek the <audio> element and highlights the active chapter as it
// plays. Ships open (it's the navigation aid the plain player lacks) but
// only when the episode actually has chapters. No JS = still a readable
// timestamped table of contents.
function renderChaptersDisclosure(chapters) {
  if (!Array.isArray(chapters) || chapters.length === 0) return "";
  const rows = chapters
    .map((c) => {
      const secs = Math.max(0, Math.floor(c.startTime));
      return `<li class="ep-chapter">
          <button type="button" class="ep-chapter-btn" data-seconds="${secs}">
            <span class="ep-chapter-time">${htmlEscape(fmtChapterTime(secs))}</span>
            <span class="ep-chapter-title">${htmlEscape(c.title)}</span>
          </button>
        </li>`;
    })
    .join("\n        ");
  return `<details class="ep-chapters" open>
      <summary class="ep-chapters-summary">
        <span class="ep-chapters-title">Chapters <span class="ep-chapters-count">${chapters.length}</span></span>
        <span class="ep-chapters-caret" aria-hidden="true">▾</span>
      </summary>
      <ol class="ep-chapters-list">
        ${rows}
      </ol>
    </details>`;
}

// ── 404 ──────────────────────────────────────────────────────────────

function renderNotFound(epNum) {
  const label = Number.isFinite(epNum) ? `Episode ${epNum}` : "That episode";
  const body = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Episode not found — YATA</title>
  <meta name="description" content="No such episode yet — head back to the show." />
  <meta name="robots" content="noindex" />
  <link rel="icon" type="image/png" href="/assets/yata-favicon.png" />
  <link rel="stylesheet" href="/assets/css/episode.css" />
  <!-- THEME:START (generated by scripts/sync-partials.js) -->
  <script>(function(){try{var t=localStorage.getItem('yata-theme');if(t!=='light'&&t!=='dark')t=window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';document.documentElement.setAttribute('data-theme',t)}catch(e){}})();</script>
  <link rel="stylesheet" href="/assets/css/dark.css" />
  <!-- THEME:END -->
</head>
<body>
<header id="top-nav">
  <div class="nav-inner">
    <a class="nav-logo" href="/" aria-label="YATA home">
      <img src="/assets/yata-logo.png" alt="YATA logo" />
    </a>
    <a class="nav-site-name" href="/">YATA</a>
  </div>
</header>
<main class="ep-main">
  <article class="ep-card ep-404">
    <h1>${htmlEscape(label)} isn't here</h1>
    <p>Either it hasn't been published yet, or the link is off by a digit. The full episode list is on the homepage.</p>
    <p><a class="btn btn-primary" href="/#episodes">← Browse all episodes</a></p>
  </article>
</main>
</body>
</html>`;
  return new Response(body, {
    status: 404,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=60",
    },
  });
}
