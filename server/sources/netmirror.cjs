/**
 * NetMirror adapter.
 *
 * NetMirror (net27.cc) exposes a small JSON API that returns signed, direct MP4
 * renditions on a CDN that sends `Access-Control-Allow-Origin: *` and honours
 * Range requests. That makes it the fastest source in the chain: no browser, no
 * manifest, no proxy — the browser can stream it straight from the CDN.
 *
 *   GET /api/embed-tmdb/{tmdb}                    (movies)
 *   GET /api/embed-tmdb/{tmdb}?type=tv&se=&ep=    (episodes)
 */

const { getJson, qualityFromUrl } = require("./http.cjs");

const BASE = (process.env.NETMIRROR_BASE || "https://net27.cc").replace(/\/$/, "");
const TIMEOUT_MS = Number(process.env.NETMIRROR_TIMEOUT_MS) || 8000;

function absolute(base, value) {
  const url = String(value || "").trim();
  if (!url) return "";
  if (/^https?:\/\//i.test(url)) return url;
  return base + (url.startsWith("/") ? url : `/${url}`);
}

function normalizeCaptions(base, captions) {
  return (Array.isArray(captions) ? captions : [])
    .map((caption) => {
      if (!caption || !caption.url) return null;
      return {
        url: absolute(base, caption.url),
        label: caption.name || caption.lang || "Subtitle",
        language: caption.lang || "",
        format: /\.vtt($|\?)/i.test(caption.url) ? "vtt" : "srt",
      };
    })
    .filter(Boolean);
}

function buildStreams(payload) {
  const list = [];

  const push = (url, quality, size) => {
    if (!url) return;
    if (list.some((item) => item.url === url)) return;
    list.push({
      url,
      type: "mp4",
      quality: Number(quality) || qualityFromUrl(url),
      size: Number(size) || 0,
    });
  };

  (Array.isArray(payload.streams) ? payload.streams : []).forEach((stream) => {
    if (stream && stream.url) push(stream.url, stream.resolution, stream.size);
  });

  // Some titles only expose the "best" file through `mp4`.
  if (payload.mp4) push(payload.mp4, payload.resolution, 0);

  return list.sort((a, b) => b.quality - a.quality);
}

async function resolveNetMirror({ tmdb, type = "movie", season, episode } = {}) {
  if (!/^\d{1,10}$/.test(String(tmdb || ""))) return null;

  const query =
    type === "tv"
      ? `?type=tv&se=${Number(season) || 1}&ep=${Number(episode) || 1}`
      : "";

  const { status, data } = await getJson(`${BASE}/api/embed-tmdb/${tmdb}${query}`, {
    headers: { Referer: `${BASE}/`, Accept: "application/json, text/plain, */*" },
    timeout: TIMEOUT_MS,
  });

  if (status !== 200 || !data || data.ok === false) return null;

  const streams = buildStreams(data);
  if (!streams.length) return null;

  const best = streams[0];

  return {
    source: "netmirror",
    server: "NetMirror",
    title: data.title || "",
    year: data.year || "",
    type: "mp4",
    streamUrl: best.url,
    streams,
    candidates: streams.map((stream) => ({
      url: stream.url,
      type: "mp4",
      quality: stream.quality,
      verified: true,
    })),
    referer: `${BASE}/`,
    captions: normalizeCaptions(BASE, data.captions),
    captionsUrl: "",
    // Filled in by the route after the CORS probe.
    forceProxy: false,
  };
}

module.exports = { resolveNetMirror, NETMIRROR_BASE: BASE };
