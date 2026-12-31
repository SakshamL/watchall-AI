/**
 * Vidly adapter.
 *
 * Vidly (vidly.pro) is a Next.js embed site whose watch pages embed a signed
 * per-title token in the server-rendered HTML:
 *
 *   GET /movie/{tmdb}                       -> HTML with \"token\":\"<prefix>.<secret>\"
 *   GET /tv/{tmdb}/{season}/{episode}       -> same, per episode
 *
 * The player then asks its source API for streams, optionally choosing one of
 * the listed providers:
 *
 *   GET /api/sources?kind=movie|tv&provider=<id>&t=<token>&tmdb=<id>[&s=&e=]
 *
 * The response body is a `v1.<base64url>` blob: a 12-byte header plus a small
 * custom keystream XOR. The decryption routine below mirrors the site's own
 * bundle so it stays in sync with the payload format. The decoded JSON is
 * `{ provider, servers, streams }`.
 *
 * Streams on the default provider (Edge) and most alternates require
 * `Referer: https://vidly.pro/` and `Origin: https://vidly.pro`; browsers cannot
 * spoof that header, so those streams go through our signed playback proxy.
 * Prism streams are the exception (they 429 when a referer is sent) and are
 * skipped whenever proxy-compatible streams exist. No-referer streams are
 * returned with `requireReferer: false` so the CORS probe can allow direct
 * playback whenever the CDN permits it.
 */

const { getText, UA } = require("./http.cjs");

const BASE = (process.env.VIDLY_BASE || "https://vidly.pro").replace(/\/$/, "");
const TIMEOUT_MS = Number(process.env.VIDLY_TIMEOUT_MS) || 9000;
const FALLBACK_MS = Number(process.env.VIDLY_FALLBACK_MS) || 2500;
const MANIFEST_MS = Number(process.env.VIDLY_MANIFEST_MS) || 2500;
const FALLBACKS_ENABLED = !/^(0|false|off|no)$/i.test(
  String(process.env.VIDLY_FALLBACKS || "1").trim()
);
const TOKEN_PATTERN = /\\"token\\":\\"([^\\"]+)\\"/;
const KEYSTREAM = "vY7#qL2!mZ9@wK4$";

function decodeBase64Url(value) {
  const normalized = String(value || "")
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  const padded = normalized.padEnd(4 * Math.ceil(normalized.length / 4), "=");
  return new Uint8Array(Buffer.from(padded, "base64"));
}

/**
 * Mirror of the site's `tj()` payload decoder. `body` is `v1.<base64url>` and
 * decrypts to JSON text.
 */
function decodeVidlyPayload(body) {
  const text = String(body || "");
  if (!text.startsWith("v1.")) throw new Error("Vidly payload is not v1");

  const raw = decodeBase64Url(text.slice(3));
  if (raw.length < 13) throw new Error("Vidly payload is too short");

  const header = raw.subarray(0, 12);
  const data = raw.slice(12);

  const states = [];
  for (let round = 0; round < 4; round += 1) {
    let state = (0x811c9dc5 ^ (0x9e3779b9 * round)) >>> 0;
    for (let i = 0; i < KEYSTREAM.length; i += 1) {
      state = Math.imul(state ^ KEYSTREAM.charCodeAt(i), 0x1000193) >>> 0;
    }
    for (let i = 0; i < header.length; i += 1) {
      state = Math.imul(state ^ header[i], 0x1000193) >>> 0;
    }
    states.push(state);
  }

  let [a0, a1, a2, a3] = states;
  let stream = 0;
  for (let i = 0; i < data.length; i += 1) {
    if ((3 & i) === 0) {
      a2 >>>= 0;
      a3 >>>= 0;
      const sum = ((a0 >>> 0) + (a1 >>> 0)) | 0;
      a0 = a1 ^ (a1 >>> 9);
      a1 = (a2 + (a2 << 3)) | 0;
      a3 = (a3 + 1) | 0;
      const next = (sum + a3) | 0;
      a2 = (((a2 << 21) | (a2 >>> 11)) + next) | 0;
      stream = next >>> 0;
    }
    data[i] ^= (stream >>> ((3 & i) * 8)) & 255;
  }

  return JSON.parse(Buffer.from(data).toString("utf8"));
}

