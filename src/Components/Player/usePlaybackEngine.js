import { useCallback, useEffect, useRef, useState } from "react";

import {
  captionPreferenceValue,
  captionsKey,
  clamp,
  codecKind,
  detectSourceType,
  deviceSupportsHevc,
  hlsConfigFor,
  maxQualityIndex,
  parseSubtitleText,
  preferredAudioTrackIndex,
  preferredCaptionTrackIndex,
  prefsKey,
  proxyUrl,
  readStore,
  sniffSourceType,
  streamUrlFor,
  writeStore,
} from "./playerUtils";

// hls.js is the single largest dependency in the app and only the watch page
// needs it. Importing it at module scope put it in the entry chunk, so every
// visitor downloaded the player before seeing the home page. Loading it here,
// on demand, keeps it in its own chunk.
let hlsModulePromise = null;

// A silent network/proxy stall can leave a progressive MP4 element in
// waiting/stalled without a fatal media error. Give the stream a normal
// buffering window first, then self-heal before the user has to refresh.
const STALL_NO_PROGRESS_MS = 20_000;
const STALL_RECOVERY_THROTTLE_MS = 18_000;
const STALL_HEALTHY_RESET_MS = 60_000;

const loadHls = () => {
  if (!hlsModulePromise) {
    hlsModulePromise = import("hls.js")
      .then((module) => module.default || module)
      .catch((error) => {
        hlsModulePromise = null;
        throw error;
      });
  }
  return hlsModulePromise;
};

const makeSnapshot = () => ({
  status: "idle",
  engine: "",
  currentTime: 0,
  duration: 0,
  bufferedEnd: 0,
  seekableStart: 0,
  seekableEnd: 0,
  volume: 1,
  muted: false,
  playbackRate: 1,
  isLive: false,
  qualities: [],
  quality: -1,
  activeQualityHeight: 0,
  audioTracks: [],
  audioTrack: -1,
  textTracks: [],
  textTrack: -1,
  error: null,
  autoplayBlocked: false,
  isBuffering: false,
  isSeeking: false,
  bitrate: 0,
});

const mediaErrorFor = (video) => {
  const error = video?.error;
  if (!error) return null;
  if (error.code === 1) return null;
  if (error.code === 2) {
    return {
      code: "NETWORK_ERROR",
      title: "Playback interrupted",
      message: "The stream stopped responding. Try again or choose another server.",
    };
  }
  if (error.code === 3) {
    return {
      code: "DECODE_ERROR",
      title: "This device cannot decode the stream",
      message: "Try another server or a lower quality stream.",
    };
  }
  if (error.code === 4) {
    return {
      code: "UNSUPPORTED",
      title: "This video format is not supported",
      message: "Try another server. Some TV browsers cannot play every codec.",
    };
  }
  return {
    code: "MEDIA_ERROR",
    title: "Something went wrong",
    message: "Playback could not continue. Try again or switch servers.",
  };
};

