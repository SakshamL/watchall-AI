import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import WatchPlayer from "../Components/Player/WatchPlayer";
import {
  AUTO_SERVER_ORDER,
  PLAYER_SERVERS,
  buildStreamCandidates,
  lookupSourceId,
  readStore,
  resumeKey,
  sanitizeServerText,
  serverDisplayName,
  sourceAliasFor,
  sourceIdFromValue,
} from "../Components/Player/playerUtils";
import {
  consumePrefetchedStream,
  prefetchKey,
} from "../Services/streamPrefetch";
import { movieAPI } from "../Services/api";

const imageUrl = (path, size) =>
  path ? `https://image.tmdb.org/t/p/${size}${path}` : "";

const SOURCE_TIMEOUTS = {
  vidly: 30000,
  vidrock: 18000,
  movy: 18000,
  viduki: 45000,
  vidnest: 35000,
  netmirror: 15000,
  netnaija: 20000,
  khdhub: 25000,
  hdhub4u: 25000,
  vixsrc: 20000,
  vaplayer: 30000,
};

const sourceTimeoutMs = (source) => SOURCE_TIMEOUTS[source] || 15000;

const buildMetadata = (details) => {
  if (!details) return null;
  const runtime = Number(
    details.runtime || details.episode_run_time?.[0] || 0
  );
  const rating = Number(details.vote_average);
  const date = details.release_date || details.first_air_date || "";
  return {
    title: details.title || details.name || "Now playing",
    subtitle: details.tagline || details.overview || "WatchAll",
    originalLanguage:
      typeof details.original_language === "string"
        ? details.original_language
        : "",
    year: String(date).slice(0, 4),
    runtime: Number.isFinite(runtime) ? runtime : 0,
    rating: Number.isFinite(rating) && rating > 0 ? rating.toFixed(1) : "",
    poster: imageUrl(details.poster_path, "w500"),
    backdrop: imageUrl(
      details.backdrop_path || details.poster_path,
      "w1280"
    ),
  };
};

const extractionMessage = (data, fallback) =>
  sanitizeServerText(
    (data && typeof data.error === "string" && data.error) || fallback
  );

// The server answers every extraction with a ready-to-play signed URL
// (`manifestUrl`). It is valid for four hours, so playback never needs a second
// authorization request. When the CDN needs our backend (CORS/referer gates)
// the signed URL is the primary source; otherwise the CDN is played directly
// for speed and the signed URL rides along as an instant fallback.
const signedManifest = (data) =>
  data && typeof data.manifestUrl === "string" && data.manifestUrl.startsWith("/api/")
    ? data.manifestUrl
    : "";

const signedEntry = (item) =>
  item &&
  typeof item.manifestUrl === "string" &&
  item.manifestUrl.startsWith("/api/")
    ? item.manifestUrl
    : "";

