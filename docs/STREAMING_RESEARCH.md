# Stream extraction research — fast, free, low-buffer playback

Date: 2026-11-22
Scope: research only. Nothing implemented yet.

All timings below were measured live from this machine on 2026-11-22 with
`curl`-equivalent HTTP requests (Range requests where noted). Numbers are
single-run samples, not averages, but the gaps are large enough to be real.

---

## 1. TL;DR

1. **The biggest problem is not the source — it is that we proxy every video byte
   through our own server.** Server List 3 (Netnaija) and NetMirror already return
   a direct, CORS-enabled, H.264, range-seekable MP4. We still route it through
   `/api/proxy`, which is pure added latency and bandwidth.
2. **The production API is currently disabled.** `https://watchall-media.vercel.app`
   answers `402 Payment required — DEPLOYMENT_DISABLED` on every route. The most
   likely cause is free-tier usage being exhausted by streaming video through
   Vercel Functions. Vercel must never carry video bytes again.
3. **Server List 1 takes ~12 s to resolve and ends on a third-party Cloudflare
   Worker that is itself a proxy**, with no `Access-Control-Allow-Origin`. We then
   proxy it a second time. That is the 2-proxy chain users feel as buffering.
4. The fix is an architecture change, not a new site: **resolve → verify CORS →
   play direct**, and proxy only manifests (a few KB), only when required.
5. Best free sources measured: **NetMirror** (~0.7–2.4 s, up to 1080p, H.264,
   `ACAO: *`) and the **Netnaija/MovieBox CDN family** (already integrated, H.264,
   `ACAO: *`). Both are direct-play capable.

---

## 2. What the current app does

| Path | What happens | Cost |
| --- | --- | --- |
| `/api/extract` (S1 Viduki) | Queries 12 providers in parallel, probes up to 8 candidates, picks best | ~12 s, headless/browser sometimes |
| `/api/extract` (S2 Vidnest) | Same provider family via a different route | ~5–12 s |
| `/api/extract` (S3 Netnaija) | MovieBox-style API (`netnaija.film`) → signed MP4 | ~0.9–1.5 s |
| `/api/proxy` | Every manifest, segment and MP4 range is fetched by our server and re-sent | 100 % of video bytes |
| Client | `forceProxy: true` for S1 and S3 (`src/Pages/VideoPlayer.jsx`) | even CORS-open sources are proxied |

Server-side proxy extras in `server/index.js`: 64 MB buffering, in-memory segment
cache, and a 6-segment prefetch per manifest. These are good ideas applied to the
wrong layer — they multiply egress and are lost on every cold start.

---

## 3. Measurements (2026-11-22)

### 3.1 Current production API

```
GET https://watchall-media.vercel.app/                     → 402 DEPLOYMENT_DISABLED
GET https://watchall-media.vercel.app/api/servers          → 402 DEPLOYMENT_DISABLED
GET https://watchall-media.vercel.app/api/extract?...      → 402 DEPLOYMENT_DISABLED
```

Vercel returns `402 Payment required` when the account/project is blocked or over
its plan limits. Video proxying is the only thing in this project that can move
hundreds of GB, so it is the prime suspect.

### 3.2 Server List 1 (Viduki / Vidnest provider family)

```
extract (12 providers, all probed) .......... 12 040 ms
chosen: provider "Beta", type HLS
host: https://ss-cf.money-12.workers.dev/hls/<base64>
Access-Control-Allow-Origin ................. (none)
master.m3u8 ................................. 2 233 bytes, 1 168 ms
variant playlist ............................ 396 911 bytes (!), 940 ms
one 6 s segment (480p) ...................... 939 720 bytes, 3 395 ms  ≈ 2.2 Mbps
segment Content-Type ........................ font/woff  (deliberate obfuscation)
```

Notes:
- The `money-12.workers.dev` host is **already a Cloudflare Worker proxy** that
  embeds the upstream URL and the required `Referer` inside the path. We proxy the
  proxy.
- A 397 KB media playlist is pathological — every segment line carries a long
  base64 blob. hls.js must parse that before it can start.
- No CORS header means the browser cannot fetch it directly; a proxy is genuinely
  required for this source. The fix is to prefer sources that do not need it.

### 3.3 Server List 3 (Netnaija) — the same CDN as NetMirror

Local server, `GET /api/extract?tmdb=550&source=netnaija`:

