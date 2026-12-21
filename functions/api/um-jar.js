// The Um Jar's numbers (Josh, 2026-12-20: "an um jar … like a swear jar").
// bots/um-jar/um_jar.py counts the hosts' ums from the episode transcripts,
// pays the jar sub-wallet per um, reads its balance and rsyncs um-jar.json to
// the VPS; this proxies it for /likeum-jar, the same way /api/sats does sats.json.
// Before the bot's first run there is no file upstream: that answers 404,
// and the page shows an empty jar.

const UPSTREAM_URL = "https://data.youarethealgo.com/um-jar.json";
const FETCH_TIMEOUT_MS = 10_000;
const RESPONSE_MAX_BYTES = 512 * 1024;

// Exact-match origin allowlist, as in sats.js.
const ALLOWED_ORIGINS = new Set([
  "https://youarethealgo.com",
  "http://localhost:8765",
  "http://127.0.0.1:8765",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
]);

function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.has(origin) ? origin : "https://youarethealgo.com",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    Vary: "Origin",
  };
}

export async function onRequest(context) {
  const cors = corsHeaders(context.request);
  if (context.request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(UPSTREAM_URL, {
      headers: { "User-Agent": "YATA-UmJar-Proxy/1.0" },
      // Short: jar_listen.py refreshes the file within a minute of a payment.
      cf: { cacheTtl: 30, cacheEverything: true },
      signal: ctrl.signal,
    });
    if (resp.status === 404) {
      return new Response("The um jar has no count yet", { status: 404, headers: cors });
    }
    if (!resp.ok) {
      return new Response("Um jar upstream returned an error", { status: 502, headers: cors });
    }

    // Read with a byte cap: Content-Length can lie or be missing.
    const reader = resp.body?.getReader?.();
    let text;
    if (!reader) {
      text = await resp.text();
      if (text.length > RESPONSE_MAX_BYTES) throw new Error("too large");
    } else {
      const chunks = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > RESPONSE_MAX_BYTES) {
          try { reader.cancel(); } catch {}
          throw new Error("too large");
        }
        chunks.push(value);
      }
      const buf = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
      text = new TextDecoder("utf-8").decode(buf);
    }
    // Only JSON goes out. Caddy serves *.json alone and answers any other
    // path (a file the bot has not pushed yet included) with the relay's
    // plain-text 200, so a body that is not JSON means "no count yet".
    try { JSON.parse(text); } catch {
      return new Response("The um jar has no count yet", { status: 404, headers: cors });
    }

    return new Response(text, {
      status: 200,
      headers: {
        ...cors,
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=30",
      },
    });
  } catch (err) {
    const msg = err?.name === "AbortError" ? "Um jar upstream timed out" : "Failed to fetch the um jar";
    return new Response(msg, { status: 502, headers: cors });
  } finally {
    clearTimeout(timer);
  }
}
