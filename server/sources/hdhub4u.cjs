/**
 * HDHub4u adapter.
 */

const cheerio = require("cheerio");
const { getText, qualityFromLabel, qualityFromUrl } = require("./http.cjs");

const BASE = (process.env.HDHUB4U_BASE || "https://new16.hdhub4u.cl").replace(/\/$/, "");
const TIMEOUT_MS = Number(process.env.HDHUB4U_TIMEOUT_MS) || 15000;
const HEADERS = {
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  Referer: `${BASE}/`,
};

const normalize = (value) =>
  String(value || "")
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(19|20)\d{2}\b/g, " ")
    .trim();

const yearOf = (value) => {
  const match = String(value || "").match(/\b(19|20)\d{2}\b/);
  return match ? Number(match[0]) : 0;
};

async function fetchHtml(url) {
  const { status, body } = await getText(url, { headers: HEADERS, timeout: TIMEOUT_MS });
  if (status !== 200 || !body) return null;
  return cheerio.load(body);
}

function pickBestResult(results, { title, year }) {
  if (!results.length) return null;
  const wanted = normalize(title);
  if (!wanted) return results[0];
  const scored = results
    .map((item) => {
      const candidate = normalize(item.title);
      let score = 0;
      if (candidate === wanted) score = 100;
      else if (candidate.startsWith(wanted) || wanted.startsWith(candidate)) score = 80;
      else if (candidate.includes(wanted) || wanted.includes(candidate)) score = 60;
      else {
        const wantedWords = wanted.split(" ").filter((w) => w.length > 2);
        const hits = wantedWords.filter((w) => candidate.includes(w)).length;
        score = wantedWords.length ? (hits / wantedWords.length) * 40 : 0;
      }
      if (year && item.year) {
        const diff = Math.abs(Number(item.year) - Number(year));
        if (diff === 0) score += 25;
        else if (diff === 1) score += 10;
        else score -= 40;
      }
      return { item, score };
    })
    .sort((a, b) => b.score - a.score);
  return scored[0].score >= 40 ? scored[0].item : null;
}

async function search(title, year) {
  const $ = await fetchHtml(`${BASE}/search/${encodeURIComponent(title).replace(/%20/g, "+")}`);
  if (!$) return [];
  const results = [];
  $("li.thumb figure a").each((_, el) => {
    const $a = $(el);
    const label = $a.attr("aria-label") || $a.text().trim();
    const href = $a.attr("href");
    if (!label || !href) return;
    results.push({
      title: label.replace(/\s*\|\s*Full (Movie|Series).*$/i, "").trim(),
      year: yearOf(label),
      url: href.startsWith("http") ? href : `${BASE}${href.startsWith("/") ? "" : "/"}${href}`,
    });
  });
  const seen = new Set();
  return results.filter((r) => {
    if (seen.has(r.url)) return false;
    seen.add(r.url);
    return true;
  });
}

function unpackPacked(html) {
  const m = html.match(/eval\(function\(p,a,c,k,e,d\)\{[\s\S]*?\}\('([\s\S]*?)',(\d+),(\d+),'([\s\S]*?)'\.split\('\|'\)\)\)/);
  if (!m) return null;
  const p = m[1];
  const a = parseInt(m[2], 10);
  const c = parseInt(m[3], 10);
  const k = m[4].split("|");
  function e(x) {
    return (x < a ? "" : e(Math.floor(x / a))) + ((x = x % a) > 35 ? String.fromCharCode(x + 29) : x.toString(36));
  }
  let result = p;
  for (let i = c - 1; i >= 0; i--) {
    if (k[i]) {
      const token = e(i);
      result = result.replace(new RegExp("\\b" + token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "g"), k[i]);
    }
  }
  return result;
}

