/**
 * Signed playback URLs.
 *
 * The player should never need a second authorization hop before it can open a
 * stream. Every extraction response therefore carries a ready-to-play
 * `manifestUrl` that is signed here and valid for four hours:
 *
 *   /api/p/<videoId>/master.m3u8?u=<cdn-url>&exp=<unix>&t=hls&sig=HMAC(...)
 *
 * The signature covers the target URL, the expiry, the Referer and the stream
 * type, so the URL is tamper-proof and stateless (works on serverless hosts
 * where there is no shared memory between invocations).
 *
 * Cache policy (the "VidAuth feel" for free):
 *   - playlists:   short TTL, edge can revalidate cheaply
 *   - segments:    1 year, immutable - the CDN edge serves them from cache
 *   - MP4 ranges:  1 year, immutable
 *
 * Because the URLs are pre-signed, seeking needs no extra request beyond the
 * byte ranges the player already knows about.
 */

const crypto = require("crypto");

const SECRET = process.env.PLAYBACK_SIGNING_SECRET || "watchall-playback-v1";
const TTL_SECONDS = Number(process.env.PLAYBACK_TTL_SECONDS) || 4 * 60 * 60;
const PLAYLIST_MAX_AGE = Number(process.env.PLAYBACK_PLAYLIST_MAX_AGE) || 30;
const SEGMENT_MAX_AGE = 365 * 24 * 60 * 60;

function hmac(input) {
  return crypto.createHmac("sha256", SECRET).update(input).digest("hex").slice(0, 32);
}

function signatureFor(target, exp, referer, type) {
  return hmac(`${target}|${exp}|${referer}|${type}`);
}

function verifySignature(target, exp, referer, type, sig) {
  if (!target || !Number.isFinite(exp) || !sig) return false;
  const expected = signatureFor(target, exp, referer, type);
  if (sig.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch {
    return false;
  }
}

function fileNameFor(target, type) {
  try {
    const last = new URL(target).pathname.split("/").filter(Boolean).pop() || "";
    if (last && last.length <= 60 && /^[A-Za-z0-9._-]+$/.test(last)) return last;
  } catch {}
  if (type === "hls") return "master.m3u8";
  if (type === "dash") return "manifest.mpd";
  return "video.mp4";
}

/**
 * The stream type of a single URL. Child playlists and segments must be signed
 * with their own type: signing a `.ts` segment as "hls" would make the server
 * treat it as a playlist.
 */
function typeForUrl(url) {
  try {
    const path = new URL(url).pathname.toLowerCase();
    if (path.endsWith(".m3u8")) return "hls";
    if (path.endsWith(".mpd")) return "dash";
  } catch {}
  return "mp4";
}

/**
 * Builds a signed playback path for [target]. Every child playlist / segment
 * gets its own signature, so HLS ladders that span several CDN hosts keep
 * working without opening a general-purpose proxy.
 */
function signedPlaybackPath(videoId, target, exp, referer, type) {
  const t = String(type || "").toLowerCase();
  const sig = signatureFor(target, exp, referer, t);
  const params = [
    `u=${encodeURIComponent(target)}`,
    `exp=${exp}`,
    `t=${encodeURIComponent(t)}`,
    `sig=${sig}`,
  ];
  if (referer) params.push(`r=${encodeURIComponent(referer)}`);
  const id = encodeURIComponent(String(videoId || "play"));
  return `/api/p/${id}/${fileNameFor(target, t)}?${params.join("&")}`;
}

function videoIdFor({ source, type, tmdb, season, episode }) {
  return crypto
    .createHash("sha1")
    .update(`${source || ""}|${type || ""}|${tmdb || ""}|${season || ""}|${episode || ""}`)
    .digest("hex")
    .slice(0, 16);
}

/**
 * Adds the playback fields to an extraction payload. Safe to call more than
 * once for the same object: a cached payload always gets a fresh expiry.
 */
function attachPlayback(data, context = {}) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const type = String(data.type || "").toLowerCase();
  if (type === "embed") return data;

  const target =
    String(data.streamUrl || "").trim() ||
    (Array.isArray(data.candidates) && data.candidates[0] && data.candidates[0].url) ||
    "";
  if (!/^https?:\/\//i.test(target)) return data;

  const referer = typeof data.referer === "string" ? data.referer.trim() : "";
  const exp = Math.floor(Date.now() / 1000) + TTL_SECONDS;
  const videoId = videoIdFor(context);
  const playbackType = type || typeForUrl(target);
  // Sources like Vidly mix referer-gated and no-referer CDNs in one candidate
  // list. `primaryNoReferer` marks a primary stream that rejects Referer, and
  // individual candidates can carry `noReferer` too.
  const primaryReferer = data.primaryNoReferer ? "" : referer;
  const manifestUrl = signedPlaybackPath(videoId, target, exp, primaryReferer, playbackType);
  const token = signatureFor(target, exp, primaryReferer, playbackType);

  // Sign every alternative as well, so quality pickers and multi-format
  // sources keep their options without ever building a proxy URL client-side.
  const signEntry = (entry, fallbackType) => {
    if (!entry || typeof entry !== "object") return;
    const url = String(entry.url || "").trim();
    if (!/^https?:\/\//i.test(url)) return;
    const entryReferer = entry.noReferer ? "" : referer;
    entry.manifestUrl =
      url === target
        ? manifestUrl
        : signedPlaybackPath(
            videoId,
            url,
            exp,
            entryReferer,
            entry.type || typeForUrl(url) || fallbackType
          );
  };
  if (Array.isArray(data.candidates)) {
    data.candidates.forEach((entry) => signEntry(entry, playbackType));
  }
  if (Array.isArray(data.streams)) {
    data.streams.forEach((entry) => signEntry(entry, playbackType));
  }

  data.videoId = videoId;
  data.manifestUrl = manifestUrl;
  data.token = token;
  data.expiresAt = new Date(exp * 1000).toISOString();
  data.playback = {
    videoId,
    manifestUrl,
    token,
    expiresAt: exp,
    playlistMaxAge: PLAYLIST_MAX_AGE,
    segmentMaxAge: SEGMENT_MAX_AGE,
  };
  return data;
}

function playlistCacheControl() {
  return `public, max-age=${PLAYLIST_MAX_AGE}, s-maxage=${PLAYLIST_MAX_AGE}`;
}

function segmentCacheControl() {
  return `public, max-age=${SEGMENT_MAX_AGE}, immutable`;
}

module.exports = {
  attachPlayback,
  signedPlaybackPath,
  signatureFor,
  verifySignature,
  playlistCacheControl,
  segmentCacheControl,
  typeForUrl,
  TTL_SECONDS,
  PLAYLIST_MAX_AGE,
  SEGMENT_MAX_AGE,
};