const sourceForData = (data, { server = null, forceProxy = false } = {}) => {
  const signed = signedManifest(data);
  const needsProxy = !!data.forceProxy || forceProxy;
  const primaryNoReferer = !!data.primaryNoReferer;
  const raw = [
    ...(Array.isArray(data.candidates) ? data.candidates : []),
    ...(Array.isArray(data.streams) ? data.streams : []),
  ].filter((item) => item && typeof item === "object" && item.url);

  const candidates = [];
  const push = (url, extra = {}) => {
    if (typeof url !== "string" || !url) return;
    if (candidates.some((item) => item.url === url)) return;
    const proxyReferer =
      extra.referer !== undefined ? extra.referer : data.referer || "";
    candidates.push({
      url,
      type: extra.type || data.type,
      quality: Number(extra.quality || extra.height) || 0,
      codec: extra.codec || "",
      label: extra.label || "",
      verified: extra.verified !== false,
      forceProxy: !!extra.forceProxy,
      referer: extra.forceProxy ? proxyReferer : "",
    });
  };
  // Try a CDN URL directly first, then immediately fall back to its signed
  // proxy URL. Keeping the proxy fallback right next to its own candidate
  // avoids walking through lower-priority servers when a CDN rejects the
  // browser's Referer header (for example Vidly's Prism MP4s answer 429 with a
  // Referer but 206 without one, so the proxy is what makes them play).
  const pushDirectWithFallback = (url, extra, signedFallback) => {
    push(url, extra);
    if (signedFallback) {
      push(signedFallback, { ...extra, forceProxy: false });
    }
  };

  // Primary source: signed manifest when the backend is required, direct CDN
  // otherwise (fastest path, still a single request from click to first byte).
  // No-referer streams (Vidly/Prism) cannot be loaded direct in a browser: the
  // browser always attaches our own origin as Referer and the CDN answers 429.
  // The signed playback URL omits `r`, so the backend proxy sends no Referer.
  if (needsProxy || primaryNoReferer) {
    if (signed) {
      push(signed, { verified: true });
    } else {
      push(data.streamUrl, {
        verified: true,
        forceProxy: needsProxy,
        referer: primaryNoReferer ? "" : data.referer || "",
      });
    }
  } else {
    pushDirectWithFallback(data.streamUrl, { verified: true }, signed);
  }

  raw.forEach((item) => {
    const itemSigned = signedEntry(item);
    const itemNoReferer = !!item.noReferer;
    const itemMeta = {
      type: item.type || data.type,
      quality: item.quality || item.height,
      codec: item.codec,
      label: item.label,
      verified: item.verified,
      forceProxy: needsProxy && !itemSigned,
      referer: itemNoReferer ? "" : data.referer || "",
    };
    if (needsProxy || itemNoReferer) {
      if (itemSigned) {
        push(itemSigned, itemMeta);
      } else {
        push(item.url, {
          ...itemMeta,
          forceProxy: true,
          referer: itemNoReferer ? "" : data.referer || "",
        });
      }
    } else {
      pushDirectWithFallback(item.url, itemMeta, itemSigned);
    }
  });

  if (signed && needsProxy) push(signed, { verified: true });

  if (!candidates.length) {
    buildStreamCandidates(data).forEach((item) => push(item.url, item));
  }

  return {
    streamUrl: candidates[0]?.url || data.streamUrl,
    type: data.type,
    server: data.server || server || null,
    referer: needsProxy && signed ? "" : data.referer || "",
    forceProxy: needsProxy && !signed,
    candidates,
    // Keep the quality list aligned with the candidate URLs the engine plays.
    // When the backend proxy is in use those candidates are pre-signed paths,
    // so map each quality stream to its signed manifestUrl as well.
    streams: (Array.isArray(data.streams) ? data.streams : []).map((item) => {
      const itemSigned = signedEntry(item);
      return needsProxy && itemSigned
        ? { ...item, url: itemSigned, originalUrl: item.url }
        : item;
    }),
    captions: Array.isArray(data.captions) ? data.captions : [],
    captionsUrl: data.captionsUrl || "",
    preferDash: data.type === "dash" || !!data.preferDash,
  };
};

