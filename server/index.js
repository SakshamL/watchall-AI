/**
 * WatchAll — HLS Proxy Server
 *
 * Optimizations over the basic version:
 * 1. Keep-alive HTTP connections — reuse the TCP connection to the CDN
 *    instead of doing a fresh handshake for every .ts segment.
 * 2. In-memory segment cache — once a segment is fetched, it lives in
 *    memory. Re-requests (seeks, retries) are served instantly.
 * 3. Proactive prefetching — when we send a playlist back to HLS.js,
 *    we immediately start fetching the next 5 segments into cache so
 *    they're ready before the browser even asks for them.
 */

const express = require("express");
const cors = require("cors");
const axios = require("axios");
const http = require("http");
const https = require("https");
const { pipeline } = require("stream");
const { URL } = require("url");
const { extractVidnest, buildEmbedPage } = require("./vidnest-extractor.cjs");
const {
  probeCors,
  getText: getSourceText,
  firstInOrder: firstSourceInOrder,
} = require("./sources/http.cjs");
const { resolveNetMirror } = require("./sources/netmirror.cjs");
const { resolveKhdHub } = require("./sources/khdhub.cjs");
const { resolveVixSrc } = require("./sources/vixsrc.cjs");
const { resolveChain } = require("./sources/chain.cjs");
const { resolveHdhub4u } = require("./sources/hdhub4u.cjs");
const { resolveMovy } = require("./sources/movy.cjs");
const { resolveVidRock } = require("./sources/vidrock.cjs");
const { resolveVidly } = require("./sources/vidly.cjs");
const { resolveVaPlayer } = require("./sources/vaplayer.cjs");
const {
  attachPlayback,
  signedPlaybackPath,
  verifySignature,
  playlistCacheControl,
  segmentCacheControl,
  typeForUrl,
} = require("./playback.cjs");

// puppeteer-extra is used with the stealth plugin for local Chrome launches.
// Browserless provides its own stealth layer when running on Vercel.
// puppeteer is an ES module in v25, so it cannot be require()'d from this
// CommonJS file (Vercel's Node runtime does not support require() of ESM).
// We load it with a dynamic import() instead, which works on every Node version.
// puppeteer-extra is only needed locally for stealth evasion; Browserless handles
// stealth for the hosted instance, so we never touch puppeteer-extra on Vercel.

const app = express();
const PORT = Number(process.env.PORT) || 3001;
const BUILD = "stream-probe-v6 " + new Date().toISOString();
const BROWSERLESS_URL =
  process.env.BROWSERLESS_URL || "wss://production-lon.browserless.io/stealth";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function browserlessEndpoint() {
  const token = String(process.env.BROWSERLESS_TOKEN || "").trim();
  if (!token) return "";
  const url = new URL(BROWSERLESS_URL);
  if (url.protocol !== "wss:" && url.protocol !== "ws:") {
    throw new Error("BROWSERLESS_URL must start with wss:// or ws://");
  }
  url.searchParams.set("token", token);
  url.searchParams.set("timeout", "110000");
  return url.toString();
}

function redactSecret(value) {
  return String(value || "").replace(/([?&]token=)[^&\s]+/gi, "$1[redacted]");
}

function localLaunchOptions() {
  return {
    headless: "new",
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-gpu",
      "--disable-blink-features=AutomationControlled",
      "--autoplay-policy=no-user-gesture-required",
      "--mute-audio",
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
    ],
  };
}


async function getBrowser() {
  const endpoint = browserlessEndpoint();
  if (endpoint) {
    console.log("[browser] Connecting to Browserless");
    try {
      // Vercel installs only declared dependencies, so the hosted path must use
      // puppeteer-core (which is in package.json). The local path below still
      // uses puppeteer-extra + the full puppeteer install in server/node_modules.
      const mod = await import("puppeteer-core");
      const puppeteer = mod.default || mod;
      return await puppeteer.connect({ browserWSEndpoint: endpoint });
    } catch (error) {
      const detail = redactSecret(error?.message || "");
      console.error(`[browser] Browserless connection failed: ${detail || "unknown error"}`);
      throw new Error(
        `Browser service unavailable. ${detail || "Check BROWSERLESS_TOKEN and the Browserless plan limits."}`
      );
    }
  }
  if (process.env.VERCEL) {
    throw new Error(
      "BROWSERLESS_TOKEN is not configured. Add it in the Vercel project environment variables."
    );
  }
  const stealthMod = await import("puppeteer-extra-plugin-stealth");
  const StealthPlugin = stealthMod.default || stealthMod;
  const extraMod = await import("puppeteer-extra");
  const puppeteer = extraMod.default || extraMod;
  puppeteer.use(StealthPlugin());
  return puppeteer.launch(localLaunchOptions());
}

// ─── Short-lived extraction cache ────────────────────────────────────────────
// Switching servers used to relaunch the whole extraction every time. Caching
// the result for a few minutes makes switching back to a server instant while
// keeping the signed stream URLs fresh.

const EXTRACT_CACHE_TTL = 3 * 60 * 1000; // 3 minutes
const extractCache = new Map(); // key -> { data, t }

function getCachedExtract(key) {
  const hit = extractCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.t > EXTRACT_CACHE_TTL) {
    extractCache.delete(key);
    return null;
  }
  return hit.data;
}

function setCachedExtract(key, data) {
  if (extractCache.size >= 50) {
    extractCache.delete(extractCache.keys().next().value);
  }
  extractCache.set(key, { data, t: Date.now() });
}

// ─── TMDB metadata ───────────────────────────────────────────────────────────
// Netnaija only exposes its own subject ids, so the resolver needs the title
// and release year to pick the correct subject. The clients send a TMDB id, so
// we read the canonical title/year from TMDB here. Cached for an hour because
// titles rarely change.

const TMDB_API_KEY =
  process.env.TMDB_API_KEY || "04c35731a5ee918f014970082a0088b1";
const TMDB_META_TTL = 60 * 60 * 1000;
const tmdbMetaCache = new Map();

async function fetchTmdbMeta(tmdb, type) {
  const kind = type === "tv" ? "tv" : "movie";
  const cacheKey = `${kind}:${tmdb}`;
  const hit = tmdbMetaCache.get(cacheKey);
  if (hit && Date.now() - hit.t < TMDB_META_TTL) return hit.data;

  const url =
    `https://api.themoviedb.org/3/${kind}/${encodeURIComponent(tmdb)}` +
    `?api_key=${encodeURIComponent(TMDB_API_KEY)}&language=en-US`;
  const response = await axios.get(url, {
    timeout: 12000,
    validateStatus: (status) => status >= 200 && status < 300,
  });
  const data = response.data || {};
  const meta = {
    title: String(
      kind === "tv"
        ? data.name || data.original_name || ""
        : data.title || data.original_title || ""
    ).trim(),
    year: String(
      kind === "tv" ? data.first_air_date || "" : data.release_date || ""
    ).slice(0, 4),
    originalLanguage: String(data.original_language || "").trim().toLowerCase(),
  };
  if (!meta.title) throw new Error("TMDB did not return a title.");

  if (tmdbMetaCache.size >= 200) {
    tmdbMetaCache.delete(tmdbMetaCache.keys().next().value);
  }
  tmdbMetaCache.set(cacheKey, { t: Date.now(), data: meta });
  return meta;
}

// Vidnest extraction takes several seconds (it queries every provider), so
// concurrent requests for the same title share a single run instead of
// hammering the provider API.
const vidnestInflight = new Map();

async function extractVidnestShared(key, task) {
  const existing = vidnestInflight.get(key);
  if (existing) return existing;
  const promise = (async () => {
    try {
      return await task();
    } finally {
      vidnestInflight.delete(key);
    }
  })();
  vidnestInflight.set(key, promise);
  return promise;
}

const VIDNEST_WAIT_MS = Math.min(
  45000,
  Math.max(8000, Number(process.env.VIDNEST_WAIT_MS) || 20000)
);

function requestOrigin(req) {
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "")
    .split(",")[0]
    .trim();
  const forwardedHost = String(req.headers["x-forwarded-host"] || "")
    .split(",")[0]
    .trim();
  const proto = forwardedProto || req.protocol || "http";
  const host = forwardedHost || req.get("host") || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

app.use(cors());

// ─── Keep-alive HTTP agents ───────────────────────────────────────────────────
// Reusing the TCP connection to the CDN saves ~50-150ms per segment
// by skipping the TCP + TLS handshake that normally happens every request.

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 20 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 20 });

// Shared headers to include in every CDN request
const CDN_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122.0.0.0 Safari/537.36",
  Referer: "https://www.viduki.net/",
  Origin: "https://www.viduki.net",
};

// ─── In-memory media cache ────────────────────────────────────────────────────

const MEDIA_CACHE_TTL = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 180;
const MAX_CACHE_BYTES = 80 * 1024 * 1024;
const MAX_CACHE_ENTRY_BYTES = 20 * 1024 * 1024;
const segmentCache = new Map();
let segmentCacheBytes = 0;

// DASH descriptors and init segments almost never change during playback, but
// they are requested far more often than regular media segments. Keeping them
// in their own small caches avoids evicting video segments while still letting
// stale manifests expire quickly.
const MANIFEST_CACHE_TTL = 5 * 60 * 1000;
const MAX_MANIFEST_ENTRIES = 80;
const manifestCache = new Map(); // key -> { value, contentType, storedAt }

const INIT_CACHE_TTL = 30 * 60 * 1000;
const MAX_INIT_ENTRIES = 90;
const MAX_INIT_BYTES = 24 * 1024 * 1024;
const MAX_INIT_ENTRY_BYTES = 8 * 1024 * 1024;
const initCache = new Map();
let initCacheBytes = 0;

function cacheGet(url) {
  const entry = segmentCache.get(url);
  if (!entry) return null;
  if (Date.now() - entry.storedAt > MEDIA_CACHE_TTL) {
    segmentCache.delete(url);
    segmentCacheBytes -= entry.buffer.length;
    return null;
  }
  return entry;
}

function cacheSet(url, buffer, contentType) {
  if (!buffer || !buffer.length || buffer.length > MAX_CACHE_ENTRY_BYTES) return;
  const existing = segmentCache.get(url);
  if (existing) {
    segmentCache.delete(url);
    segmentCacheBytes -= existing.buffer.length;
  }
  while (
    segmentCache.size >= MAX_CACHE_ENTRIES ||
    segmentCacheBytes + buffer.length > MAX_CACHE_BYTES
  ) {
    const oldestKey = segmentCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = segmentCache.get(oldestKey);
    segmentCache.delete(oldestKey);
    segmentCacheBytes -= oldest?.buffer.length || 0;
  }
  segmentCache.set(url, {
    buffer,
    contentType,
    storedAt: Date.now(),
  });
  segmentCacheBytes += buffer.length;
}

function cacheKeyFor(url, referer) {
  return referer ? `${url}|${referer}` : url;
}

function manifestCacheGet(key) {
  const entry = manifestCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.storedAt > MANIFEST_CACHE_TTL) {
    manifestCache.delete(key);
    return null;
  }
  return entry;
}

function manifestCacheSet(key, value, contentType) {
  if (!value) return;
  while (manifestCache.size >= MAX_MANIFEST_ENTRIES) {
    const oldestKey = manifestCache.keys().next().value;
    if (!oldestKey) break;
    manifestCache.delete(oldestKey);
  }
  manifestCache.set(key, { value, contentType, storedAt: Date.now() });
}

// DASH init segments are tiny, immutable and requested before every quality
// switch. Giving them a longer TTL and their own byte budget keeps quality
// switching instant without growing the regular segment cache.
function isInitSegment(url) {
  const path = String(url || "")
    .split(/[?#]/)[0]
    .toLowerCase();
  return /(?:^|[/_.-])init(?:[-_.]|$)/.test(path) ||
    /init[-_.]?(?:stream|seg|track)/.test(path) ||
    /[-_.]init\.(?:mp4|m4s|cmfv|cmfa)$/.test(path);
}

function initCacheGet(key) {
  const entry = initCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.storedAt > INIT_CACHE_TTL) {
    initCache.delete(key);
    initCacheBytes -= entry.buffer.length;
    return null;
  }
  return entry;
}

function initCacheSet(key, buffer, contentType) {
  if (!buffer || !buffer.length || buffer.length > MAX_INIT_ENTRY_BYTES) return;
  const existing = initCache.get(key);
  if (existing) {
    initCache.delete(key);
    initCacheBytes -= existing.buffer.length;
  }
  while (
    initCache.size >= MAX_INIT_ENTRIES ||
    initCacheBytes + buffer.length > MAX_INIT_BYTES
  ) {
    const oldestKey = initCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = initCache.get(oldestKey);
    initCache.delete(oldestKey);
    initCacheBytes -= oldest?.buffer.length || 0;
  }
  initCache.set(key, { buffer, contentType, storedAt: Date.now() });
  initCacheBytes += buffer.length;
}

function parseTargetUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("fe80")
  ) {
    return null;
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const parts = ipv4.slice(1).map(Number);
    if (parts.some((part) => part > 255)) return null;
    const [a, b] = parts;
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return null;
    }
  }
  return url;
}

function classifyTarget(url, hint) {
  const cleanHint = String(hint || "").toLowerCase();
  if (cleanHint === "hls" || cleanHint === "dash") return cleanHint;
  const path = url.pathname.toLowerCase();
  if (path.endsWith(".m3u8")) return "hls";
  if (path.endsWith(".mpd")) return "dash";
  return "";
}