function normalizeQuality(value, url) {
  const text = `${value || ""} ${url || ""}`;
  if (/4k|2160|uhd/i.test(text)) return 2160;
  const match = text.match(/(1440|1080|720|480|360|240)p?/i);
  if (match) return Number(match[1]);
  return 0;
}

function sourceType(type, url) {
  const t = String(type || "").toLowerCase();
  if (t === "hls" || /\.m3u8(\?|$)/i.test(url || "")) return "hls";
  if (t === "mp4" || /\.mp4(\?|$)/i.test(url || "")) return "mp4";
  if (t === "dash") return "dash";
  return "";
}

function pagePathFor({ tmdb, type, season, episode }) {
  if (type === "tv") {
    return `/tv/${tmdb}/${Number(season) || 1}/${Number(episode) || 1}`;
  }
  return `/movie/${tmdb}`;
}

async function fetchPageToken(path) {
  const response = await getText(`${BASE}${path}`, {
    headers: {
      "User-Agent": UA,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    },
    timeout: TIMEOUT_MS,
  });
  if (response.status !== 200) return "";
  const match = String(response.body || "").match(TOKEN_PATTERN);
  return match ? match[1] : "";
}

async function fetchSources(path, token, query, provider, timeout) {
  const params = new URLSearchParams({
    kind: query.kind,
    provider: provider || "",
    t: token,
    tmdb: String(query.tmdb),
  });
  if (query.kind === "tv") {
    params.set("s", String(query.season));
    params.set("e", String(query.episode));
  }

  const url = `${BASE}/api/sources?${params.toString()}`;
  const headers = {
    "User-Agent": UA,
    Referer: `${BASE}${path}`,
    Origin: BASE,
    Accept: "application/json, text/plain, */*",
  };

  let response = await getText(url, { headers, timeout: timeout || TIMEOUT_MS });
  // The API occasionally answers 503 under load; one quick retry is enough.
  if (response.status === 503) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    response = await getText(url, { headers, timeout: timeout || TIMEOUT_MS });
  }
  if (response.status !== 200 || !response.body) return null;
  try {
    return decodeVidlyPayload(response.body);
  } catch {
    return null;
  }
}

const LANGUAGE_PATTERNS = [
  ["hi", /\b(?:hi|hin|hindi)\b/i],
  ["en", /\b(?:en|eng|english)\b/i],
];

function detectLanguages(value, target = new Set()) {
  if (!value) return target;
  const text = Array.isArray(value) ? value.join(" ") : String(value);
  for (const [code, pattern] of LANGUAGE_PATTERNS) {
    if (pattern.test(text)) target.add(code);
  }
  return target;
}

function languageRank(languages) {
  const hasHindi = languages && languages.has("hi");
  const hasEnglish = languages && languages.has("en");
  if (hasHindi && hasEnglish) return 3;
  if (hasHindi) return 2;
  if (hasEnglish) return 1;
  return 0;
}