const VideoPlayer = ({ mediaType = "movie" }) => {
  const { id } = useParams();
  const isTv = mediaType === "tv";
  const tmdbId = String(id ?? "").match(/\d+/)?.[0] || String(id ?? "").trim();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const requestedSeason = Number(searchParams.get("season"));
  const requestedEpisode = Number(searchParams.get("episode"));
  const season =
    Number.isFinite(requestedSeason) && requestedSeason > 0 ? requestedSeason : 1;
  const episode =
    Number.isFinite(requestedEpisode) && requestedEpisode > 0
      ? requestedEpisode
      : 1;
  // Each episode keeps its own resume point and player state.
  const mediaId = isTv ? `tv-${id}-s${season}e${episode}` : `movie-${id}`;
  const urlSourceValue = searchParams.get("source");
  const hasExplicitSource = Boolean(urlSourceValue);
  const storedResume = readStore(resumeKey(mediaId), null);
  const resumeServerId = lookupSourceId(storedResume?.server);
  const initialSource = hasExplicitSource
    ? sourceIdFromValue(urlSourceValue)
    : resumeServerId || "auto";
  const [sourceId, setSourceId] = useState(initialSource);
  const [metadata, setMetadata] = useState(null);
  const [source, setSource] = useState(null);
  const [sourceLoading, setSourceLoading] = useState(true);
  const [sourceError, setSourceError] = useState(null);
  const [loadingMessage, setLoadingMessage] = useState(
    "Finding a working stream…"
  );
  const [activeServer, setActiveServer] = useState(null);
  const [nextEpisode, setNextEpisode] = useState(null);
  const [notice, setNotice] = useState(null);
  const [initialTime, setInitialTime] = useState(0);
  const [retryToken, setRetryToken] = useState(0);
  const [failedSources, setFailedSources] = useState(() => new Set());
  const languageRef = useRef("");
  const listSwitchRef = useRef("");
  // A fresh Continue/Resume launch starts on the remembered server and is
  // allowed to walk the canonical fallback order if that server cannot play.
  const resumeFallbackRef = useRef(initialSource !== "auto");
  const resumeTriedRef = useRef(new Set([initialSource]));

  const markSourceFailed = useCallback((target) => {
    if (!target) return;
    setFailedSources((previous) => {
      if (previous.has(target)) return previous;
      const next = new Set(previous);
      next.add(target);
      return next;
    });
  }, []);

  const clearSourceFailed = useCallback((target) => {
    if (!target) return;
    setFailedSources((previous) => {
      if (!previous.has(target)) return previous;
      const next = new Set(previous);
      next.delete(target);
      return next;
    });
  }, []);

  // An explicit ?source=... always wins. When the parameter is absent, do not
  // reset a resume launch back to Auto; the initial state already used the
  // saved server.
  useEffect(() => {
    if (!urlSourceValue) return;
    setSourceId(sourceIdFromValue(urlSourceValue));
  }, [urlSourceValue]);

  // Rewrite any valid source value to its generic alias so the address bar
  // never exposes a server name. Unknown/legacy values resolve to Auto. A resume
  // launch without ?source= is also normalized to its generic alias.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const current = params.get("source");
    const normalized = sourceAliasFor(sourceId);
    if (current === normalized) return;
    if (!current && sourceId === "auto") return;
    params.set("source", normalized);
    navigate(`/${mediaType}/${id}/watch?${params.toString()}`, {
      replace: true,
    });
  }, [id, mediaType, navigate, sourceId]);

  const autoFailedRef = useRef(new Set());
  const currentAutoSourceRef = useRef("");

  useEffect(() => {
    setFailedSources(new Set());
    autoFailedRef.current = new Set();
    listSwitchRef.current = "";
  }, [mediaId]);

  const selectSource = useCallback(
    (nextSource) => {
      const params = new URLSearchParams(window.location.search);
      if (!nextSource || nextSource === "auto") {
        params.set("source", "auto");
      } else {
        params.set("source", sourceAliasFor(nextSource));
      }
      const query = params.toString();
      navigate(`/${mediaType}/${id}/watch${query ? `?${query}` : ""}`, {
        replace: true,
      });
    },
    [id, mediaType, navigate]
  );

  const fallbackToNextServer = useCallback(
    (failedSource, reason = "") => {
      if (!resumeFallbackRef.current) return false;
      if (failedSource) resumeTriedRef.current.add(failedSource);

      const nextSource =
        AUTO_SERVER_ORDER.find(
          (candidate) => !resumeTriedRef.current.has(candidate)
        ) || "";

      if (!nextSource) {
        resumeFallbackRef.current = false;
        return false;
      }

      resumeTriedRef.current.add(nextSource);
      listSwitchRef.current = nextSource;
      setSourceError(null);
      setSourceLoading(true);
      setNotice({
        id: Date.now(),
        text: `${reason ? `${reason} ` : ""}Trying ${serverDisplayName(nextSource)}…`,
        tone: "error",
        duration: 4200,
      });
      setSourceId(nextSource);
      selectSource(nextSource);
      return true;
    },
    [selectSource]
  );

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const stored = readStore(resumeKey(mediaId), null);
    const startAt = Number(stored?.position);

    const switchingList = listSwitchRef.current === sourceId;
    listSwitchRef.current = "";

    setInitialTime(Number.isFinite(startAt) && startAt > 5 ? startAt : 0);
    setSource(null);
    setSourceError(null);
    setSourceLoading(true);
    setActiveServer(null);
    setNotice(null);
    setLoadingMessage(
      switchingList
        ? `Trying ${serverDisplayName(sourceId)}…`
        : sourceId === "netnaija"
          ? "Matching this title…"
          : "Getting your stream ready…"
    );

    const start = async () => {
      let details = null;
      try {
        details = isTv
          ? await movieAPI.getTvDetails(tmdbId)
          : await movieAPI.getMovieDetails(tmdbId);
      } catch {
        details = null;
      }
      if (cancelled) return;

      if (details) {
        setMetadata(buildMetadata(details));
        languageRef.current =
          typeof details.original_language === "string"
            ? details.original_language
            : "";

        if (isTv) {
          const seasons = Array.isArray(details.seasons) ? details.seasons : [];
          const currentSeason = seasons.find(
            (item) => Number(item.season_number) === season
          );
          const currentEpisodeCount = Number(currentSeason?.episode_count || 0);
          if (currentSeason && episode < currentEpisodeCount) {
            setNextEpisode({ season, episode: episode + 1 });
          } else {
            const nextSeason = seasons
              .filter(
                (item) =>
                  Number(item.season_number) > season &&
                  Number(item.episode_count || 0) > 0
              )
              .sort(
                (a, b) =>
                  Number(a.season_number) - Number(b.season_number)
              )[0];
            setNextEpisode(
              nextSeason
                ? { season: Number(nextSeason.season_number), episode: 1 }
                : null
            );
          }
        } else {
          setNextEpisode(null);
        }
      }

      const lang = languageRef.current;
      const langParam = lang ? `&lang=${encodeURIComponent(lang)}` : "";
      const episodeParam = isTv ? `&season=${season}&episode=${episode}` : "";

      const tryOne = async (src) => {
        // Netnaija matches on the canonical title and release year.
        const titleParam =
          src === "netnaija" && details
            ? `&title=${encodeURIComponent(
                details.title || details.name || ""
              )}&year=${encodeURIComponent(
                String(details.release_date || details.first_air_date || "").slice(0, 4)
              )}`
            : "";

        const prefetched =
          isTv || sourceId === "auto"
            ? null
            : consumePrefetchedStream(
                prefetchKey({
                  mediaId: tmdbId,
                  mediaType: "movie",
                  source: src,
                  language: lang,
                })
              );

        let data = prefetched;
        if (!data) {
          let response;
          try {
            const fetchPromise = fetch(
              `/api/extract?tmdb=${encodeURIComponent(tmdbId)}&type=${mediaType}&source=${src}${langParam}${titleParam}${episodeParam}`
            );
            const timeoutPromise = new Promise((_, reject) =>
              window.setTimeout(
                () => reject(new Error("TIMEOUT")),
                sourceTimeoutMs(src)
              )
            );
            response = await Promise.race([fetchPromise, timeoutPromise]);
          } catch (error) {
            // timeout or network error
            throw error?.message === "TIMEOUT"
              ? new Error("Request timed out.")
              : error;
          }
          try {
            data = await response.json();
          } catch {
            data = null;
          }
          if (cancelled) return null;
          if (!response.ok || !data?.streamUrl) {
            throw new Error(
              extractionMessage(
                data,
                `${serverDisplayName(src)} could not find a playable stream.`
              )
            );
          }
        }
        return { data, src };
      };

      const isAuto = sourceId === "auto";

      // Auto mode delegates the server walk to the backend chain, which already
      // hedges fast sources and time-limits slow ones. The loader only shows
      // generic server labels while it works; a codec failure adds that source
      // to `exclude` so the next pass picks a different server.
      const progressTimer = isAuto
        ? window.setInterval(() => {
            const names = AUTO_SERVER_ORDER.filter(
              (s) => !autoFailedRef.current.has(s)
            );
            const step = Math.floor(Date.now() / 1500) % Math.max(1, names.length);
            setLoadingMessage(
              `Checking ${serverDisplayName(names[step] || "server")}…`
            );
          }, 1500)
        : null;

      const tryAuto = async () => {
        // Walk the canonical order on the client so Vidly, VidRock, Viduki and
        // Vidnest are all included in the exact requested sequence.
        const order = AUTO_SERVER_ORDER.filter(
          (source) => !autoFailedRef.current.has(source)
        );
        let lastError = null;

        for (const candidate of order) {
          if (cancelled) return null;
          try {
            const result = await tryOne(candidate);
            if (cancelled) return null;
            if (result?.data?.streamUrl) return result.data;
          } catch (error) {
            if (cancelled) return null;
            lastError = error;
          }
        }

        if (lastError) throw lastError;
        throw new Error("No server could find a playable stream for this title.");
      };

      try {
        let data = null;
        if (isAuto) {
          data = await tryAuto();
        } else {
          const single = await tryOne(sourceId);
          data = single?.data;
        }
        if (cancelled || !data?.streamUrl) return;
        const resolvedSource = isAuto
          ? lookupSourceId(data.source) ||
            lookupSourceId(currentAutoSourceRef.current) ||
            "auto"
          : sourceId;
        clearSourceFailed(resolvedSource);
        currentAutoSourceRef.current = resolvedSource;
        setSource(sourceForData(data));
        setActiveServer(resolvedSource);
        setSourceError(null);
        setSourceLoading(false);
        setLoadingMessage("");
        try {
          localStorage.setItem(`watchall:preferred-source:${tmdbId}`, resolvedSource);
        } catch {
          void 0;
        }
      } catch (error) {
        if (cancelled || error?.name === "AbortError") return;
        if (isAuto) {
          setSourceError({
            title: "No playable stream found",
            message:
              error.message ||
              "None of the available servers had a playable stream for this title. Try again or choose a specific server.",
          });
        } else {
          markSourceFailed(sourceId);
          if (
            fallbackToNextServer(
              sourceId,
              "That server could not start this title."
            )
          ) {
            return;
          }
          setSourceError({
            title: "Unable to start playback",
            message:
              error.message ||
              "The stream could not be started. Try another server or choose another server.",
          });
        }
        setSourceLoading(false);
        setLoadingMessage("");
      } finally {
        if (progressTimer) window.clearInterval(progressTimer);
      }
    };

    try {
      start();
    } catch (e) {
      console.error("start() sync throw:", e);
    }

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    clearSourceFailed,
    episode,
    fallbackToNextServer,
    id,
    isTv,
    markSourceFailed,
    mediaId,
    mediaType,
    retryToken,
    season,
    sourceId,
    tmdbId,
  ]);

  useEffect(() => {
    const title = metadata?.title;
    document.title = title ? `${title} · WatchAll` : "WatchAll";
    return () => {
      document.title = "WatchAll Media";
    };
  }, [metadata]);

  const switchServer = useCallback(
    (name) => {
      const nextSource = lookupSourceId(name);
      if (!nextSource || nextSource === "auto") return;

      if (nextSource === activeServer || nextSource === sourceId) {
        setNotice({
          id: Date.now(),
          text: `Already playing from ${serverDisplayName(nextSource)}.`,
          tone: "default",
        });
        return;
      }

      resumeFallbackRef.current = false;
      resumeTriedRef.current = new Set();
      listSwitchRef.current = nextSource;
      setSourceError(null);
      setSourceLoading(true);
      setNotice(null);
      setLoadingMessage(`Trying ${serverDisplayName(nextSource)}…`);
      setSourceId(nextSource);
      selectSource(nextSource);
    },
    [activeServer, selectSource, sourceId]
  );

  const switchSourceList = useCallback(
    (nextSource) => {
      const normalized = lookupSourceId(nextSource);
      if (!normalized || normalized === sourceId) return;
      if (sourceLoading) return;
      resumeFallbackRef.current = false;
      resumeTriedRef.current = new Set();
      listSwitchRef.current = normalized;
      setSourceError(null);
      setSourceLoading(true);
      setNotice(null);
      setLoadingMessage(`Trying ${serverDisplayName(normalized)}…`);
      setSourceId(normalized);
      selectSource(normalized);
    },
    [selectSource, sourceId, sourceLoading]
  );

  const handleFatalPlaybackError = useCallback(
    (error) => {
      markSourceFailed(sourceId);

      if (sourceId === "auto") {
        const current = currentAutoSourceRef.current;
        if (current) autoFailedRef.current.add(current);
        const remaining = AUTO_SERVER_ORDER.filter(
          (source) => !autoFailedRef.current.has(source)
        );
        if (remaining.length > 0) {
          setNotice({
            id: Date.now(),
            text: `${error?.title || "Playback failed"}. Trying next server…`,
            tone: "error",
            duration: 4000,
          });
          setRetryToken((value) => value + 1);
          return;
        }
        setSourceError({
          title: "No playable stream found",
          message:
            "None of the available servers had a playable stream for this title. Try again or choose another server.",
        });
        setSourceLoading(false);
        return;
      }

      if (
        fallbackToNextServer(
          sourceId,
          error?.title || "Playback failed on the saved server."
        )
      ) {
        return;
      }
    },
    [fallbackToNextServer, markSourceFailed, sourceId]
  );

  const handleRetrySource = useCallback(() => {
    listSwitchRef.current = sourceId;
    setRetryToken((value) => value + 1);
  }, [sourceId]);

  const handleBack = useCallback(() => {
    if (window.history.length > 1) navigate(-1);
    else navigate("/");
  }, [navigate]);

  const handleNextEpisode = useCallback(() => {
    if (!nextEpisode || !isTv) return;
    const params = new URLSearchParams(window.location.search);
    params.set("season", String(nextEpisode.season));
    params.set("episode", String(nextEpisode.episode));
    params.set("source", sourceAliasFor(sourceId));
    navigate(`/tv/${id}/watch?${params.toString()}`);
  }, [id, isTv, navigate, nextEpisode, sourceId]);

  const otherSourceId = sourceId === "vidnest" ? "viduki" : "vidnest";
  const otherSourceLabel = serverDisplayName(otherSourceId);
  const currentSourceFailed =
    failedSources.has(sourceId) || Boolean(sourceError);
  const bothSourcesFailed =
    currentSourceFailed && failedSources.has(otherSourceId);

  const handleTryOtherSource = useCallback(() => {
    switchSourceList(otherSourceId);
  }, [otherSourceId, switchSourceList]);

  const isEmbed = source?.type === "embed";

  return (
    <>
      <title>
        {metadata?.title ? `${metadata.title} · WatchAll` : "WatchAll"}
      </title>
      {isEmbed ? (
        <div className="wa-embed-player">
          {sourceLoading ? (
            <div className="wa-player-loading">{loadingMessage || "Loading…"}</div>
          ) : sourceError ? (
            <div className="wa-player-error">
              <h2>{sourceError.title || "Unable to load the video"}</h2>
              <p>{sourceError.message || "Try another server."}</p>
            </div>
          ) : (
            <iframe
              src={source.streamUrl}
              title={metadata?.title || "Stream player"}
              allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
              allowFullScreen
              style={{ width: "100%", height: "100%", border: 0, background: "#000" }}
            />
          )}
        </div>
      ) : (
        <WatchPlayer
          source={source}
          sourceLoading={sourceLoading}
          sourceError={sourceError}
          loadingMessage={loadingMessage}
          metadata={metadata}
          originalLanguage={metadata?.originalLanguage || ""}
          mediaId={mediaId}
          initialTime={initialTime}
          servers={PLAYER_SERVERS}
          serversReady
          activeServer={activeServer}
          switchingServer={null}
          onSelectServer={switchServer}
          onRetrySource={handleRetrySource}
          onTryOtherSource={handleTryOtherSource}
          otherSourceLabel={otherSourceLabel}
          bothSourcesFailed={bothSourcesFailed}
          onBack={handleBack}
          onFatalPlaybackError={handleFatalPlaybackError}
          autoMode={sourceId === "auto"}
          notice={notice}
          nextEpisode={nextEpisode}
          onNextEpisode={handleNextEpisode}
        />
      )}
    </>
  );
};

export default VideoPlayer;
