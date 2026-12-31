/**
 * Movy adapter.
 *
 * Movy (movy.sx) exposes a public source API backed by api.wecollege.net:
 *
 *   GET /seed?mediaId={tmdb}                     -> { seed, ttlMs }
 *   GET /{agent}/sources?...&enc=2&seed={seed}   -> encrypted base64url blob
 *
 * The blob is decrypted in the browser with a small self-contained routine.
 * That routine is kept below verbatim from the site's own bundle so it stays
 * byte-for-byte in sync with the server's encryption. It only uses the seed
 * and the TMDB id as keys — there is no CAPTCHA and no account JWT involved.
 *
 * Movie: `id` is the TMDB id. TV: same endpoints take type=tv, seasonId and
 * episodeId. Several agents (miami, boise, ...) are tried in order.
 */

const { getText, getJson, UA } = require("./http.cjs");

const BASE = (process.env.MOVY_API_BASE || "https://api.wecollege.net").replace(/\/$/, "");
const TIMEOUT_MS = Number(process.env.MOVY_TIMEOUT_MS) || 9000;
const HEADERS = {
  Referer: "https://www.movy.sx/",
  Origin: "https://www.movy.sx",
  Accept: "application/json, text/plain, */*",
  "User-Agent": UA,
};
const AGENTS = ["miami", "boise", "seattle", "atlanta", "phoenix", "portland"];

const d = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174];
const i = [109,118,109,49];
const r = (e) => (e * (e + 1) & 1) === 0;
function o(e){return e>>>=0,e^=e>>>16,e=Math.imul(e,0x85ebca6b)>>>0,e^=e>>>13,e=Math.imul(e,0xc2b2ae35)>>>0,(e^=e>>>16)>>>0}
function u(e,a){return(e>>>=0,0==(a&=31))?e>>>0:(e<<a|e>>>32-a)>>>0}

// Verbatim from the site's client bundle. (payload, seed, mediaId) -> JSON text.
const decryptPayload = function(e,a,t){var s;let n=function(e){let a=e.replace(/-/g,"+").replace(/_/g,"/").padEnd(4*Math.ceil(e.length/4),"=");if("function"==typeof atob){let e=atob(a),t=new Uint8Array(e.length);for(let a=0;a<e.length;a++)t[a]=e.charCodeAt(a);return t}return new Uint8Array(globalThis.Buffer.from(a,"base64"))}(e),l=function(e,a,t){let s=function(e,a){let t;if(((t=e.length)*(t+1)&1)==1)return{S:function(e){let a=Array(256);for(let e=0;e<256;e++)a[e]=e;let t=0;for(let s=0;s<256;s++){t=t+a[s]+e.charCodeAt(s%e.length)&255;let n=a[s];a[s]=a[t],a[t]=n}return a}(e),acc:function(e){let a=0x67452301;for(let t=0;t<e.length;t++)a=u((a^Math.imul(e.charCodeAt(t),d[15&t]))>>>0,5);return o(a)}(e)};let s=Array(61),n=o(function(e){let a=0x811c9dc5;for(let t=0;t<e.length;t++)a=Math.imul(a^e.charCodeAt(t),0x1000193)>>>0;return o(a)}(e)^o(a>>>0^0x9e3779b9))>>>0;for(let e=0;e<8;e++)if(r(e)){let a=n%61;n=u(n+0x9e3779b9>>>0,7+(7&e)),s[a]=(n^o(n))>>>0,n=o(n+a>>>0)}else s[e]=d[15&e];return{S:s,acc:o(0xa5a5a5a5^n)>>>0}}(e,a),n=new Uint8Array(t),l=0;for(let e=0;e<t;){let a=function(e,a){var t,s;let n=e.S,l=e.acc,d=l%61,i=0-Number(d in n),r=n[d]>>>0,c=Math.imul(0x9e3779b9,a+1)>>>0,b=(((t=l)^(s=(r^c)>>>0))>>>0|(t&s&i)>>>0)>>>0;return l=o((b=(u(b+l>>>0,31&d)^u(l,31&Math.imul(d,7)))>>>0)+0x9e3779b9>>>0),n[d]=l>>>0,e.acc=l,l>>>0}(s,l++);n[e++]=255&a,e<t&&(n[e++]=a>>>8&255),e<t&&(n[e++]=a>>>16&255),e<t&&(n[e++]=a>>>24&255)}return n}(a,t,n.length);for(let e=0;e<n.length;e++)n[e]^=l[e];for(let e=0;e<i.length;e++)if(n[e]!==i[e])throw Error("decrypt failed: bad seed or tampered payload");return s=n.subarray(i.length),"u">typeof TextDecoder?new TextDecoder("utf-8").decode(s):globalThis.Buffer.from(s).toString("utf8")};

