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

const { getText, request, UA } = require("./http.cjs");
const { resolveHdhub4u } = require("./hdhub4u.cjs");
const { resolveVidRock } = require("./vidrock.cjs");
const { resolveMovy } = require("./movy.cjs");

const BASE = (process.env.VIDLY_BASE || "https://vidly.pro").replace(/\/$/, "");
const TIMEOUT_MS = Number(process.env.VIDLY_TIMEOUT_MS) || 9000;
const FALLBACK_MS = Number(process.env.VIDLY_FALLBACK_MS) || 5500;
const MANIFEST_MS = Number(process.env.VIDLY_MANIFEST_MS) || 2500;
const PROVIDER_FALLBACK_MS =
  Number(process.env.VIDLY_PROVIDER_FALLBACK_MS) || 10000;
const EDGE_FALLBACK_WAIT_MS =
  Number(process.env.VIDLY_EDGE_WAIT_MS) || 9000;
const FALLBACKS_ENABLED = !/^(0|false|off|no)$/i.test(
  String(process.env.VIDLY_FALLBACKS || "1").trim()
);
const PROVIDER_FALLBACKS_ENABLED = !/^(0|false|off|no)$/i.test(
  String(process.env.VIDLY_PROVIDER_FALLBACKS || "1").trim()
);
const TOKEN_PATTERN = /\\"token\\":\\"([^\\"]+)\\"/;
const KEYSTREAM = "vY7#qL2!mZ9@wK4$";