async function resolveWatchUrl(watchPageUrl) {
  const url = watchPageUrl.startsWith("http")
    ? watchPageUrl
    : `${BASE}${watchPageUrl.startsWith("/") ? "" : "/"}${watchPageUrl}`;
  const { status, body } = await getText(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
      Referer: `${BASE}/`,
      Accept: "text/html,application/xhtml+xml,*/*",
    },
    timeout: TIMEOUT_MS,
  });
  if (status !== 200 || !body) return "";
  const unpacked = unpackPacked(body);
  if (!unpacked) return "";
  const hlsMatch = unpacked.match(/https?:\/\/[^"'\s]+?\.m3u8[^"'\s]*/i);
  if (hlsMatch) return hlsMatch[0];
  const mp4Match = unpacked.match(/https?:\/\/[^"'\s]+?\.mp4[^"'\s]*/i);
  if (mp4Match) return mp4Match[0];
  return "";
}

async function resolvePlaydrive(watchPageUrl) {
  const url = watchPageUrl.startsWith("http")
    ? watchPageUrl
    : `${BASE}${watchPageUrl.startsWith("/") ? "" : "/"}${watchPageUrl}`;
  const { status, body } = await getText(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
      Referer: `${BASE}/`,
      Accept: "text/html,application/xhtml+xml,*/*",
    },
    timeout: TIMEOUT_MS,
  });
  if (status !== 200 || !body) return "";

  const sealKeyMatch = body.match(/window\.__PA_SEAL_KEY__\s*=\s*"([^"]+)"/);
  const sealKey = sealKeyMatch ? sealKeyMatch[1] : "pa4u-stream-seal-v1";

  const playMatch = body.match(/window\.__PA_PLAY__\s*=\s*(\{[\s\S]*?\});/);
  if (!playMatch) return "";
  let play;
  try {
    play = JSON.parse(playMatch[1]);
  } catch {
    return "";
  }

  const streams = Array.isArray(play.streams) ? play.streams : [];
  const stream = streams.length ? streams[0] : {};
  const sealed =
    stream.m3u8_url ||
    (play.item && (play.item.video_url || play.item.m3u8_url)) ||
    "";
  if (!sealed) return "";
  if (!sealed.startsWith("pa!~")) return sealed;

  const raw = sealed.slice(4);
  let data;
  try {
    data = Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  } catch {
    return "";
  }
  const out = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i++) {
    out[i] = data[i] ^ sealKey.charCodeAt(i % sealKey.length);
  }
  const unsealed = out.toString("utf8");
  if (!/^https?:\/\//i.test(unsealed)) return "";
  return unsealed;
}

function extractReurl(html) {
  const m = html.match(/var\s+reurl\s*=\s*"([^"]+)"/);
  if (!m) return null;
  try {
    const url = m[1];
    const rParam = new URL(url).searchParams.get("r");
    if (rParam) return Buffer.from(rParam, "base64").toString();
    return url;
  } catch {
    return null;
  }
}