function parseSources(text) {
  const data = JSON.parse(text);
  const sources = Array.isArray(data.sources) ? data.sources : [];
  const subtitles = Array.isArray(data.subtitles) ? data.subtitles : [];
  return { sources, subtitles, thumbnail: data.thumbnail || "" };
}

function normalizeQuality(value) {
  const match = String(value || "").match(/(\d{3,4})p?/i);
  if (match) return Number(match[1]);
  if (/4k|2160/i.test(String(value || ""))) return 2160;
  return 0;
}

async function resolveMovy({
  tmdb,
  type = "movie",
  season,
  episode,
  title = "",
  year = "",
  imdbId = "",
} = {}) {
  if (!/^\d{1,10}$/.test(String(tmdb || ""))) return null;

  const seedUrl = `${BASE}/seed?${new URLSearchParams({ mediaId: String(tmdb) }).toString()}`;
  const seedResponse = await getJson(seedUrl, {
    headers: HEADERS,
    timeout: TIMEOUT_MS,
  });
  const seed = seedResponse.data && seedResponse.data.seed;
  if (seedResponse.status !== 200 || !seed) return null;

  for (const agent of AGENTS) {
    try {
      const params = {
        // The site double-encodes the title: encodeURIComponent() is applied
        // before the params are serialized by its HTTP client.
        title: encodeURIComponent(String(title || "")),
        mediaType: type === "tv" ? "tv" : "movie",
        year: String(year || ""),
        totalSeasons: "1",
        episodeId: String(Number(episode) || 1),
        seasonId: String(Number(season) || 1),
        tmdbId: String(tmdb),
        imdbId: String(imdbId || ""),
        enc: "2",
        seed,
      };
      const query = new URLSearchParams(params).toString();
      const response = await getText(`${BASE}/${agent}/sources?${query}`, {
        headers: HEADERS,
        timeout: TIMEOUT_MS,
      });
      if (response.status !== 200 || !response.body) continue;

      const { sources } = parseSources(decryptPayload(response.body, seed, String(tmdb)));
      if (!sources.length) continue;

      const candidates = sources
        .map((source) => {
          const url = String(source.url || "").trim();
          if (!/^https?:\/\//i.test(url)) return null;
          return {
            url,
            type: /\.m3u8|master\.m3u8/i.test(url) ? "hls" : source.type || "mp4",
            quality: normalizeQuality(source.quality || source.resolution || url),
            verified: true,
          };
        })
        .filter(Boolean)
        .sort((a, b) => b.quality - a.quality);

      if (!candidates.length) continue;

      return {
        source: "movy",
        server: "Movy",
        title: String(title || ""),
        year: String(year || ""),
        type: candidates[0].type,
        streamUrl: candidates[0].url,
        streams: [],
        candidates,
        referer: "https://movy.sx/",
        captions: [],
        captionsUrl: "",
        forceProxy: false,
      };
    } catch (error) {
      // A failed agent just means try the next one.
      void error;
    }
  }
  return null;
}

module.exports = { resolveMovy, MOVY_BASE: BASE };
