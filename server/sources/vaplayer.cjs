/**
 * VaPlayer adapter (HLS, photo-prepend /plp/ streams).
 *
 * The public embed flow is:
 *
 *   GET /embed/va_src.php?path=/embed/{movie|tv}/{tmdb}[/s/e]  -> { src }
 *   GET {src}                                                  -> player HTML with CONFIG
 *   GET {streamDataApiUrl}?tmdb=...&type=...                   -> cast_urls + pool host
 *   GET https://<pool>/api_va.php?...&stream_urls&api_token=.. -> encrypted stream_urls + gen_token
 *   POST-WASM decrypt stream_urls                              -> /plp/<P> HLS URLs
 *   GET https://<stream-host>/generate.php?api_token=<gen>     -> IP-bound host JWT
 *   Play /plp/<P>?token=<host JWT>                             -> HLS master playlist
 *
 * Every child playlist/segment is served from the same stream host and needs
 * the same host token; /plp/ segments are photo-prepended JPEG files. The
 * server proxy handles both (token propagation + prefix stripping), so the
 * stream is returned as proxy-only and clients always play the signed URL.
 */

const { getJson, getText, request, UA } = require("./http.cjs");

const BASE = (process.env.VAPLAYER_BASE || "https://vaplayer.ru").replace(/\/$/, "");
const TIMEOUT_MS = Number(process.env.VAPLAYER_TIMEOUT_MS) || 12000;

// The player page and stream-data API can advertise fresh WASM builds. Cache
// compiled modules per build id so repeated extractions skip the download.
const wasmModuleCache = new Map();

function parseConfig(html) {
  const match = String(html || "").match(/const\s+CONFIG\s*=\s*(\{[\s\S]*?\});/);
  if (!match) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

function parseToken(text) {
  let value = String(text || "").trim();
  if (!value) return "";
  if (value.startsWith("{") || value.startsWith("[")) {
    try {
      const parsed = JSON.parse(value);
      if (typeof parsed === "string") return parsed;
      if (parsed && typeof parsed === "object") {
        return String(parsed.token || parsed.data || parsed.string || parsed.result || "");
      }
    } catch {
      // Fall through to the raw body.
    }
  }
  return value;
}

async function getWasmModule(va) {
  if (va && typeof va.wasm === "string" && va.wasm) {
    return WebAssembly.compile(Buffer.from(va.wasm, "base64"));
  }
  const wasmUrl = String((va && va.wasm_url) || "");
  if (!wasmUrl) throw new Error("Missing WASM module URL");
  const key = String((va && va.w) || wasmUrl);
  let pending = wasmModuleCache.get(key);
  if (!pending) {
    pending = (async () => {
      const response = await request(wasmUrl, {
        responseType: "arraybuffer",
        timeout: TIMEOUT_MS,
        headers: { "User-Agent": UA, Accept: "*/*" },
      });
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`WASM fetch failed (${response.status})`);
      }
      return WebAssembly.compile(new Uint8Array(response.data));
    })();
    wasmModuleCache.set(key, pending);
    pending.catch(() => {
      if (wasmModuleCache.get(key) === pending) wasmModuleCache.delete(key);
    });
  }
  return pending;
}

