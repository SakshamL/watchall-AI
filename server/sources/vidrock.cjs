/**
 * VidRock adapter.
 *
 * VidRock (vidrock.to) exposes a JSON API keyed by server name:
 *
 *   GET /api/movie/{tmdb}                     (movies)
 *   GET /api/tv/{tmdb}/{season}/{episode}     (episodes)
 *
 * Each entry has { url, type, language, flag } where `url` is AES-256-GCM
 * encrypted (base64url). The key is the site's public client-side key and the
 * IV is the first 12 bytes of the ciphertext. No seed/token/CAPTCHA involved.
 * Several named sources are returned per title, which map naturally onto our
 * candidate list so the player can failover between them.
 */

const crypto = require("crypto");
const { getJson, UA } = require("./http.cjs");

const BASE = (process.env.VIDROCK_BASE || "https://vidrock.to").replace(/\/$/, "");
const TIMEOUT_MS = Number(process.env.VIDROCK_TIMEOUT_MS) || 9000;
const HEADERS = {
  Referer: `${BASE}/`,
  Origin: BASE,
  Accept: "application/json, text/plain, */*",
  "User-Agent": UA,
};
const KEY = Buffer.from(
  process.env.VIDROCK_KEY || "7f3e9c2a8b5d1f4e6a9c3b7d2e5f8a1c4b6d9e2f5a8c1b4d7e9f2a5c8b1d4e7f",
  "hex"
);

function decryptUrl(payload) {
  const normalized = String(payload || "")
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  const padded = normalized.padEnd(4 * Math.ceil(normalized.length / 4), "=");
  const blob = Buffer.from(padded, "base64");
  if (blob.length < 29) return "";
  const iv = blob.slice(0, 12);
  const ciphertext = blob.slice(12, -16);
  const tag = blob.slice(-16);
  const decipher = crypto.createDecipheriv("aes-256-gcm", KEY, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plain.toString("utf8");
}

function normalizeQuality(value, url) {
  const text = `${value || ""} ${url || ""}`;
  const match = text.match(/(2160|1080|720|480|360)p?/i);
  if (match) return Number(match[1]);
  if (/4k|uhd/i.test(text)) return 2160;
  return 0;
}

function sourceType(type, url) {
  const t = String(type || "").toLowerCase();
  if (t === "hls" || /\.m3u8/i.test(url || "")) return "hls";
  if (t === "mp4" || /\.mp4/i.test(url || "")) return "mp4";
  if (t === "dash") return "dash";
  return "";
}

async function resolveVidRock({ tmdb, type = "movie", season, episode } = {}) {
  if (!/^\d{1,10}$/.test(String(tmdb || ""))) return null;

  const path =
    type === "tv"
      ? `tv/${tmdb}/${Number(season) || 1}/${Number(episode) || 1}`
      : `movie/${tmdb}`;
  const { status, data } = await getJson(`${BASE}/api/${path}`, {
    headers: HEADERS,
    timeout: TIMEOUT_MS,
  });
  if (status !== 200 || !data || typeof data !== "object") return null;

  const candidates = [];
  const seen = new Set();
  for (const [name, entry] of Object.entries(data)) {
    if (!entry || typeof entry !== "object" || !entry.url) continue;
    let url;
    try {
      url = decryptUrl(entry.url);
    } catch {
      continue;
    }
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    const kind = sourceType(entry.type, url) || "hls";
    candidates.push({
      name,
      url,
      type: kind,
      quality: normalizeQuality(entry.quality || entry.resolution || entry.label, url),
      language: String(entry.language || entry.lang || "").trim(),
      verified: true,
    });
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => b.quality - a.quality);

  return {
    source: "vidrock",
    server: "VidRock",
    type: candidates[0].type,
    streamUrl: candidates[0].url,
    streams: [],
    candidates: candidates.map((c) => ({
      url: c.url,
      type: c.type,
      quality: c.quality,
      verified: true,
    })),
    referer: `${BASE}/`,
    captions: [],
    captionsUrl: "",
    forceProxy: false,
    // Keep the per-source language/name so the player can surface them later.
    sourceInfo: candidates.map((c) => ({ name: c.name, language: c.language })),
  };
}

module.exports = { resolveVidRock, VIDROCK_BASE: BASE };