```
resolve ..................................... ~0.9–1.5 s
streams: 360 / 480 / 720  all codecName "h264"
host: https://bcdnxw.hakunaymatata.com/resource/....mp4?sign=...&t=...
Range bytes=0-511 ........................... 206, 76 ms
Content-Type ................................ video/mp4
Access-Control-Allow-Origin ................. *
Accept-Ranges ............................... bytes
ftyp/moov ................................... at the front of the file (fast start)
```

This is the ideal case: a single direct MP4 URL, H.264, seekable, CORS-open,
~76 ms TTFB. Yet `VideoPlayer.jsx` sets `forceProxy: true` for `netnaija`, so every
byte goes through our server. Removing that alone would be a large win.

### 3.4 NetMirror (`net27.cc`) — new candidate

```
GET /api/embed-tmdb/550                → 200, 722 ms, 360/480/720, mp4
GET /api/embed-tmdb/872585             → 200, 2 359 ms, 360/480/1080
GET /api/embed-tmdb/913290 (Jawan)     → 200, 2 066 ms, 360/720/1080
GET /api/embed-tmdb/693134 (Dune 2)    → 200, 1 278 ms, no streams (not carried)
GET /api/embed-tmdb/1399?type=tv&se=1&ep=1 → 200, 1 620 ms, 360/480/720
GET /api/embed-tmdb/1396?type=tv&se=1&ep=1 → 200, 783 ms, 360/480/720/1080
CDN Range request                      → 206, 76 ms, video/mp4, ACAO: *, avc1
```

Coverage on the 7 titles sampled: 6/7 (misses only Dune Part Two). 1080p on
Oppenheimer, Jawan, The Dark Knight, Breaking Bad. Token expiry (`exp`) is roughly
8 hours out, so resolutions can be cached for 20–60 minutes safely.

### 3.5 Other sources checked

| Source | Resolve | Output | Direct-play? | Verdict |
| --- | --- | --- | --- | --- |
| Vidlink (`vidlink.pro` + `enc-dec.app`) | 0.9 s + 0.4 s | MP4, 360/480/720, **HEVC**, `requiresProxy: true` | No | 720p ceiling, HEVC, 429-prone |
| VixSrc (`vixsrc.to/api/...`) | 1.7 s → 403 | HLS H.264 + multi-audio/subs | Only with headers | Cloudflare-blocked from datacenter IPs |
| Videasy (`api.speedracelight.com`) | 0.4–0.7 s → 404 (endpoints rotated) | Encrypted payload | TBD | High quality, needs a crypto module |
| 4KHDHub (`4khdhub.fans`) | 1.8 s search page, 3–4 hops total | 1080p H.264 via hubcloud/r2 | Usually | Best quality, slowest to resolve |
| `vidfast.pro` | 1.8 s | HTML page, no public API | No | Iframe only |
| `vidsrc.to` | 0.6 s | HTML → rcp → m3u8 | No | Iframe or heavy scraper |
| `2embed.cc`, `autoembed.co`, `multiembed.mov` | 0.6–2.2 s | HTML / 403 | No | Iframe fallback only |
| Showbox/FebBox | 2–5 s | 1080p MP4 | Mostly | Needs cookie/quota management |
| Real-Debrid + Torrentio | 0.3–1 s | 4K direct | Yes | Paid (≈ €3/mo), best quality |

Rate limiting is real: `bcdnxw.hakunaymatata.com` started returning `429` after a
burst of ~10 requests from one IP and stayed throttled. This matters because a
server proxy puts **all users on one IP** — the fastest way to get 429s. Direct
playback puts each user on their own IP.

---

## 4. Why the current pipeline buffers

1. **Double hop.** Browser → our server → CDN → our server → browser. Every segment
   pays two round trips plus server CPU.
2. **One shared IP.** All viewers share the resolver/proxy IP, so CDN rate limits
   (429) hit everyone at once.
3. **Proxy on sources that do not need it.** Netnaija/NetMirror are CORS-open;
   `forceProxy` ignores that.
4. **Slow resolution.** 12 s for S1, plus a headless browser on some paths.
5. **Oversized manifests.** 397 KB playlist before the first segment request.
6. **Conservative ABR start.** `startLevel: 0` forces the lowest rendition first,
   so the picture is soft for the first ~10 s even on fast connections.