// Vidly's default "Edge" provider serves HLS from api.rousav.tech. Its path
// includes a two-digit shard (`/d/01/...`) assigned per title, which the site's
// source API normally tells us. When that API is blocked (for example from
// datacenter IPs), we can still reach the CDN directly and find the shard by
// probing the small two-digit range. Keep the provider key overridable in case
// Vidly rotates it.
const ROUSAV_ORIGIN = "https://api.rousav.tech";
const ROUSAV_KEY = String(
  process.env.VIDLY_EDGE_KEY || "NQ13J1uS6iGQ3aHpw_OnKh"
).trim();
const ROUSAV_KEY_PATTERN = /^[A-Za-z0-9_-]+$/;
const EDGE_SHARD_MAX = 99;
const EDGE_SCAN_BATCH = 24;
const EDGE_TIMEOUT_MS = Number(process.env.VIDLY_EDGE_TIMEOUT_MS) || 5000;
const EDGE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const edgeShardCache = new Map();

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
  const text = String(value || "");
  if (/4k|2160|uhd/i.test(text)) return 2160;
  const match = text.match(/(1440|1080|720|480|360|240)p?/i);
  if (match) return Number(match[1]);
  if (!url) return 0;
  // Only trust explicit quality path segments in URLs; bare numbers can match
  // unrelated parts such as a TMDB id (e.g. 27205 contains "720").
  const urlText = String(url);
  if (/\/4k\//i.test(urlText)) return 2160;
  const urlMatch =
    urlText.match(/\/(1440|1080|720|480|360|240)p?\//i) ||
    urlText.match(/[\-_](1440|1080|720|480|360|240)p(?:[\-_.\/]|$)/i);
  return urlMatch ? Number(urlMatch[1]) : 0;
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

async function fetchPageToken(path, diag) {
  try {
    const response = await getText(`${BASE}${path}`, {
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
      timeout: TIMEOUT_MS,
    });
    const body = String(response.body || "");
    const match = body.match(TOKEN_PATTERN);
    if (diag) {
      diag.push({
        step: "page",
        status: response.status,
        bytes: body.length,
        cfCache: response.headers?.["cf-cache-status"] || "",
        server: response.headers?.server || "",
        token: !!match,
      });
    }
    if (response.status !== 200) return "";
    return match ? match[1] : "";
  } catch (error) {
    if (diag) {
      diag.push({ step: "page", error: String(error?.message || error).slice(0, 160) });
    }
    throw error;
  }
}

async function fetchSources(path, token, query, provider, timeout, diag) {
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

  const queryString = params.toString();
  const url = `${BASE}/api/sources?${queryString}`;
  const headers = {
    "User-Agent": UA,
    Referer: `${BASE}${path}`,
    Origin: BASE,
    Accept: "application/json, text/plain, */*",
  };
  const attempts = [{ label: "default", url, headers }];
  if (/^https:\/\/vidly\.pro$/i.test(BASE)) {
    const browserHeaders = {
      ...headers,
      "Sec-Fetch-Site": "same-origin",
      "Sec-Fetch-Mode": "cors",
      "Sec-Fetch-Dest": "empty",
      "Accept-Language": "en-US,en;q=0.9",
    };
    attempts.push({
      label: "browser",
      url,
      headers: browserHeaders,
    });
    attempts.push({
      label: "minimal",
      url,
      headers: { "User-Agent": UA, Accept: "application/json, text/plain, */*" },
    });
    attempts.push({
      label: "www",
      url: `https://www.vidly.pro/api/sources?${queryString}`,
      headers: { ...browserHeaders, Origin: "https://www.vidly.pro" },
    });
  }

  let lastError = null;
  for (const attempt of attempts) {
    try {
      let response = await getText(attempt.url, {
        headers: attempt.headers,
        timeout: timeout || TIMEOUT_MS,
      });
      // The API occasionally answers 503 under load; one quick retry is enough.
      if (response.status === 503) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        response = await getText(attempt.url, {
          headers: attempt.headers,
          timeout: timeout || TIMEOUT_MS,
        });
      }
      if (diag) {
        const bodyText = String(response.body || "");
        diag.push({
          step: "sources",
          attempt: attempt.label,
          provider: provider || "default",
          status: response.status,
          bytes: bodyText.length,
          cfCache: response.headers?.["cf-cache-status"] || "",
          server: response.headers?.server || "",
          contentType: response.headers?.["content-type"] || "",
          cfMitigated: response.headers?.["cf-mitigated"] || "",
          ray: response.headers?.["cf-ray"] || "",
          setCookie: !!response.headers?.["set-cookie"],
          ...(response.status !== 200
            ? { snippet: bodyText.replace(/\s+/g, " ").slice(0, 220) }
            : {}),
        });
      }
      if (response.status !== 200 || !response.body) continue;
      try {
        return decodeVidlyPayload(response.body);
      } catch (error) {
        if (diag) {
          diag.push({
            step: "decode",
            attempt: attempt.label,
            provider: provider || "default",
            error: String(error?.message || error).slice(0, 120),
            sample: String(response.body || "").slice(0, 48),
          });
        }
      }
    } catch (error) {
      lastError = error;
      if (diag) {
        diag.push({
          step: "sources",
          attempt: attempt.label,
          provider: provider || "default",
          error: String(error?.message || error).slice(0, 160),
        });
      }
    }
  }
  if (lastError) throw lastError;
  return null;
}

function edgeHeaders() {
  return {
    "User-Agent": UA,
    Referer: `${BASE}/`,
    Origin: BASE,
    Accept: "*/*",
  };
}

function edgeStreamBase(query, shard) {
  const id = Number(query.tmdb);
  const bucket = String(id % 100).padStart(2, "0");
  const root = `${ROUSAV_ORIGIN}/p/${ROUSAV_KEY}/d/${shard}`;
  if (query.kind === "tv") {
    const season = String(Number(query.season) || 1).padStart(2, "0");
    const episode = String(Number(query.episode) || 1).padStart(2, "0");
    return `${root}/tv/${bucket}/${id}/s${season}/e${episode}/v`;
  }
  return `${root}/movies/${bucket}/${id}/v`;
}

function edgeMainUrl(query, shard) {
  return `${edgeStreamBase(query, shard)}/main/master.m3u8`;
}

function edgeFourKUrl(query, shard) {
  return `${edgeStreamBase(query, shard)}/4k/master.m3u8`;
}

async function headEdge(url) {
  try {
    const response = await request(url, {
      method: "HEAD",
      headers: edgeHeaders(),
      timeout: EDGE_TIMEOUT_MS,
      maxRedirects: 0,
    });
    return response.status;
  } catch {
    return 0;
  }
}

async function discoverEdgeShard(query) {
  if (!ROUSAV_KEY || !ROUSAV_KEY_PATTERN.test(ROUSAV_KEY)) return "";
  const cacheKey = `${query.kind}:${Number(query.tmdb)}`;
  const cached = edgeShardCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    const status = await headEdge(edgeMainUrl(query, cached.shard));
    if (status === 200) return cached.shard;
  }

  for (let start = 1; start <= EDGE_SHARD_MAX; start += EDGE_SCAN_BATCH) {
    const end = Math.min(EDGE_SHARD_MAX, start + EDGE_SCAN_BATCH - 1);
    const hit = await new Promise((resolve) => {
      let pending = end - start + 1;
      for (let value = start; value <= end; value += 1) {
        const shard = String(value).padStart(2, "0");
        headEdge(edgeMainUrl(query, shard)).then((status) => {
          if (status === 200) {
            resolve(shard);
            return;
          }
          pending -= 1;
          if (pending === 0) resolve("");
        });
      }
    });
    if (hit) {
      edgeShardCache.set(cacheKey, {
        shard: hit,
        expiresAt: Date.now() + EDGE_CACHE_TTL_MS,
      });
      return hit;
    }
  }
  return "";
}