async function decryptStreamUrls(encrypted, va) {
  if (Array.isArray(encrypted)) return encrypted.map((item) => String(item || "").trim()).filter(Boolean);
  if (typeof encrypted !== "string" || !encrypted || !va) return [];
  const module = await getWasmModule(va);
  const instance = await WebAssembly.instantiate(module, {});
  const exports = instance.exports;
  const bytes = Buffer.from(encrypted, "base64");
  const pointer = exports.alloc(bytes.length);
  new Uint8Array(exports.memory.buffer, pointer, bytes.length).set(bytes);
  const outputLength = exports.decrypt(pointer, bytes.length);
  const output = new Uint8Array(exports.memory.buffer, pointer + 12, outputLength);
  return new TextDecoder()
    .decode(output)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function normalizeCaptions(rawSubs) {
  return (Array.isArray(rawSubs) ? rawSubs : [])
    .map((sub) => {
      if (!sub || typeof sub !== "object") return null;
      const url = String(sub.url || sub.src || sub.file || "").trim();
      if (!/^https?:\/\//i.test(url)) return null;
      const label = String(sub.label || sub.lang || sub.name || "Subtitle").trim() || "Subtitle";
      const language = String(sub.code || sub.language || sub.lang || "").trim();
      return {
        url,
        label,
        language,
        format: /\.vtt($|\?)/i.test(url) ? "vtt" : "srt",
      };
    })
    .filter(Boolean);
}

async function resolveVaPlayer({ tmdb, type = "movie", season, episode } = {}, diagnostics = []) {
  const note = (step, detail = {}) => {
    if (Array.isArray(diagnostics)) diagnostics.push({ step, ...detail });
  };
  if (!/^\d{1,10}$/.test(String(tmdb || ""))) {
    note("input", { ok: false });
    return null;
  }
  const isTv = type === "tv";
  const seasonNumber = Number(season) || 1;
  const episodeNumber = Number(episode) || 1;

  // 1. Embed gate -> player URL.
  const embedPath = isTv
    ? `/embed/tv/${tmdb}/${seasonNumber}/${episodeNumber}`
    : `/embed/movie/${tmdb}`;
  const embedResponse = await getJson(
    `${BASE}/embed/va_src.php?path=${encodeURIComponent(embedPath)}`,
    {
      headers: {
        "User-Agent": UA,
        Referer: `${BASE}/`,
        Origin: BASE,
        Accept: "application/json, text/plain, */*",
      },
      timeout: TIMEOUT_MS,
    }
  );
  const src = String((embedResponse.data && embedResponse.data.src) || "").trim();
  note("gate", {
    status: embedResponse.status,
    ok: /^https?:\/\//i.test(src),
  });
  if (embedResponse.status !== 200 || !/^https?:\/\//i.test(src)) return null;

  // 2. Player page -> CONFIG (render-time single-use apiToken + stream API).
  const pageResponse = await getText(src, {
    headers: {
      "User-Agent": UA,
      Referer: `${BASE}/`,
      Accept: "text/html,application/xhtml+xml,*/*",
    },
    timeout: TIMEOUT_MS,
  });
  let pageBody = String(pageResponse.body || "");
  let pageStatus = pageResponse.status;
  let config = parseConfig(pageBody);
  const titleMatch = pageBody.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const pageTitle = titleMatch
    ? titleMatch[1].replace(/\s+/g, " ").trim().slice(0, 120)
    : "";
  const markerWords = [
    "captcha",
    "challenge",
    "cloudflare",
    "just a moment",
    "attention required",
    "verify",
    "javascript",
    "cookie",
    "vpn",
    "region",
    "blocked",
    "unavailable",
    "not found",
    "maintenance",
    "forbidden",
  ];
  const lowerPage = pageBody.toLowerCase();
  note("page", {
    status: pageStatus,
    length: pageBody.length,
    config: !!config,
    token: !!(config && config.apiToken),
    title: pageTitle,
    markers: markerWords.filter((word) => lowerPage.includes(word)),
    scripts: (pageBody.match(/<script/gi) || []).length,
    contentType: String(pageResponse.headers["content-type"] || ""),
    server: String(pageResponse.headers["server"] || ""),
  });

  // Some datacenter networks are served an anti-bot page instead of the real
  // player. Try browser-like navigation requests before giving up.
  if (pageStatus === 200 && (!config || !config.apiToken)) {
    const setCookies = pageResponse.headers && pageResponse.headers["set-cookie"];
    const cookie = (Array.isArray(setCookies) ? setCookies : setCookies ? [setCookies] : [])
      .map((item) => String(item).split(";")[0])
      .filter(Boolean)
      .join("; ");
    const navigationHeaders = {
      "User-Agent": UA,
      Referer: `${BASE}/`,
      Accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
      "Sec-Fetch-Dest": "document",
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Site": "cross-site",
      "Sec-Fetch-User": "?1",
      "Upgrade-Insecure-Requests": "1",
      "sec-ch-ua": '"Chromium";v="131", "Not_A Brand";v="24"',
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": '"Windows"',
      "Cache-Control": "no-cache",
      Pragma: "no-cache",
    };
    const tryVariant = async (name, headers, useFetch) => {
      try {
        let status;
        let body;
        if (useFetch) {
          if (typeof fetch !== "function") return false;
          const response = await fetch(src, { headers, redirect: "follow" });
          status = response.status;
          body = await response.text();
        } else {
          const response = await request(src, {
            headers,
            timeout: TIMEOUT_MS,
          });
          status = response.status;
          body = String(response.data || "");
        }
        const found = parseConfig(body);
        note("pageVariant", {
          name,
          status,
          length: body.length,
          config: !!found,
          token: !!(found && found.apiToken),
        });
        if (found && found.apiToken) {
          config = found;
          pageBody = body;
          pageStatus = status;
          return true;
        }
      } catch (error) {
        note("pageVariant", { name, error: error.code || "error" });
      }
      return false;
    };
    const variants = [
      ["axios_nav", navigationHeaders, false],
      [
        "axios_nav_cookie",
        cookie ? { ...navigationHeaders, Cookie: cookie } : navigationHeaders,
        false,
      ],
      ["fetch_nav", navigationHeaders, true],
      [
        "fetch_nav_cookie",
        cookie ? { ...navigationHeaders, Cookie: cookie } : navigationHeaders,
        true,
      ],
    ];
    for (const [name, headers, useFetch] of variants) {
      if (await tryVariant(name, headers, useFetch)) break;
    }
  }

  if (pageStatus !== 200 || !pageBody) return null;
  if (!config || !config.apiToken) return null;

  const playerOrigin = new URL(src).origin;
  const apiHeaders = {
    "User-Agent": UA,
    Referer: `${playerOrigin}/`,
    Origin: playerOrigin,
    Accept: "application/json, text/plain, */*",
  };
  const streamDataApiUrl =
    String(config.streamDataApiUrl || "").trim() || "https://streamdata.vaplayer.ru/api.php";
  const query = new URLSearchParams({
    tmdb: String(tmdb),
    type: isTv ? "tv" : "movie",
  });
  if (isTv) {
    query.set("season", String(seasonNumber));
    query.set("episode", String(episodeNumber));
  }
  const apiBase = `${streamDataApiUrl}?${query.toString()}`;

  // 3. Token-less metadata request: gives the pool host for stream_urls.
  const metaResponse = await getJson(apiBase, {
    headers: apiHeaders,
    timeout: TIMEOUT_MS,
  });
  const metaData = metaResponse.data && metaResponse.data.data;
  const rawPoolHost = String((metaData && metaData.stream_urls_api_host) || "").trim();
  const poolHost = /^[a-z0-9.-]+$/i.test(rawPoolHost) ? rawPoolHost : "";
  note("meta", {
    status: metaResponse.status,
    data: !!metaData,
    pool: !!poolHost,
    code: String((metaResponse.data && metaResponse.data.status_code) || ""),
  });
  if (metaResponse.status !== 200 || !metaData) return null;

  // 4. Single-use apiToken request for the encrypted stream URLs.
  const directUrl = `${apiBase}&stream_urls&api_token=${encodeURIComponent(config.apiToken)}`;
  let streamApiUrl = directUrl;
  if (poolHost) {
    const pooled = new URL(directUrl);
    pooled.host = poolHost;
    pooled.pathname = "/api_va.php";
    streamApiUrl = pooled.toString();
  }
  const streamsResponse = await getJson(streamApiUrl, {
    headers: apiHeaders,
    timeout: TIMEOUT_MS,
  });
  const payload = streamsResponse.data;
  note("streams", {
    status: streamsResponse.status,
    code: String((payload && payload.status_code) || ""),
    data: !!(payload && payload.data),
    encrypted: !!(payload && payload.data && payload.data.stream_urls),
    rateLimited: !!(payload && payload.rateLimited),
  });
  if (!payload || String(payload.status_code) !== "200" || !payload.data) return null;
  if (!payload.data.stream_urls) return null;
  if (payload.rateLimited) return null;

  // 5. Decrypt the WASM-wrapped stream_urls list.
  let streamUrls;
  try {
    streamUrls = await decryptStreamUrls(
      payload.data.stream_urls,
      payload.va || payload.vp || payload.data.va || payload.data.vp
    );
  } catch (error) {
    note("decrypt", { ok: false, error: error.code || "error" });
    throw error;
  }
  note("decrypt", { ok: true, count: streamUrls.length });
  if (!streamUrls.length) return null;

  // 6. Trade gen_token for one IP-bound host token per stream origin.
  const genToken = String(payload.gen_token || config.apiToken || "");
  const tokensByOrigin = new Map();
  const playable = [];
  let originIndex = 0;
  for (const rawStream of streamUrls) {
    let parsed;
    try {
      parsed = new URL(rawStream);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(parsed.protocol)) continue;
    const origin = parsed.origin;
    let hostToken = tokensByOrigin.get(origin);
    if (hostToken === undefined) {
      hostToken = "";
      const tokenIndex = originIndex++;
      try {
        const tokenResponse = await getText(
          `${origin}/generate.php?api_token=${encodeURIComponent(genToken)}`,
          {
            headers: {
              "User-Agent": UA,
              Referer: `${playerOrigin}/`,
              Origin: playerOrigin,
              Accept: "*/*",
            },
            timeout: TIMEOUT_MS,
          }
        );
        if (tokenResponse.status === 200) hostToken = parseToken(tokenResponse.body);
        note("token", {
          origin: tokenIndex,
          status: tokenResponse.status,
          token: !!hostToken,
        });
      } catch (error) {
        note("token", {
          origin: tokenIndex,
          status: 0,
          token: false,
          error: error.code || "error",
        });
        hostToken = "";
      }
      tokensByOrigin.set(origin, hostToken);
    }
    if (!hostToken) continue;
    const stamped = new URL(parsed.toString());
    stamped.searchParams.delete("cast_token");
    stamped.searchParams.set("token", hostToken);
    const url = stamped.toString();
    if (!playable.includes(url)) playable.push(url);
  }
  note("playable", { count: playable.length });
  if (!playable.length) return null;

  const rawSubs = Array.isArray(payload.default_subs)
    ? payload.default_subs
    : Array.isArray(payload.data.default_subs)
      ? payload.data.default_subs
      : [];
  const captions = normalizeCaptions(rawSubs);
  const title = String(payload.data.title || config.title || "").trim();

  return {
    source: "vaplayer",
    server: "Server 11",
    title,
    type: "hls",
    streamUrl: playable[0],
    streams: [],
    candidates: playable.map((url) => ({
      url,
      type: "hls",
      quality: 0,
      verified: true,
    })),
    referer: `${playerOrigin}/`,
    captions,
    captionsUrl: "",
    // The stream host needs the signed host token on every /plp/ + /staticp/
    // request and serves photo-prepended JPEG segments; only the backend proxy
    // can propagate the token and strip the prefix reliably.
    requireReferer: true,
    forceProxy: true,
    proxyOnly: true,
  };
}

module.exports = { resolveVaPlayer, VAPLAYER_BASE: BASE };