// VaPlayer /plp/ segments are a JPEG (or photo) prefix followed by MPEG-TS.
// The URL itself carries the prefix length: parseInt(hex, 16) - first 7 hex
// chars of the 32-char path key, exactly like the site's player loader.
const VA_PHOTO_SEGMENT_RE =
  /\/staticp\/([0-9a-f]{32})\/[0-9a-f]{32}\/[A-Za-z0-9_-]{22}-([0-9a-f]{1,10})\.jpg(?:$|[?#])/i;

function vaPhotoPrefixBytes(url) {
  const match = VA_PHOTO_SEGMENT_RE.exec(String(url || ""));
  if (!match) return 0;
  const bytes = parseInt(match[2], 16) - parseInt(match[1].slice(0, 7), 16);
  return bytes > 0 && bytes < 50_000_000 ? bytes : 0;
}

// VaPlayer /plp/ and /plac/ playlists require the host token (or cast token)
// on every request. Child URLs are relative paths without a query, so carry
// the parent's token onto same-origin /plp/, /staticp/, /plac/ and /plc/
// children while rewriting.
function withInheritedStreamToken(absolute, baseUrl) {
  try {
    const parent = new URL(baseUrl);
    const child = new URL(absolute);
    if (child.origin !== parent.origin) return absolute;
    if (!/^\/(?:plp|staticp|plac|plc)\//.test(child.pathname)) return absolute;
    for (const key of ["token", "cast_token"]) {
      const value = parent.searchParams.get(key);
      if (value && !child.searchParams.get(key)) {
        child.searchParams.set(key, value);
      }
    }
    return child.toString();
  } catch {
    return absolute;
  }
}

// Best-effort labels for progressive MP4 candidates. CDNs frequently encode the
// resolution and codec in the filename or query string, which is enough for the
// player to offer a useful "720p / 1080p" picker even when the server does not
// return explicit metadata.
function qualityFromUrl(value) {
  const text = String(value || "");
  const match = text.match(/(?:^|[^\d])(2160|1440|1080|720|480|360|240)p(?:[^\d]|$)/i);
  if (match) return Number(match[1]);
  if (/\b(4k|uhd)\b/i.test(text)) return 2160;
  if (/\b(fhd)\b/i.test(text)) return 1080;
  if (/\b(hd)\b/i.test(text)) return 720;
  return 0;
}

function codecFromUrl(value) {
  const text = String(value || "");
  if (/hevc|h\.?265|x265/i.test(text)) return "hevc";
  if (/h\.?264|avc|x264/i.test(text)) return "h264";
  if (/av1/i.test(text)) return "av1";
  return "";
}

function proxyQueryUrl(target, referer) {
  const ref = referer ? `&referer=${encodeURIComponent(referer)}` : "";
  return `/api/proxy?url=${encodeURIComponent(target)}${ref}`;
}

function proxyPathUrl(target) {
  return `/api/proxy/${encodeURIComponent(target)}`;
}

function proxyBaseUrl(target) {
  const value = String(target).endsWith("/")
    ? String(target).slice(0, -1)
    : String(target);
  return `/api/proxy/${encodeURIComponent(value)}/`;
}

function proxyTemplateUrl(target) {
  const encoded = String(target)
    .split(/(\$[^$\s]+\$)/g)
    .map((part) =>
      /^\$[^$\s]+\$$/.test(part) ? part : encodeURIComponent(part)
    )
    .join("");
  return `/api/proxy/${encoded}`;
}

function targetFromRequest(req) {
  // Pre-signed playback URLs carry the target explicitly; Express 5 exposes
  // req.query as a read-only getter, so it cannot be rewritten in place.
  if (req.signedPlayback && req.signedPlayback.target) {
    return String(req.signedPlayback.target);
  }
  const original = req.originalUrl || "";
  const path = original.split("?")[0];
  if (path.startsWith("/api/proxy/")) {
    const suffix = path.slice("/api/proxy/".length);
    let decoded;
    try {
      decoded = decodeURIComponent(suffix);
    } catch {
      return "";
    }
    const rawQuery = original.includes("?")
      ? original.split("?").slice(1).join("?")
      : "";
    if (!rawQuery) return decoded;
    return `${decoded}${decoded.includes("?") ? "&" : "?"}${rawQuery}`;
  }
  return typeof req.query.url === "string" ? req.query.url.trim() : "";
}

function parseRange(value, size) {
  if (typeof value !== "string") return null;
  const match = value.match(/^bytes=(\d*)-(\d*)$/);
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return null;
  let start;
  let end;
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Number(rawEnd) : size - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (start > end || start >= size) return { invalid: true };
  return { start, end: Math.min(end, size - 1) };
}

function sendMedia(req, res, buffer, contentType, extraHeaders = {}) {
  res.setHeader("Content-Type", contentType || "application/octet-stream");
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", "private, max-age=3600");
  Object.entries(extraHeaders).forEach(([key, value]) => {
    if (value) res.setHeader(key, value);
  });
  const range = parseRange(req.headers.range, buffer.length);
  if (range?.invalid) {
    res.status(416).setHeader("Content-Range", `bytes */${buffer.length}`);
    return res.end();
  }
  if (range) {
    const chunk = buffer.subarray(range.start, range.end + 1);
    res.status(206);
    res.setHeader(
      "Content-Range",
      `bytes ${range.start}-${range.end}/${buffer.length}`
    );
    res.setHeader("Content-Length", chunk.length);
    return res.end(chunk);
  }
  res.setHeader("Content-Length", buffer.length);
  return res.end(buffer);
}

// ─── Stream reachability probe ────────────────────────────────────────────────
// Viduki hands out URLs for several servers, but a server can answer the API
// with 200 while its CDN host is down (Cloudflare 522, DNS failure, …). Returning
// such a URL makes hls.js fail with "stream error" even though the title is
// playable on another server.
//
// The probe is only a fallback: extraction now primarily trusts the fact that
// Viduki's own player loaded the manifest successfully inside the browser. When
// the function runs on a datacenter IP (Vercel) some media hosts answer 520/522
// even though the same URL plays fine for a normal visitor in another region.
// Probing such a URL from Vercel used to reject the only correct stream and the
// request ended with "No playable stream found". Probe failures therefore get a
// retry and are never allowed to override a stream the browser already loaded.

const PROBE_TIMEOUT = 5000;
const PROBE_ATTEMPTS = 2;

async function probeStream(url, kind) {
  for (let attempt = 1; attempt <= PROBE_ATTEMPTS; attempt += 1) {
    try {
      if (kind === "mp4") {
        const res = await axios({
          method: "GET",
          url,
          responseType: "stream",
          timeout: PROBE_TIMEOUT,
          headers: { ...CDN_HEADERS, Range: "bytes=0-0" },
          httpAgent,
          httpsAgent,
          validateStatus: (s) => s >= 200 && s < 300,
        });
        if (res.data && typeof res.data.destroy === "function") res.data.destroy();
        return true;
      }

      const res = await axios({
        method: "GET",
        url,
        responseType: "text",
        timeout: PROBE_TIMEOUT,
        headers: CDN_HEADERS,
        httpAgent,
        httpsAgent,
        maxContentLength: 4 * 1024 * 1024,
        validateStatus: (s) => s >= 200 && s < 300,
      });

      const body = String(res.data || "");
      const ok =
        kind === "hls"
          ? body.includes("#EXTM3U")
          : kind === "dash"
            ? body.includes("<MPD") || body.includes("<mpd")
            : false;
      if (ok) return true;
      if (attempt === PROBE_ATTEMPTS) return false;
    } catch (err) {
      if (attempt === PROBE_ATTEMPTS) {
        console.log(
          `[probe] ${kind} unreachable (${err.code || err.name}) after ${attempt} attempts: ${String(url).slice(0, 130)}`
        );
        return false;
      }
    }
    await sleep(500);
  }
  return false;
}

// ─── 1. EXTRACT — headless Puppeteer finds the stream URL ──────────────────────
//
// Viduki's API exposes the same title across several named servers:
//   srv=Leon / Jill / Ada / Claire  → HLS  (CDN returns .m3u8 playlists)
//   srv=Sherry                      → progressive MP4 (signed CDN URL, no .m3u8)
// For some titles every HLS server answers 404 and the player falls back to a
// direct MP4 — so detection must catch multiple formats, not just ".m3u8".

// ─── CORS decision for a resolved stream ──────────────────────────────────────
// The whole performance story depends on whether the browser may read the media
// directly. `Access-Control-Allow-Origin: *` is the only value that works for an
// arbitrary app origin, so anything else (including a echoed origin) forces the
// proxy path. We probe without a Referer because that is what a cross-origin
// browser request actually carries.
async function corsOpen(url, timeout = 5000) {
  let probe = await probeCors(url, {}, timeout);
  if (probe.corsOk) return probe;
  // Some CDNs only emit the header when an Origin is present.
  const retry = await probeCors(url, { Origin: "https://watchall-app.vercel.app" }, timeout);
  if (retry.corsOk) return retry;
  return probe;
}

async function hlsCorsOk(url, depth = 0) {
  const probe = await corsOpen(url);
  if (!probe.corsOk) return false;
  try {
    const { status, body } = await getSourceText(url, { timeout: 6000 });
    if (status !== 200 || !body || !String(body).includes("#EXTM3U")) return false;
    const lines = String(body)
      .split(/\\r?\\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
    if (String(body).includes("#EXT-X-STREAM-INF") && depth < 2 && lines[0]) {
      return hlsCorsOk(new URL(lines[0], url).toString(), depth + 1);
    }
    const segment = lines[0];
    if (!segment) return false;
    const segUrl = new URL(segment, url).toString();
    const segProbe = await corsOpen(segUrl);
    return segProbe.corsOk;
  } catch {
    return false;
  }
}

async function applyCorsDecision(data, { label = "" } = {}) {
  if (!data || typeof data !== "object") return data;

  // Streams that need a specific Referer (e.g. playdrive.vip sealed HLS)
  // cannot be fetched by a browser directly, because the browser sends our
  // own origin as the Referer. Force them through the proxy, which injects
  // the correct Referer.
  if (data.requireReferer && !data.primaryNoReferer) {
    data.forceProxy = true;
    data.cors = { ok: false, kind: "referer" };
    console.log(`[cors] ${label || data.source || "stream"} referer-required -> proxy`);
    return data;
  }

  const candidates = [];
  const push = (url, type) => {
    if (!url) return;
    if (candidates.some((item) => item.url === url)) return;
    candidates.push({ url, type: type || data.type || "" });
  };
  push(data.streamUrl, data.type);
  (Array.isArray(data.candidates) ? data.candidates : []).forEach((item) => {
    if (item && item.url) push(item.url, item.type);
  });

  if (!candidates.length) {
    data.forceProxy = true;
    data.cors = { ok: false, reason: "no-candidate" };
    return data;
  }

  const mp4 = candidates.find((item) => String(item.type || "").toLowerCase() === "mp4");
  const target = mp4 || candidates[0];
  const kind = String(target.type || "").toLowerCase();

  try {
    if (kind === "hls") {
      const ok = await hlsCorsOk(target.url);
      data.forceProxy = !ok;
      data.cors = { ok, kind: "hls" };
    } else {
      const probe = await corsOpen(target.url);
      data.forceProxy = !probe.corsOk;
      data.cors = {
        ok: probe.corsOk,
        kind: kind || "mp4",
        status: probe.status,
        allow: probe.allow,
        ms: probe.ms,
      };
    }
  } catch (error) {
    data.forceProxy = true;
    data.cors = { ok: false, kind, error: String(error?.message || error).slice(0, 120) };
  }

  // Direct playback only makes sense for MP4; never let a CORS-open MP4 get
  // shadowed by a DASH/HLS ladder that still needs the proxy.
  if (data.forceProxy === false && mp4) {
    data.preferDash = false;
  }

  console.log(
    `[cors] ${label || data.source || "stream"} ${kind || "?"} → ${data.forceProxy ? "proxy" : "direct"}${
      data.cors?.allow ? ` (ACAO: ${data.cors.allow})` : ""
    }`
  );
  return data;
}

// Every successful extraction is answered with a ready-to-play signed URL, so
// the client never has to ask a second time before the first byte. The
// decorator also refreshes the expiry when a payload comes from the cache.
app.use("/api/extract", (req, res, next) => {
  const sendJson = res.json.bind(res);
  res.json = (payload) => {
    try {
      if (payload && typeof payload === "object" && !Array.isArray(payload)) {
        const hasStream =
          Boolean(payload.streamUrl) ||
          (Array.isArray(payload.candidates) && payload.candidates.length > 0);
        if (hasStream) {
          const q = req.query || {};
          attachPlayback(payload, {
            source: String(q.source || ""),
            type: String(q.type || "movie"),
            tmdb: String(q.tmdb || ""),
            season: String(q.season || ""),
            episode: String(q.episode || ""),
          });
        }
      }
    } catch (error) {
      console.warn("[playback] Could not sign playback URL:", error.message);
    }
    return sendJson(payload);
  };
  next();
});

app.get("/api/vidly-node-diag", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const out = {};
  const base = "https://vidly.pro";
  const pageUrl = `${base}/movie/27205`;
  let pageToken = "";
  const browserLike = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  };
  try {
    const page = await getSourceText(pageUrl, { headers: browserLike, timeout: 15000 });
    const token = (String(page.body || "").match(/\\"token\\":\\"([^\\"]+)\\"/) || [])[1] || "";
    pageToken = token;
    out.page = {
      status: page.status,
      len: String(page.body || "").length,
      token: !!token,
      server: page.headers.server || "",
      cfMitigated: page.headers["cf-mitigated"] || "",
    };
    const apiUrl = `${base}/api/sources?kind=movie&provider=&t=${encodeURIComponent(token)}&tmdb=27205`;
    const headerSets = {
      adapter: {
        "User-Agent": browserLike["User-Agent"],
        Referer: pageUrl,
        Origin: base,
        Accept: "application/json, text/plain, */*",
      },
      browser: {
        "User-Agent": browserLike["User-Agent"],
        Referer: pageUrl,
        Origin: base,
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "en-US,en;q=0.9",
        "Sec-Fetch-Dest": "empty",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Site": "same-origin",
        "Sec-Fetch-Storage-Access": "active",
      },
    };
    out.api = {};
    for (const [name, headers] of Object.entries(headerSets)) {
      const r = await getSourceText(apiUrl, { headers, timeout: 15000 });
      out.api[name] = {
        status: r.status,
        headers: {
          server: r.headers.server || "",
          cfRay: r.headers["cf-ray"] || "",
          cfMitigated: r.headers["cf-mitigated"] || "",
          contentType: r.headers["content-type"] || "",
        },
        len: String(r.body || "").length,
        body: String(r.body || "").slice(0, 160),
      };
    }
    const native = await fetch(apiUrl, {
      headers: headerSets.adapter,
      redirect: "manual",
    });
    const nativeBody = await native.text();
    out.api.nativeFetch = {
      status: native.status,
      headers: {
        server: native.headers.get("server") || "",
        cfMitigated: native.headers.get("cf-mitigated") || "",
        contentType: native.headers.get("content-type") || "",
      },
      len: nativeBody.length,
      body: nativeBody.slice(0, 160),
    };
    out.variants = {};
    const qs = `kind=movie&provider=&t=${encodeURIComponent(token)}&tmdb=27205`;
    for (const [name, path] of Object.entries({
      trailing: `/api/sources/?${qs}`,
      doubleSlash: `/api//sources?${qs}`,
      encodedS: `/api/%73ources?${qs}`,
      encodedLast: `/api/source%73?${qs}`,
      dotApi: `/./api/sources?${qs}`,
      dotInside: `/api/./sources?${qs}`,
      dotDot: `/movie/27205/%2e%2e/%2e%2e/api/sources?${qs}`,
    })) {
      try {
        const r = await getSourceText(`${base}${path}`, {
          headers: headerSets.browser,
          timeout: 15000,
        });
        out.variants[name] = {
          status: r.status,
          contentType: r.headers["content-type"] || "",
          len: String(r.body || "").length,
          head: String(r.body || "").slice(0, 60).replace(/\s+/g, " "),
        };
      } catch (error) {
        out.variants[name] = { error: error.message };
      }
    }
  } catch (error) {
    out.error = error.message;
  }
  if (req.query.browser === "1") {
    const outBrowser = { steps: [] };
    const mark = (step, extra) => outBrowser.steps.push({ step, ...extra });
    let browser;
    try {
      browser = await getBrowser();
      mark("connected");
      const page = await browser.newPage();
      try {
        await page.setUserAgent(browserLike["User-Agent"]);
        const nav = await page.goto(pageUrl, {
          waitUntil: "domcontentloaded",
          timeout: 45000,
        });
        mark("page_nav", { status: nav ? nav.status() : 0, url: page.url() });
        await new Promise((r) => setTimeout(r, 1500));
        mark("after_wait", { url: page.url() });
        const html = await page.content().catch((e) => `ERR:${e.message}`);
        const token = pageToken || (String(html).match(/\\"token\\":\\"([^\\"]+)\\"/) || [])[1] || "";
        mark("page_content", { url: page.url(), len: String(html).length, token: !!token });
        if (token) {
          const apiUrl = `${base}/api/sources?kind=movie&provider=&t=${encodeURIComponent(token)}&tmdb=27205`;
          const evalResult = await page.evaluate(async (url) => {
            try {
              const r = await fetch(url, { cache: "no-store" });
              const text = await r.text();
              return {
                status: r.status,
                contentType: r.headers.get("content-type") || "",
                len: text.length,
                head: text.slice(0, 120).replace(/\s+/g, " "),
              };
            } catch (e) {
              return { error: String(e && e.message ? e.message : e) };
            }
          }, apiUrl).catch((e) => ({ error: `eval:${e.message}` }));
          mark("api_eval", evalResult);
          const navApi = await page.goto(apiUrl, {
            waitUntil: "domcontentloaded",
            timeout: 45000,
          });
          const apiText = await page.content().catch(() => "");
          const bodyText = await page.evaluate(() => document.body ? document.body.innerText : "").catch(() => "");
          mark("api_nav", {
            status: navApi ? navApi.status() : 0,
            url: page.url(),
            contentType: navApi ? navApi.headers()["content-type"] || "" : "",
            htmlLen: String(apiText).length,
            textLen: String(bodyText).length,
            head: String(bodyText || apiText).slice(0, 120).replace(/\s+/g, " "),
          });
        }
      } finally {
        await page.close().catch(() => {});
      }
    } catch (error) {
      mark("error", { message: error.message });
    } finally {
      if (browser) await browser.close().catch(() => {});
    }
    out.browser = outBrowser;
  }
  res.json(out);
});

app.get("/api/extract", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const { tmdb, type = "movie", season, episode } = req.query;
  const rawSource = String(req.query.source || "").trim().toLowerCase();
  const excludeSources = String(req.query.exclude || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const source =
    rawSource === "vidnest" || rawSource === "2"
      ? "vidnest"
      : rawSource === "netnaija" ||
          rawSource === "server3" ||
          rawSource === "consumet" ||
          rawSource === "flixhq" ||
          rawSource === "vidsrc" ||
          rawSource === "3" ||
          rawSource === "4"
        ? "netnaija"
        : rawSource === "netmirror" || rawSource === "5"
          ? "netmirror"
          : rawSource === "khdhub" || rawSource === "4khdhub" || rawSource === "6"
            ? "khdhub"
            : rawSource === "vixsrc" || rawSource === "7"
              ? "vixsrc"
              : rawSource === "hdhub4u" || rawSource === "8"
                ? "hdhub4u"
                : rawSource === "movy" || rawSource === "9"
                  ? "movy"
                  : rawSource === "vidrock" || rawSource === "10"
                    ? "vidrock"
                    : rawSource === "vidly" || rawSource === "11"
                      ? "vidly"
                      : rawSource === "vaplayer" || rawSource === "server11"
                        ? "vaplayer"
                        : rawSource === "auto" || rawSource === "fastest" || rawSource === "0"
                          ? "auto"
                          : "viduki";
  const forcedSrv =
    typeof req.query.srv === "string" ? req.query.srv.trim().replace(/[^A-Za-z]/g, "") : "";
  // TMDB original_language of the title (e.g. "hi"). Hindi titles get Viduki's
  // HINDI servers tried before every other server.
  const originalLang =
    typeof req.query.lang === "string" ? req.query.lang.trim().toLowerCase() : "";
  const preferHindi = !forcedSrv && originalLang === "hi";

  if (!tmdb) {
    return res.status(400).json({ error: "Missing tmdb query param" });
  }

  if (source === "vidnest") {
    if (!/^\d{1,10}$/.test(String(tmdb))) {
      return res.status(400).json({ error: "A numeric TMDB id is required." });
    }
    const cacheKey = `vidnest:${type}:${tmdb}:${season || ""}:${episode || ""}`;
    const cached = getCachedExtract(cacheKey);
    if (cached) {
      console.log(`[vidnest] Cache hit: ${cacheKey}`);
      return res.json(cached);
    }

    console.log(
      `[vidnest] Extracting via provider API: tmdb=${tmdb} type=${type} s=${season || "-"} e=${episode || "-"}`
    );

    try {
      const data = await extractVidnestShared(cacheKey, () =>
        extractVidnest({
          tmdb,
          type,
          season,
          episode,
          lang: originalLang,
          timeoutMs: VIDNEST_WAIT_MS,
        })
      );
      setCachedExtract(cacheKey, data);
      console.log(
        `[vidnest] Result: type=${data.type} provider=${data.serverName || "?"} candidates=${data.candidates?.length || 0}`
      );
      return res.json(data);
    } catch (error) {
      console.error(`[vidnest] Error: ${error.message}`);
      const raw = String(error?.message || "");
      const safe = /vidnest|viduki|https?:\/\//i.test(raw)
        ? "This server list could not find a playable stream for this title. Try Server List 1."
        : raw ||
          "This server list could not find a playable stream for this title. Try Server List 1.";
      return res.status(502).json({ error: safe });
    }
  }

  if (source === "netnaija") {
    const cacheKey = `netnaija:${type}:${tmdb}:${season || ""}:${episode || ""}`;
    const cached = getCachedExtract(cacheKey);
    if (cached) {
      console.log(`[netnaija] Cache hit: ${cacheKey}`);
      return res.json(cached);
    }

    try {
      const queryTitle =
        typeof req.query.title === "string" ? req.query.title.trim() : "";
      const queryYear =
        typeof req.query.year === "string" ? req.query.year.trim() : "";
      const data = await resolveNetnaijaSource({
        tmdb,
        type,
        season,
        episode,
        title: queryTitle,
        year: queryYear,
      });
      await applyCorsDecision(data, { label: "netnaija" });
      setCachedExtract(cacheKey, data);
      console.log(
        `[netnaija] Result: type=${data.type} streams=${data.streams?.length || 0} forceProxy=${data.forceProxy}`
      );
      return res.json(data);
    } catch (error) {
      console.error(`[netnaija] Error: ${error.message}`);
      const status = Number(error?.status) || 502;
      const message =
        status === 404 || status === 502
          ? error.message
          : "Server List 3 could not find a playable stream for this title. Try another server list.";
      return res.status(status).json({ error: message });
    }
  }

  if (source === "netmirror") {
    const cacheKey = `netmirror:${type}:${tmdb}:${season || ""}:${episode || ""}`;
    const cached = getCachedExtract(cacheKey);
    if (cached) {
      console.log(`[netmirror] Cache hit: ${cacheKey}`);
      return res.json(cached);
    }
    try {
      const data = await resolveNetMirror({ tmdb, type, season, episode });
      if (!data) {
        return res.status(404).json({
          error: "NetMirror doesn't have this title. Try another server list.",
        });
      }
      await applyCorsDecision(data, { label: "netmirror" });
      setCachedExtract(cacheKey, data);
      return res.json(data);
    } catch (error) {
      console.error(`[netmirror] Error: ${error.message}`);
      return res.status(502).json({
        error: "NetMirror could not find a playable stream. Try another server list.",
      });
    }
  }

  if (source === "khdhub") {
    const cacheKey = `khdhub:${type}:${tmdb}:${season || ""}:${episode || ""}`;
    const cached = getCachedExtract(cacheKey);
    if (cached) {
      console.log(`[khdhub] Cache hit: ${cacheKey}`);
      return res.json(cached);
    }
    try {
      const meta = await fetchTmdbMeta(tmdb, type).catch(() => null);
      const data = await resolveKhdHub({
        tmdb,
        type,
        season,
        episode,
        title: meta?.title || "",
        year: meta?.year || "",
      });
      if (!data) {
        return res.status(404).json({
          error: "4KHDHub doesn't have this title. Try another server list.",
        });
      }
      await applyCorsDecision(data, { label: "khdhub" });
      setCachedExtract(cacheKey, data);
      return res.json(data);
    } catch (error) {
      console.error(`[khdhub] Error: ${error.message}`);
      return res.status(502).json({
        error: "4KHDHub could not find a playable stream. Try another server list.",
      });
    }
  }

  if (source === "vixsrc") {
    const cacheKey = `vixsrc:${type}:${tmdb}:${season || ""}:${episode || ""}`;
    const cached = getCachedExtract(cacheKey);
    if (cached) {
      console.log(`[vixsrc] Cache hit: ${cacheKey}`);
      return res.json(cached);
    }
    try {
      const data = await resolveVixSrc({ tmdb, type, season, episode });
      if (!data) {
        return res.status(404).json({
          error: "VixSrc doesn't have this title. Try another server list.",
        });
      }
      await applyCorsDecision(data, { label: "vixsrc" });
      setCachedExtract(cacheKey, data);
      return res.json(data);
    } catch (error) {
      console.error(`[vixsrc] Error: ${error.message}`);
      return res.status(502).json({
        error: "VixSrc could not find a playable stream. Try another server list.",
      });
    }
  }

  if (source === "hdhub4u") {
    const cacheKey = `hdhub4u:${type}:${tmdb}:${season || ""}:${episode || ""}`;
    const cached = getCachedExtract(cacheKey);
    if (cached) {
      console.log(`[hdhub4u] Cache hit: ${cacheKey}`);
      return res.json(cached);
    }
    try {
      const meta = await fetchTmdbMeta(tmdb, type).catch(() => null);
      const data = await resolveHdhub4u({
        tmdb,
        type,
        season,
        episode,
        title: meta?.title || (typeof req.query.title === "string" ? req.query.title.trim() : ""),
        year: meta?.year || (typeof req.query.year === "string" ? req.query.year.trim() : ""),
      });
      if (!data) {
        return res.status(404).json({
          error: "HDHub4u doesn't have this title. Try another server list.",
        });
      }
      await applyCorsDecision(data, { label: "hdhub4u" });
      setCachedExtract(cacheKey, data);
      return res.json(data);
    } catch (error) {
      console.error(`[hdhub4u] Error: ${error.message}`);
      return res.status(502).json({
        error: "HDHub4u could not find a playable stream. Try another server list.",
      });
    }
  }

  if (source === "vidrock") {
    const cacheKey = `vidrock:${type}:${tmdb}:${season || ""}:${episode || ""}`;
    const cached = getCachedExtract(cacheKey);
    if (cached) {
      console.log(`[vidrock] Cache hit: ${cacheKey}`);
      return res.json(cached);
    }
    try {
      const data = await resolveVidRock({ tmdb, type, season, episode });
      if (!data) {
        return res.status(404).json({
          error: "VidRock could not find a playable stream. Try another server list.",
        });
      }
      await applyCorsDecision(data, { label: "vidrock" });
      setCachedExtract(cacheKey, data);
      return res.json(data);
    } catch (error) {
      console.error(`[vidrock] Error: ${error.message}`);
      return res.status(502).json({
        error: "VidRock could not find a playable stream. Try another server list.",
      });
    }
  }

  if (source === "vidly") {
    const cacheKey = `vidly:${type}:${tmdb}:${season || ""}:${episode || ""}`;
    const cached = getCachedExtract(cacheKey);
    if (cached) {
      console.log(`[vidly] Cache hit: ${cacheKey}`);
      return res.json(cached);
    }
    try {
      const data = await resolveVidly({ tmdb, type, season, episode });
      if (!data) {
        return res.status(404).json({
          error: "Vidly could not find a playable stream. Try another server list.",
        });
      }
      await applyCorsDecision(data, { label: "vidly" });
      setCachedExtract(cacheKey, data);
      console.log(
        `[vidly] Result: type=${data.type} candidates=${data.candidates?.length || 0} forceProxy=${data.forceProxy}`
      );
      return res.json(data);
    } catch (error) {
      console.error(`[vidly] Error: ${error.message}`);
      return res.status(502).json({
        error: "Vidly could not find a playable stream. Try another server list.",
      });
    }
  }

  if (source === "movy") {
    const cacheKey = `movy:${type}:${tmdb}:${season || ""}:${episode || ""}`;
    const cached = getCachedExtract(cacheKey);
    if (cached) {
      console.log(`[movy] Cache hit: ${cacheKey}`);
      return res.json(cached);
    }
    try {
      const meta = await fetchTmdbMeta(tmdb, type).catch(() => null);
      const data = await resolveMovy({
        tmdb,
        type,
        season,
        episode,
        title: meta?.title || (typeof req.query.title === "string" ? req.query.title.trim() : ""),
        year: meta?.year || (typeof req.query.year === "string" ? req.query.year.trim() : ""),
        imdbId: "",
      });
      if (!data) {
        return res.status(404).json({
          error: "Movy could not find a playable stream. Try another server list.",
        });
      }
      await applyCorsDecision(data, { label: "movy" });
      setCachedExtract(cacheKey, data);
      return res.json(data);
    } catch (error) {
      console.error(`[movy] Error: ${error.message}`);
      return res.status(502).json({
        error: "Movy could not find a playable stream. Try another server list.",
      });
    }
  }

  if (source === "vaplayer") {
    const cacheKey = `vaplayer:${type}:${tmdb}:${season || ""}:${episode || ""}`;
    const cached = getCachedExtract(cacheKey);
    if (cached) {
      console.log(`[vaplayer] Cache hit: ${cacheKey}`);
      return res.json(cached);
    }
    const vaplayerDiagnostics = [];
    try {
      const data = await resolveVaPlayer(
        { tmdb, type, season, episode },
        vaplayerDiagnostics
      );
      if (!data) {
        console.error(
          `[vaplayer] No stream: ${JSON.stringify(vaplayerDiagnostics)}`
        );
        return res.status(404).json({
          error: "Server 11 could not find a playable stream. Try another server list.",
        });
      }
      await applyCorsDecision(data, { label: "vaplayer" });
      setCachedExtract(cacheKey, data);
      console.log(
        `[vaplayer] Result: type=${data.type} candidates=${data.candidates?.length || 0} forceProxy=${data.forceProxy}`
      );
      return res.json(data);
    } catch (error) {
      console.error(
        `[vaplayer] Error: ${error.message} diagnostics=${JSON.stringify(vaplayerDiagnostics)}`
      );
      return res.status(502).json({
        error: "Server 11 could not find a playable stream. Try another server list.",
      });
    }
  }

  if (source === "auto") {
    const cacheKey = `auto:${type}:${tmdb}:${season || ""}:${episode || ""}:${excludeSources.slice().sort().join(",")}`;
    const cached = getCachedExtract(cacheKey);
    if (cached) {
      console.log(`[auto] Cache hit: ${cacheKey}`);
      return res.json(cached);
    }
    try {
      const meta = await fetchTmdbMeta(tmdb, type).catch(() => null);
      const { resolveChain } = require("./sources/chain.cjs");
      const { result, diagnostics, ms } = await resolveChain(
        { tmdb, type, season, episode, title: meta?.title || "", year: meta?.year || "", exclude: excludeSources },
        {
          resolveNetnaija: resolveNetnaijaSource,
          resolveHdhub4uFn: resolveHdhub4u,
          resolveMovyFn: resolveMovy,
          resolveVidRockFn: resolveVidRock,
          resolveVidlyFn: resolveVidly,
          resolveVaPlayerFn: resolveVaPlayer,
        }
      );
      if (!result) {
        return res.status(502).json({
          error: "No server list could find a playable stream for this title.",
          diagnostics,
        });
      }
      await applyCorsDecision(result, { label: `auto:${result.source}` });
      setCachedExtract(cacheKey, result);
      console.log(
        `[auto] Result: source=${result.source} type=${result.type} forceProxy=${result.forceProxy} ms=${ms}`
      );
      return res.json(result);
    } catch (error) {
      console.error(`[auto] Error: ${error.message}`);
      return res.status(502).json({
        error: "Auto selection failed. Try a specific server list.",
      });
    }
  }

  const vidukiUrl =
    type === "tv" && season && episode
      ? `https://www.viduki.net/1/tv/${tmdb}/${season}/${episode}`
      : `https://www.viduki.net/1/movie/${tmdb}?color=e01621`;

  const cacheKey = `${type}:${tmdb}:${season || ""}:${episode || ""}:${forcedSrv || (preferHindi ? "auto-hi" : "auto")}`;
  const cached = getCachedExtract(cacheKey);
  if (cached) {
    console.log(`[extract] Cache hit: ${cacheKey}`);
    return res.json(cached);
  }

  console.log(`[extract] Loading: ${vidukiUrl} (req: ${req.url})`);

  let browser;
  try {
    browser = await getBrowser();

    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    await page.setUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
    );

    const candidates = {};          // kind ("hls"|"dash"|"mp4") -> { url, t }
    // Media URLs the page actually loaded with a 2xx response. This is the
    // strongest signal that a stream is alive: Viduki's player already fetched
    // it from inside the browser, so a failed probe from the Vercel region must
    // not reject it.
    const browserOk = new Set();
    const srvResponses = new Map(); // srv name -> { t, status } of latest GET /main/movie/<id>?srv=<name>
    let forcedStatus = null;        // latest GET /main/movie status when a server is forced
    let reorderedServers = false;   // /main/servers was rewritten to put HINDI servers first

    // Bounded diagnostic log of everything the page fetched
    const requestLog = [];          // { method, url, type, status, t? }
    const MAX_LOG = 600;
    let consoleErrors = 0;

    function rememberRequest(entry) {
      entry.t = Date.now();
      if (requestLog.length < MAX_LOG) requestLog.push(entry);
    }

    function noteCandidate(kind, url) {
      // Always keep the LATEST URL per kind — the player can swap sources at
      // any time (server switch, fallback walk) and the freshest one is the
      // one that will play.
      const existed = !!candidates[kind];
      candidates[kind] = { url, t: Date.now() };
      console.log(`[extract] Detected ${kind.toUpperCase()} stream${existed ? " (updated)" : ""}: ${url.slice(0, 180)}`);
    }

    // Passive request listener — CDP Fetch handles the forced-server rewrite below.
    page.on("request", (request) => {
      const url = request.url();
      const resourceType = request.resourceType();
      rememberRequest({ method: request.method(), url, type: resourceType });

      // Extension-based detection
      if (/\.m3u8([?#]|$)/i.test(url)) {
        noteCandidate("hls", url);
      } else if (/\.mpd([?#]|$)/i.test(url)) {
        noteCandidate("dash", url);
      } else if (/\.mp4([?#]|$)/i.test(url) && (resourceType === "media" || resourceType === "navigate")) {
        // Signed progressive MP4 (e.g. macdn.hakunaymatata.com/resource/….mp4?Expires=…)
        noteCandidate("mp4", url);
      }
    });

    // Content-type based detection — catches extension-less HLS/DASH manifests
    page.on("response", async (response) => {
      try {
        const url = response.url();
        let status = null;
        let ct = "";
        try {
          status = response.status();
          ct = (response.headers()["content-type"] || "").toLowerCase();
        } catch {
          // response may already be gone off the event bus — ignore
        }
        const entry = requestLog.find((r) => r.url === url && r.status === undefined);
        if (entry) entry.status = status;
        else rememberRequest({ method: "GET", url, type: "response", status });

        // Confirm manifests/media the player really received. HTML challenge
        // pages served with a 200 status are deliberately not counted.
        if (status >= 200 && status < 300) {
          const manifestUrl = /\.(m3u8|mpd)([?#]|$)/i.test(url);
          const manifestType = ct.includes("mpegurl") || ct.includes("dash+xml");
          const mp4 = /\.mp4([?#]|$)/i.test(url);
          const binaryType =
            ct.startsWith("video/") || ct.includes("octet-stream") || !ct;
          const isHtml = ct.startsWith("text/html");
          if ((manifestUrl || manifestType) && !isHtml) browserOk.add(url);
          else if (mp4 && binaryType && !isHtml) browserOk.add(url);
        }

        // Track per-server API results (GET only — OPTIONS preflights pollute the map).
        // In forced mode every srv request is rewritten to the same server, so the
        // URL still says "Leon" even though the response came from the forced server.
        try {
          const srvMatch = url.match(/\/main\/(?:movie|tv)\/[^/]+\/?.*\?[^#]*\bsrv=([A-Za-z]+)/);
          if (srvMatch && response.request().method() === "GET") {
            if (forcedSrv) forcedStatus = { status, t: Date.now() };
            else srvResponses.set(srvMatch[1], { t: Date.now(), status });
          }
        } catch {}

        // Passively snapshot the player's /main/servers list when it boots.
        // In Hindi-first mode the body we see here has already been reordered
        // by the CDP handler, which saves the original order to the cache.
        if (!reorderedServers && url.replace(/[?#].*$/, "").endsWith("/main/servers")) {
          try {
            const body = await response.text();
            const data = JSON.parse(body);
            if (Array.isArray(data) && data.length && data[0].name) updateServersCache(data);
          } catch {}
        }

        if (ct.includes("mpegurl")) noteCandidate("hls", url);
        else if (ct.includes("dash+xml")) noteCandidate("dash", url);
        else if (ct.startsWith("video/") && /\.mp4([?#]|$)/i.test(url)) noteCandidate("mp4", url);
      } catch {
        // diagnostics only — never break extraction
      }
    });

    page.on("requestfailed", (request) => {
      const url = request.url();
      rememberRequest({ method: request.method(), url, type: "failed", error: request.failure()?.errorText });
    });

    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors++;
    });

    // ── Forced-server mode ──
    // Viduki's player always asks its API for servers in order (Leon, Jill, …).
    // Instead of clicking its UI panel (slow and fragile), rewrite every
    // /main/movie/<id>?srv=… request to the requested server before it leaves
    // the page. The player then loads that server's stream directly.
    if (forcedSrv) {
      const cdp = await page.createCDPSession();
      cdp.on("Fetch.requestPaused", async ({ requestId, request }) => {
        try {
          const original = request.url;
          const url = original.replace(/([?&]srv=)[^&]*/, `$1${forcedSrv}`);
          if (url !== original) console.log(`[extract] Rewrote ${original.slice(0, 120)} -> srv=${forcedSrv}`);
          await cdp.send("Fetch.continueRequest", { requestId, url });
        } catch (err) {
          console.log(`[extract] Fetch handler error: ${err.message}`);
          try { await cdp.send("Fetch.continueRequest", { requestId }); } catch {}
        }
      });
      await cdp.send("Fetch.enable", {
        patterns: [{ urlPattern: "https://api.viduki.net/main/*", requestStage: "Request" }],
      });
      console.log(`[extract] Fetch interception enabled for srv=${forcedSrv}`);
    }

    // ── Hindi-first mode ──
    // The player walks the servers in the order returned by /main/servers.
    // For a title whose TMDB original_language is Hindi, rewrite that list so
    // every HINDI server comes first; the player then tries them in turn and
    // only moves on to the remaining servers if none of them can play.
    if (preferHindi) {
      const cdp = await page.createCDPSession();
      cdp.on("Fetch.requestPaused", async (event) => {
        const { requestId, responseStatusCode, responseHeaders, responseErrorReason } = event;
        const isResponse = responseStatusCode !== undefined || responseHeaders !== undefined;
        try {
          if (!isResponse || responseErrorReason) {
            await cdp.send("Fetch.continueRequest", { requestId });
            return;
          }
          if (responseStatusCode < 200 || responseStatusCode >= 300) {
            await cdp.send("Fetch.continueRequest", { requestId });
            return;
          }

          const body = await cdp.send("Fetch.getResponseBody", { requestId });
          const raw = body.base64Encoded ? Buffer.from(body.body, "base64").toString("utf8") : body.body;
          const list = JSON.parse(raw);
          if (!Array.isArray(list) || !list.length) throw new Error("unexpected server list");

          const isHindi = (srv) => {
            const language = String(srv?.language || "").trim().toUpperCase();
            return language === "HINDI" || language === "HI";
          };
          const hindi = list.filter(isHindi);
          if (!hindi.length) {
            updateServersCache(list);
            await cdp.send("Fetch.continueRequest", { requestId });
            return;
          }

          // Keep the UI picker's copy in Viduki's original order.
          updateServersCache(list);
          reorderedServers = true;

          const ordered = [...hindi, ...list.filter((srv) => !isHindi(srv))];
          const payload = Buffer.from(JSON.stringify(ordered));
          const headers = (responseHeaders || [])
            .filter((h) => !["content-length", "content-encoding", "transfer-encoding", "etag"].includes(h.name.toLowerCase()))
            .concat([{ name: "content-length", value: String(payload.length) }]);

          await cdp.send("Fetch.fulfillRequest", {
            requestId,
            responseCode: responseStatusCode,
            responseHeaders: headers,
            body: payload.toString("base64"),
          });
          console.log(`[extract] Hindi-first servers: ${hindi.map((s) => s.name).join(", ")} (then ${list.length - hindi.length} others)`);
        } catch (err) {
          console.log(`[extract] Hindi-first reorder failed (${err.message}) — using Viduki's order`);
          try { await cdp.send("Fetch.continueRequest", { requestId }); } catch {}
        }
      });
      await cdp.send("Fetch.enable", {
        patterns: [{ urlPattern: "https://api.viduki.net/main/servers*", requestStage: "Response" }],
      });
      console.log(`[extract] Hindi-first mode enabled (lang=${originalLang})`);
    }

    // domcontentloaded is enough — the player boots on its own and we poll for
    // its stream below. Waiting for networkidle2 added ~10-20s per request.
    try {
      await page.goto(vidukiUrl, { waitUntil: "domcontentloaded", timeout: 20000 });
    } catch (navErr) {
      console.log(`[extract] goto did not settle (${navErr.message}) — continuing`);
    }

    let picked = null;
    let pickedKind = null;

    if (forcedSrv) {
      console.log(`[extract] FORCED branch, srv=${forcedSrv}`);
      const deadline = Date.now() + 25000;
      let mp4SeenAt = null;
      let notAvailable = false;

      while (Date.now() < deadline) {
        // The forced server answered with an error (404/500) — stop early.
        if (forcedStatus && forcedStatus.status >= 400) {
          notAvailable = true;
          break;
        }

        // Once the forced server's envelope is 2xx, accept the stream the player
        // loads from it. MP4 gets a short grace period in case HLS appears too.
        if (forcedStatus && forcedStatus.status >= 200 && forcedStatus.status < 300) {
          if (candidates.dash) { picked = candidates.dash; pickedKind = "dash"; break; }
          if (candidates.hls) { picked = candidates.hls; pickedKind = "hls"; break; }
          if (candidates.mp4) {
            if (mp4SeenAt === null) mp4SeenAt = Date.now();
            else if (Date.now() - mp4SeenAt > 3000) {
              picked = candidates.mp4;
              pickedKind = "mp4";
              break;
            }
          }
        }

        await sleep(250);
      }

      if (notAvailable) {
        return res.status(404).json({
          error: `Not available on server "${forcedSrv}" for this title.`,
        });
      }

      if (!picked) {
        console.error(`[extract] Forced server ${forcedSrv} did not produce a stream. forcedStatus=${JSON.stringify(forcedStatus)} candidates=${JSON.stringify(Object.keys(candidates))}`);
        return res.status(404).json({
          error: `Could not switch to server "${forcedSrv}" — no stream was loaded from it.`,
          diagnostics: {
            forcedStatus,
            candidates: Object.fromEntries(Object.entries(candidates).map(([k, v]) => [k, { t: v.t }])),
          },
        });
      }

      if (!(await probeStream(picked.url, pickedKind))) {
        // The probe runs from the function's region. If Viduki's player in the
        // browser already received the manifest, the user can play it too.
        if (browserOk.has(picked.url)) {
          console.log("[extract] Forced server probe failed, but the player loaded the stream — returning it");
        } else {
          return res.status(502).json({
            error: `Server "${forcedSrv}" returned a stream, but it is not responding right now.`,
          });
        }
      }
    } else {
      console.log("[extract] DEFAULT branch");
      // ── Default mode: first HEALTHY stream the player plays wins ──
      // The player walks Viduki's servers in order, but some CDN hosts are
      // frequently unreachable while the Viduki API still returns 200. Probe
      // every candidate and keep listening until one actually responds — the
      // player will move on to another server/format when a stream fails.
      const badStreams = new Set();
      const deadline = Date.now() + 45000;
      let mp4GraceEnd = null;

      while (Date.now() < deadline) {
        // A 2xx response observed inside Viduki's player beats any probe from
        // the function's own region, so accept it immediately.
        // Prefer DASH where the player actually received it: DASH gives us
        // adaptive bitrate and smaller HEVC encodes. HLS stays as the immediate
        // fallback because some Viduki servers only produce HLS.
        const dash = candidates.dash;
        if (dash && browserOk.has(dash.url)) {
          picked = dash;
          pickedKind = "dash";
          console.log("[extract] DASH confirmed by the player — accepted without probe");
          break;
        }
        if (dash && !badStreams.has(dash.url)) {
          if (await probeStream(dash.url, "dash")) {
            picked = dash;
            pickedKind = "dash";
            break;
          }
          badStreams.add(dash.url);
          console.log(`[extract] Skipping unreachable DASH: ${dash.url.slice(0, 130)}`);
        }

        const hls = candidates.hls;
        if (hls && browserOk.has(hls.url)) {
          picked = hls;
          pickedKind = "hls";
          console.log("[extract] HLS confirmed by the player — accepted without probe");
          break;
        }
        if (hls && !badStreams.has(hls.url)) {
          if (await probeStream(hls.url, "hls")) {
            picked = hls;
            pickedKind = "hls";
            break;
          }
          badStreams.add(hls.url);
          console.log(`[extract] Skipping unreachable HLS: ${hls.url.slice(0, 130)}`);
        }

        const mp4 = candidates.mp4;
        if (mp4 && browserOk.has(mp4.url)) {
          // MP4-only title: keep listening briefly in case a better format shows up,
          // then settle for the MP4 the player already loaded.
          if (mp4GraceEnd === null) {
            mp4GraceEnd = Date.now() + 5000;
          } else if (Date.now() > mp4GraceEnd) {
            picked = mp4;
            pickedKind = "mp4";
            console.log("[extract] MP4 confirmed by the player — accepted without probe");
            break;
          }
        } else if (mp4 && !badStreams.has(mp4.url)) {
          if (mp4GraceEnd === null) {
            mp4GraceEnd = Date.now() + 5000;
          } else if (Date.now() > mp4GraceEnd) {
            if (await probeStream(mp4.url, "mp4")) {
              picked = mp4;
              pickedKind = "mp4";
              break;
            }
            badStreams.add(mp4.url);
            mp4GraceEnd = null;
            console.log(`[extract] Skipping unreachable MP4: ${mp4.url.slice(0, 130)}`);
          }
        }

        await sleep(500);
      }
    }

    if (!picked) {
      const diagnostics = buildDiagnostics(requestLog, consoleErrors);
      console.error("[extract] No stream found. Diagnostics:");
      console.error(`  console errors: ${diagnostics.consoleErrors}`);
      console.error(`  requests captured: ${diagnostics.requestsCaptured}, hosts: ${diagnostics.hosts.join(", ")}`);
      diagnostics.serverApiCalls.forEach((c) => console.error(`  [api] ${c.status} ${c.url}`));
      diagnostics.mediaUrls.forEach((c) => console.error(`  [media] ${c}`));
      console.error("  last requests:");
      diagnostics.recentRequests.forEach((c) => console.error(`    ${c}`));
      console.error(`  page HTML still contains player? ${diagnostics.playerPresent}`);

      return res.status(502).json({
        error: "No playable stream found — the servers are not responding right now. Please try again in a moment.",
        diagnostics,
      });
    }

    // In forced mode the selected server is known. In default mode the player
    // walks servers in order; the srv whose GET answered 200 just before the
    // stream is the source.
    const streamType = pickedKind;
    const activeServer = forcedSrv || (() => {
      let best = null;
      for (const [name, res_] of srvResponses) {
        if (res_.status === 200 && res_.t <= picked.t && (!best || res_.t > best.t)) best = { name, t: res_.t };
      }
      return best ? best.name : null;
    })();

    const result = {
      streamUrl: picked.url,
      type: streamType,
      server: activeServer,
      source: "viduki",
      // Every format the player actually loaded is returned separately so the
      // client can fall back DASH -> HLS -> MP4 (or switch manually) without a
      // second extraction round-trip.
      hls: candidates.hls?.url || null,
      dash: candidates.dash?.url || null,
      mp4: candidates.mp4?.url || null,
      streams: candidates.mp4
        ? [
            {
              url: candidates.mp4.url,
              type: "mp4",
              quality: qualityFromUrl(candidates.mp4.url),
              codec: codecFromUrl(candidates.mp4.url),
            },
          ]
        : [],
      candidates: buildCandidateList(picked, pickedKind, candidates, browserOk),
      forceProxy: true,
    };
    setCachedExtract(cacheKey, result);
    console.log(`[extract] Result: srv=${activeServer} type=${streamType}`);
    res.json(result);

  } catch (err) {
    console.error("[extract] Error:", err.message);
    res.status(500).json({
      error: "The stream could not be started right now. Please try again.",
    });
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch {}
    }
  }
});

/**
 * Builds an ordered fallback list for the client. The stream the server just
 * proved playable always comes first; other formats follow from richest to
 * simplest (DASH -> HLS -> MP4). `verified` candidates were observed loading in
 * the real player, which lets the client skip a pointless probe delay.
 */
function buildCandidateList(picked, pickedKind, candidates, browserOk) {
  const list = [];
  const push = (type, url, verified) => {
    if (!url || !/^https?:\/\//i.test(url)) return;
    if (list.some((item) => item.url === url)) return;
    list.push({
      url,
      type,
      verified: !!verified,
      quality: qualityFromUrl(url),
      codec: codecFromUrl(url),
    });
  };

  push(pickedKind, picked?.url, true);
  ["dash", "hls", "mp4"].forEach((kind) => {
    const candidate = candidates[kind];
    if (candidate) push(kind, candidate.url, browserOk?.has(candidate.url));
  });
  return list;
}

/**
 * Summarises what the page actually loaded when no stream was detected.
 * In practice the key line is the list of `api.viduki.net/main/…` calls: when
 * every srv=… answers 404, the title has no playable source on Viduki.
 */
function buildDiagnostics(requestLog, consoleErrors) {
  const statusOf = (url) => {
    const hit = requestLog.find((r) => r.url === url && r.status);
    return hit ? hit.status : "?";
  };

  const serverApiCalls = requestLog
    .filter((r) => r.type === "fetch" && r.url.includes("api.viduki.net/main/"))
    .map((r) => ({ url: r.url, status: statusOf(r.url) }));

  const mediaUrls = [
    ...new Set(
      requestLog
        .filter((r) => /\.(m3u8|mpd|mp4|ts|m4s|vtt|key)([?#]|$)/i.test(r.url))
        .map((r) => `${r.method} ${r.type} ${r.url}`)
    ),
  ].slice(0, 15);

  const hosts = [
    ...new Set(requestLog.map((r) => { try { return new URL(r.url).host; } catch { return "(bad-url)"; } })),
  ];

  const recentRequests = requestLog.slice(-20).map((r) => `${r.method} ${r.type} ${r.url}`);

  return {
    requestsCaptured: requestLog.length,
    consoleErrors,
    hosts: hosts.slice(0, 20),
    serverApiCalls,
    mediaUrls,
    recentRequests,
    playerPresent: mediaUrls.length > 0 || serverApiCalls.length > 0,
  };
}

// ─── 1b. SERVERS — the playable-server list for the UI picker ─────────────────

// Direct calls to api.viduki.net/main/servers WITHOUT the player's nonce
// headers return a decoy stream object, so the list is harvested from the
// extraction page boot instead (the player requests it on every load).
const serversCache = { data: null };
const FALLBACK_SERVERS = [
  { name: "Leon", language: "ENGLISH", mp4: false, upscale: true },
  { name: "Jill", language: "ENGLISH", mp4: false, upscale: true },
  { name: "Ada", language: "ENGLISH", mp4: false, upscale: true },
  { name: "Claire", language: "ENGLISH", mp4: false, upscale: true },
  { name: "Sherry", language: "ENGLISH", mp4: true, upscale: false },
  { name: "Ethan", language: "ENGLISH", mp4: false, upscale: true },
  { name: "Chris", language: "HINDI", mp4: false, upscale: true },
  { name: "Wesker", language: "HINDI", mp4: false, upscale: true },
  { name: "Grace", language: "HINDI", mp4: true, upscale: false },
  { name: "Ashley", language: "VIETNAM", mp4: false, upscale: true },
];

function normalizeServers(raw) {
  try {
    return raw.map((s) => ({
      name: s.name,
      language: s.language || "",
      mp4: !!(s.useSW_mp4 || s.useSW_hls),
      upscale: !!s.useUpscale,
    }));
  } catch {
    return null;
  }
}

function updateServersCache(rawList) {
  const normalized = normalizeServers(rawList);
  if (normalized && normalized.length) {
    const changed = JSON.stringify(serversCache.data) !== JSON.stringify(normalized);
    serversCache.data = normalized;
    if (changed) console.log(`[servers] list cached (${normalized.length} servers)`);
  }
}

app.get("/api/servers", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (serversCache.data) {
    return res.json({ servers: serversCache.data });
  }
  return res.json({ servers: FALLBACK_SERVERS });
});

// ─── 1c. EMBED WRAPPER — Vidnest only boots its player inside a frame ─────────

app.get("/api/embed", (req, res) => {
  const target = parseTargetUrl(String(req.query.src || ""));
  if (!target) {
    return res.status(400).type("text/plain").send("Invalid embed URL");
  }
  const host = target.hostname.toLowerCase();
  if (host !== "vidnest.fun" && !host.endsWith(".vidnest.fun")) {
    return res.status(400).type("text/plain").send("Unsupported embed host");
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "origin-when-cross-origin");
  return res.send(buildEmbedPage(target.toString()));
});


app.get("/api/media-info", async (req, res) => {
  const target = parseTargetUrl(req.query.url);
  if (!target) {
    return res.status(400).json({ error: "Invalid media URL" });
  }
  res.setHeader("Cache-Control", "no-store");
  try {
    const response = await axios({
      method: "GET",
      url: target.toString(),
      responseType: "stream",
      timeout: 9000,
      headers: {
        ...CDN_HEADERS,
        Range: "bytes=0-0",
        "Accept-Encoding": "identity",
      },
      httpAgent,
      httpsAgent,
      validateStatus: () => true,
      maxRedirects: 5,
    });
    const contentType = response.headers["content-type"] || "";
    if (response.data && typeof response.data.destroy === "function") {
      response.data.destroy();
    }
    return res.json({
      status: response.status,
      contentType,
      url: target.toString(),
    });
  } catch (error) {
    return res.status(502).json({
      error: "Could not inspect the media URL",
      details: error.message,
    });
  }
});

// ─── 2. PROXY — playlists, manifests, media ranges, and cache ────────────────

// Pre-signed playback endpoint. The client plays this URL straight from the
// extraction response: no extra authorization request, and every child
// playlist / segment is signed and long-cacheable at the CDN edge.
app.get("/api/p/:videoId/:name", async (req, res) => {
  const targetRaw = typeof req.query.u === "string" ? req.query.u.trim() : "";
  const exp = Number(req.query.exp);
  const sig = typeof req.query.sig === "string" ? req.query.sig : "";
  const referer = typeof req.query.r === "string" ? req.query.r.trim() : "";
  const type = typeof req.query.t === "string" ? req.query.t.trim().toLowerCase() : "";

  const target = parseTargetUrl(targetRaw);
  if (!target) {
    return res.status(400).json({ error: "Invalid playback URL" });
  }
  if (!Number.isFinite(exp) || exp * 1000 < Date.now()) {
    return res.status(410).json({ error: "This playback link expired. Reopen the title." });
  }
  if (!verifySignature(targetRaw, exp, referer, type, sig)) {
    return res.status(403).json({ error: "Invalid playback token" });
  }

  req.signedPlayback = {
    videoId: req.params.videoId,
    exp,
    referer,
    type,
    target: targetRaw,
  };

  try {
    await handleProxy(req, res);
  } catch (error) {
    console.error("[playback] Error:", error.code || error.message);
    if (!res.headersSent) {
      res.status(502).json({ error: "Playback proxy failed", details: error.message });
    }
  }
});

app.use("/api/proxy", (req, res, next) => {
  if (req.method !== "GET") return next();
  handleProxy(req, res).catch((error) => {
    console.error("[proxy] Error:", error.code || error.message, error.message);
    if (!res.headersSent) {
      res.status(502).json({ error: "Proxy failed", details: error.code || error.message });
    } else {
      res.end();
    }
  });
});

async function handleProxy(req, res) {
  const target = parseTargetUrl(targetFromRequest(req));
  if (!target) {
    return res.status(400).json({ error: "Invalid media URL" });
  }

  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader(
    "Access-Control-Expose-Headers",
    "Content-Length, Content-Range, Accept-Ranges"
  );

  const targetUrl = target.toString();
  const hint = typeof req.query.type === "string" ? req.query.type.trim().toLowerCase() : "";
  const kind = classifyTarget(target, hint);
  // Signed playback URLs carry the referer in the signed `r` query parameter,
  // while legacy /api/proxy links use `referer`. Honour both.
  const refererRaw =
    typeof req.query.referer === "string" && req.query.referer.trim()
      ? req.query.referer.trim()
      : typeof (req.signedPlayback && req.signedPlayback.referer) === "string"
        ? req.signedPlayback.referer.trim()
        : "";
  const refererTarget = refererRaw ? parseTargetUrl(refererRaw) : null;
  const referer = refererTarget ? refererTarget.toString() : "";
  const refererHeaders = referer
    ? { Referer: referer, Origin: refererTarget.origin }
    : {};

  // Requests that arrived through /api/p/... are pre-signed: their children are
  // signed on the fly and the responses are cacheable at the CDN edge.
  const signed = req.signedPlayback || null;
  // A signed URL without `r` deliberately targets a no-referer CDN (e.g.
  // Vidly's Prism provider rejects any Referer). Drop the generic CDN defaults
  // for those requests instead of leaking viduki.net headers upstream.
  const cdnHeaders = signed && !referer
    ? (({ Referer, Origin, ...rest }) => rest)(CDN_HEADERS)
    : CDN_HEADERS;
  const buildChildUrl = signed
    ? (absolute) =>
        signedPlaybackPath(
          signed.videoId,
          absolute,
          signed.exp,
          signed.referer,
          typeForUrl(absolute)
        )
    : null;
  const playlistCache = signed ? playlistCacheControl() : "no-store";
  const mediaCache = signed ? segmentCacheControl() : "";

  if (kind) {
    const manifestKey = `${kind}:${cacheKeyFor(targetUrl, referer)}`;
    const cachedManifest = manifestCacheGet(manifestKey);
    if (cachedManifest) {
      res.setHeader("Content-Type", cachedManifest.contentType);
      res.setHeader("Cache-Control", playlistCache);
      return res.send(cachedManifest.value);
    }

    const response = await axios({
      method: "GET",
      url: targetUrl,
      responseType: "text",
      timeout: 20000,
      headers: {
        ...cdnHeaders,
        ...refererHeaders,
        "Accept-Encoding": "identity",
      },
      httpAgent: new http.Agent({ keepAlive: false }),
      httpsAgent: new https.Agent({ keepAlive: false, rejectUnauthorized: false }),
      validateStatus: (status) => status >= 200 && status < 300,
      maxRedirects: 5,
      maxContentLength: 12 * 1024 * 1024,
    });

    if (kind === "hls") {
      const { rewritten } = rewritePlaylist(
        String(response.data || ""),
        target,
        referer,
        buildChildUrl
      );
      manifestCacheSet(
        manifestKey,
        rewritten,
        "application/vnd.apple.mpegurl"
      );
      res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
      res.setHeader("Cache-Control", playlistCache);
      res.send(rewritten);
      return;
    }

    const rewritten = rewriteDashManifest(String(response.data || ""), target);
    manifestCacheSet(manifestKey, rewritten, "application/dash+xml");
    res.setHeader("Content-Type", "application/dash+xml");
    res.setHeader("Cache-Control", playlistCache);
    return res.send(rewritten);
  }

  const cacheKey = cacheKeyFor(targetUrl, referer);
  const isInit = !req.headers.range && isInitSegment(targetUrl);
  const cached = isInit ? initCacheGet(cacheKey) : cacheGet(cacheKey);
  if (cached) {
    return sendMedia(
      req,
      res,
      cached.buffer,
      cached.contentType,
      mediaCache ? { "Cache-Control": mediaCache } : {}
    );
  }

  const upstreamHeaders = {
    ...cdnHeaders,
    ...refererHeaders,
    "Accept-Encoding": "identity",
  };
  if (req.headers.range) upstreamHeaders.Range = req.headers.range;
  if (req.headers["if-range"]) {
    upstreamHeaders["If-Range"] = req.headers["if-range"];
  }

  // VaPlayer photo-prepend HLS segments arrive as image/jpeg with a variable
  // prefix before the MPEG-TS payload. Fetch the whole segment, cut the prefix
  // and serve the remaining bytes as MPEG-TS so hls.js / ExoPlayer can play it.
  const photoPrefix = vaPhotoPrefixBytes(targetUrl);
  if (photoPrefix > 0) {
    const photoHeaders = { ...upstreamHeaders };
    delete photoHeaders.Range;
    delete photoHeaders["If-Range"];
    const response = await axios({
      method: "GET",
      url: targetUrl,
      responseType: "arraybuffer",
      timeout: 35000,
      headers: photoHeaders,
      httpAgent,
      httpsAgent,
      validateStatus: () => true,
      maxRedirects: 5,
      maxContentLength: 64 * 1024 * 1024,
      decompress: false,
    });
    if (response.status >= 400) {
      res.status(response.status);
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      return res.end(`Upstream media request failed (${response.status})`);
    }
    const raw = Buffer.from(response.data || []);
    const media = raw.length > photoPrefix ? raw.subarray(photoPrefix) : raw;
    const contentType = "video/mp2t";
    if (!req.headers.range) cacheSet(cacheKey, media, contentType);
    return sendMedia(
      req,
      res,
      media,
      contentType,
      mediaCache ? { "Cache-Control": mediaCache } : {}
    );
  }

  const isProgressive = /\.(mp4|m4v|webm)([?#]|$)/i.test(targetUrl);
  // HLS segments are also streamed straight through now. Buffering a full
  // segment in memory before forwarding added one complete segment download
  // of latency to every request and starved adaptive players.
  const isMediaSegment = /\.(ts|m4s|cmfv|cmfa|aac|m4a|mp3|key|vtt|srt)([?#]|$)/i.test(targetUrl);

  // For progressive media (e.g. Netnaija MP4s) and HLS segments stream straight
  // through with Range support instead of buffering the whole file. This keeps
  // seeking responsive and avoids the 64MB buffering limit.
  if (isProgressive || isMediaSegment || isInit || req.headers.range) {
    const response = await axios({
      method: "GET",
      url: targetUrl,
      responseType: "stream",
      timeout: 35000,
      headers: upstreamHeaders,
      httpAgent: new http.Agent({ keepAlive: false }),
      httpsAgent: new https.Agent({ keepAlive: false, rejectUnauthorized: false }),
      validateStatus: () => true,
      maxRedirects: 5,
      decompress: false,
    });

    if (response.status >= 400) {
      res.status(response.status);
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      if (response.data && typeof response.data.destroy === "function") response.data.destroy();
      return res.end(`Upstream media request failed (${response.status})`);
    }

    res.status(response.status);
    res.setHeader(
      "Content-Type",
      response.headers["content-type"] || "application/octet-stream"
    );
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader(
      "Access-Control-Expose-Headers",
      "Content-Length, Content-Range, Accept-Ranges"
    );
    if (response.headers["content-range"]) {
      res.setHeader("Content-Range", response.headers["content-range"]);
    }
    if (response.headers["accept-ranges"]) {
      res.setHeader("Accept-Ranges", response.headers["accept-ranges"]);
    } else {
      res.setHeader("Accept-Ranges", "bytes");
    }
    if (response.headers["content-length"]) {
      res.setHeader("Content-Length", response.headers["content-length"]);
    }
    if (response.headers.etag) res.setHeader("ETag", response.headers.etag);
    if (response.headers["last-modified"]) {
      res.setHeader("Last-Modified", response.headers["last-modified"]);
    }
    if (mediaCache) res.setHeader("Cache-Control", mediaCache);

    // Stream errors after headers have been sent do not enter the outer
    // try/catch. Pipeline the response so a dead CDN socket or a disconnected
    // browser destroys both sides cleanly instead of leaving the player's
    // request pending forever.
    const upstream = response.data;
    pipeline(upstream, res, (error) => {
      if (error && error.code !== "ERR_STREAM_PREMATURE_CLOSE") {
        console.warn(
          "[playback] Stream pipeline error:",
          error.code || error.message
        );
      }
      // pipeline() destroys both streams on error/abort; no extra destroy is
      // needed here because destroying an already-destroyed response with an
      // error can produce a second unhandled stream error.
    });
    res.on("close", () => {
      if (!res.writableFinished && !upstream.destroyed) {
        upstream.destroy();
      }
    });
    return undefined;
  }

  const response = await axios({
    method: "GET",
    url: targetUrl,
    responseType: "arraybuffer",
    timeout: 35000,
    headers: upstreamHeaders,
    httpAgent,
    httpsAgent,
    validateStatus: () => true,
    maxRedirects: 5,
    maxContentLength: 64 * 1024 * 1024,
    decompress: false,
  });

  const buffer = Buffer.from(response.data || []);
  const contentType = response.headers["content-type"] || "application/octet-stream";

  // Content-sniff extensionless HLS playlists. Some CDNs (e.g. vercetti.org)
  // serve master/variant playlists from URLs with no ".m3u8" suffix, so they
  // arrive here as kind="". Without sniffing, the proxy would stream them raw
  // and the browser would fetch their absolute segment URLs directly, bypassing
  // the Origin-injecting proxy -> 403 -> stuck buffering. Detect by content-type
  // or the #EXTM3U magic and rewrite like a normal HLS playlist.
  if (
    !kind &&
    (/mpegurl/i.test(contentType) || buffer.slice(0, 7).toString("utf8") === "#EXTM3U")
  ) {
    const manifestKey = `hls:${cacheKeyFor(targetUrl, referer)}`;
    const cachedManifest = manifestCacheGet(manifestKey);
    if (cachedManifest) {
      res.setHeader("Content-Type", cachedManifest.contentType);
      res.setHeader("Cache-Control", playlistCache);
      return res.send(cachedManifest.value);
    }
    const text = buffer.toString("utf8");
    const { rewritten } = rewritePlaylist(text, target, referer, buildChildUrl);
    manifestCacheSet(manifestKey, rewritten, "application/vnd.apple.mpegurl");
    res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
    res.setHeader("Cache-Control", playlistCache);
    res.send(rewritten);
    return;
  }

  if (response.status >= 400) {
    res.status(response.status);
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    return res.end(`Upstream media request failed (${response.status})`);
  }

  if (response.status === 206) {
    res.status(206);
    res.setHeader("Content-Type", contentType);
    res.setHeader("Accept-Ranges", "bytes");
    if (response.headers["content-range"]) {
      res.setHeader("Content-Range", response.headers["content-range"]);
    }
    res.setHeader("Content-Length", buffer.length);
    if (mediaCache) res.setHeader("Cache-Control", mediaCache);
    return res.end(buffer);
  }

  if (!req.headers.range) {
    if (isInit) initCacheSet(cacheKey, buffer, contentType);
    else cacheSet(cacheKey, buffer, contentType);
  }

  return sendMedia(req, res, buffer, contentType, {
    ETag: response.headers.etag,
    "Last-Modified": response.headers["last-modified"],
    "Cache-Control": mediaCache || undefined,
  });
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function resolveMediaUrl(value, baseUrl) {
  try {
    return new URL(String(value || "").trim(), baseUrl).toString();
  } catch {
    return "";
  }
}

function isHttpUrl(value) {
  return /^https?:\/\//i.test(String(value || ""));
}

function rewritePlaylist(text, baseUrl, referer, buildUrl) {
  const segmentUrls = [];
  const toProxy =
    typeof buildUrl === "function" ? buildUrl : (uri) => proxyQueryUrl(uri, referer);

  const rewriteUri = (uri) => {
    const resolved = resolveMediaUrl(uri, baseUrl);
    if (!isHttpUrl(resolved)) return uri;
    const absolute = withInheritedStreamToken(resolved, baseUrl);
    if (!absolute.includes(".m3u8")) segmentUrls.push(absolute);
    return toProxy(absolute);
  };

  const rewritten = String(text)
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith("#")) {
        return line.replace(/URI="([^"]+)"/g, (_, uri) => {
          return `URI="${rewriteUri(uri)}"`;
        });
      }
      return rewriteUri(trimmed);
    })
    .join("\n");

  return { rewritten, segmentUrls };
}

function decodeXml(value) {
  return String(value).replace(
    /&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi,
    (entity, code) => {
      const lower = String(code).toLowerCase();
      if (lower === "amp") return "&";
      if (lower === "lt") return "<";
      if (lower === "gt") return ">";
      if (lower === "quot") return '"';
      if (lower === "apos") return "'";
      if (lower.startsWith("#x")) {
        return String.fromCharCode(parseInt(lower.slice(2), 16));
      }
      return String.fromCharCode(parseInt(lower.slice(1), 10));
    }
  );
}

function escapeXmlText(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeXmlAttr(value) {
  return escapeXmlText(value)
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function parseXml(xml) {
  const root = { type: "root", children: [] };
  const stack = [root];
  const tokenRe =
    /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<[^>]+>|[^<]+/g;
  let match;
  while ((match = tokenRe.exec(xml))) {
    const token = match[0];
    if (
      token.startsWith("<!--") ||
      token.startsWith("<![CDATA[") ||
      token.startsWith("<?") ||
      token.startsWith("<!DOCTYPE")
    ) {
      stack[stack.length - 1].children.push({ type: "raw", value: token });
      continue;
    }
    if (token.startsWith("</")) {
      const name = token.slice(2, -1).trim().split(/\s/)[0];
      for (let index = stack.length - 1; index > 0; index -= 1) {
        if (stack[index].name === name) {
          stack.length = index;
          break;
        }
      }
      continue;
    }
    if (token.startsWith("<")) {
      const selfClosing = /\/>\s*$/.test(token);
      const content = token.slice(1, selfClosing ? -2 : -1).trim();
      const nameMatch = content.match(/^([^\s/>]+)/);
      if (!nameMatch) continue;
      const node = {
        type: "element",
        name: nameMatch[1],
        attrs: [],
        children: [],
      };
      const attrSource = content.slice(nameMatch[0].length);
      const attrRe = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
      let attrMatch;
      while ((attrMatch = attrRe.exec(attrSource))) {
        node.attrs.push({
          name: attrMatch[1],
          value: decodeXml(attrMatch[3] ?? attrMatch[4] ?? ""),
        });
      }
      stack[stack.length - 1].children.push(node);
      if (!selfClosing) stack.push(node);
      continue;
    }
    stack[stack.length - 1].children.push({
      type: "text",
      value: decodeXml(token),
    });
  }
  return root;
}

function serializeXml(node) {
  if (node.type === "raw") return node.value;
  if (node.type === "text") return escapeXmlText(node.value);
  if (node.type === "root") {
    return node.children.map(serializeXml).join("");
  }
  const attrs = node.attrs
    .map((attr) => ` ${attr.name}="${escapeXmlAttr(attr.value)}"`)
    .join("");
  if (!node.children.length) return `<${node.name}${attrs}/>`;
  return `<${node.name}${attrs}>${node.children
    .map(serializeXml)
    .join("")}</${node.name}>`;
}

function getXmlAttr(node, name) {
  const target = name.toLowerCase();
  const attr = node.attrs.find((item) => item.name.toLowerCase() === target);
  return attr ? attr.value : "";
}

function setXmlAttr(node, name, value) {
  const target = name.toLowerCase();
  const attr = node.attrs.find((item) => item.name.toLowerCase() === target);
  if (attr) attr.value = value;
  else node.attrs.push({ name, value });
}

function normalizeBaseUrl(value) {
  try {
    const url = new URL(value);
    url.hash = "";
    if (!url.search && !url.pathname.endsWith("/")) {
      const last = url.pathname.split("/").pop() || "";
      if (!last.includes(".")) url.pathname += "/";
    }
    return url.toString();
  } catch {
    return value;
  }
}

function rewriteDashManifest(text, manifestUrl) {
  const root = parseXml(text);

  const walk = (node, currentBase) => {
    if (node.type === "root") {
      node.children.forEach((child) => walk(child, currentBase));
      return;
    }
    if (node.type !== "element") return;

    const localName = (item) => item.name.split(":").pop().toLowerCase();
    const tag = localName(node);
    let base = currentBase;
    const baseElements = node.children.filter(
      (child) => child.type === "element" && localName(child) === "baseurl"
    );

    baseElements.forEach((element, index) => {
      const value = element.children
        .filter((child) => child.type === "text")
        .map((child) => child.value)
        .join("")
        .trim();
      const absolute = resolveMediaUrl(value, currentBase);
      if (!isHttpUrl(absolute)) return;
      const normalized = normalizeBaseUrl(absolute);
      element.children = [
        { type: "text", value: proxyBaseUrl(normalized) },
      ];
      if (index === 0) base = normalized;
    });

    if (tag === "location" || tag === "patchlocation") {
      const value = node.children
        .filter((child) => child.type === "text")
        .map((child) => child.value)
        .join("")
        .trim();
      const absolute = resolveMediaUrl(value, currentBase);
      if (isHttpUrl(absolute)) {
        node.children = [{ type: "text", value: proxyPathUrl(absolute) }];
      }
      return;
    }

    if (tag === "segmenttemplate") {
      ["media", "initialization"].forEach((attrName) => {
        const value = getXmlAttr(node, attrName);
        if (!value) return;
        const absolute = resolveMediaUrl(value, base);
        if (isHttpUrl(absolute)) {
          setXmlAttr(node, attrName, proxyTemplateUrl(absolute));
        }
      });
    }

    if (tag === "segmenturl") {
      const value = getXmlAttr(node, "media");
      const absolute = resolveMediaUrl(value, base);
      if (isHttpUrl(absolute)) {
        setXmlAttr(node, "media", proxyTemplateUrl(absolute));
      }
    }

    if (tag === "initialization") {
      const value = getXmlAttr(node, "sourceurl");
      const absolute = resolveMediaUrl(value, base);
      if (isHttpUrl(absolute)) {
        setXmlAttr(node, "sourceURL", proxyTemplateUrl(absolute));
      }
    }

    node.children.forEach((child) => {
      if (child.type === "element" && localName(child) === "baseurl") return;
      walk(child, base);
    });
  };

  walk(root, manifestUrl);
  return serializeXml(root);
}

// ─── 3. NETNAIJA (MovieBox/Aoneroom) dynamic extractor ──────────────────────
// Netnaija is a front-end for the MovieBox/Aoneroom backend. Unlike Viduki,
// it exposes a plain JSON API, so no headless browser is needed: we ask the
// detail endpoint for the subject id + season list, then the play endpoint for
// the signed CDN URLs (MP4, and HLS when available).
//
// The search endpoint needs an anti-bot token we cannot reproduce reliably, so
// we read the server-rendered /search-result page instead and decode its Nuxt
// payload. That returns the same subjects the site shows, with detailPath and
// releaseDate, which is exactly what strict title/year matching needs.

const NETNAIJA_BASE = "https://netnaija.film";
const NETNAIJA_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

function netnaijaSlug(input) {
  const raw = String(input || "").trim();
  if (!raw) return "";
  try {
    const url = new URL(raw);
    const match =
      url.pathname.match(/\/(?:movieDetail|videoPlayPage)\/([^/?#]+)/) ||
      url.pathname.match(/\/([^/?#]+)$/);
    if (match) return decodeURIComponent(match[1]);
  } catch {}
  return raw.split("?")[0].split("/").pop() || raw;
}

function netnaijaJsonHeaders(slug) {
  return {
    Accept: "application/json",
    Referer: slug
      ? `${NETNAIJA_BASE}/videoPlayPage/${encodeURIComponent(slug)}?type=/movie/detail`
      : `${NETNAIJA_BASE}/`,
    "x-client-info": JSON.stringify({ timezone: "Asia/Calcutta" }),
    "User-Agent": NETNAIJA_UA,
  };
}

// Decodes Nuxt's flattened `__NUXT_DATA__` array into normal objects.
function decodeNuxtPayload(html) {
  const match = String(html || "").match(
    /<script[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i
  );
  if (!match) return null;

  let arr;
  try {
    arr = JSON.parse(match[1]);
  } catch {
    return null;
  }
  if (!Array.isArray(arr) || !arr.length) return null;

  const cache = new Map();
  const markers = new Set([
    "ShallowReactive",
    "Reactive",
    "Ref",
    "ShallowRef",
    "EmptyRef",
    "EmptyShallowRef",
    "Date",
    "Set",
    "Map",
    "BigInt",
    "RegExp",
    "NuxtError",
  ]);

  const resolve = (index) => {
    if (cache.has(index)) return cache.get(index);
    const raw = arr[index];
    if (raw === null || typeof raw !== "object") {
      cache.set(index, raw);
      return raw;
    }
    if (Array.isArray(raw)) {
      if (typeof raw[0] === "string" && markers.has(raw[0])) {
        const target = raw[1];
        const value = typeof target === "number" ? resolve(target) : target;
        cache.set(index, value);
        return value;
      }
      const out = [];
      cache.set(index, out);
      for (const item of raw) out.push(resolve(item));
      return out;
    }
    const out = {};
    cache.set(index, out);
    for (const key of Object.keys(raw)) out[key] = resolve(raw[key]);
    return out;
  };

  const rootMarker = arr[0];
  const rootIndex =
    Array.isArray(rootMarker) && typeof rootMarker[1] === "number"
      ? rootMarker[1]
      : 1;
  return resolve(rootIndex);
}

function normalizeTitle(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/gi, " ")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

// Removes tags Netnaija adds around the same title: [Hindi], (2023),
// "S1-S6", "Season 2", "Complete Series". It never removes meaningful words,
// so "Jawan 2" stays "jawan 2" and cannot match "Jawan".
const NETNAIJA_TITLE_SUFFIX =
  /\b(?:s\d{1,2}(?:\s*[-–]\s*s?\d{1,2})?|season\s*\d+(?:\s*[-–]\s*\d+)?|complete\s+series|full\s+movie)\b/gi;

function cleanNetnaijaTitle(value) {
  const text = String(value || "")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(NETNAIJA_TITLE_SUFFIX, " ");
  return normalizeTitle(text);
}

// Whole-title match: the candidate must contain exactly the same words as the
// requested title. This is what stops "Jawan" from matching "Jawan 2",
// "Jawan of Vellimala", "18 Saal Ki Jawan Larki" or a song title.
function titlesMatch(requested, candidate) {
  const req = normalizeTitle(requested);
  const cand = cleanNetnaijaTitle(candidate);
  if (!req || !cand) return false;
  if (req === cand) return true;

  const reqTokens = req.split(" ").sort();
  const candTokens = cand.split(" ").sort();
  return (
    reqTokens.length === candTokens.length &&
    reqTokens.every((token, index) => token === candTokens[index])
  );
}

function releaseYearOf(item) {
  const match = String(item?.releaseDate || "").match(/(\d{4})/);
  return match ? Number(match[1]) : 0;
}

function pickNetnaijaMatch(items, { title, year, mediaType }) {
  const wantedType = mediaType === "tv" ? 2 : 1;
  const requestedYear = Number(year) || 0;
  const scored = [];

  for (const item of items) {
    if (!item || !item.detailPath) continue;
    if (Number(item.subjectType) !== wantedType) continue;
    if (item.hasResource === false) continue;
    if (!titlesMatch(title, item.title)) continue;

    const itemYear = releaseYearOf(item);
    if (requestedYear && itemYear) {
      const diff = Math.abs(itemYear - requestedYear);
      // Regional releases can be a year apart, but a bigger gap usually means
      // a remake or a different film with the same name.
      if (diff > 1) continue;
    }

    const yearDiff =
      requestedYear && itemYear ? Math.abs(itemYear - requestedYear) : 0;
    const ratingCount = Number(item.imdbRatingCount) || 0;
    const rating = Number(item.imdbRatingValue) || 0;
    const score =
      100 +
      (requestedYear && itemYear ? (yearDiff === 0 ? 20 : 10) : 0) +
      Math.min(10, Math.log10(ratingCount + 1)) +
      Math.min(5, rating / 2);

    scored.push({ item, score, yearDiff });
  }

  if (!scored.length) return null;

  // Without a year we cannot tell two same-name titles apart, so only accept a
  // single unambiguous result.
  if (!requestedYear) {
    return scored.length === 1 ? scored[0].item : null;
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.yearDiff !== b.yearDiff) return a.yearDiff - b.yearDiff;
    return (
      (Number(b.item.imdbRatingCount) || 0) -
      (Number(a.item.imdbRatingCount) || 0)
    );
  });
  return scored[0].item;
}

async function searchNetnaija(keyword) {
  const url =
    `${NETNAIJA_BASE}/search-result?keyword=${encodeURIComponent(keyword)}`;
  const response = await axios.get(url, {
    headers: {
      Accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "User-Agent": NETNAIJA_UA,
      Referer: `${NETNAIJA_BASE}/`,
    },
    timeout: 20000,
    maxRedirects: 5,
    validateStatus: (status) => status >= 200 && status < 300,
  });
  const root = decodeNuxtPayload(response.data);
  const items = root?.state?.$sresData?.items;
  return Array.isArray(items) ? items : [];
}

async function fetchNetnaijaDetail(slug) {
  const url =
    `${NETNAIJA_BASE}/wefeed-h5api-bff/detail` +
    `?detailPath=${encodeURIComponent(slug)}`;
  const response = await axios.get(url, {
    headers: netnaijaJsonHeaders(slug),
    timeout: 20000,
    validateStatus: (status) => status >= 200 && status < 300,
  });
  const detail = response.data;
  if (!detail || Number(detail.code) !== 0 || !detail.data?.subject) {
    throw new Error("Netnaija detail lookup failed.");
  }
  return detail.data;
}

function netnaijaHasPlayable(payload) {
  if (!payload || Number(payload.code) !== 0 || !payload.data) return false;
  const { streams, hls, dash } = payload.data;
  return (
    (Array.isArray(streams) && streams.length > 0) ||
    (Array.isArray(hls) && hls.length > 0) ||
    (Array.isArray(dash) && dash.length > 0)
  );
}

async function fetchNetnaijaPlay({ subjectId, se, ep, slug }) {
  const url =
    `${NETNAIJA_BASE}/wefeed-h5api-bff/subject/play` +
    `?subjectId=${encodeURIComponent(subjectId)}` +
    `&se=${encodeURIComponent(se)}` +
    `&ep=${encodeURIComponent(ep)}` +
    `&detailPath=${encodeURIComponent(slug)}`;
  const headers = netnaijaJsonHeaders(slug);

  let response = await axios.get(url, {
    headers,
    timeout: 20000,
    validateStatus: () => true,
  });
  if (netnaijaHasPlayable(response.data)) return response.data;

  // The first request creates an anonymous token cookie and sometimes returns
  // an empty stream list. Replaying with that cookie returns the real URLs.
  const setCookie = response.headers?.["set-cookie"];
  const cookies = (Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [])
    .map((value) => String(value).split(";")[0].trim())
    .filter(Boolean);
  if (cookies.length) {
    response = await axios.get(url, {
      headers: { ...headers, Cookie: cookies.join("; ") },
      timeout: 20000,
      validateStatus: () => true,
    });
  }
  return response.data;
}

function buildNetnaijaResult({ detailData, playData, slug, se, ep }) {
  const subject = detailData.subject;
  const resource = detailData.resource || {};
  const seasons = Array.isArray(resource.seasons) ? resource.seasons : [];
  const subjectType = Number(subject.subjectType); // 1 = movie, 2 = series
  const play = playData?.data || {};

  const streams = (Array.isArray(play.streams) ? play.streams : [])
    .filter((stream) => stream && typeof stream.url === "string")
    .map((stream) => ({
      ...stream,
      quality: Number(stream.resolutions) || qualityFromUrl(stream.url) || 0,
      codec: codecFromUrl(stream.url),
    }))
    .sort((a, b) => b.quality - a.quality);
  const hls = (Array.isArray(play.hls) ? play.hls : []).filter(
    (item) => item && typeof item.url === "string"
  );
  const dash = (Array.isArray(play.dash) ? play.dash : []).filter(
    (item) => item && typeof item.url === "string"
  );

  const bestStream = streams[0] || null;
  const bestStreamUrl = bestStream
    ? bestStream.url
    : hls.length
      ? hls[0].url
      : dash.length
        ? dash[0].url
        : null;
  const primaryType = bestStream
    ? "mp4"
    : hls.length
      ? "hls"
      : dash.length
        ? "dash"
        : null;

  const candidates = [];
  const pushCandidate = (type, url, extra = {}) => {
    if (!url || candidates.some((item) => item.url === url)) return;
    candidates.push({
      url,
      type,
      quality: extra.quality || qualityFromUrl(url),
      codec: extra.codec || codecFromUrl(url),
      verified: true,
    });
  };
  if (bestStreamUrl) pushCandidate(primaryType, bestStreamUrl, bestStream || {});
  dash.forEach((item) => pushCandidate("dash", item.url));
  hls.forEach((item) => pushCandidate("hls", item.url));
  streams.forEach((item) => pushCandidate("mp4", item.url, item));

  const captionsQuery = new URLSearchParams({
    subjectId: String(subject.subjectId || ""),
    se: String(se),
    ep: String(ep),
    detailPath: slug,
  });
  const captionsUrl = `/api/netnaija/captions?${captionsQuery.toString()}`;

  return {
    source: "netnaija",
    server: "Netnaija",
    title: subject.title,
    subjectId: subject.subjectId,
    subjectType,
    detailPath: slug,
    season: se,
    episode: ep,
    seasons,
    streams,
    hls,
    dash,
    playConfig: play.playConfig || {},
    captions: Array.isArray(play.captions) ? play.captions : [],
    referer: `${NETNAIJA_BASE}/videoPlayPage/${encodeURIComponent(slug)}?type=/movie/detail`,
    forceProxy: true,
    // Convenience: best MP4 stream (highest resolution) if any.
    streamUrl: bestStreamUrl,
    type: primaryType,
    candidates,
    preferDash: dash.length > 0,
    // Loaded after playback starts so caption discovery never delays video.
    captionsUrl,
  };
}

async function resolveNetnaijaSource({ tmdb, type = "movie", season, episode, title = "", year = "" }) {
  if (!/^\d{1,10}$/.test(String(tmdb))) {
    const error = new Error("A numeric TMDB id is required.");
    error.status = 400;
    throw error;
  }

  const queryTitle = String(title || "").trim();
  const queryYear = String(year || "").trim();
  let meta = { title: queryTitle, year: queryYear, originalLanguage: "" };
  try {
    const tmdbMeta = await fetchTmdbMeta(tmdb, type);
    meta = {
      title: queryTitle || tmdbMeta.title,
      year: queryYear || tmdbMeta.year,
      originalLanguage: tmdbMeta.originalLanguage,
    };
  } catch (metaError) {
    console.warn(`[netnaija] TMDB metadata lookup failed: ${metaError.message}`);
    if (!meta.title) {
      const error = new Error(
        "Server List 3 could not read this title's details. Try another server list."
      );
      error.status = 502;
      throw error;
    }
  }

  console.log(
    `[netnaija] Searching: tmdb=${tmdb} type=${type} title="${meta.title}" year=${meta.year || "-"}`
  );
  const items = await searchNetnaija(meta.title);
  const match = pickNetnaijaMatch(items, {
    title: meta.title,
    year: meta.year,
    mediaType: type,
  });

  if (!match) {
    console.log(
      `[netnaija] No confident match for "${meta.title}" (${meta.year || "?"}) among ${items.length} results`
    );
    const error = new Error(
      `Server List 3 (Netnaija) doesn't have "${meta.title}"` +
        `${meta.year ? ` (${meta.year})` : ""}. Try another server list.`
    );
    error.status = 404;
    throw error;
  }

  console.log(
    `[netnaija] Matched: "${match.title}" (${releaseYearOf(match) || "?"}) slug=${match.detailPath}`
  );

  const detailData = await fetchNetnaijaDetail(match.detailPath);
  const subject = detailData.subject;
  const subjectType = Number(subject.subjectType);
  const seasons = Array.isArray(detailData.resource?.seasons)
    ? detailData.resource.seasons
    : [];

  let se;
  let ep;
  if (subjectType === 1) {
    se = 0;
    ep = 0;
  } else {
    const requestedSe = Number(season);
    const requestedEp = Number(episode);
    const seasonNumbers = seasons.map((item) => Number(item.se));
    se =
      Number.isFinite(requestedSe) && seasonNumbers.includes(requestedSe)
        ? requestedSe
        : seasons.length
          ? Number(seasons[0].se)
          : 1;
    const seasonInfo = seasons.find((item) => Number(item.se) === se);
    const maxEp = Number(seasonInfo?.maxEp) || 0;
    ep =
      Number.isFinite(requestedEp) && requestedEp > 0
        ? requestedEp
        : 1;
    if (maxEp > 0 && ep > maxEp) ep = maxEp;
  }

  const playData = await fetchNetnaijaPlay({
    subjectId: subject.subjectId,
    se,
    ep,
    slug: match.detailPath,
  });

  if (!netnaijaHasPlayable(playData)) {
    console.log(
      `[netnaija] No playable stream for "${match.title}" (slug=${match.detailPath})`
    );
    const error = new Error(
      `Server List 3 found "${match.title}" on Netnaija but no playable stream is available. Try another server list.`
    );
    error.status = 502;
    throw error;
  }

  return buildNetnaijaResult({
    detailData,
    playData,
    slug: match.detailPath,
    se,
    ep,
  });
}

app.get("/api/netnaija/extract", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const slug = netnaijaSlug(req.query.detailPath || req.query.url || req.query.slug);
  if (!slug) {
    return res.status(400).json({ error: "Missing detailPath (or url/slug) query param." });
  }

  try {
    const detailData = await fetchNetnaijaDetail(slug);
    const subject = detailData.subject;
    const seasons = Array.isArray(detailData.resource?.seasons)
      ? detailData.resource.seasons
      : [];
    const subjectType = Number(subject.subjectType); // 1 = movie, 2 = series

    let se;
    let ep;
    if (subjectType === 1) {
      se = 0;
      ep = 0;
    } else {
      const requestedSe =
        typeof req.query.se === "string" ? Number(req.query.se) : null;
      const requestedEp =
        typeof req.query.ep === "string" ? Number(req.query.ep) : null;
      se =
        Number.isFinite(requestedSe) && requestedSe !== null
          ? requestedSe
          : seasons.length
            ? Number(seasons[0].se)
            : 1;
      ep = Number.isFinite(requestedEp) && requestedEp !== null ? requestedEp : 1;
    }

    const playData = await fetchNetnaijaPlay({
      subjectId: subject.subjectId,
      se,
      ep,
      slug,
    });
    if (!netnaijaHasPlayable(playData)) {
      return res.status(502).json({
        error: "Netnaija found the title but no playable stream is available.",
      });
    }

    return res.json(buildNetnaijaResult({ detailData, playData, slug, se, ep }));
  } catch (err) {
    console.error("[netnaija] Error:", err.message);
    return res.status(502).json({
      error: "Netnaija extraction failed.",
      details: err.message,
    });
  }
});

// ─── 3b. NETNAIJA CAPTIONS — fetched only after playback has started ──────────
// Caption discovery must never delay the first frame, so the player requests
// this endpoint once the video is playing (or from the subtitles menu).

function normalizeCaptions(payload) {
  const seen = new Set();
  const list = [];

  const pushTrack = (track) => {
    if (!track) return;
    const url =
      track.url ||
      track.src ||
      track.subtitleUrl ||
      track.captionUrl ||
      track.fileUrl ||
      track.path ||
      "";
    if (!url || seen.has(url)) return;
    seen.add(url);
    const language =
      track.language || track.lang || track.languageCode || track.locale || "";
    const label =
      track.label ||
      track.name ||
      track.title ||
      (language ? String(language).toUpperCase() : `Subtitles ${list.length + 1}`);
    list.push({
      url,
      language: String(language || ""),
      label: String(label),
      format: /\.srt(?:[?#]|$)/i.test(url) ? "srt" : "vtt",
    });
  };

  const visit = (value, depth = 0) => {
    if (!value || depth > 4) return;
    if (Array.isArray(value)) {
      value.forEach((item) => visit(item, depth + 1));
      return;
    }
    if (typeof value !== "object") return;
    if (
      value.url ||
      value.src ||
      value.subtitleUrl ||
      value.captionUrl ||
      value.fileUrl
    ) {
      pushTrack(value);
    }
    [
      "captions",
      "subtitles",
      "subtitleList",
      "captionList",
      "tracks",
      "list",
      "items",
      "streams",
      "data",
      "result",
    ].forEach((key) => visit(value[key], depth + 1));
  };

  visit(payload);
  return list;
}

app.get("/api/netnaija/captions", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const subjectId = String(req.query.subjectId || "").trim();
  const slug = netnaijaSlug(req.query.detailPath || req.query.slug || "");
  if (!subjectId && !slug) {
    return res.status(400).json({
      error: "Missing subjectId (or detailPath/slug) query param.",
    });
  }

  const se = String(req.query.se || "0");
  const ep = String(req.query.ep || "0");
  const headers = {
    Accept: "application/json",
    Referer: slug
      ? `https://netnaija.film/videoPlayPage/${encodeURIComponent(slug)}?type=/movie/detail`
      : "https://netnaija.film/",
    "x-client-info": JSON.stringify({ timezone: "Asia/Calcutta" }),
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  };

  const endpoints = [
    "https://netnaija.film/wefeed-h5api-bff/subject/stream-captions",
    "https://netnaija.film/wefeed-h5api-bff/subject/captions",
  ];

  for (const endpoint of endpoints) {
    try {
      const response = await axios.get(endpoint, {
        headers,
        params: {
          subjectId,
          se,
          ep,
          detailPath: slug,
        },
        timeout: 12000,
        validateStatus: (status) => status >= 200 && status < 300,
      });
      const data = response.data;
      const captions = normalizeCaptions(data);
      if (captions.length || data?.code === 0) {
        return res.json({ captions, raw: data });
      }
    } catch (error) {
      // Try the next known endpoint; a 404 here simply means this title has no
      // external caption tracks.
      void error;
    }
  }

  return res.json({ captions: [] });
});

// ─── Start ────────────────────────────────────────────────────────────────────

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`✅ WatchAll proxy server running at http://localhost:${PORT} [${BUILD}]`);
    console.log(
      `   Media cache: up to ${MAX_CACHE_ENTRIES} objects / ${Math.round(MAX_CACHE_BYTES / (1024 * 1024))} MB`
    );
    console.log(`   Keep-alive CDN connections: enabled`);
    console.log(`   Segment forwarding: streaming progressively`);
  });
}

module.exports = app;