export function usePlaybackEngine({
  source,
  initialTime = 0,
  profile,
  onFatalError,
  mediaId,
  originalLanguage = "",
  autoMode = false,
}) {
  const videoRef = useRef(null);
  const hlsRef = useRef(null);
  const dashRef = useRef(null);
  const profileRef = useRef(profile);
  const autoModeRef = useRef(autoMode);
  autoModeRef.current = autoMode;
  const onFatalRef = useRef(onFatalError);
  const sourceRef = useRef(source);
  const mediaIdRef = useRef(mediaId);
  const originalLanguageRef = useRef(originalLanguage);
  const audioUserSelectedRef = useRef(false);
  const textUserSelectedRef = useRef(false);
  const pendingStartRef = useRef(Number(initialTime) || 0);
  const initialTimeRef = useRef(Number(initialTime) || 0);
  const timeRef = useRef(0);
  const attachedRef = useRef(false);
  const fatalRef = useRef(false);
  const resumeEligibleRef = useRef(true);
  const captionsPrefRef = useRef(
    captionPreferenceValue(readStore(captionsKey, null))
  );
  const prefsRef = useRef(null);
  const snapshotRef = useRef(null);
  const candidatesRef = useRef([]);
  const candidateIndexRef = useRef(0);
  const mp4StreamsRef = useRef([]);
  const manualQualityRef = useRef(false);
  const captionsLoadedRef = useRef(false);
  const externalTracksRef = useRef([]);
  const retryTimersRef = useRef(new Set());
  const stallWatchRef = useRef({
    lastTime: 0,
    hasProgress: false,
    noProgressSince: 0,
    lastRecoveryAt: 0,
    recoveryCount: 0,
    healthySince: 0,
  });
  const [snapshot, setSnapshot] = useState(makeSnapshot);
  const [resumedFrom, setResumedFrom] = useState(0);
  const [reloadToken, setReloadToken] = useState(0);
  const [candidateToken, setCandidateToken] = useState(0);

  profileRef.current = profile;
  onFatalRef.current = onFatalError;
  sourceRef.current = source;
  mediaIdRef.current = mediaId;
  originalLanguageRef.current = originalLanguage;
  snapshotRef.current = snapshot;

  if (!prefsRef.current) {
    const stored = readStore(prefsKey, {});
    prefsRef.current = {
      volume: clamp(Number(stored?.volume ?? 1), 0, 1),
      muted: !!stored?.muted,
      rate: clamp(Number(stored?.rate ?? 1), 0.25, 2),
    };
  }

  const patch = useCallback((updates) => {
    setSnapshot((previous) => ({ ...previous, ...updates }));
  }, []);

  const requestPlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    patch({ autoplayBlocked: false });
    try {
      const playPromise = video.play();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch(() => {
          setSnapshot((previous) =>
            previous.status === "playing"
              ? previous
              : { ...previous, autoplayBlocked: true, status: "paused" }
          );
        });
      }
    } catch {
      setSnapshot((previous) => ({
        ...previous,
        autoplayBlocked: true,
        status: "paused",
      }));
    }
  }, [patch]);

  const failPlayback = useCallback(
    (error) => {
      if (fatalRef.current) return;

      // Before surfacing an error, walk the remaining formats the server found
      // (DASH -> HLS -> MP4, HEVC -> H.264). This keeps a single broken
      // manifest from ending playback when a playable alternative exists.
      const candidates = candidatesRef.current || [];
      const nextIndex = candidateIndexRef.current + 1;
      if (nextIndex < candidates.length) {
        candidateIndexRef.current = nextIndex;
        manualQualityRef.current = false;
        setSnapshot((previous) => ({
          ...previous,
          status: "loading",
          engine: "",
          error: null,
          isBuffering: false,
          qualities: [],
          quality: -1,
          bitrate: 0,
          audioTracks: [],
          audioTrack: -1,
          textTracks: [],
          textTrack: -1,
        }));
        setCandidateToken((value) => value + 1);
        return;
      }

      fatalRef.current = true;
      setSnapshot((previous) => ({
        ...previous,
        status: "error",
        error,
        isBuffering: false,
      }));
      onFatalRef.current?.(error, sourceRef.current);
    },
    []
  );

  const pause = useCallback(() => {
    videoRef.current?.pause();
  }, []);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) requestPlay();
    else video.pause();
  }, [requestPlay]);

  const seek = useCallback((time) => {
    const video = videoRef.current;
    if (!video) return;
    const liveEnd = video.seekable.length
      ? video.seekable.end(video.seekable.length - 1)
      : 0;
    const max = Number.isFinite(video.duration) && video.duration > 0
      ? video.duration
      : liveEnd;
    const target = clamp(Number(time) || 0, 0, Math.max(0, max - 0.1));
    try {
      video.currentTime = target;
    } catch {
      return;
    }
    setSnapshot((previous) => ({
      ...previous,
      currentTime: target,
      status: previous.status === "ended" ? "paused" : previous.status,
    }));
  }, []);

  const seekBy = useCallback(
    (delta) => {
      const video = videoRef.current;
      if (!video) return;
      seek(video.currentTime + delta);
    },
    [seek]
  );

  const setVolume = useCallback((value) => {
    const video = videoRef.current;
    if (!video) return;
    const next = clamp(Number(value), 0, 1);
    try {
      video.volume = next;
      if (next > 0 && video.muted) video.muted = false;
    } catch {
      return;
    }
    setSnapshot((previous) => ({
      ...previous,
      volume: next,
      muted: next === 0,
    }));
  }, []);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    try {
      video.muted = !video.muted;
      if (!video.muted && video.volume === 0) video.volume = 0.5;
    } catch {
      return;
    }
    setSnapshot((previous) => ({
      ...previous,
      muted: video.muted,
      volume: video.volume,
    }));
  }, []);

  const setPlaybackRate = useCallback((rate) => {
    const video = videoRef.current;
    if (!video) return;
    const next = clamp(Number(rate), 0.25, 2);
    try {
      video.playbackRate = next;
    } catch {
      return;
    }
    setSnapshot((previous) => ({ ...previous, playbackRate: next }));
    writeStore(prefsKey, { ...prefsRef.current, rate: next });
    prefsRef.current.rate = next;
  }, []);

  const setQuality = useCallback((index) => {
    const quality = Number(index);
    if (hlsRef.current) {
      hlsRef.current.currentLevel = quality;
      setSnapshot((previous) => ({ ...previous, quality }));
      return;
    }
    const player = dashRef.current;
    if (player) {
      try {
        player.updateSettings({
          streaming: { abr: { autoSwitchBitrate: { video: quality === -1 } } },
        });
        if (quality >= 0) {
          player.setRepresentationForTypeByIndex("video", quality, true);
        }
      } catch (error) {
        void error;
      }
      setSnapshot((previous) => ({ ...previous, quality }));
      return;
    }

    // Progressive MP4 has no adaptive ladder, so the quality menu switches the
    // whole source URL while keeping the current playback position. Auto uses
    // the first (best/default) stream in the quality list; manual choices stay
    // on the selected resolution until the viewer switches back to Auto.
    const streams = mp4StreamsRef.current || [];
    const target = quality === -1 ? streams[0] : streams[quality];
    if (!target?.url) {
      if (quality === -1) {
        manualQualityRef.current = false;
        setSnapshot((previous) => ({ ...previous, quality: -1 }));
      }
      return;
    }
    manualQualityRef.current = quality >= 0;
    const candidateIndex = (candidatesRef.current || []).findIndex(
      (item) => item.url === target.url
    );
    if (candidateIndex >= 0) {
      if (candidateIndex === candidateIndexRef.current) {
        setSnapshot((previous) => ({
          ...previous,
          quality: quality >= 0 ? quality : -1,
        }));
        return;
      }
      candidateIndexRef.current = candidateIndex;
      fatalRef.current = false;
      setSnapshot((previous) => ({
        ...previous,
        quality: quality >= 0 ? quality : -1,
      }));
      setCandidateToken((value) => value + 1);
    }
  }, []);

  const applyAudioTrack = useCallback((index) => {
    const trackIndex = Number(index);
    const hls = hlsRef.current;
    if (hls) {
      try {
        hls.audioTrack = trackIndex;
      } catch (error) {
        void error;
      }
      setSnapshot((previous) => ({ ...previous, audioTrack: trackIndex }));
      return;
    }
    const player = dashRef.current;
    if (player) {
      try {
        const tracks = player.getTracksFor("audio");
        if (tracks[trackIndex]) player.setCurrentTrack(tracks[trackIndex]);
      } catch (error) {
        void error;
      }
      setSnapshot((previous) => ({ ...previous, audioTrack: trackIndex }));
      return;
    }
    const video = videoRef.current;
    if (video?.audioTracks) {
      Array.from(video.audioTracks).forEach((track, trackIdx) => {
        track.enabled = trackIdx === trackIndex;
      });
      setSnapshot((previous) => ({ ...previous, audioTrack: trackIndex }));
    }
  }, []);

  const setAudioTrack = useCallback(
    (index) => {
      audioUserSelectedRef.current = true;
      applyAudioTrack(index);
    },
    [applyAudioTrack]
  );

  const setTextTrack = useCallback((index) => {
    const trackIndex = Number(index);
    textUserSelectedRef.current = true;
    captionsPrefRef.current = trackIndex >= 0;
    writeStore(captionsKey, captionsPrefRef.current);

    const hls = hlsRef.current;
    if (hls) {
      try {
        hls.subtitleTrack = trackIndex;
        hls.subtitleDisplay = trackIndex >= 0;
      } catch (error) {
        void error;
      }
      setSnapshot((previous) => ({ ...previous, textTrack: trackIndex }));
      return;
    }

    const player = dashRef.current;
    if (player) {
      try {
        const tracks = player.getTracksFor?.("text") || [];
        const selected = tracks[trackIndex];
        if (selected && Number.isFinite(selected.index)) {
          player.setTextTrack(selected.index);
        } else {
          player.setTextTrack(trackIndex);
        }
      } catch (error) {
        void error;
      }
      setSnapshot((previous) => ({ ...previous, textTrack: trackIndex }));
      return;
    }

    const video = videoRef.current;
    if (video?.textTracks) {
      Array.from(video.textTracks).forEach((track, trackIdx) => {
        track.mode = trackIdx === trackIndex ? "showing" : "disabled";
      });
      setSnapshot((previous) => ({ ...previous, textTrack: trackIndex }));
    }
  }, []);

  const toggleCaptions = useCallback(() => {
    const current = snapshotRef.current;
    if (!current || current.textTracks.length === 0) return;
    if (current.textTrack >= 0) {
      setTextTrack(-1);
    } else {
      const english = preferredCaptionTrackIndex(current.textTracks, true);
      setTextTrack(english >= 0 ? english : 0);
    }
  }, [setTextTrack]);

  const goLive = useCallback(() => {
    const video = videoRef.current;
    if (!video || !video.seekable.length) return;
    const edge = video.seekable.end(video.seekable.length - 1);
    try {
      video.currentTime = Math.max(0, edge - 1);
    } catch {
      return;
    }
    requestPlay();
  }, [requestPlay]);

  const retry = useCallback(() => {
    fatalRef.current = false;
    setSnapshot((previous) => ({
      ...previous,
      status: "loading",
      error: null,
      autoplayBlocked: false,
      isBuffering: false,
    }));
    setReloadToken((value) => value + 1);
  }, []);

  // Native <video> playback does not have HLS.js's segment retry loop. Monitor
  // media-clock progress and recreate the current source at the saved position
  // when a connection stalls silently. A third failed recovery walks the normal
  // candidate/server fallback chain instead of looping forever.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;

    const timer = window.setInterval(() => {
      const stall = stallWatchRef.current;
      const snapshot = snapshotRef.current;
      const now = Date.now();

      if (typeof document !== "undefined" && document.hidden) {
        stall.lastTime = Number(video.currentTime) || 0;
        stall.noProgressSince = 0;
        return;
      }

      if (
        !snapshot ||
        snapshot.error ||
        snapshot.status === "idle" ||
        snapshot.status === "loading"
      ) {
        return;
      }

      if (
        video.paused ||
        video.ended ||
        video.seeking ||
        snapshot.isSeeking
      ) {
        stall.lastTime = Number(video.currentTime) || 0;
        stall.noProgressSince = 0;
        return;
      }

      const currentTime = Number(video.currentTime) || 0;
      if (currentTime > 0.5) stall.hasProgress = true;

      const previousTime = stall.lastTime;
      if (previousTime <= 0 && currentTime > 0) {
        stall.lastTime = currentTime;
        return;
      }

      // A seek can move the clock backward or jump forward. Re-baseline instead
      // of interpreting the difference as a stall.
      if (Math.abs(currentTime - previousTime) > 1) {
        stall.lastTime = currentTime;
        stall.noProgressSince = 0;
        return;
      }

      const advanced =
        previousTime > 0 && Number.isFinite(currentTime) && currentTime - previousTime > 0.08;

      if (advanced) {
        stall.lastTime = currentTime;
        stall.noProgressSince = 0;
        if (!stall.healthySince) {
          stall.healthySince = now;
        } else if (
          stall.recoveryCount > 0 &&
          now - stall.healthySince > STALL_HEALTHY_RESET_MS
        ) {
          stall.recoveryCount = 0;
          stall.lastRecoveryAt = 0;
          stall.healthySince = now;
        }
        return;
      }

      if (!stall.hasProgress || currentTime < 0.5) return;

      if (!stall.noProgressSince) stall.noProgressSince = now;
      if (now - stall.noProgressSince < STALL_NO_PROGRESS_MS) return;
      if (now - stall.lastRecoveryAt < STALL_RECOVERY_THROTTLE_MS) return;

      stall.lastRecoveryAt = now;
      stall.noProgressSince = now;
      stall.recoveryCount += 1;
      const attempt = stall.recoveryCount;

      console.warn("[WatchAll] Playback stall detected; recovering", {
        attempt,
        currentTime,
        readyState: video.readyState,
        networkState: video.networkState,
        engine: snapshot.engine,
      });

      // HLS can often resume by restarting segment loading without recreating
      // the whole player. Give that lightweight recovery one chance.
      if (attempt === 1 && hlsRef.current) {
        try {
          hlsRef.current.startLoad();
        } catch (error) {
          void error;
          retry();
        }
        return;
      }

      // Second action: rebuild the current candidate at the captured position.
      // retry()'s effect cleanup stores video.currentTime and restores it.
      if (attempt <= 2) {
        retry();
        return;
      }

      // Third action: use the existing candidate/server fallback chain. Pause
      // the stalled element first so a late recovery cannot play behind an
      // error surface when no further candidate exists.
      try {
        video.pause();
      } catch {
        // The element may already be stopped.
      }
      failPlayback({
        code: "STALL_TIMEOUT",
        title: "Playback interrupted",
        message: "The stream stopped responding. Trying another source or server.",
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [failPlayback, retry, videoRef]);

  const clearResumeNotice = useCallback(() => setResumedFrom(0), []);

  // External subtitle discovery runs only after the first frame is playing.
  // Netnaija-style sources expose a caption endpoint separately from the video,
  // so waiting for it here costs nothing on startup.
  const loadExternalCaptions = useCallback(async () => {
    if (captionsLoadedRef.current) return;
    captionsLoadedRef.current = true;
    const current = sourceRef.current;
    if (!current) return;

    let list = Array.isArray(current.captions)
      ? current.captions.filter((item) => item && item.url)
      : [];

    if (!list.length && current.captionsUrl) {
      try {
        const response = await fetch(current.captionsUrl);
        const data = await response.json().catch(() => null);
        if (Array.isArray(data?.captions)) {
          list = data.captions.filter((item) => item && item.url);
        }
      } catch (error) {
        void error;
      }
    }
    if (!list.length) return;

    const video = videoRef.current;
    if (!video) return;
    const CueCtor = window.VTTCue || window.TextTrackCue;
    if (!CueCtor) return;

    for (const item of list.slice(0, 8)) {
      try {
        const url = /^https?:\/\//i.test(item.url)
          ? proxyUrl(item.url, "vtt", current.referer || "")
          : item.url;
        const response = await fetch(url);
        if (!response.ok) continue;
        const text = await response.text();
        const cues = parseSubtitleText(text);
        if (!cues.length) continue;
        const label =
          item.label ||
          item.language ||
          `Subtitles ${externalTracksRef.current.length + 1}`;
        const language = item.language || "";
        const track = video.addTextTrack("subtitles", label, language);
        cues.forEach((cue) => {
          try {
            track.addCue(new CueCtor(cue.start, cue.end, cue.text));
          } catch (error) {
            void error;
          }
        });
        externalTracksRef.current.push({ label, language, track });
      } catch (error) {
        void error;
      }
    }

    if (!externalTracksRef.current.length) return;
    const tracks = Array.from(video.textTracks).map((track, index) => ({
      id: index,
      label: track.label,
      language: track.language,
      kind: track.kind,
      mode: track.mode,
    }));
    let textTrack = tracks.findIndex((track) => track.mode === "showing");
    if (!textUserSelectedRef.current) {
      const preferred = preferredCaptionTrackIndex(
        tracks,
        captionsPrefRef.current
      );
      if (preferred >= 0) {
        textTrack = preferred;
        try {
          video.textTracks[preferred].mode = "showing";
        } catch (error) {
          void error;
        }
      }
    }
    patch({ textTracks: tracks, textTrack });
  }, [patch]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    const prefs = prefsRef.current;
    try {
      video.volume = prefs.volume;
      video.muted = prefs.muted;
      video.playbackRate = prefs.rate;
    } catch (error) {
      void error;
    }
    patch({ volume: prefs.volume, muted: prefs.muted, playbackRate: prefs.rate });
    return undefined;
  }, [patch]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;

    let lastBufferedUpdate = 0;

    const applyDuration = () => {
      const finite = Number.isFinite(video.duration) && video.duration > 0;
      setSnapshot((previous) => ({
        ...previous,
        duration: finite ? video.duration : previous.duration,
        isLive: previous.isLive || video.duration === Infinity,
      }));
    };

    const updateBuffered = (force) => {
      const now = Date.now();
      if (!force && now - lastBufferedUpdate < 350) return;
      lastBufferedUpdate = now;
      let bufferedEnd = 0;
      for (let index = 0; index < video.buffered.length; index += 1) {
        bufferedEnd = Math.max(bufferedEnd, video.buffered.end(index));
      }
      const seekableStart = video.seekable.length ? video.seekable.start(0) : 0;
      const seekableEnd = video.seekable.length
        ? video.seekable.end(video.seekable.length - 1)
        : 0;
      setSnapshot((previous) => ({
        ...previous,
        bufferedEnd,
        seekableStart,
        seekableEnd,
      }));
    };

    const onLoadedMetadata = () => {
      applyDuration();
      const startAt = pendingStartRef.current;
      if (startAt > 0.5) {
        const limit =
          Number.isFinite(video.duration) && video.duration > 0
            ? Math.max(0, video.duration - 5)
            : startAt;
        const target = Math.min(startAt, limit);
        if (target > 0.5) {
          try {
            video.currentTime = target;
          } catch (error) {
            void error;
          }
          if (resumeEligibleRef.current && target > 30) {
            setResumedFrom(target);
          }
        }
      }
      pendingStartRef.current = 0;
      initialTimeRef.current = 0;
      resumeEligibleRef.current = false;
      updateBuffered(true);
    };

    const onDurationChange = () => applyDuration();

    const onTimeUpdate = () => {
      timeRef.current = video.currentTime;
      updateBuffered(false);
      setSnapshot((previous) => ({
        ...previous,
        currentTime: video.currentTime,
        duration:
          Number.isFinite(video.duration) && video.duration > 0
            ? video.duration
            : previous.duration,
        activeQualityHeight:
          video.videoHeight || previous.activeQualityHeight || 0,
      }));
    };

    const onProgress = () => updateBuffered(false);

    const onPlay = () => {
      patch({ status: "playing", autoplayBlocked: false, isBuffering: false });
    };

    const onPlaying = () => {
      patch({ status: "playing", autoplayBlocked: false, isBuffering: false });
      loadExternalCaptions();
    };

    const onPause = () => {
      if (video.ended) return;
      patch({ status: "paused", isBuffering: false });
    };

    const onWaiting = () => {
      // Only show the spinner when the browser really cannot render frames.
      // `waiting` also fires briefly during ordinary ABR switches; readyState
      // 3/4 means the current frame is already playable.
      if (!video.paused && video.readyState < 3) patch({ isBuffering: true });
    };

    const onCanPlay = () => patch({ isBuffering: false });

    const onSeeking = () => patch({ isSeeking: true });
    const onSeeked = () => patch({ isSeeking: false });

    const onEnded = () => patch({ status: "ended", isBuffering: false });

    const onVolumeChange = () => {
      const prefs = {
        ...prefsRef.current,
        volume: video.volume,
        muted: video.muted,
      };
      prefsRef.current = prefs;
      writeStore(prefsKey, prefs);
      patch({ volume: video.volume, muted: video.muted });
    };

    const onRateChange = () => {
      patch({ playbackRate: video.playbackRate });
    };

    const onVideoError = () => {
      const error = mediaErrorFor(video);
      if (error) failPlayback(error);
    };

    video.addEventListener("loadedmetadata", onLoadedMetadata);
    video.addEventListener("durationchange", onDurationChange);
    video.addEventListener("timeupdate", onTimeUpdate);
    video.addEventListener("progress", onProgress);
    video.addEventListener("play", onPlay);
    video.addEventListener("playing", onPlaying);
    video.addEventListener("pause", onPause);
    video.addEventListener("waiting", onWaiting);
    video.addEventListener("stalled", onWaiting);
    video.addEventListener("canplay", onCanPlay);
    video.addEventListener("seeking", onSeeking);
    video.addEventListener("seeked", onSeeked);
    video.addEventListener("ended", onEnded);
    video.addEventListener("volumechange", onVolumeChange);
    video.addEventListener("ratechange", onRateChange);
    video.addEventListener("error", onVideoError);

    return () => {
      video.removeEventListener("loadedmetadata", onLoadedMetadata);
      video.removeEventListener("durationchange", onDurationChange);
      video.removeEventListener("timeupdate", onTimeUpdate);
      video.removeEventListener("progress", onProgress);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("waiting", onWaiting);
      video.removeEventListener("stalled", onWaiting);
      video.removeEventListener("canplay", onCanPlay);
      video.removeEventListener("seeking", onSeeking);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("ended", onEnded);
      video.removeEventListener("volumechange", onVolumeChange);
      video.removeEventListener("ratechange", onRateChange);
      video.removeEventListener("error", onVideoError);
    };
  }, [failPlayback, loadExternalCaptions, patch]);

  useEffect(() => {
    setResumedFrom(0);
    resumeEligibleRef.current = true;
    initialTimeRef.current = Number(initialTime) || 0;
    pendingStartRef.current = Number(initialTime) || 0;
  }, [mediaId, initialTime]);

  const sourceUrl = source?.streamUrl || "";
  const sourceType = source?.type || "";
  const sourceForceProxy = !!source?.forceProxy;
  const sourceReferer = source?.referer || "";
  const sourceKey = `${sourceUrl}|${sourceType}|${sourceForceProxy ? "proxy" : "direct"}|${sourceReferer}`;

  const mp4Streams = (Array.isArray(source?.streams) ? source.streams : [])
    .filter((item) => item && item.url)
    .map((item) => ({
      ...item,
      quality: Number(item.quality || item.height || 0),
    }))
    .sort((a, b) => b.quality - a.quality);
  mp4StreamsRef.current = mp4Streams;

  const sourceCandidates =
    Array.isArray(source?.candidates) && source.candidates.length
      ? source.candidates
      : sourceUrl
        ? [{ url: sourceUrl, type: sourceType, verified: true }]
        : [];
  candidatesRef.current = sourceCandidates;

  useEffect(() => {
    candidateIndexRef.current = 0;
    manualQualityRef.current = false;
    captionsLoadedRef.current = false;
    externalTracksRef.current = [];
    textUserSelectedRef.current = false;
    fatalRef.current = false;
    stallWatchRef.current = {
      lastTime: 0,
      hasProgress: false,
      noProgressSince: 0,
      lastRecoveryAt: 0,
      recoveryCount: 0,
      healthySince: 0,
    };
  }, [sourceKey]);

  // A candidate switch is a fresh recovery chain. Same-candidate reloads do
  // not reset the counter, so a second silent stall moves to the next source.
  useEffect(() => {
    stallWatchRef.current.recoveryCount = 0;
    stallWatchRef.current.noProgressSince = 0;
    stallWatchRef.current.lastRecoveryAt = 0;
  }, [candidateToken]);

  useEffect(() => {
    const video = videoRef.current;

    const destroyEngines = () => {
      if (hlsRef.current) {
        try {
          hlsRef.current.destroy();
        } catch (error) {
          void error;
        }
        hlsRef.current = null;
      }
      if (dashRef.current) {
        try {
          dashRef.current.reset();
        } catch (error) {
          void error;
        }
        dashRef.current = null;
      }
    };

    if (!video) return undefined;

    if (attachedRef.current) {
      const captured = video.currentTime;
      if (Number.isFinite(captured) && captured > 0.5) {
        pendingStartRef.current = captured;
        initialTimeRef.current = 0;
      }
      attachedRef.current = false;
    }

    destroyEngines();
    try {
      video.pause();
    } catch (error) {
      void error;
    }
    video.removeAttribute("src");
    try {
      video.load();
    } catch (error) {
      void error;
    }
    fatalRef.current = false;
    audioUserSelectedRef.current = false;
    textUserSelectedRef.current = false;

    setSnapshot((previous) => ({
      ...makeSnapshot(),
      volume: previous.volume,
      muted: previous.muted,
      playbackRate: previous.playbackRate,
      status: sourceUrl ? "loading" : "idle",
    }));

    if (!sourceUrl) {
      return () => {
        destroyEngines();
      };
    }

    let cancelled = false;
    let networkRetries = 0;
    let mediaRetries = 0;
    const device = profileRef.current;
    const retryTimers = retryTimersRef.current;

    const tryAutoplay = () => {
      if (cancelled) return;
      const playPromise = video.play();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch(() => {
          if (cancelled) return;
          setSnapshot((previous) =>
            previous.status === "playing"
              ? previous
              : { ...previous, autoplayBlocked: true, status: "paused" }
          );
        });
      }
    };

    const attachNative = (mediaUrl, nativeType, originalUrl = "") => {
      attachedRef.current = true;
      video.src = mediaUrl;
      video.load();
      const mp4Options =
        nativeType === "mp4" && mp4StreamsRef.current.length
          ? mp4StreamsRef.current
          : [];
      const activeQuality = mp4Options.findIndex(
        (item) => item.url === originalUrl
      );
      patch({
        engine: nativeType || "native",
        ...(mp4Options.length
          ? {
              qualities: mp4Options.map((item, index) => ({
                id: index,
                height: item.quality,
                bitrate: Number(item.bitrate) || 0,
              })),
              // Start in Auto mode; only show a specific resolution selected
              // after the viewer chose one manually.
              quality:
                manualQualityRef.current && activeQuality >= 0
                  ? activeQuality
                  : -1,
            }
          : {}),
      });

      const syncNativeTracks = () => {
        const textTracks = video.textTracks
          ? Array.from(video.textTracks).map((track, index) => ({
              id: index,
              label: track.label,
              language: track.language,
              kind: track.kind,
              mode: track.mode,
            }))
          : [];
        const audioTracks = video.audioTracks
          ? Array.from(video.audioTracks).map((track, index) => ({
              id: index,
              label: track.label,
              language: track.language,
              kind: track.kind,
            }))
          : [];
        let textTrack = textTracks.findIndex((track) => track.mode === "showing");
        if (!textUserSelectedRef.current) {
          const preferred = preferredCaptionTrackIndex(
            textTracks,
            captionsPrefRef.current
          );
          textTrack = preferred;
          if (preferred >= 0) {
            Array.from(video.textTracks).forEach((track, index) => {
              track.mode = index === preferred ? "showing" : "disabled";
            });
          } else if (textTracks.length) {
            // Auto mode with no English caption, or an explicit Off choice:
            // turn off any browser-default track.
            Array.from(video.textTracks).forEach((track) => {
              track.mode = "disabled";
            });
          }
        }
        if (!audioUserSelectedRef.current && video.audioTracks) {
          const match = preferredAudioTrackIndex(
            audioTracks,
            originalLanguageRef.current
          );
          if (match >= 0) {
            Array.from(video.audioTracks).forEach((track, index) => {
              track.enabled = index === match;
            });
          }
        }
        const activeAudio = audioTracks.findIndex(
          (_, index) => video.audioTracks?.[index]?.enabled
        );
        patch({
          textTracks,
          textTrack,
          audioTracks,
          audioTrack: activeAudio,
        });
      };

      const onNativeReady = () => {
        syncNativeTracks();
        tryAutoplay();
      };

      video.addEventListener("loadedmetadata", onNativeReady, { once: true });
      const trackList = video.textTracks;
      if (trackList?.addEventListener) {
        trackList.addEventListener("change", syncNativeTracks);
        trackList.addEventListener("addtrack", syncNativeTracks);
      }
      const cleanupTracks = () => {
        video.removeEventListener("loadedmetadata", onNativeReady);
        if (trackList?.removeEventListener) {
          trackList.removeEventListener("change", syncNativeTracks);
          trackList.removeEventListener("addtrack", syncNativeTracks);
        }
      };
      return cleanupTracks;
    };

    const attachHls = async (mediaUrl) => {
      const Hls = await loadHls();
      if (cancelled) return undefined;
      if (Hls.isSupported()) {
        attachedRef.current = true;
        const hls = new Hls(hlsConfigFor(device));
        hlsRef.current = hls;

        const syncTracks = () => {
          const audioTracks = (hls.audioTracks || []).map((track, index) => ({
            id: index,
            label: track.name || track.lang,
            language: track.lang,
            kind: "audio",
          }));
          let audioTrack = hls.audioTrack ?? -1;
          if (!audioUserSelectedRef.current) {
            const preferredAudio = preferredAudioTrackIndex(
              audioTracks,
              originalLanguageRef.current
            );
            if (preferredAudio >= 0) {
              if (preferredAudio !== hls.audioTrack) {
                try {
                  hls.audioTrack = preferredAudio;
                } catch (error) {
                  void error;
                }
              }
              audioTrack = preferredAudio;
            }
          }
          const textTracks = (hls.subtitleTracks || []).map((track, index) => ({
            id: index,
            label:
              track.name ||
              track.attrs?.NAME ||
              track.lang ||
              track.attrs?.LANGUAGE,
            language: track.lang || track.attrs?.LANGUAGE,
            kind: track.attrs?.CHARACTERISTICS || "subtitles",
          }));
          let textTrack = hls.subtitleTrack ?? -1;
          if (!textUserSelectedRef.current) {
            const preferredText = preferredCaptionTrackIndex(
              textTracks,
              captionsPrefRef.current
            );
            if (preferredText >= 0) {
              if (hls.subtitleTrack !== preferredText || !hls.subtitleDisplay) {
                try {
                  hls.subtitleDisplay = true;
                  hls.subtitleTrack = preferredText;
                } catch (error) {
                  void error;
                }
              }
              textTrack = preferredText;
            } else if (textTracks.length || captionsPrefRef.current === false) {
              if (hls.subtitleTrack >= 0 || hls.subtitleDisplay) {
                try {
                  hls.subtitleDisplay = false;
                  hls.subtitleTrack = -1;
                } catch (error) {
                  void error;
                }
              }
              textTrack = -1;
            }
          }
          patch({
            audioTracks,
            audioTrack,
            textTracks,
            textTrack,
          });
        };

        hls.on(Hls.Events.MEDIA_ATTACHED, () => {
          hls.loadSource(mediaUrl);
        });

        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          const hevcSupported = deviceSupportsHevc();
          const levels = hls.levels.map((level, index) => {
            const codec = codecKind(level.videoCodec || level.attrs?.CODECS);
            return {
              id: index,
              height: level.height,
              width: level.width,
              bitrate: level.bitrate,
              frameRate: level.frameRate,
              codec,
            };
          });
          const qualities = levels.map(({ codec, ...rest }) => ({
            ...rest,
            codec,
          }));
          // Start from the best compatible rendition instead of the smallest
          // HEVC level. Weak devices keep a 1080p safety cap; TVs and other
          // capable devices are no longer capped in Auto mode.
          const startHeightCap = device.lowPower ? 1080 : 0;
          const fitsStart = (level) =>
            !startHeightCap || !level.height || level.height <= startHeightCap;
          const hevcLevels = levels.filter((level) => level.codec === "hevc");
          const startLevels = hevcSupported && hevcLevels.length
            ? hevcLevels.filter(fitsStart)
            : hevcSupported
              ? levels.filter(fitsStart)
              : levels.filter((level) => level.codec !== "hevc" && fitsStart);
          if (startLevels.length) {
            try {
              hls.startLevel = startLevels[startLevels.length - 1].id;
            } catch (error) {
              void error;
            }
          }
          if (device.lowPower) {
            const cap = maxQualityIndex(qualities, 1080);
            if (cap >= 0 && cap < qualities.length - 1) hls.autoLevelCapping = cap;
          }
          patch({
            engine: "hls",
            qualities,
            quality: hls.autoLevelEnabled ? -1 : hls.currentLevel,
            duration:
              Number.isFinite(video.duration) && video.duration > 0
                ? video.duration
                : hls.levels[0]?.details?.totalduration || 0,
          });
          syncTracks();
          tryAutoplay();
        });

        hls.on(Hls.Events.LEVEL_LOADED, (_, data) => {
          if (data?.details) {
            patch({ isLive: !!data.details.live });
          }
        });

        hls.on(Hls.Events.LEVEL_SWITCHED, (_, data) => {
          const level = hls.levels[data.level];
          patch({
            quality: hls.autoLevelEnabled ? -1 : data.level,
            bitrate: level?.bitrate || 0,
          });
        });

        hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, syncTracks);
        hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, (_, data) => {
          const switchedId = data?.id;
          if (!audioUserSelectedRef.current) {
            const audioTracks = (hls.audioTracks || []).map((track, index) => ({
              id: index,
              label: track.name || track.lang,
              language: track.lang,
              kind: "audio",
            }));
            const preferredAudio = preferredAudioTrackIndex(
              audioTracks,
              originalLanguageRef.current
            );
            if (preferredAudio >= 0 && preferredAudio !== switchedId) {
              if (hls.audioTrack !== preferredAudio) {
                try {
                  hls.audioTrack = preferredAudio;
                } catch (error) {
                  void error;
                }
              }
              patch({ audioTrack: preferredAudio });
              return;
            }
          }
          patch({ audioTrack: switchedId });
        });
        hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, syncTracks);
        hls.on(Hls.Events.SUBTITLE_TRACK_SWITCH, (_, data) => {
          const switchedId = typeof data?.id === "number" ? data.id : -1;
          if (!textUserSelectedRef.current) {
            const textTracks = (hls.subtitleTracks || []).map((track, index) => ({
              id: index,
              label:
                track.name ||
                track.attrs?.NAME ||
                track.lang ||
                track.attrs?.LANGUAGE,
              language: track.lang || track.attrs?.LANGUAGE,
              kind: track.attrs?.CHARACTERISTICS || "subtitles",
            }));
            const preferredText = preferredCaptionTrackIndex(
              textTracks,
              captionsPrefRef.current
            );
            if (preferredText >= 0 && switchedId !== preferredText) {
              if (hls.subtitleTrack !== preferredText || !hls.subtitleDisplay) {
                try {
                  hls.subtitleDisplay = true;
                  hls.subtitleTrack = preferredText;
                } catch (error) {
                  void error;
                }
              }
              patch({ textTrack: preferredText });
              return;
            }
            if (preferredText < 0 && switchedId >= 0) {
              if (hls.subtitleTrack !== -1 || hls.subtitleDisplay) {
                try {
                  hls.subtitleDisplay = false;
                  hls.subtitleTrack = -1;
                } catch (error) {
                  void error;
                }
              }
              patch({ textTrack: -1 });
              return;
            }
          }
          if (typeof data?.id === "number") patch({ textTrack: data.id });
        });

        hls.on(Hls.Events.ERROR, (_, data) => {
          if (!data?.fatal) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 3) {
            networkRetries += 1;
            const delay = 500 * 2 ** (networkRetries - 1);
            const timer = window.setTimeout(() => {
              retryTimers.delete(timer);
              if (cancelled) return;
              try {
                hls.startLoad();
              } catch (error) {
                void error;
              }
            }, delay);
            retryTimers.add(timer);
            return;
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 2 && !autoModeRef.current) {
            mediaRetries += 1;
            const delay = 600 * 2 ** (mediaRetries - 1);
            const timer = window.setTimeout(() => {
              retryTimers.delete(timer);
              if (cancelled) return;
              try {
                hls.recoverMediaError();
              } catch (error) {
                void error;
              }
            }, delay);
            retryTimers.add(timer);
            return;
          }
          const network = data.type === Hls.ErrorTypes.NETWORK_ERROR;
          failPlayback({
            code: network ? "NETWORK_ERROR" : "STREAM_ERROR",
            title: network ? "Stream connection lost" : "This stream cannot play",
            message:
              data.details || "Try again or choose another server to continue.",
          });
        });

        hls.attachMedia(video);
        return () => {
          try {
            hls.destroy();
          } catch (error) {
            void error;
          }
          if (hlsRef.current === hls) hlsRef.current = null;
        };
      }

      if (video.canPlayType("application/vnd.apple.mpegurl")) {
        return attachNative(mediaUrl, "hls");
      }

      failPlayback({
        code: "HLS_UNSUPPORTED",
        title: "HLS is not supported on this device",
        message: "Try another server or update the browser.",
      });
      return undefined;
    };

    const attachDash = async (mediaUrl) => {
      try {
        const module = await import("dashjs");
        if (cancelled) return undefined;
        const dashjs = module.default || module;
        const player = dashjs.MediaPlayer().create();
        dashRef.current = player;
        attachedRef.current = true;
        const events = dashjs.MediaPlayer.events;

        try {
          player.updateSettings({
            streaming: {
              abr: {
                autoSwitchBitrate: { video: true, audio: true },
                initialBitrate: { video: device.lowPower ? 500 : 800 },
                limitBitrateByPortal: true,
              },
              buffer: {
                fastSwitchEnabled: true,
                stableBufferTime: device.lowPower ? 12 : 20,
              },
            },
          });
        } catch (error) {
          void error;
        }

        const syncTracks = () => {
          let qualities = [];
          try {
            qualities = (player.getRepresentationsByType("video") || []).map(
              (item, index) => ({
                id: index,
                height: item.height,
                width: item.width,
                bitrate: item.bandwidth || item.bitrateInKbit * 1000,
                codec: codecKind(item.codec || item.mimeType),
              })
            );
          } catch {
            qualities = [];
          }
          let audioTracks = [];
          let textTracks = [];
          let audioTrack = -1;
          let textTrack = -1;
          try {
            audioTracks = (player.getTracksFor("audio") || []).map((track, index) => ({
              id: index,
              label: track.labels?.[0]?.text || track.lang,
              language: track.lang,
              kind: "audio",
            }));
            textTracks = (player.getTracksFor("text") || []).map((track, index) => ({
              id: index,
              label: track.labels?.[0]?.text || track.lang,
              language: track.lang,
              kind: "subtitles",
            }));
            const currentAudio = player.getCurrentTrackFor("audio");
            const rawAudioTracks = player.getTracksFor("audio") || [];
            if (currentAudio) {
              audioTrack = rawAudioTracks.findIndex(
                (track) => track.index === currentAudio.index
              );
            }
            if (!audioUserSelectedRef.current) {
              const preferredAudio = preferredAudioTrackIndex(
                audioTracks,
                originalLanguageRef.current
              );
              const target = preferredAudio >= 0 ? rawAudioTracks[preferredAudio] : null;
              if (target && currentAudio?.index !== target.index) {
                player.setCurrentTrack(target);
              }
              if (preferredAudio >= 0) audioTrack = preferredAudio;
            }
            const currentText = player.getCurrentTextTrackIndex?.() ?? -1;
            if (!textUserSelectedRef.current) {
              const preferredText = preferredCaptionTrackIndex(
                textTracks,
                captionsPrefRef.current
              );
              if (preferredText >= 0) {
                if (currentText !== preferredText) {
                  try {
                    player.setTextTrack(preferredText);
                  } catch (error) {
                    void error;
                  }
                }
                textTrack = preferredText;
              } else {
                if (currentText >= 0) {
                  try {
                    player.setTextTrack(-1);
                  } catch (error) {
                    void error;
                  }
                }
                textTrack = -1;
              }
            } else {
              textTrack = currentText;
            }
          } catch (error) {
            void error;
          }
          patch({ qualities, audioTracks, audioTrack, textTracks, textTrack });
        };

        player.on(events.STREAM_INITIALIZED, () => {
          patch({
            engine: "dash",
            isLive: player.isDynamic(),
            duration:
              Number.isFinite(video.duration) && video.duration > 0
                ? video.duration
                : player.duration?.() || 0,
          });
          syncTracks();
          tryAutoplay();
        });

        player.on(events.PLAYBACK_METADATA_LOADED, syncTracks);
        player.on(events.TEXT_TRACKS_ADDED, syncTracks);
        player.on(events.TRACK_CHANGE_RENDERED, syncTracks);

        player.on(events.QUALITY_CHANGE_RENDERED, (event) => {
          if (event.mediaType && event.mediaType !== "video") return;
          const auto = !!player.getSettings()?.streaming?.abr?.autoSwitchBitrate?.video;
          patch({
            quality: auto ? -1 : Number(event.newQuality),
            bitrate:
              player.getCurrentRepresentationForType?.("video")?.bandwidth || 0,
          });
        });

        player.on(events.ERROR, (event) => {
          if (cancelled) return;
          const detail = event?.error;
          const code = Number(detail?.code);
          const message =
            detail?.message ||
            event?.event?.message ||
            "The DASH stream stopped unexpectedly.";
          const manifest = [10, 11, 12, 25, 31, 32, 34].includes(code);
          const capability = [23, 24, 35, 200, 201].includes(code);
          failPlayback({
            code: manifest
              ? "DASH_MANIFEST_ERROR"
              : capability
                ? "DASH_UNSUPPORTED"
                : "DASH_PLAYBACK_ERROR",
            title: manifest
              ? "This stream could not be loaded"
              : capability
                ? "This device cannot play this stream"
                : "Playback interrupted",
            message: `${message} Try another server if the problem continues.`,
          });
        });

        player.initialize(video, mediaUrl, false);
        return () => {
          try {
            player.reset();
          } catch (error) {
            void error;
          }
          if (dashRef.current === player) dashRef.current = null;
        };
      } catch (error) {
        console.error(error);
        failPlayback({
          code: "DASH_UNSUPPORTED",
          title: "DASH playback is not available",
          message: "Try another server or update the browser.",
        });
        return undefined;
      }
    };

    let cleanupInner = null;

    const begin = async () => {
      const candidate =
        candidatesRef.current[candidateIndexRef.current] ||
        (sourceUrl ? { url: sourceUrl, type: sourceType } : null);
      const activeUrl = candidate?.url || sourceUrl;
      if (!activeUrl) return;
      let type = detectSourceType(activeUrl, candidate?.type || sourceType);
      if (!type) type = await sniffSourceType(activeUrl);
      if (cancelled) return;
      if (!type) {
        // Safari plays HLS natively through the video element, so it goes down
        // the native path; every other browser needs hls.js, which attachHls
        // imports on demand.
        const nativeHls = !!video.canPlayType("application/vnd.apple.mpegurl");
        type = nativeHls ? "mp4" : "hls";
      }
      const mediaUrl = streamUrlFor(type, activeUrl, {
        forceProxy: sourceForceProxy || !!candidate?.forceProxy,
        referer: candidate?.referer ?? sourceReferer,
      });
      patch({ engine: type });

      if (type === "hls") cleanupInner = await attachHls(mediaUrl);
      else if (type === "dash") cleanupInner = await attachDash(mediaUrl);
      else cleanupInner = attachNative(mediaUrl, "mp4", activeUrl);
    };

    begin().catch((error) => {
      console.error(error);
      failPlayback({
        code: "SOURCE_ERROR",
        title: "Unable to start playback",
        message: "Check your connection or choose another server.",
      });
    });

    return () => {
      cancelled = true;
      if (attachedRef.current) {
        const captured = video.currentTime;
        if (Number.isFinite(captured) && captured > 0.5) {
          pendingStartRef.current = captured;
          initialTimeRef.current = 0;
        }
        attachedRef.current = false;
      }
      try {
        video.pause();
      } catch (error) {
        void error;
      }
      if (typeof cleanupInner === "function") cleanupInner();
      retryTimers.forEach((timer) => window.clearTimeout(timer));
      retryTimers.clear();
      destroyEngines();
    };
  }, [
    sourceKey,
    reloadToken,
    candidateToken,
    failPlayback,
    patch,
    sourceType,
    sourceUrl,
    sourceForceProxy,
    sourceReferer,
  ]);

  return {
    videoRef,
    snapshot,
    resumedFrom,
    clearResumeNotice,
    play: requestPlay,
    pause,
    togglePlay,
    seek,
    seekBy,
    setVolume,
    toggleMute,
    setPlaybackRate,
    setQuality,
    setAudioTrack,
    setTextTrack,
    toggleCaptions,
    goLive,
    retry,
  };
}