async function resolveInterstitial(startUrl, depth = 0) {
  if (depth > 8) return null;
  if (!/^https?:\/\//i.test(startUrl)) return null;
  try {
    const u = new URL(startUrl);
    const link = u.searchParams.get("link");
    if (link && /^https?:\/\//i.test(link)) return link;
  } catch {}
  if (/r2\.dev|\.mp4(\?|$)|\.m3u8(\?|$)/i.test(startUrl)) return startUrl;

  const { status, body, headers } = await getText(startUrl, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
      Accept: "text/html,*/*",
    },
    timeout: TIMEOUT_MS,
  });
  if (status >= 300 && status < 400 && headers && headers.location) {
    return resolveInterstitial(headers.location, depth + 1);
  }
  const reurl = extractReurl(body || "");
  if (reurl) return resolveInterstitial(reurl, depth + 1);
  const meta = (body || "").match(/http-equiv=["']refresh["'][^>]*content=["'][^;]*;\s*url=([^"']+)/i);
  if (meta) return resolveInterstitial(meta[1], depth + 1);
  const loc = (body || "").match(/location\.(?:replace|href)\s*=\s*["']([^"']+)["']/);
  if (loc) return resolveInterstitial(loc[1], depth + 1);
  return null;
}

async function resolveHdhub4u({ tmdb, type = "movie", season, episode, title, year } = {}) {
  if (!title) return null;

  const results = await search(title, year);
  const match = pickBestResult(results, { title, year });
  if (!match) return null;

  const $post = await fetchHtml(match.url);
  if (!$post) return null;

  // TV series: resolve the requested episode via download links (hubcdn.club
  // interstitials -> direct r2.dev file).
  if (type === "tv") {
    const raw = await getText(match.url, { headers: HEADERS, timeout: TIMEOUT_MS });
    const body = raw.body || "";
    const parts = body.split(/EPiSODE\s*(\d+)/i);
    const wantedEp = Number(episode) > 0 ? Number(episode) : 1;
    let chosen = null;
    for (let i = 1; i < parts.length; i += 2) {
      const num = Number(parts[i]);
      if (num !== wantedEp) continue;
      const content = parts[i + 1] || "";
      const links = content.match(/https:\/\/hubcdn\.club\/file\/[A-Za-z0-9]+/g) || [];
      if (links.length) {
        chosen = links[links.length - 1];
        break;
      }
    }
    if (!chosen && parts.length > 2) {
      const content = parts[2] || "";
      const links = content.match(/https:\/\/hubcdn\.club\/file\/[A-Za-z0-9]+/g) || [];
      chosen = links.length ? links[links.length - 1] : null;
    }
    if (!chosen) return null;

    const streamUrl = await resolveInterstitial(chosen);
    if (!streamUrl) return null;

    const isHls = /\.m3u8(\?|$)/i.test(streamUrl);
    return {
      source: "hdhub4u",
      server: "HDHub4u",
      title: match.title,
      type: isHls ? "hls" : "mp4",
      streamUrl,
      streams: [],
      candidates: [{ url: streamUrl, type: isHls ? "hls" : "mp4", verified: true }],
      referer: chosen,
      captions: [],
      captionsUrl: "",
      forceProxy: false,
      requireReferer: false,
    };
  }

  // Movie: collect every WATCH ONLINE / player link and try them in order.
  const watchLinks = [];
  $post("a").each((_, el) => {
    const $a = $post(el);
    const text = $a.text().trim().toLowerCase();
    const hrefRaw = $a.attr("href") || "";
    if (!hrefRaw) return;
    const href = hrefRaw.startsWith("http")
      ? hrefRaw
      : hrefRaw.startsWith("/")
      ? `${BASE}${hrefRaw}`
      : `${BASE}/${hrefRaw}`;
    const isCandidate =
      /watch\s*online|watch\s*onli/i.test(text) ||
      /hdstream4u|stream4u|playdrive/i.test(href);
    if (isCandidate && !watchLinks.includes(href)) watchLinks.push(href);
  });
  watchLinks.sort((a, b) => {
    const score = (u) =>
      /hdstream4u|stream4u/i.test(u) ? 0 : /playdrive/i.test(u) ? 1 : 2;
    return score(a) - score(b);
  });

  let streamUrl = "";
  let watchUrl = "";
  let requireReferer = false;
  for (const link of watchLinks) {
    let resolved = "";
    if (/playdrive/i.test(link)) {
      resolved = await resolvePlaydrive(link);
    } else {
      resolved = await resolveWatchUrl(link);
    }
    if (resolved) {
      streamUrl = resolved;
      watchUrl = link;
      requireReferer = /playdrive/i.test(link);
      break;
    }
  }
  if (!streamUrl) return null;

  const isHls = /\.m3u8(\?|$)/i.test(streamUrl);

  return {
    source: "hdhub4u",
    server: "HDHub4u",
    title: match.title,
    type: isHls ? "hls" : "mp4",
    streamUrl,
    streams: [],
    candidates: [{ url: streamUrl, type: isHls ? "hls" : "mp4", verified: true }],
    referer: requireReferer ? new URL(watchUrl).origin + "/" : watchUrl,
    captions: [],
    captionsUrl: "",
    forceProxy: false,
    requireReferer,
  };
}

module.exports = { resolveHdhub4u, resolvePlaydrive, HDHUB4U_BASE: BASE };