async function resolveEdgeFallback({ tmdb, type = "movie", season, episode }) {
  if (!/^\d{1,10}$/.test(String(tmdb || ""))) return null;
  const query = {
    kind: type === "tv" ? "tv" : "movie",
    tmdb: Number(tmdb),
    season: Number(season) || 1,
    episode: Number(episode) || 1,
  };
  const shard = await discoverEdgeShard(query);
  if (!shard) return null;

  const streams = [
    {
      url: edgeMainUrl(query, shard),
      type: "hls",
      quality: "",
      label: "Edge",
    },
  ];
  if ((await headEdge(edgeFourKUrl(query, shard))) === 200) {
    streams.push({
      url: edgeFourKUrl(query, shard),
      type: "hls",
      quality: "4K",
      label: "Edge 4K",
    });
  }

  const group = collectStreams(
    { provider: { id: "orbit", label: "Edge" }, servers: [], streams },
    "Edge"
  );
  return group.entries.length ? group : null;
}

const LANGUAGE_ALIASES = {
  hi: ["hi", "hin", "hindi"],
  en: ["en", "eng", "english"],
  ta: ["ta", "tam", "tamil"],
  te: ["te", "tel", "telugu"],
  ml: ["ml", "mal", "malayalam"],
  kn: ["kn", "kan", "kannada"],
  bn: ["bn", "ben", "bengali"],
  mr: ["mr", "mar", "marathi"],
  gu: ["gu", "guj", "gujarati"],
  pa: ["pa", "pan", "punjabi"],
  ur: ["ur", "urd", "urdu"],
  or: ["or", "ori", "odia", "oriya"],
  as: ["as", "asm", "assamese"],
  ne: ["ne", "nep", "nepali"],
  si: ["si", "sin", "sinhala", "sinhalese"],
  fr: ["fr", "fre", "fra", "french"],
  es: ["es", "spa", "spanish"],
  de: ["de", "ger", "deu", "german"],
  ja: ["ja", "jpn", "japanese"],
  ko: ["ko", "kor", "korean"],
  zh: ["zh", "chi", "zho", "chinese", "mandarin"],
  ar: ["ar", "ara", "arabic"],
  ru: ["ru", "rus", "russian"],
  pt: ["pt", "por", "portuguese"],
  tr: ["tr", "tur", "turkish"],
  id: ["id", "ind", "indonesian"],
  th: ["th", "tha", "thai"],
  vi: ["vi", "vie", "vietnamese"],
};

