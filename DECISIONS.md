# Decisions & Assumptions — "Perfectly Curated" Discovery

## Project snapshot

| Item | Detected value | Evidence |
|---|---|---|
| Platform / UI | Web (React/Vite/Tailwind) + Android mobile (Compose) + Android TV (Compose) | src/, native/mobile, native/tv |
| Language / JVM | Kotlin 2.x / JDK 17 (Android Studio JBR) | native/build.gradle.kts |
| DI | Manual factory (`WatchAllGraph`) | native/core/.../WatchAllGraph.kt |
| Async | Coroutines + Flow | HomeViewModel, WatchAllRepository |
| Persistence | JSON files in `filesDir` + SharedPreferences (no Room) | FeedCache, PreferencesStore, AvailabilityLedger |
| Networking | OkHttp + manual Gson/HttpUrl (native); fetch (web) | TmdbClient, Services/api.jsx |
| JSON | Gson (native), plain JSON (web) | TmdbClient |
| Image loader | Coil 3 (native), `<img>` (web) | Common.kt, HomePosterCard.jsx |
| TMDB key location | `VITE_TMDB_API_KEY` (web), `BuildConfig.TMDB_API_KEY` from `local.properties` (native) | api.jsx, TmdbClient |
| TMDB client exists? | yes (`TmdbClient.kt`, `Services/api.jsx`) | extended, not duplicated |
| Existing title model | `MediaSummary` (native), raw TMDB JSON (web) | Models.kt |
| Playback source | ExoPlayer/Media3 (native), HTML5 video (web) | PlayerViewModel |
| Min SDK / target SDK | unchanged (project defaults) | build.gradle.kts |
| Package root | `com.watchall.core` (native), `src/` (web) |  |

## Assumptions (defaults applied)

| # | Assumption | Why | Reversible? |
|---|---|---|---|
| 1 | Availability is modelled as an on-device ledger of titles actually opened/played, not a server catalogue. | The app has no owned/licensed catalogue; TMDB alone cannot tell what is playable. Rows that depend on it (Ready to Play) drop when empty; other shelves use the ledger only as a boost so cold start still shows ≥ 8 rows. | Yes — swap the ledger for a real availability feed if one is added later. |
| 2 | Native persistence stays on JSON files / SharedPreferences; Room was not introduced. | Offline gradle dependencies risk on this machine; existing `FeedCache`/`PreferencesStore` already cover the need. | Yes — migrate to Room later without changing the discovery API. |
| 3 | `with_original_language` for South Indian is issued as four separate requests and merged client-side, per the brief. | TMDB accepts only one value per request. | Yes. |
| 4 | Personal rows need five ledger entries before appearing. | Avoids fabricating a profile from a single click. | Yes — threshold is one constant. |
| 5 | Analytics is a local ring buffer only (no backend). | Zero recurring cost requirement. | Yes — `track`/`Analytics.log` can be pointed at a backend later. |
| 6 | Web "More like this" reads TMDB similar/recommendations/keywords plus a genre+language discover pass. | Matches the brief's pipeline without extra infrastructure. | Yes. |
| 7 | Native `MediaSummary` gained `voteCount`, `popularity`, `originCountry`, `collectionId`, `releaseDate` with defaults, so existing callers keep compiling. | Backwards-compatible extension of the shared model. | Yes. |

## Deviations from the brief

| Section | Deviation | Reason |
|---|---|---|
| §3 (schema) | No Room/SQL tables; JSON files instead. | See assumption 2. |
| §3 (availability join) | Availability is a soft boost, not a hard join for every row. | The app has no catalogue; a hard join would produce an empty app on first launch. |
| §5 (free_now) | Renamed to "Ready to Play" and sourced from the ledger. | No owned catalogue to mark `source='owned'`. |
| §10 (analytics) | No server endpoint; events stay on device. | Zero recurring cost. |
| §12 (UX) | Web hero keeps the existing 4-card grid; native cards keep their current styling. | Avoids a risky visual rewrite; card contract (poster 2:3, rating, language) is honoured. |
| §13 (airplane mode) | Web renders from in-memory cache only within a session; native renders from `FeedCache` on cold start. | Web has no persistent service worker in this repo. |

## Backup

- Snapshot: `.backups/pre-discovery-20261127_125950/source-snapshot.zip`
- Revert instructions: `.backups/pre-discovery-20261127_125950/REVERT.txt`
- Git HEAD before this work: `de66c4e923a9810f9ff6f35ebf41a603a157ba85`
