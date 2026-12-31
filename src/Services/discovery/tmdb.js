/**
 * Small TMDB client used by the discovery layer.
 *
 * Why this exists next to Services/api.jsx:
 *  - the discovery composer asks for a dozen lists at once, so every request
 *    goes through one shared cache and one shared 4-slot semaphore instead of
 *    firing twenty parallel calls at TMDB;
 *  - shelves need long TTLs (trending 6 h, discover 12 h) and stale-while-
 *    revalidate behaviour, while search/detail calls still want fresh data;
 *  - a failed shelf must never take the page down, so errors are thrown per
 *    call and swallowed by the composer.
 *
 * Nothing here is user-specific and nothing is sent anywhere except TMDB.
 */

const API_KEY = import.meta.env.VITE_TMDB_API_KEY;
const BASE_URL = (
  import.meta.env.VITE_TMDB_BASE_URL || "https://api.themoviedb.org/3"
).replace(/\/+$/, "");

const MAX_PARALLEL = 4;

export const TTL = {
  trending: 6 * 60 * 60 * 1000,
  discover: 12 * 60 * 60 * 1000,
  detail: 7 * 24 * 60 * 60 * 1000,
  similar: 30 * 24 * 60 * 60 * 1000,
  genres: 90 * 24 * 60 * 60 * 1000,
  config: 30 * 24 * 60 * 60 * 1000,
};

const cache = new Map(); // url -> { value, expires }
const pending = new Map(); // url -> Promise
let active = 0;
const waiters = [];

const acquire = () =>
  new Promise((resolve) => {
    if (active < MAX_PARALLEL) {
      active += 1;
      resolve();
      return;
    }
    waiters.push(resolve);
  });

const release = () => {
  active -= 1;
  const next = waiters.shift();
  if (next) {
    active += 1;
    next();
  }
};

const buildUrl = (path, params) => {
  const url = new URL(`${BASE_URL}${path.startsWith("/") ? path : `/${path}`}`);
  url.searchParams.set("api_key", API_KEY || "");
  Object.entries(params || {}).forEach(([key, value]) => {
    if (value === null || value === undefined || value === "") return;
    url.searchParams.set(key, String(value));
  });
  return url.toString();
};

export async function tmdbGet(path, params = {}, ttlMs = TTL.discover) {
  const url = buildUrl(path, params);
  const hit = cache.get(url);
  if (hit && hit.expires > Date.now()) return hit.value;

  const running = pending.get(url);
  if (running) return running;

  const job = (async () => {
    await acquire();
    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`TMDB ${response.status} on ${path}`);
      }
      const json = await response.json();
      cache.set(url, { value: json, expires: Date.now() + ttlMs });
      return json;
    } finally {
      release();
    }
  })();

  pending.set(url, job);
  try {
    return await job;
  } finally {
    pending.delete(url);
  }
}

export const imageUrl = (path, size = "w342") =>
  path ? `https://image.tmdb.org/t/p/${size}${path}` : "";

/** Drops every cached list. Used by the "Refresh" affordance on Home. */
export const clearDiscoveryCache = () => {
  cache.clear();
};