const LANGUAGE_ALIAS_LOOKUP = new Map();
for (const [code, aliases] of Object.entries(LANGUAGE_ALIASES)) {
  for (const alias of aliases) LANGUAGE_ALIAS_LOOKUP.set(alias, code);
}

function normalizeRequestedLanguage(value) {
  return String(value || "").trim().toLowerCase().split(/[-_]/)[0];
}

function detectLanguages(value, target = new Set()) {
  if (!value) return target;
  const text = Array.isArray(value) ? value.join(" ") : String(value);
  const tokens = text.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  for (const token of tokens) {
    const code = LANGUAGE_ALIAS_LOOKUP.get(token);
    if (code) target.add(code);
  }
  return target;
}

function languageRank(languages, requested = "") {
  const wanted = normalizeRequestedLanguage(requested);
  if (wanted && languages && languages.has(wanted)) return 4;
  const hasHindi = languages && languages.has("hi");
  const hasEnglish = languages && languages.has("en");
  if (hasHindi && hasEnglish) return 3;
  if (hasHindi) return 2;
  if (hasEnglish) return 1;
  return 0;
}

function withTimeout(promise, ms) {
  return Promise.race([
    Promise.resolve(promise),
    new Promise((resolve) => setTimeout(() => resolve(null), ms)),
  ]);
}

// Release names from HDHub4u carry explicit audio tags such as
// "[Hindi DD5.1]" or "[Hindi + English]". Only read bracketed tags and the
// release metadata after the "(YYYY)" marker so titles like "English Vinglish"
// are not mistaken for an English audio tag.
function releaseLanguages(value) {
  const text = String(value || "");
  const languages = new Set();
  if (!text) return languages;
  const brackets = text.match(/\[[^\]]*\]|\([^)]*\)/g) || [];
  for (const part of brackets) detectLanguages(part, languages);
  const yearMatch = text.match(/\(\s*(?:19|20)\d{2}\s*\)/);
  if (yearMatch) {
    const rest = text.slice(yearMatch.index + yearMatch[0].length);
    detectLanguages(rest, languages);
  }
  return languages;
}

function buildHdhub4uGroup(data) {
  if (!data || !data.streamUrl) return null;
  const languages = releaseLanguages(data.title);
  const entries = [];
  const seen = new Set();
  const rawCandidates = [
    { url: data.streamUrl, type: data.type, quality: 0, verified: true },
    ...(Array.isArray(data.candidates) ? data.candidates : []),
  ];
  for (const candidate of rawCandidates) {
    const url = String((candidate && candidate.url) || "").trim();
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    const kind = sourceType(candidate.type, url);
    if (!kind) continue;
    seen.add(url);
    entries.push({
      url,
      type: kind,
      quality: normalizeQuality("", url) || Number(candidate.quality) || 0,
      verified: candidate.verified !== false,
      name: "HDHub4u",
      language: [...languages].join(", "),
      noReferer: false,
      languages,
    });
  }
  if (!entries.length) return null;
  return {
    label: "HDHub4u",
    providerId: "hdhub4u",
    fallback: true,
    entries,
    rawStreams: [],
    referer: data.referer || "",
    requireReferer: !!data.requireReferer,
    primaryNoReferer: false,
    captions: Array.isArray(data.captions) ? data.captions : [],
  };
}

