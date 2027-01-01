const TV_PATTERN =
  /(smart-?tv|smarttv|tizen|webos|web0s|netcast|android tv|googletv|google tv|fire ?tv|aft[bsm]|bravia|hbbtv|opera tv|viera|roku|appletv)/i;

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function formatTime(value) {
  if (!Number.isFinite(value) || value < 0) return "0:00";
  const total = Math.floor(value);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function formatYear(dateString) {
  const match = String(dateString || "").match(/^(\d{4})/);
  return match ? match[1] : "";
}

export function formatRuntime(minutes) {
  const total = Number(minutes);
  if (!Number.isFinite(total) || total <= 0) return "";
  const hours = Math.floor(total / 60);
  const mins = Math.round(total % 60);
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function readStore(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function writeStore(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    void error;
  }
}

export function removeStore(key) {
  try {
    window.localStorage.removeItem(key);
  } catch (error) {
    void error;
  }
}

export const resumeKey = (mediaId) => `watchall:resume:${mediaId}`;
export const prefsKey = "watchall:player:prefs";
export const captionsKey = "watchall:player:captions";
export const captionSizeKey = "watchall:player:caption-size";
export const CAPTION_SIZES = [
  { id: "small", label: "Small" },
  { id: "default", label: "Default" },
  { id: "large", label: "Large" },
  { id: "xlarge", label: "Extra Large" },
];

// Canonical parent servers shown in the player options menu. Only generic
// labels and aliases are exposed to the UI and URL; real provider names stay
// inside the server-side extraction layer.
export const PLAYER_SERVERS = [
  { name: "viduki", alias: "server1", label: "Server 1", mp4: false },
  { name: "vidnest", alias: "server2", label: "Server 2", mp4: false },
  { name: "netnaija", alias: "server3", label: "Server 3", mp4: true },
  { name: "movy", alias: "server4", label: "Server 4", mp4: false },
  { name: "vidrock", alias: "server5", label: "Server 5", mp4: false },
  { name: "vidly", alias: "server6", label: "Server 6", mp4: false },
  { name: "netmirror", alias: "server7", label: "Server 7", mp4: true },
  { name: "khdhub", alias: "server8", label: "Server 8", mp4: false },
  { name: "vixsrc", alias: "server9", label: "Server 9", mp4: false },
  { name: "hdhub4u", alias: "server10", label: "Server 10", mp4: false },
  { name: "vaplayer", alias: "server11", label: "Server 11", mp4: false },
];

const SERVER_BY_ID = new Map(
  PLAYER_SERVERS.map((server) => [server.name, server])
);

// Canonical Auto fallback order. Vidly is preferred first, then Server 11,
// followed by VidRock, the Viduki/Vidnest parent lists and the rest.
export const AUTO_SERVER_ORDER = [
  "vidly",
  "vaplayer",
  "vidrock",
  "viduki",
  "vidnest",
  "netnaija",
  "movy",
  "netmirror",
  "khdhub",
  "hdhub4u",
  "vixsrc",
];

// Only canonical server ids, the generic server1...server11 aliases and Auto
// are valid. Legacy numeric codes and old provider aliases are intentionally
// not accepted, so a link can never silently open the wrong server.
const SOURCE_VALUE_LOOKUP = {
  auto: "auto",
  ...Object.fromEntries(
    PLAYER_SERVERS.flatMap((server) => [
      [server.name, server.name],
      [server.alias, server.name],
    ])
  ),
};

const normalizeSourceValue = (value) =>
  String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");

export function lookupSourceId(value) {
  if (value === null || value === undefined) return "";
  const token = normalizeSourceValue(value);
  if (!token) return "";
  return SOURCE_VALUE_LOOKUP[token] || "";
}

// Unknown values fall back to Auto, matching the player's existing behaviour
// for missing or stale `?source=` parameters.
export function sourceIdFromValue(value) {
  return lookupSourceId(value) || "auto";
}

export function sourceAliasFor(value) {
  const id = lookupSourceId(value) || "auto";
  if (id === "auto") return "auto";
  return SERVER_BY_ID.get(id)?.alias || "auto";
}

export function serverDisplayName(value) {
  const id = lookupSourceId(value);
  if (id === "auto") return "Auto";
  if (id && SERVER_BY_ID.has(id)) return SERVER_BY_ID.get(id).label;
  if (value === null || value === undefined || String(value).trim() === "") return "";
  return "Server";
}

const SERVER_TEXT_REPLACEMENTS = [
  [/\bServer\s*List\s*3\s*\(\s*Netnaija\s*\)/gi, "Server 3"],
  [/\bServer\s*List\s*1\b/gi, "Server 1"],
  [/\bServer\s*List\s*2\b/gi, "Server 2"],
  [/\bServer\s*List\s*3\b/gi, "Server 3"],
  [/\bVidnest\b/gi, "Server 2"],
  [/\bNetnaija\b/gi, "Server 3"],
  [/\bMovy\b/gi, "Server 4"],
  [/\bVidRock\b/gi, "Server 5"],
  [/\bVidly\b/gi, "Server 6"],
  [/\bNetMirror\b/gi, "Server 7"],
  [/\b(?:4K)?HDHub\b|\bKHDHub\b/gi, "Server 8"],
  [/\bVixSrc\b/gi, "Server 9"],
  [/\bHDHub4u\b/gi, "Server 10"],
  [/\b(?:VaPlayer|VidAPI)\b/gi, "Server 11"],
  [/\bViduki\b/gi, "Server 1"],
];

// Replaces provider names in backend/error text before it reaches the screen.
export function sanitizeServerText(value) {
  let text = typeof value === "string" ? value : "";
  if (!text) return "";
  SERVER_TEXT_REPLACEMENTS.forEach(([pattern, replacement]) => {
    text = text.replace(pattern, replacement);
  });
  return text;
}

export function getDeviceProfile() {
  const ua = navigator.userAgent || "";
  const params = new URLSearchParams(window.location.search);
  const forceTv = params.get("tv") === "1" || params.get("tv") === "true";
  const tvLike = window.innerWidth >= 1280 && window.matchMedia("(hover: none) and (pointer: none)").matches;
  const isTV = forceTv || TV_PATTERN.test(ua) || tvLike;
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isTouch =
    window.matchMedia("(pointer: coarse)").matches || navigator.maxTouchPoints > 0;
  const width = window.innerWidth;
  const isMobile = !isTV && (width <= 768 || (isTouch && width <= 900));
  const isTablet = !isTV && !isMobile && isTouch && width <= 1180;
  const memory = Number(navigator.deviceMemory) || 4;
  const cores = Number(navigator.hardwareConcurrency) || 4;
  const lowPower = isTV ? memory <= 3 || cores <= 4 : memory <= 2 || cores <= 2;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  return {
    isTV,
    isIOS,
    isTouch,
    isMobile,
    isTablet,
    isDesktop: !isTV && !isMobile && !isTablet,
    lowPower,
    reducedMotion,
    isHiDPi: window.devicePixelRatio >= 2,
  };
}

export function detectSourceType(url, hint) {
  const cleanHint = String(hint || "").toLowerCase();
  if (cleanHint === "hls" || cleanHint === "dash" || cleanHint === "mp4") {
    return cleanHint;
  }
  const path = String(url || "").split(/[?#]/)[0].toLowerCase();
  if (path.endsWith(".m3u8")) return "hls";
  if (path.endsWith(".mpd")) return "dash";
  if (/\.(mp4|m4v|webm|ogv|ogg|mov)$/.test(path)) return "mp4";
  return "";
}

export function proxyUrl(url, type = "", referer = "") {
  const hint = type ? `&type=${encodeURIComponent(type)}` : "";
  const ref = referer ? `&referer=${encodeURIComponent(referer)}` : "";
  return `/api/proxy?url=${encodeURIComponent(url)}${hint}${ref}`;
}

export function streamUrlFor(type, url, { forceProxy = false, referer = "" } = {}) {
  // Only proxy when the source explicitly requires it (CDN without CORS or
  // HEVC). Otherwise play the media directly from the CDN for speed.
  if (forceProxy) {
    return proxyUrl(url, type, referer);
  }
  return url;
}

let hevcSupport = null;

// HEVC (H.265) gives the same picture at roughly half the bitrate. Browsers
// expose support through MediaSource, so check once and cache the result.
export function deviceSupportsHevc() {
  if (hevcSupport !== null) return hevcSupport;
  try {
    const mediaSource =
      typeof window !== "undefined"
        ? window.MediaSource || window.ManagedMediaSource
        : null;
    const probe = (mime) =>
      (mediaSource && typeof mediaSource.isTypeSupported === "function"
        ? mediaSource.isTypeSupported(mime)
        : false) ||
      (typeof document !== "undefined" &&
        !!document.createElement("video").canPlayType(mime));
    hevcSupport =
      probe('video/mp4; codecs="hev1.1.6.L93.B0"') ||
      probe('video/mp4; codecs="hvc1.1.6.L93.B0"');
  } catch {
    hevcSupport = false;
  }
  return hevcSupport;
}

export function codecKind(value) {
  const text = String(value || "").toLowerCase();
  if (/hev1|hvc1|hevc|h\.?265|x265/.test(text)) return "hevc";
  if (/avc1|avc3|h\.?264|x264/.test(text)) return "h264";
  if (/av01|av1/.test(text)) return "av1";
  if (/vp0?9/.test(text)) return "vp9";
  return "";
}

export function heightFromUrl(value) {
  const text = String(value || "");
  const match = text.match(/(?:^|[^\d])(2160|1440|1080|720|480|360|240)p(?:[^\d]|$)/i);
  if (match) return Number(match[1]);
  if (/\b(4k|uhd)\b/i.test(text)) return 2160;
  if (/\bfhd\b/i.test(text)) return 1080;
  if (/\bhd\b/i.test(text)) return 720;
  return 0;
}

// Turns the server's `streamUrl` + `hls`/`dash`/`streams` block into one
// ordered fallback chain. The proven stream is always first.
export function buildStreamCandidates(data) {
  if (!data) return [];
  const list = [];
  const push = (url, type, extra = {}) => {
    if (!url || Array.isArray(url)) return;
    if (typeof url !== "string") return;
    if (list.some((item) => item.url === url)) return;
    list.push({
      url,
      type: type || detectSourceType(url, type) || "hls",
      quality: Number(extra.quality || extra.height || heightFromUrl(url)) || 0,
      codec: extra.codec || codecKind(url),
      verified: !!extra.verified,
      label: extra.label || "",
    });
  };

  push(data.streamUrl, data.type, { verified: true });
  (Array.isArray(data.candidates) ? data.candidates : []).forEach((item) => {
    if (item && typeof item === "object") {
      push(item.url, item.type, item);
    }
  });
  if (data.dash && !Array.isArray(data.dash)) push(data.dash, "dash");
  else if (Array.isArray(data.dash)) data.dash.forEach((item) => (typeof item === "string" ? push(item, "dash") : item?.url && push(item.url, "dash", item)));
  if (data.hls && !Array.isArray(data.hls)) push(data.hls, "hls");
  else if (Array.isArray(data.hls)) data.hls.forEach((item) => (typeof item === "string" ? push(item, "hls") : item?.url && push(item.url, "hls", item)));
  (Array.isArray(data.streams) ? data.streams : []).forEach((item) => {
    if (typeof item === "string") push(item, "mp4");
    else if (item && item.url) push(item.url, item.type || "mp4", item);
  });
  push(data.mp4, "mp4");
  return list;
}

export function parseSubtitleText(text) {
  const source = String(text || "").replace(/\r\n/g, "\n").trim();
  if (!source) return [];
  const isSrt = /^\d+\s*\n\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s*-->/.test(source);
  const blocks = source.split(/\n{2,}/);
  const toSeconds = (value) => {
    const match = String(value)
      .trim()
      .match(/(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/);
    if (!match) return 0;
    return (
      Number(match[1]) * 3600 +
      Number(match[2]) * 60 +
      Number(match[3]) +
      Number(match[4].padEnd(3, "0")) / 1000
    );
  };
  const cues = [];
  blocks.forEach((block) => {
    const lines = block.split("\n");
    if (isSrt && /^\d+$/.test(lines[0].trim())) lines.shift();
    const timingIndex = lines.findIndex((line) => line.includes("-->"));
    if (timingIndex < 0) return;
    const timing = lines[timingIndex];
    const [startRaw, endRaw] = timing.split("-->");
    const start = toSeconds(startRaw);
    const end = toSeconds(endRaw);
    if (!(end > start)) return;
    const cueText = lines
      .slice(timingIndex + 1)
      .join("\n")
      .replace(/<[^>]+>/g, "")
      .trim();
    if (!cueText) return;
    cues.push({ start, end, text: cueText });
  });
  return cues;
}

export async function sniffSourceType(url) {
  try {
    const response = await fetch(`/api/media-info?url=${encodeURIComponent(url)}`);
    if (!response.ok) return "";
    const data = await response.json();
    const contentType = String(data.contentType || "").toLowerCase();
    if (contentType.includes("mpegurl") || contentType.includes("m3u8")) return "hls";
    if (contentType.includes("dash+xml") || contentType.includes("mpd")) return "dash";
    if (contentType.startsWith("video/") || contentType.includes("octet-stream")) return "mp4";
    return "";
  } catch {
    return "";
  }
}

// Widescreen encodes often have a shorter vertical height than the quality
// tier they belong to (for example a 1080p source at 1920x804). Match the
// provider player's standard labels by mapping the rendered width first and
// falling back to the height when the width is missing.
const QUALITY_WIDTH_TIERS = [
  { pixels: 3840, label: "4K" },
  { pixels: 2560, label: "1440p" },
  { pixels: 1920, label: "1080p" },
  { pixels: 1280, label: "720p" },
  { pixels: 854, label: "480p" },
  { pixels: 640, label: "360p" },
  { pixels: 426, label: "240p" },
];

const QUALITY_HEIGHT_TIERS = [
  { pixels: 2160, label: "4K" },
  { pixels: 1440, label: "1440p" },
  { pixels: 1080, label: "1080p" },
  { pixels: 720, label: "720p" },
  { pixels: 480, label: "480p" },
  { pixels: 360, label: "360p" },
  { pixels: 240, label: "240p" },
];

function nearestQualityLabel(value, tiers) {
  let closest = tiers[tiers.length - 1];
  let minDiff = Math.abs(value - closest.pixels);
  for (const tier of tiers) {
    const diff = Math.abs(value - tier.pixels);
    if (diff < minDiff) {
      minDiff = diff;
      closest = tier;
    }
  }
  return closest.label;
}

export function qualityLabel(track) {
  if (!track) return "Auto";
  const width = Number(track.width) || 0;
  const height = Number(track.height) || 0;
  if (width > 0) return nearestQualityLabel(width, QUALITY_WIDTH_TIERS);
  if (height > 0) return nearestQualityLabel(height, QUALITY_HEIGHT_TIERS);
  if (track.bitrate) return `${Math.round(track.bitrate / 1000)} kbps`;
  return `Level ${Number(track.id) + 1}`;
}

export function trackLabel(track, index, prefix) {
  if (!track) return `${prefix} ${index + 1}`;
  return track.label || track.name || track.language || track.lang || `${prefix} ${index + 1}`;
}

const AUDIO_LANGUAGE_ALIASES = {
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

export function audioTrackMatchesLanguage(track, language) {
  const requested = String(language || "")
    .trim()
    .toLowerCase()
    .split(/[-_]/)[0];
  if (!requested) return false;
  const aliases = AUDIO_LANGUAGE_ALIASES[requested] || [requested];
  const values = [track?.language, track?.lang, track?.label, track?.name]
    .filter(Boolean)
    .map((value) => String(value).trim().toLowerCase());
  return values.some((value) =>
    aliases.some((alias) => {
      if (value === alias) return true;
      if (value.startsWith(`${alias}-`) || value.startsWith(`${alias}_`)) {
        return true;
      }
      return alias.length > 2 && new RegExp(`\\b${alias}\\b`).test(value);
    })
  );
}

/**
 * Picks the audio track that should play automatically. The title's original
 * language always wins; if the stream does not offer it, English is preferred
 * over whatever track the manifest happened to mark as default (Vidly's Edge
 * provider often defaults to Gujarati).
 */
export function preferredAudioTrackIndex(tracks, originalLanguage) {
  if (!Array.isArray(tracks) || !tracks.length) return -1;
  const requested = String(originalLanguage || "").trim();
  if (!requested) return -1;
  const original = tracks.findIndex((track) =>
    audioTrackMatchesLanguage(track, requested)
  );
  if (original >= 0) return original;
  return tracks.findIndex((track) => audioTrackMatchesLanguage(track, "en"));
}

/**
 * Caption preference is tri-state:
 *  - null  -> auto: English when available, otherwise off
 *  - true  -> user turned captions on: English when available, otherwise first
 *  - false -> user explicitly turned captions off
 */
export function captionPreferenceValue(stored) {
  if (stored === true) return true;
  if (stored === false) return false;
  return null;
}

export function preferredCaptionTrackIndex(tracks, preference) {
  if (preference === false || !Array.isArray(tracks) || !tracks.length) return -1;
  const english = tracks.findIndex((track) =>
    audioTrackMatchesLanguage(track, "en")
  );
  if (english >= 0) return english;
  return preference === true ? 0 : -1;
}

export function hlsConfigFor(profile) {
  const constrained = profile.lowPower;
  return {
    enableWorker: !profile.lowPower,
    // VOD: low latency only hurts buffering; keep it off for smooth playback.
    lowLatencyMode: false,
    startFragPrefetch: true,
    backBufferLength: constrained ? 30 : 60,
    maxBufferLength: constrained ? 30 : 60,
    maxMaxBufferLength: constrained ? 60 : 120,
    maxBufferSize: (constrained ? 40 : 120) * 1000 * 1000,
    // Do not cap HLS levels to the rendered element size: that held desktop,
    // mobile and TV playbacks below the quality the stream actually offers.
    capLevelToPlayerSize: false,
    testBandwidth: true,
    // Start from a realistic high-bandwidth estimate instead of forcing the
    // lowest level. ABR will step down quickly if the connection is slower.
    startLevel: -1,
    abrEwmaDefaultEstimate: constrained ? 2_500_000 : 6_000_000,
  };
}

export function maxQualityIndex(tracks, maxHeight) {
  let cap = -1;
  tracks.forEach((track, index) => {
    if (!track.height || track.height <= maxHeight) cap = index;
  });
  return cap;
}