7. **Serverless limits.** Vercel Functions cap response bodies (4.5 MB on typical
   plans) and bill egress; 6-second 1080p segments can exceed that.
8. **No warm path.** A cold resolve on every play, with a 3-minute cache only.

---

## 5. Recommended architecture

**Resolve → verify → play direct. Proxy manifests only, and only when forced.**

```
Client (browser)
  │  1. GET /resolve?tmdb=..&type=..&s=..&e=..
  ▼
Resolver (small Node service, JSON only, no video bytes)
  │  - hedged requests: top 2 sources in parallel, first valid wins (2.5 s cap)
  │  - per-source adapter returns: url, type, quality, codec, headers, expires
  │  - CORS probe: Range 0-0 → look for Access-Control-Allow-Origin
  │  - cache resolution 20–30 min keyed by title+season+episode
  │  - source health score (success rate, TTFB) persisted
  ▼
Client
  ├─ needsProxy=false → <video src> / hls.js straight to the CDN   (0 % server bytes)
  ├─ manifest needs headers → /manifest proxy (a few KB, rewritten URLs)
  └─ segments need headers → /segment proxy (last resort)
```

Rules that make it fast:

- **Direct MP4 first.** If the adapter returns an MP4 with `ACAO: *` and
  `Accept-Ranges: bytes`, play it natively. No hls.js, no manifest, instant seek.
  This is exactly what NetMirror and Netnaija return today.
- **Probe CORS once at resolve time**, not per request. Store the result with the
  cached resolution.
- **Proxy manifests, not media.** Rewriting an `.m3u8` is ~2 KB of work; it removes
  the referer/origin problem for HLS sources whose segments are CORS-open.
- **Hedge.** Fire the top two sources together. p95 latency drops to the faster of
  the two instead of the sum.
- **Cache with expiry awareness.** Signed URLs here live ~8 h; a 30-minute cache is
  safe and turns repeat plays into ~50 ms.
- **Health scores.** After 3 failures in a row, demote a source for an hour. This
  removes the "try 12 providers every time" behaviour.

### Where the resolver should run (free)

| Host | Free limits | Good for |
| --- | --- | --- |
| **Oracle Cloud Always Free** (ARM Ampere) | 4 cores / 24 GB RAM, **10 TB egress/month** | Resolver + rare segment proxying. Best free option. |
| Cloudflare Workers | 100 k requests/day, no egress fee | JSON resolution and manifest rewriting only |
| Home PC + Cloudflare Tunnel | unlimited | Personal use; uptime depends on the PC |
| Vercel | 100 GB/month, 4.5 MB response cap | **Metadata only — never video** |

Vercel can keep serving the SPA and TMDB metadata. Video and extraction must move.

---

## 6. Player-level tuning (second-biggest win after direct play)

For direct MP4:
- `preload="auto"`, `playsinline`, no hls.js at all.
- The files are fast-start (`moov` before `mdat`), so first frame is immediate.
- Seek by byte range; the CDN already answers `206`.

For HLS (`src/Components/Player/playerUtils.js` → `hlsConfigFor`):
- `startLevel: -1` (auto) plus a real `abrEwmaDefaultEstimate` measured from a
  one-off 200 KB throughput probe. Today `startLevel: 0` guarantees a soft start.
- `maxBufferLength: 30`, `maxBufferSize: 60 MB`, `backBufferLength: 30`.
- `lowLatencyMode: false` for VOD (LL mode is for live and adds jitter).
- `startFragPrefetch: true`, `capLevelToPlayerSize: true` (already set).
- Optional: start at 720p when the probe shows > 8 Mbps, then let ABR climb.

Also worth adding:
- `<link rel="preconnect">` to the resolved CDN host as soon as resolution returns.
- Resolve on hover/focus (already in `streamPrefetch.js`) but **only the JSON
  resolution**, never media prefetch — server-side segment prefetch is what burns
  bandwidth.
- Show the poster frame immediately, swap to video on `canplay`.

---

## 7. Ranked source plan