function buildVidRockGroup(data) {
  if (!data) return null;
  const candidates = Array.isArray(data.candidates) ? data.candidates : [];
  const sourceInfo = Array.isArray(data.sourceInfo) ? data.sourceInfo : [];
  const entries = [];
  const seen = new Set();
  candidates.forEach((candidate, index) => {
    const url = String((candidate && candidate.url) || "").trim();
    if (!/^https?:\/\//i.test(url) || seen.has(url)) return;
    const kind = sourceType(candidate.type, url);
    if (!kind) return;
    const info = sourceInfo[index] || {};
    const language = String(info.language || "").trim();
    const languages = new Set();
    detectLanguages(language, languages);
    seen.add(url);
    entries.push({
      url,
      type: kind,
      quality: normalizeQuality("", url) || Number(candidate.quality) || 0,
      verified: candidate.verified !== false,
      name: String(info.name || "VidRock").trim(),
      language,
      noReferer: false,
      languages,
    });
  });
  if (!entries.length) return null;
  return {
    label: "VidRock",
    providerId: "vidrock",
    fallback: true,
    entries,
    rawStreams: [],
    referer: data.referer || `${BASE}/`,
    requireReferer: false,
    primaryNoReferer: false,
    captions: Array.isArray(data.captions) ? data.captions : [],
  };
}

function buildMovyGroup(data) {
  if (!data) return null;
  const candidates = Array.isArray(data.candidates) ? data.candidates : [];
  const entries = [];
  const seen = new Set();
  for (const candidate of candidates) {
    const url = String((candidate && candidate.url) || "").trim();
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    const kind = sourceType(candidate.type, url);
    if (!kind) continue;
    seen.add(url);
    entries.push({
      url,
      type: kind,
      quality: normalizeQuality("", url) || Number(candidate.quality) || 0,
      verified: candidate.verified !== false,
      name: "Movy",
      language: "",
      noReferer: false,
      // Movy's raw API has no language field, so its streams stay at the
      // unknown-language rank and act as a last-resort provider below streams
      // whose audio language is known.
      languages: new Set(),
    });
  }
  if (!entries.length) return null;
  return {
    label: "Movy",
    providerId: "movy",
    fallback: true,
    entries,
    rawStreams: [],
    referer: data.referer || "https://movy.sx/",
    // Movy's manifest returns 403 without its Referer.
    requireReferer: true,
    primaryNoReferer: false,
    captions: Array.isArray(data.captions) ? data.captions : [],
  };
}

async function resolveHdhub4uWithRetry(params, diag) {
  try {
    return await resolveHdhub4u(params);
  } catch (error) {
    if (diag) {
      diag.push({
        step: "providerRetry",
        provider: "hdhub4u",
        error: String(error?.message || error).slice(0, 120),
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
    return resolveHdhub4u(params);
  }
}

async function runProviderFallback(name, task, buildGroup, diag) {
  const started = Date.now();
  try {
    const data = await withTimeout(task(), PROVIDER_FALLBACK_MS);
    const group = data ? buildGroup(data) : null;
    if (diag) {
      diag.push({
        step: "providerFallback",
        provider: name,
        ok: !!group,
        ms: Date.now() - started,
        entries: group?.entries?.length || 0,
        languages: group
          ? [...new Set(group.entries.flatMap((entry) => [...entry.languages]))]
          : [],
      });
    }
    return group;
  } catch (error) {
    if (diag) {
      diag.push({
        step: "providerFallback",
        provider: name,
        ok: false,
        ms: Date.now() - started,
        error: String(error?.message || error).slice(0, 160),
      });
    }
    return null;
  }
}

async function resolveProviderFallbacks({
  tmdb,
  type = "movie",
  season,
  episode,
  title = "",
  year = "",
  diag = null,
}) {
  if (!PROVIDER_FALLBACKS_ENABLED) return [];
  const tasks = [];
  if (title) {
    tasks.push(
      runProviderFallback(
        "hdhub4u",
        () =>
          resolveHdhub4uWithRetry(
            { tmdb, type, season, episode, title, year },
            diag
          ),
        buildHdhub4uGroup,
        diag
      )
    );
  }
  tasks.push(
    runProviderFallback(
      "vidrock",
      () => resolveVidRock({ tmdb, type, season, episode }),
      buildVidRockGroup,
      diag
    )
  );
  tasks.push(
    runProviderFallback(
      "movy",
      () =>
        resolveMovy({
          tmdb,
          type,
          season,
          episode,
          title: title || "",
          year: year || "",
          imdbId: "",
        }),
      buildMovyGroup,
      diag
    )
  );
  const results = await Promise.allSettled(tasks);
  return results
    .map((item) => (item.status === "fulfilled" ? item.value : null))
    .filter(Boolean);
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

function playlistTopQuality(body) {
  let top = 0;
  if (!body) return top;
  for (const line of String(body).split(/\r?\n/)) {
    if (!/^#EXT-X-STREAM-INF:/i.test(line)) continue;
    const match = line.match(/RESOLUTION=\d+x(\d+)/i);
    if (match) top = Math.max(top, Number(match[1]) || 0);
  }
  return top;
}

async function probeStreamLanguages(entry, requestedLanguage = "") {
  if (!entry || entry.type !== "hls") return;
  const wanted = normalizeRequestedLanguage(requestedLanguage);
  const needsProbe =
    !entry.languages.has("hi") ||
    !entry.languages.has("en") ||
    (wanted && !entry.languages.has(wanted));
  const needsQuality = !entry.quality;
  if (!needsProbe && !needsQuality) return;
  try {
    const headers = { "User-Agent": UA };
    if (!entry.noReferer) {
      headers.Referer = `${BASE}/`;
      headers.Origin = BASE;
    }
    const response = await getText(entry.url, { headers, timeout: MANIFEST_MS });
    if (response.status !== 200) return;
    const top = playlistTopQuality(response.body);
    if (top > entry.quality) entry.quality = top;
    if (!needsProbe) return;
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
  const providerId = String(provider.id || "").trim().toLowerCase();
  // Prism's CDN rejects any request that carries a Referer (429), including
  // our own proxy's default header. Mark its streams no-referer so the proxy
  // and native player omit the header for them.
  const noRefererProvider = providerId === "prism" || /\bprism\b/i.test(label);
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
      noReferer: !!stream.noReferrer || noRefererProvider,
      languages,
    });
    // Keep every stream here so subtitles can be read from whichever provider
    // ends up selected (including no-referer Prism streams).
    rawStreams.push(stream);
  }

  return { label, entries, rawStreams };
}

function rankGroup(group, requestedLanguage = "") {
  const union = new Set();
  for (const entry of group.entries) {
    for (const code of entry.languages) union.add(code);
  }
  return languageRank(union, requestedLanguage);
}

async function resolveVidly({
  tmdb,
  type = "movie",
  season,
  episode,
  title = "",
  year = "",
  lang = "",
  originalLang = "",
  diag = null,
} = {}) {
  if (!/^\d{1,10}$/.test(String(tmdb || ""))) return null;
  const requestedLanguage = normalizeRequestedLanguage(lang || originalLang);

  const kind = type === "tv" ? "tv" : "movie";
  const pagePath = pagePathFor({ tmdb, type: kind, season, episode });
  const token = await fetchPageToken(pagePath, diag).catch(() => "");

  const query = {
    kind,
    tmdb: Number(tmdb),
    season: Number(season) || 1,
    episode: Number(episode) || 1,
  };

  const primary = token
    ? await fetchSources(pagePath, token, query, "", TIMEOUT_MS, diag).catch(() => null)
    : null;
  if (diag) {
    diag.push({
      step: "primary",
      found: !!primary,
      provider: primary?.provider?.id || "",
      streams: primary?.streams?.length || 0,
      servers: primary?.servers?.map((s) => s.id) || [],
    });
  }

  const groups = [];
  let primaryProbes = Promise.resolve();
  let backupSlots = [];
  if (primary) {
    const primaryGroup = collectStreams(primary, "Vidly");
    if (primaryGroup.entries.length) {
      groups.push(primaryGroup);
      // Probe the default provider while the backup providers are downloading.
      primaryProbes = Promise.all(
        primaryGroup.entries.map((entry) => probeStreamLanguages(entry, requestedLanguage))
      );
    }

    // Collect the site's own backup providers in parallel so the player can
    // fail over between servers just like the embed does. Kept short: the default
    // provider is already usable and alternates only enrich the fallback list.
    const primaryId = String((primary.provider && primary.provider.id) || "");
    const servers = Array.isArray(primary.servers) ? primary.servers : [];
    if (FALLBACKS_ENABLED && FALLBACK_MS > 0 && servers.length) {
      const backups = servers
        .map((server) => String((server && server.id) || ""))
        .filter((id) => id && id !== primaryId);
      if (backups.length) {
        const slots = new Array(backups.length).fill(null);
        const tasks = backups.map((providerId, index) =>
          fetchSources(pagePath, token, query, providerId, FALLBACK_MS, diag)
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
                  group.entries.map((entry) => probeStreamLanguages(entry, requestedLanguage))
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
  }

  // HLS masters carry the real audio-track list (e.g. Edge exposes only
  // Gujarati/Kannada/... for some titles). Probe every candidate so the
  // server that actually has Hindi/English audio can be promoted.
  await Promise.all([primaryProbes, ...backupSlots.map((slot) => slot.ready)]);
  const backupGroups = backupSlots.map((slot) => slot.group);
  groups.push(...backupGroups);

  const fallbackGroups = [];
  let providerFallbackPromise = null;
  const startProviderFallback = () => {
    if (!PROVIDER_FALLBACKS_ENABLED) return Promise.resolve([]);
    if (!providerFallbackPromise) {
      providerFallbackPromise = resolveProviderFallbacks({
        tmdb,
        type: kind,
        season: query.season,
        episode: query.episode,
        title: String(title || "").trim(),
        year: String(year || "").trim(),
        diag,
      }).catch(() => []);
    }
    return providerFallbackPromise;
  };

  // When Vidly's source API rejects the request (it blocks datacenter IPs at
  // Cloudflare), fall back to Vidly's own Edge CDN and to the working
  // language-aware providers at the same time so the fastest correct audio
  // wins. Edge needs the per-title shard that discoverEdgeShard probes above.
  if (!groups.length) {
    const providerPromise = startProviderFallback();
    const edgePromise = (async () => {
      const edgeGroup = await resolveEdgeFallback({
        tmdb,
        type: kind,
        season: query.season,
        episode: query.episode,
      }).catch(() => null);
      if (diag) {
        diag.push({
          step: "edgeFallback",
          found: !!edgeGroup,
          entries: edgeGroup?.entries?.length || 0,
        });
      }
      if (!edgeGroup) return null;
      await Promise.all(
        edgeGroup.entries.map((entry) =>
          probeStreamLanguages(entry, requestedLanguage)
        )
      );
      return edgeGroup;
    })();
    const [edgeGroup, providerGroups] = await Promise.all([
      withTimeout(edgePromise, EDGE_FALLBACK_WAIT_MS),
      providerPromise,
    ]);
    if (edgeGroup) groups.push(edgeGroup);
    if (Array.isArray(providerGroups)) fallbackGroups.push(...providerGroups);
  } else if (requestedLanguage) {
    // Vidly may answer but only with a language we do not want (for example
    // English-only or an unrelated regional track). Ask the fallback providers
    // whether a stream in the requested language exists.
    const bestRank = groups.reduce(
      (best, group) => Math.max(best, rankGroup(group, requestedLanguage)),
      0
    );
    if (bestRank < 4) {
      const providerGroups = await startProviderFallback();
      if (Array.isArray(providerGroups)) fallbackGroups.push(...providerGroups);
    }
  }

  const allGroups = [...groups, ...fallbackGroups];
  if (!allGroups.length) return null;
  if (diag) {
    diag.push({
      step: "groups",
      requestedLanguage,
      groups: allGroups.map((group) => ({
        label: group.label,
        provider: group.providerId || "vidly",
        fallback: !!group.fallback,
        entries: group.entries.map((entry) => ({
          name: entry.name,
          type: entry.type,
          quality: entry.quality,
          languages: [...entry.languages],
        })),
      })),
    });
  }

  // Never silently serve an unrelated language when the requested original
  // audio (and English) is not offered by any candidate we found. This is what
  // kept some Hindi titles on Vidly playing a Gujarati auto-selected track.
  let usableGroups = allGroups;
  if (requestedLanguage) {
    const knownLanguages = new Set();
    let hasKnownLanguages = false;
    for (const group of allGroups) {
      for (const entry of group.entries) {
        if (!entry.languages || !entry.languages.size) continue;
        hasKnownLanguages = true;
        for (const code of entry.languages) knownLanguages.add(code);
      }
    }
    const hasUsableLanguage =
      knownLanguages.has(requestedLanguage) || knownLanguages.has("en");
    if (hasKnownLanguages && !hasUsableLanguage) return null;
    // Drop providers that only advertise a known unwanted language (e.g. a
    // Gujarati-only Edge track when Hindi was requested) while keeping
    // providers whose language metadata is still unknown.
    usableGroups = allGroups.filter((group) => {
      const union = new Set();
      for (const entry of group.entries) {
        for (const code of entry.languages || []) union.add(code);
      }
      if (!union.size) return true;
      return union.has(requestedLanguage) || union.has("en");
    });
    if (!usableGroups.length) return null;
  }

  // Rank servers (providers) by their combined audio languages: requested
  // original language first, then Hindi+English > Hindi only > English only >
  // neither. Equal ranks keep the site's original server order, so the default
  // provider still wins whenever it meets the best available criteria.
  const orderedGroups = usableGroups
    .map((group, index) => ({
      group,
      index,
      rank: rankGroup(group, requestedLanguage),
    }))
    .sort((a, b) => b.rank - a.rank || a.index - b.index)
    .map((item) => item.group);

  // Within a provider, prefer the stream that carries the requested language
  // (relevant for providers that expose one file per language, like Prism).
  const orderEntries = (group) =>
    group.entries
      .map((entry, index) => ({
        entry,
        index,
        rank: languageRank(entry.languages, requestedLanguage),
      }))
      .sort((a, b) => b.rank - a.rank || a.index - b.index)
      .map((item) => item.entry);

  const selectedGroup = orderedGroups[0];
  const candidates = [];
  if (selectedGroup.fallback) {
    // Fallback providers use their own Referer, so only return candidates
    // from the selected provider (they all share that provider's headers).
    candidates.push(...orderEntries(selectedGroup));
  } else {
    // Keep Vidly's cross-provider failover; all Vidly providers share the
    // same Referer/Origin pair.
    for (const group of orderedGroups) {
      if (group.fallback) continue;
      candidates.push(...orderEntries(group));
    }
  }

  // De-dupe while keeping the promoted provider order.
  const unique = [];
  const seen = new Set();
  for (const candidate of candidates) {
    if (seen.has(candidate.url)) continue;
    seen.add(candidate.url);
    unique.push(candidate);
  }
  if (!unique.length) return null;

  const top = unique[0];
  const captions = selectedGroup.fallback
    ? Array.isArray(selectedGroup.captions)
      ? selectedGroup.captions
      : []
    : subtitleTracks(selectedGroup.rawStreams);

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

  const requireReferer = selectedGroup.fallback
    ? !!selectedGroup.requireReferer
    : !top.noReferer;
  const primaryNoReferer = selectedGroup.fallback
    ? !!selectedGroup.primaryNoReferer
    : !!top.noReferer;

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
    referer: selectedGroup.fallback
      ? selectedGroup.referer || ""
      : `${BASE}/`,
    captions,
    captionsUrl: "",
    forceProxy: false,
    // No-referer streams (e.g. Prism) must not be forced through the proxy:
    // `applyCorsDecision` probes them and lets CORS-open CDNs play directly.
    requireReferer,
    primaryNoReferer,
    sourceInfo: unique.map((candidate) => ({
      name: candidate.name,
      language: candidate.language,
    })),
  };
}

module.exports = {
  resolveVidly,
  resolveEdgeFallback,
  decodeVidlyPayload,
  VIDLY_BASE: BASE,
};