function playlistAudioLanguages(body) {
  const languages = new Set();
  if (!body) return languages;
  for (const line of String(body).split(/\r?\n/)) {
    if (!/^#EXT-X-MEDIA:/i.test(line) || !/TYPE=AUDIO/i.test(line)) continue;
    const attr = (name) => {
      const match = line.match(new RegExp(`${name}="([^"]*)"`, "i"));
      return match ? match[1] : "";
    };
    detectLanguages(attr("LANGUAGE"), languages);
    detectLanguages(attr("NAME"), languages);
  }
  return languages;
}

async function probeStreamLanguages(entry) {
  if (!entry || entry.type !== "hls") return;
  if (entry.languages.has("hi") && entry.languages.has("en")) return;
  try {
    const headers = { "User-Agent": UA };
    if (!entry.noReferer) {
      headers.Referer = `${BASE}/`;
      headers.Origin = BASE;
    }
    const response = await getText(entry.url, { headers, timeout: MANIFEST_MS });
    if (response.status !== 200) return;
    for (const code of playlistAudioLanguages(response.body)) {
      entry.languages.add(code);
    }
  } catch {
    // Keep whatever language metadata the provider returned.
  }
}

function orderStreams(streams) {
  const list = Array.isArray(streams) ? streams.slice() : [];
  return [
    ...list.filter((stream) => stream && !stream.manualOnly),
    ...list.filter((stream) => stream && stream.manualOnly),
  ];
}

function subtitleTracks(streams) {
  const tracks = [];
  const seen = new Set();
  for (const stream of streams) {
    const subs = Array.isArray(stream.subtitles) ? stream.subtitles : [];
    for (const sub of subs) {
      const url = String((sub && sub.url) || "").trim();
      if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
      seen.add(url);
      const language = String(sub.language || sub.lang || sub.label || "").trim();
      tracks.push({
        url,
        label: String(sub.label || language || "Subtitles").trim(),
        language,
      });
    }
    if (tracks.length) break;
  }
  return tracks;
}

function collectStreams(data, providerLabel) {
  const streams = orderStreams(data && data.streams);
  const provider = (data && data.provider) || {};
  const label = String(provider.label || providerLabel || "").trim();
  const entries = [];
  const rawStreams = [];

  for (const stream of streams) {
    const url = String((stream && stream.url) || "").trim();
    if (!/^https?:\/\//i.test(url)) continue;
    const kind = sourceType(stream.type, url);
    if (!kind) continue;
    const qualities = Array.isArray(stream.qualities) ? stream.qualities : [];
    const topQuality =
      normalizeQuality(stream.quality, url) ||
      qualities.reduce((max, item) => Math.max(max, normalizeQuality(item, "")), 0);
    const languages = new Set();
    detectLanguages(stream.language, languages);
    detectLanguages(stream.label, languages);
    entries.push({
      url,
      type: kind,
      quality: topQuality,
      verified: true,
      name: String(stream.label || label || "Vidly").trim(),
      language: String(stream.language || "").trim(),
      // Prism uses no-referrer playback: its CDN answers 429 when a Referer is
      // attached. Signed playback URLs omit `r` for these entries.
      noReferer: !!stream.noReferrer,
      languages,
    });
    // Keep every stream here so subtitles can be read from whichever provider
    // ends up selected (including no-referer Prism streams).
    rawStreams.push(stream);
  }

  return { label, entries, rawStreams };
}

function rankGroup(group) {
  const union = new Set();
  for (const entry of group.entries) {
    for (const code of entry.languages) union.add(code);
  }
  return languageRank(union);
}

async function resolveVidly({ tmdb, type = "movie", season, episode } = {}) {
  if (!/^\d{1,10}$/.test(String(tmdb || ""))) return null;

  const kind = type === "tv" ? "tv" : "movie";
  const pagePath = pagePathFor({ tmdb, type: kind, season, episode });
  const token = await fetchPageToken(pagePath);
  if (!token) return null;

  const query = {
    kind,
    tmdb: Number(tmdb),
    season: Number(season) || 1,
    episode: Number(episode) || 1,
  };

  const primary = await fetchSources(pagePath, token, query, "", TIMEOUT_MS);
  if (!primary) return null;

  const groups = [];
  const primaryGroup = collectStreams(primary, "Vidly");
  if (primaryGroup.entries.length) groups.push(primaryGroup);
  // Probe the default provider while the backup providers are downloading.
  const primaryProbes = Promise.all(
    primaryGroup.entries.map((entry) => probeStreamLanguages(entry))
  );

  // Collect the site's own backup providers in parallel so the player can
  // fail over between servers just like the embed does. Kept short: the default
  // provider is already usable and alternates only enrich the fallback list.
  const primaryId = String((primary.provider && primary.provider.id) || "");
  const servers = Array.isArray(primary.servers) ? primary.servers : [];
  let backupSlots = [];
  if (FALLBACKS_ENABLED && FALLBACK_MS > 0 && servers.length) {
    const backups = servers
      .map((server) => String((server && server.id) || ""))
      .filter((id) => id && id !== primaryId);
    if (backups.length) {
      const slots = new Array(backups.length).fill(null);
      const tasks = backups.map((providerId, index) =>
        fetchSources(pagePath, token, query, providerId, FALLBACK_MS)
          .then((data) => {
            if (!data) return;
            const serverLabel =
              (servers.find((server) => String(server.id) === backups[index]) || {}).label ||
              backups[index];
            const group = collectStreams(data, serverLabel);
            if (!group.entries.length) return;
            // Probe each provider's HLS masters as soon as it arrives so the
            // manifest fetches overlap the backup API wait.
            slots[index] = {
              group,
              ready: Promise.all(
                group.entries.map((entry) => probeStreamLanguages(entry))
              ),
            };
          })
          .catch(() => {})
      );

      await Promise.race([
        Promise.allSettled(tasks),
        new Promise((resolve) => setTimeout(resolve, FALLBACK_MS)),
      ]);
      backupSlots = slots.filter(Boolean);
    }
  }

  // HLS masters carry the real audio-track list (e.g. Edge exposes only
  // Gujarati/Kannada/... for some titles). Probe every candidate so the
  // server that actually has Hindi/English audio can be promoted.
  await Promise.all([primaryProbes, ...backupSlots.map((slot) => slot.ready)]);
  const backupGroups = backupSlots.map((slot) => slot.group);
  groups.push(...backupGroups);
  if (!groups.length) return null;

  // Rank servers (providers) by their combined audio languages:
  // Hindi+English > Hindi only > English only > neither. Equal ranks keep the
  // site's original server order, so the default provider still wins whenever
  // it meets the best available criteria.
  const orderedGroups = groups
    .map((group, index) => ({ group, index, rank: rankGroup(group) }))
    .sort((a, b) => b.rank - a.rank || a.index - b.index)
    .map((item) => item.group);

  // Within a provider, prefer the stream that carries the best audio set
  // (relevant for providers that expose one file per language, like Prism).
  const candidates = [];
  for (const group of orderedGroups) {
    const orderedEntries = group.entries
      .map((entry, index) => ({
        entry,
        index,
        rank: languageRank(entry.languages),
      }))
      .sort((a, b) => b.rank - a.rank || a.index - b.index)
      .map((item) => item.entry);
    candidates.push(...orderedEntries);
  }

  // De-dupe while keeping the promoted provider order.
  const unique = [];
  const seen = new Set();
  for (const candidate of candidates) {
    if (seen.has(candidate.url)) continue;
    seen.add(candidate.url);
    unique.push(candidate);
  }

  const top = unique[0];
  const selectedGroup = orderedGroups[0];
  const captions = subtitleTracks(selectedGroup.rawStreams);

  // Providers like Prism expose one MP4 file per resolution instead of an
  // adaptive HLS ladder. Return the selected language's other resolutions in
  // `streams` so the player's quality menu can switch between them without
  // mixing in other audio languages.
  const languageKey = (entry) => [...entry.languages].sort().join(",");
  const selectedLanguageKey = languageKey(top);
  const qualityStreams =
    top.type === "mp4"
      ? selectedGroup.entries
          .filter(
            (entry) =>
              entry.type === "mp4" && languageKey(entry) === selectedLanguageKey
          )
          .map((entry) => ({
            url: entry.url,
            type: entry.type,
            quality: entry.quality,
            verified: true,
            ...(entry.noReferer ? { noReferer: true } : {}),
          }))
      : [];

  return {
    source: "vidly",
    server: "Vidly",
    type: top.type,
    streamUrl: top.url,
    streams: qualityStreams.length > 1 ? qualityStreams : [],
    candidates: unique.map((candidate) => ({
      url: candidate.url,
      type: candidate.type,
      quality: candidate.quality,
      verified: true,
      ...(candidate.noReferer ? { noReferer: true } : {}),
    })),
    referer: `${BASE}/`,
    captions,
    captionsUrl: "",
    forceProxy: false,
    // No-referer streams (e.g. Prism) must not be forced through the proxy:
    // `applyCorsDecision` probes them and lets CORS-open CDNs play directly.
    requireReferer: !top.noReferer,
    primaryNoReferer: !!top.noReferer,
    sourceInfo: unique.map((candidate) => ({
      name: candidate.name,
      language: candidate.language,
    })),
  };
}

module.exports = {
  resolveVidly,
  decodeVidlyPayload,
  VIDLY_BASE: BASE,
};