| Rank | Source | Why | Watch-outs |
| --- | --- | --- | --- |
| 1 | **NetMirror** (`net27.cc/api/embed-tmdb/...`) | 0.7–2.4 s, 1080p, H.264, CORS `*`, direct MP4 | Carries only Netflix/Prime/Hotstar catalogue; ~429 on burst |
| 2 | **Netnaija / MovieBox CDN** (already integrated) | Same CDN family, H.264, CORS `*`, direct MP4 | Resolution cap reported as 480 for non-VIP; 720 streams present |
| 3 | **4KHDHub** | True 1080p H.264, r2/workers CDN | 3–4 scrape hops, 3–8 s, needs a real HTTP scraper |
| 4 | **VixSrc** | Clean HLS, multi-audio + subtitles | Cloudflare blocks datacenter IPs; needs a residential-ish host |
| 5 | **Videasy** | High bitrate, popular | Encrypted API, endpoints rotate, needs a crypto module |
| 6 | **Vidlink** | Easy API | 720p ceiling, HEVC, `requiresProxy`, 429-prone |
| 7 | **Iframe embed** (vidsrc/2embed/autoembed) | Zero server cost, instant | Ads, no custom controls, no resume |
| 8 | **Debrid + Torrentio** (paid) | 4K, instant, stable | Not free |

Practical composition: **NetMirror → Netnaija → 4KHDHub**, hedged 1+2, with VixSrc
as the HLS fallback and an iframe as the last resort.

---

## 8. Suggested implementation phases (not started)

**Phase 1 — stop the bleeding (small, high impact)**
- Drop `forceProxy` for sources whose CDN sends `ACAO: *` (probe at extract time).
- Move `/api/proxy` off Vercel; if it must stay, restrict it to manifests.
- Restore the deployment (check the Vercel dashboard / billing).

**Phase 2 — instant source**
- Add a NetMirror adapter (`/api/embed-tmdb/{tmdb}` + TV params).
- Direct MP4 playback path in the player (no hls.js when `type=mp4` + CORS ok).
- 30-minute resolution cache; hedge NetMirror against the current S3 adapter.

**Phase 3 — resolver service**
- Extract all adapters into a standalone service (Oracle Always Free or home PC).
- Health scoring, hedged requests, manifest-only proxy, structured logs with TTFB.

**Phase 4 — quality**
- 4KHDHub adapter for 1080p.
- ABR tuning + throughput probe + preconnect.
- Optional: VixSrc/Videasy for multi-audio and subtitles.

Expected outcome after Phase 1–2: first frame in **1–2 s** instead of ~12 s, 1080p
H.264 where available, and **~0 % of video bytes** through our infrastructure.

---

## 9. Risks and caveats

- These sources are unlicensed mirrors. They change domains, rotate tokens and get
  blocked without notice. Anything built on them needs health checks and a
  fallback chain — there is no "perfect, permanent" free source.
- Rate limits are per IP. Never let all users share one egress IP for media.
- HEVC streams (Vidlink, some NetMirror renditions) will not play in Chrome without
  hardware support; always prefer H.264 or check `codecName` before selecting.
- Signed URLs expire. Cache with the returned `exp`, not blindly.
- A legitimate alternative exists if reliability matters more than coverage:
  TMDB `watch/providers` deep links to Netflix/Prime, YouTube Movies, or public
  domain content on the Internet Archive. It is free and stable, but it does not
  play inside the app.

---

## 10. Appendix — endpoints observed

```
# NetMirror
GET https://net27.cc/api/embed-tmdb/{tmdbId}                 (Referer: https://net27.cc/)
GET https://net27.cc/api/embed-tmdb/{tmdbId}?type=tv&se=1&ep=1
→ { ok, mp4, streams:[{url,resolution,size}], captions:[], exp, sig, mode }

# Netnaija / MovieBox family (already in server/index.js)
https://netnaija.film/wefeed-h5api-bff/...  → signed MP4s on bcdnxw.hakunaymatata.com

# Vidlink
GET https://enc-dec.app/api/enc-vidlink?text={tmdbId}
GET https://vidlink.pro/api/b/movie/{encoded}?multiLang=0    (Referer: https://vidlink.pro)
→ stream.qualities.{360,480,720}.url  (HEVC, requiresProxy: true)

# VixSrc
GET https://vixsrc.to/api/movie/{tmdbId}   → { src }
GET https://vixsrc.to{src}                 → HTML with token / expires / playlist
GET {playlist}?token=..&expires=..&h=1     → master.m3u8

# Vidfast / vidsrc / 2embed / autoembed
HTML embeds only; need a browser or iframe.

# 4KHDHub
https://4khdhub.fans/  → search → post → hubcloud → direct 1080p
```
