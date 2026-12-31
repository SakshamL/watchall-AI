/**
 * 4KHDHub adapter (quality fallback).
 *
 * 4KHDHub is a scraped index, not an API: search → post → HubCloud → file host.
 * It is slower than NetMirror (3–8 s) but often has a real 1080p H.264 file, so
 * it sits after the fast sources in the chain and never blocks them.
 */

const cheerio = require("cheerio");
const { getText, qualityFromLabel, qualityFromUrl } = require("./http.cjs");

const BASE = (process.env.KHDHUB_BASE || "https://4khdhub.fans").replace(/\/$/, "");
const TIMEOUT_MS = Number(process.env.KHDHUB_TIMEOUT_MS) || 9000;
const HEADERS = {
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  Referer: `${BASE}/`,
};

function base64Decode(str) {
  try {
    return Buffer.from(String(str || ""), "base64").toString("utf8");
  } catch {
    return "";
  }
}

function rot13(str) {
  return String(str || "").replace(/[A-Za-z]/g, (c) => {
    const code = c.charCodeAt(0);
    if (code >= 65 && code <= 90) return String.fromCharCode(((code - 65 + 13) % 26) + 65);
    return String.fromCharCode(((code - 97 + 13) % 26) + 97);
  });
}

async function getRedirectLinks(url) {
  try {
    const { status, body } = await getText(url, { headers: HEADERS, timeout: TIMEOUT_MS });
    if (status !== 200 || !body) return "";
    const regex = /s\('o','([A-Za-z0-9+/=]+)'|ck\('_wp_http_\d+','([^']+)'/g;
    let combined = "";
    let m;
    while ((m = regex.exec(body)) !== null) {
      combined += m[1] || m[2] || "";
    }
    if (!combined) return "";
    try {
      const decoded = base64Decode(rot13(base64Decode(base64Decode(combined))));
      const json = JSON.parse(decoded);
      const encodedurl = base64Decode(json.o || "").trim();
      if (encodedurl) return encodedurl;
      const wphttp1 = String(json.blog_url || "").trim();
      const data = base64Decode(json.data || "").trim();
      if (wphttp1 && data) {
        const { body: txt } = await getText(`${wphttp1}?re=${data}`, { headers: HEADERS, timeout: TIMEOUT_MS });
        return String(txt || "").trim();
      }
      return "";
    } catch (e) {
      return "";
    }
  } catch (e) {
    return "";
  }
}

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
        const wantedWords = wanted.split(" ").filter((word) => word.length > 2);
        const hits = wantedWords.filter((word) => candidate.includes(word)).length;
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
  const $ = await fetchHtml(`${BASE}/?s=${encodeURIComponent(`${title} ${year || ""}`.trim())}`);
  if (!$) return [];

  const results = [];
  $("div.card-grid a").each((_, element) => {
    const card = $(element);
    const label = card.find("h3").text().trim();
    const href = card.attr("href");
    if (!label || !href) return;
    const meta = card.find(".movie-card-meta").text().trim();
    results.push({
      title: label,
      year: yearOf(meta) || yearOf(label),
      url: href.startsWith("http") ? href : `${BASE}${href.startsWith("/") ? "" : "/"}${href}`,
    });
  });

  return results;
}

