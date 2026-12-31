/**
 * VixSrc adapter (HLS fallback).
 *
 * VixSrc serves a clean HLS ladder (H.264, multiple audio tracks and subtitles)
 * through a short-lived token:
 *
 *   GET /api/movie/{tmdb}                 → { src: "/embed/..." }
 *   GET /embed/...                        → HTML with token / expires / url
 *   GET {url}?token=..&expires=..&h=1     → master.m3u8
 *
 * The site sits behind Cloudflare, so requests from datacenter IPs may be
 * challenged. When that happens this adapter simply returns null and the chain
 * moves on — it must never delay or break the other sources.
 */

const { getJson, getText } = require("./http.cjs");

const BASE = (process.env.VIXSRC_BASE || "https://vixsrc.to").replace(/\/$/, "");
const TIMEOUT_MS = Number(process.env.VIXSRC_TIMEOUT_MS) || 9000;

const HEADERS = {
  Referer: `${BASE}/`,
  Origin: BASE,
  Accept: "application/json, text/javascript, */*; q=0.01",
};

async function resolveVixSrc({ tmdb, type = "movie", season, episode } = {}) {
  if (!/^\d{1,10}$/.test(String(tmdb || ""))) return null;

  const apiUrl =
    type === "tv"
      ? `${BASE}/api/tv/${tmdb}/${Number(season) || 1}/${Number(episode) || 1}`
      : `${BASE}/api/movie/${tmdb}`;

  const api = await getJson(apiUrl, { headers: HEADERS, timeout: TIMEOUT_MS });
  if (api.status !== 200 || !api.data || !api.data.src) return null;

  const embedUrl = `${BASE}${String(api.data.src).startsWith("/") ? "" : "/"}${api.data.src}`;
  const page = await getText(embedUrl, {
    headers: { ...HEADERS, Accept: "text/html,application/xhtml+xml,*/*" },
    timeout: TIMEOUT_MS,
  });
  if (page.status !== 200 || !page.body) return null;

  const token = page.body.match(/token["']\s*:\s*["']([^"']+)/)?.[1];
  const expires = page.body.match(/expires["']\s*:\s*["']([^"']+)/)?.[1];
  const playlist = page.body.match(/url["']\s*:\s*["']([^"']+)/)?.[1];

  if (!playlist) return null;

  const expiresAt = Number(expires) || 0;
  if (expiresAt && expiresAt * 1000 - 60_000 < Date.now()) return null;

  const separator = playlist.includes("?") ? "&" : "?";
  const masterUrl =
    token && expires
      ? `${playlist}${separator}token=${token}&expires=${expires}&h=1`
      : playlist;

  return {
    source: "vixsrc",
    server: "VixSrc",
    type: "hls",
    streamUrl: masterUrl,
    streams: [],
    candidates: [{ url: masterUrl, type: "hls", verified: true }],
    referer: `${BASE}/`,
    captions: [],
    captionsUrl: "",
    forceProxy: false,
  };
}

module.exports = { resolveVixSrc, VIXSRC_BASE: BASE };
