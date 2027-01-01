/**
 * Shared HTTP helpers for the stream source adapters.
 *
 * Every adapter returns the same shape so the resolver and the player can stay
 * source-agnostic:
 *
 *   {
 *     source, server, title,
 *     type: "mp4" | "hls" | "dash",
 *     streamUrl,
 *     streams: [{ url, type, quality, size }],
 *     candidates: [{ url, type, quality, verified }],
 *     referer,
 *     captions: [{ url, label, language }],
 *   }
 */

const axios = require("axios");
const http = require("http");
const https = require("https");

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// Keep-alive agents shave a TCP/TLS handshake off every hop in the resolver.
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 24 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 24 });

function request(url, options = {}) {
  const {
    method = "GET",
    headers = {},
    timeout = 9000,
    responseType = "text",
    maxRedirects = 5,
    validateStatus = () => true,
    decompress = true,
    data,
  } = options;

  return axios({
    method,
    url,
    data,
    timeout,
    responseType,
    maxRedirects,
    validateStatus,
    decompress,
    headers: {
      "User-Agent": UA,
      "Accept-Language": "en-US,en;q=0.9",
      ...headers,
    },
    httpAgent,
    httpsAgent,
  });
}

async function getText(url, options = {}) {
  const response = await request(url, { ...options, responseType: "text" });
  return {
    status: response.status,
    headers: response.headers,
    body: typeof response.data === "string" ? response.data : String(response.data || ""),
  };
}

async function getJson(url, options = {}) {
  const { status, headers, body } = await getText(url, options);
  let data = null;
  try {
    data = JSON.parse(body);
  } catch {
    data = null;
  }
  return { status, headers, data, body };
}

/**
 * Ask the media CDN whether a browser on another origin may read it.
 *
 * We only need a few hundred bytes, so this is a single tiny range request.
 * `Access-Control-Allow-Origin: *` is the only value that works for an arbitrary
 * app origin — a specific origin would have to match ours exactly.
 */
async function probeCors(url, headers = {}, timeout = 5000) {
  const started = Date.now();
  try {
    const response = await request(url, {
      headers: {
        ...headers,
        Range: "bytes=0-0",
        "Accept-Encoding": "identity",
      },
      responseType: "stream",
      timeout,
    });

    if (response.data && typeof response.data.destroy === "function") {
      response.data.destroy();
    }

    const allow = String(response.headers["access-control-allow-origin"] || "").trim();
    const contentType = String(response.headers["content-type"] || "");
    return {
      status: response.status,
      ok: response.status >= 200 && response.status < 400,
      corsOk: allow === "*",
      allow,
      contentType,
      acceptRanges: String(response.headers["accept-ranges"] || ""),
      ms: Date.now() - started,
    };
  } catch (error) {
    return {
      status: 0,
      ok: false,
      corsOk: false,
      allow: "",
      contentType: "",
      acceptRanges: "",
      error: error.code || error.message,
      ms: Date.now() - started,
    };
  }
}

function qualityFromLabel(value) {
  const text = String(value || "").toLowerCase();
  if (/4k|2160/.test(text)) return 2160;
  if (/1440/.test(text)) return 1440;
  if (/1080|full ?hd/.test(text)) return 1080;
  if (/720/.test(text)) return 720;
  if (/480/.test(text)) return 480;
  if (/360/.test(text)) return 360;
  return 0;
}

function qualityFromUrl(url) {
  const match = String(url || "").match(/(?:^|[^\d])(2160|1440|1080|720|480|360|240)p?(?:[^\d]|$)/i);
  return match ? Number(match[1]) : 0;
}

/** Resolve the first promise that yields a truthy value. */
async function firstSuccess(tasks, timeoutMs) {
  if (!tasks.length) return null;

  return new Promise((resolve) => {
    let settled = false;
    let pending = tasks.length;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, timeoutMs);

    tasks.forEach((task) => {
      Promise.resolve()
        .then(task)
        .then((value) => {
          if (settled) return;
          if (value) {
            settled = true;
            clearTimeout(timer);
            resolve(value);
            return;
          }
          pending -= 1;
          if (pending === 0) {
            settled = true;
            clearTimeout(timer);
            resolve(null);
          }
        })
        .catch(() => {
          if (settled) return;
          pending -= 1;
          if (pending === 0) {
            settled = true;
            clearTimeout(timer);
            resolve(null);
          }
        });
    });
  });
}

/** Run tasks in order, returning the first truthy result. */
async function firstInOrder(tasks, budgetMs) {
  const deadline = Date.now() + budgetMs;
  for (const task of tasks) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    try {
      const value = await Promise.race([
        Promise.resolve().then(task),
        new Promise((resolve) => setTimeout(() => resolve(null), remaining)),
      ]);
      if (value) return value;
    } catch {
      // Try the next source.
    }
  }
  return null;
}

module.exports = {
  UA,
  request,
  getText,
  getJson,
  probeCors,
  qualityFromLabel,
  qualityFromUrl,
  firstSuccess,
  firstInOrder,
};