function downloadLinksFromPost($, { type, season, episode }) {
  if (type !== "tv") {
    return $('a[href*="hubcloud"], a[href*="hubdrive"], div.download-item a')
      .map((_, element) => $(element).attr("href"))
      .get()
      .filter(Boolean);
  }

  const wantedSeason = Number(season) || 1;
  const wantedEpisode = Number(episode) || 1;
  const links = [];

  $("div.season-item").each((_, seasonElement) => {
    const $season = $(seasonElement);
    const seasonText = $season.find("div.episode-number").text();
    const seasonMatch = seasonText.match(/S?([1-9][0-9]*)/);
    const seasonNumber = seasonMatch ? Number(seasonMatch[1]) : null;
    if (seasonNumber !== wantedSeason) return;

    $season.find("div.episode-download-item").each((__, episodeElement) => {
      const $episode = $(episodeElement);
      const episodeText = $episode.find("span.badge-psa").text();
      const episodeMatch = episodeText.match(/Episode-?0*([1-9][0-9]*)/i);
      const episodeNumber = episodeMatch ? Number(episodeMatch[1]) : null;
      if (episodeNumber !== wantedEpisode) return;

      $episode
        .find("a")
        .each((___, anchor) => {
          const href = $(anchor).attr("href");
          if (href) links.push(href);
        });
    });
  });

  if (links.length) return links;

  // Some series pages do not expose per-episode blocks; fall back to the page.
  return $('a[href*="hubcloud"], a[href*="hubdrive"]')
    .map((_, element) => $(element).attr("href"))
    .get()
    .filter(Boolean);
}

async function hubCloudPageUrl(link) {
  if (/hubcloud\.php/i.test(link)) return link;

  const redirected = await getRedirectLinks(link);
  if (redirected && /hubcloud/i.test(redirected)) {
    return redirected.startsWith("http") ? redirected : new URL(redirected, link).toString();
  }

  const $ = await fetchHtml(link);
  if (!$) return "";

  const direct = $("#download").attr("href");
  if (direct) {
    return direct.startsWith("http") ? direct : new URL(direct, link).toString();
  }

  const alternate = $('a[href*="hubcloud.php"]').first().attr("href");
  return alternate ? new URL(alternate, link).toString() : "";
}

async function resolveHubCloud(link) {
  const pageUrl = await hubCloudPageUrl(link);
  if (!pageUrl) return [];

  const $ = await fetchHtml(pageUrl);
  if (!$) return [];
  const quality = qualityFromLabel($("div.card-header").text()) || 1080;
  const streams = [];

  $("div.card-body h2 a.btn").each((_, element) => {
    const button = $(element);
    const label = button.text().trim();
    const href = button.attr("href");
    if (!href || !/^https?:\/\//i.test(href)) return;
    if (/pixeldra/i.test(href)) return; // needs a separate API hop
    if (!/FSL Server|Download File|S3 Server|BuzzServer/i.test(label)) return;

    const headers = /r2\.dev$/i.test(new URL(href).hostname)
      ? { Referer: `${BASE}/`, Origin: BASE }
      : {};

    streams.push({
      url: href,
      type: "mp4",
      quality: qualityFromUrl(href) || quality,
      label,
      headers,
    });
  });

  return streams;
}

async function resolveKhdHub({ tmdb, type = "movie", season, episode, title, year } = {}) {
  if (!title) return null;

  const results = await search(title, year);
  const match = pickBestResult(results, { title, year });
  if (!match) return null;

  const $post = await fetchHtml(match.url);
  if (!$post) return null;

  const links = downloadLinksFromPost($post, { type, season, episode });
  if (!links.length) return null;

  // Resolve the first two HubCloud entries; they are usually different qualities.
  const batches = await Promise.all(
    links.slice(0, 2).map((link) => resolveHubCloud(link).catch(() => []))
  );
  const streams = batches.flat().filter((stream) => stream && stream.url);
  if (!streams.length) return null;

  streams.sort((a, b) => b.quality - a.quality);
  const best = streams[0];

  return {
    source: "khdhub",
    server: "4KHDHub",
    title: match.title,
    type: "mp4",
    streamUrl: best.url,
    referer: best.headers?.Referer || `${BASE}/`,
    streams: streams.map((stream) => ({
      url: stream.url,
      type: "mp4",
      quality: stream.quality,
      headers: stream.headers,
    })),
    candidates: streams.map((stream) => ({
      url: stream.url,
      type: "mp4",
      quality: stream.quality,
      verified: true,
    })),
    captions: [],
    captionsUrl: "",
    forceProxy: false,
  };
}

module.exports = { resolveKhdHub, KHDHUB_BASE: BASE };
