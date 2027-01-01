package com.watchall.core.playback

import android.content.Context
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.SystemClock
import android.util.Log
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import com.watchall.core.data.PlaybackFailure
import com.watchall.core.data.StreamResult
import com.watchall.core.data.TrackChoice
import com.watchall.core.net.WatchAllApi
import com.watchall.core.prefs.PreferencesStore
import com.watchall.core.util.DeviceProfile
import com.watchall.core.util.DeviceTier
import com.watchall.core.util.UiText
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.yield
import kotlin.math.max

data class PlaybackSnapshot(
    val isPlaying: Boolean = false,
    val isBuffering: Boolean = false,
    val isEnded: Boolean = false,
    val positionMs: Long = 0L,
    val durationMs: Long = 0L,
    val bufferedMs: Long = 0L,
    val speed: Float = 1f,
    val failure: PlaybackFailure? = null,
    val videoOptions: List<TrackChoice> = emptyList(),
    val audioOptions: List<TrackChoice> = emptyList(),
    val textOptions: List<TrackChoice> = emptyList(),
    val activeVideoHeight: Int? = null,
    val activeVideoLabel: String? = null,
    val activeAudioId: String? = null,
    val activeTextId: String? = null,
    val videoWidth: Int = 0,
    val videoHeight: Int = 0,
    val streamType: String = "",
)

class PlaybackController(context: Context) {
    private val appContext = context.applicationContext
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val tag = "WatchAllPlayer"
    private val tier = DeviceProfile.tier(appContext)
    private var ticker: Job? = null

    private val dataSourceFactory = DefaultHttpDataSource.Factory()
        .setUserAgent("Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36")
        .setDefaultRequestProperties(mapOf(
            "Referer" to "https://watchall-app.vercel.app/",
            "Accept" to "*/*",
            "Accept-Language" to "en-US,en;q=0.9",
            "Sec-Fetch-Dest" to "video",
            "Sec-Fetch-Mode" to "no-cors",
            "Sec-Fetch-Site" to "cross-site",
        ))
        .setConnectTimeoutMs(20_000)
        .setReadTimeoutMs(30_000)
        .setAllowCrossProtocolRedirects(true)

    private val mediaSourceFactory = DefaultMediaSourceFactory(appContext)
        .setDataSourceFactory(dataSourceFactory)

    private val exoPlayer: ExoPlayer = ExoPlayer.Builder(appContext)
        .setMediaSourceFactory(mediaSourceFactory)
        .setLoadControl(buildLoadControl())
        .build()
        .also { player ->
            // Media playback should pause for phone calls / other media apps and
            // when headphones are unplugged, matching the web/mobile expectation.
            val audioAttributes = AudioAttributes.Builder()
                .setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                .build()
            player.setAudioAttributes(audioAttributes, true)
            player.setHandleAudioBecomingNoisy(true)
        }

    /**
     * Buffer budget per device class.
     *
     * One 60 second buffer for every device meant a 1 GB stick could hold over
     * 100 MB of video in RAM and get killed while a phone sat far below its
     * limits. Low-tier devices now buffer about half as much and cap the buffer
     * in bytes, which trades a rare rebuffer for staying alive during playback.
     */
    private fun buildLoadControl(): DefaultLoadControl {
        val builder = when (tier) {
            DeviceTier.LOW -> DefaultLoadControl.Builder()
                .setBufferDurationsMs(
                    15_000,
                    30_000,
                    3_000,
                    6_000,
                )
                .setTargetBufferBytes(16 * 1024 * 1024)
                .setPrioritizeTimeOverSizeThresholds(false)

            DeviceTier.MID -> DefaultLoadControl.Builder()
                .setBufferDurationsMs(
                    20_000,
                    45_000,
                    2_500,
                    5_000,
                )
                .setTargetBufferBytes(32 * 1024 * 1024)

            DeviceTier.HIGH -> DefaultLoadControl.Builder()
                .setBufferDurationsMs(
                    20_000,
                    60_000,
                    2_500,
                    5_000,
                )
        }
        return builder.build()
    }

    val player: Player get() = exoPlayer

    private val _snapshot = MutableStateFlow(PlaybackSnapshot())
    val snapshot: StateFlow<PlaybackSnapshot> = _snapshot.asStateFlow()

    private val audioTargets = LinkedHashMap<String, Pair<Int, Int>>()
    private val textTargets = LinkedHashMap<String, Pair<Int, Int>>()
    private val captionPreferences = CaptionPreferences(appContext)

    var onVariantRequested: ((Int) -> Unit)? = null
    private var currentStream: StreamResult? = null
    private var currentTitle: String = ""
    private var manualQuality: Boolean = false
    private var preferredAudioLanguage: String = ""
    private var audioUserSelected: Boolean = false
    private var audioAutoSelectPending: Boolean = true
    private var textPreference: Boolean? = null
    private var textUserSelected: Boolean = false
    private var textAutoSelectPending: Boolean = true

    /**
     * Backend origin used for the automatic proxy retry. Streams play directly
     * whenever the CDN allows it, because going through the server adds a hop
     * that can starve the player and show up as endless buffering. If a CDN
     * rejects a direct request, we retry the same stream through the proxy.
     */
    private val apiBaseUrl: String by lazy {
        runCatching { WatchAllApi(PreferencesStore(appContext)).baseUrl() }.getOrDefault("")
    }
    private var proxyFallbackTried: Boolean = false

    // Silent-stall watchdog. Exo's HTTP read timeout handles dead sockets, but a
    // paused/buffering media source can occasionally make no progress without
    // surfacing Player.ERROR. These fields drive a position-based recovery.
    private var lastProgressPositionMs: Long = -1L
    private var lastProgressAtMs: Long = 0L
    private var stallSinceMs: Long = 0L
    private var lastStallRecoveryAtMs: Long = 0L
    private var stallRecoveryCount: Int = 0
    private var healthySinceMs: Long = 0L

    private val stallTimeoutMs: Long = 45_000L
    private val stallRecoveryThrottleMs: Long = 20_000L
    private val stallHealthyResetMs: Long = 60_000L

    private val listener = object : Player.Listener {
        override fun onIsPlayingChanged(isPlaying: Boolean) {
            _snapshot.update { it.copy(isPlaying = isPlaying) }
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            _snapshot.update {
                it.copy(
                    isBuffering = playbackState == Player.STATE_BUFFERING,
                    isEnded = playbackState == Player.STATE_ENDED,
                )
            }
            if (playbackState == Player.STATE_READY) {
                _snapshot.update { it.copy(failure = null) }
                ensureVideoTrackSelected()
                updateTracks()
            }
            if (playbackState == Player.STATE_ENDED) {
                _snapshot.update { it.copy(isPlaying = false) }
            }
        }

        override fun onPlayerError(error: PlaybackException) {
            Log.e(
                tag,
                "Playback error ${error.errorCodeName} (${error.errorCode}) url=${currentStream?.activeVariant?.originalUrl}",
                error,
            )
            // A direct CDN request can be refused or throttled; the backend
            // proxy speaks the right headers, so retry there before failing.
            if (tryProxyFallback(error)) return
            _snapshot.update {
                it.copy(
                    isBuffering = false,
                    isPlaying = false,
                    failure = mapFailure(error),
                )
            }
        }

        override fun onTracksChanged(tracks: Tracks) {
            updateTracks()
        }

        override fun onVideoSizeChanged(videoSize: androidx.media3.common.VideoSize) {
            _snapshot.update {
                it.copy(
                    videoWidth = videoSize.width,
                    videoHeight = videoSize.height,
                )
            }
        }
    }

    init {
        exoPlayer.addListener(listener)
        ticker = scope.launch {
            while (isActive) {
                refreshProgress()
                delay(250)
            }
        }
    }

    fun load(
        stream: StreamResult,
        startPositionMs: Long = 0L,
        title: String = "",
        preferredAudioLanguage: String = "",
    ) {
        currentStream = stream
        currentTitle = title
        manualQuality = false
        this.preferredAudioLanguage = preferredAudioLanguage.trim()
        audioUserSelected = false
        audioAutoSelectPending = this.preferredAudioLanguage.isNotBlank()
        textPreference = captionPreferences.loadEnabled()
        textUserSelected = false
        textAutoSelectPending = textPreference != false
        audioTargets.clear()
        textTargets.clear()
        proxyFallbackTried = false
        resetStallWatch(startPositionMs)
        _snapshot.update { it.copy(failure = null) }
        exoPlayer.stop()
        exoPlayer.clearMediaItems()

        val builder = exoPlayer.trackSelectionParameters.buildUpon()
            .clearOverridesOfType(C.TRACK_TYPE_VIDEO)
            .clearOverridesOfType(C.TRACK_TYPE_AUDIO)
            .clearOverridesOfType(C.TRACK_TYPE_TEXT)
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, textPreference == false)
            .setMaxVideoSize(4096, autoMaxHeight())
        if (this.preferredAudioLanguage.isNotBlank()) {
            builder.setPreferredAudioLanguage(this.preferredAudioLanguage)
        }
        if (deviceSupportsHevc()) {
            builder.setPreferredVideoMimeTypes(MimeTypes.VIDEO_H265, MimeTypes.VIDEO_H264)
        } else {
            builder.setPreferredVideoMimeTypes(MimeTypes.VIDEO_H264)
        }
        exoPlayer.trackSelectionParameters = builder.build()

        startPlayback(stream.activeVariant.playbackUrl, startPositionMs)
    }

    /**
     * Builds and prepares a media item for [uri] using the currently loaded
     * stream (captions and mime type come from its active variant).
     */
    private fun startPlayback(uri: String, startPositionMs: Long, refererOverride: String? = null) {
        val stream = currentStream ?: return
        val active = stream.activeVariant
        // No-referer CDNs (e.g. Vidly/Prism) return 429 when any Referer is sent,
        // so only add Referer/Origin for streams that actually need them.
        val noReferer = active.noReferer
        val referer = if (noReferer) "" else {
            refererOverride?.takeIf { it.isNotBlank() }
                ?: stream.referer.takeIf { it.isNotBlank() }
                ?: "https://watchall-app.vercel.app/"
        }
        val refererOrigin = if (referer.isBlank()) "" else runCatching {
            val uri = java.net.URI(referer)
            if (uri.scheme != null && uri.authority != null) "${uri.scheme}://${uri.authority}" else ""
        }.getOrDefault("")
        val requestHeaders = mutableMapOf(
            "Accept" to "*/*",
            "Accept-Language" to "en-US,en;q=0.9",
            "Sec-Fetch-Dest" to "video",
            "Sec-Fetch-Mode" to "no-cors",
            "Sec-Fetch-Site" to "cross-site",
        )
        if (referer.isNotBlank()) requestHeaders["Referer"] = referer
        if (refererOrigin.isNotBlank()) requestHeaders["Origin"] = refererOrigin
        // Per-stream Referer/Origin: some CDNs (e.g. Vidly, playdrive.vip,
        // gothamnet.vip) reject requests whose Referer is not their own origin.
        mediaSourceFactory.setDataSourceFactory(
            DefaultHttpDataSource.Factory()
                .setUserAgent("Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36")
                .setDefaultRequestProperties(requestHeaders)
                .setConnectTimeoutMs(20_000)
                .setReadTimeoutMs(30_000)
                .setAllowCrossProtocolRedirects(true)
        )

        val mediaBuilder = MediaItem.Builder()
            .setUri(uri)
            .setMimeType(active.type.mimeType())

        // Attach every caption track the server found so the subtitles menu
        // can flip them on without a second load.
        val subtitles = stream.captions.mapNotNull { caption ->
            val url = caption.url.trim()
            if (url.isBlank()) return@mapNotNull null
            val mime = when (caption.format.lowercase()) {
                "srt" -> MimeTypes.APPLICATION_SUBRIP
                else -> MimeTypes.TEXT_VTT
            }
            MediaItem.SubtitleConfiguration.Builder(android.net.Uri.parse(url))
                .setMimeType(mime)
                .setLanguage(caption.language.takeIf { it.isNotBlank() })
                .setLabel(caption.label)
                // Never mark a server caption as DEFAULT: ExoPlayer would
                // auto-select the first track (often Gujarati on Vidly) even
                // when English is available or captions are explicitly off.
                .build()
        }
        if (subtitles.isNotEmpty()) {
            mediaBuilder.setSubtitleConfigurations(subtitles)
        }

        val item = mediaBuilder
            .setMediaMetadata(
                androidx.media3.common.MediaMetadata.Builder()
                    .setTitle(currentTitle)
                    .build(),
            )
            .build()

        if (subtitles.isNotEmpty() && textPreference != false) {
            exoPlayer.trackSelectionParameters = exoPlayer.trackSelectionParameters.buildUpon()
                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                .build()
        }
        exoPlayer.setMediaItem(item, startPositionMs.coerceAtLeast(0L))
        exoPlayer.prepare()
        exoPlayer.playWhenReady = true
    }

    /**
     * Retries the active stream through the backend proxy when a direct CDN
     * request fails. Returns true when a retry was started, so the error is not
     * surfaced to the user.
     */
    private fun proxyFallbackUrl(stream: StreamResult, attempted: String): String? {
        if (attempted.isBlank() || attempted.contains("/api/proxy?")) return null
        // Already playing through the pre-signed backend URL: nothing left to try.
        if (attempted.contains("/api/p/")) return null
        val base = apiBaseUrl.trimEnd('/')
        if (base.isBlank()) return null

        // The extraction response already contains a four-hour signed URL, so the
        // fallback is instant: no second authorization request is needed.
        val signed = stream.activeVariant.manifestUrl
            .takeIf { it.startsWith("http") && it.contains("/api/p/") }
        if (signed != null) return signed

        val type = stream.activeVariant.type.ifBlank { "mp4" }
        val refParam = stream.referer.takeIf { it.isNotBlank() }
            ?.let { "&referer=${java.net.URLEncoder.encode(it, "UTF-8")}" } ?: ""
        return "$base/api/proxy?url=${java.net.URLEncoder.encode(attempted, "UTF-8")}&type=$type$refParam"
    }

    private fun tryProxyFallback(error: PlaybackException): Boolean {
        if (proxyFallbackTried) return false
        val stream = currentStream ?: return false
        val attempted = stream.activeVariant.playbackUrl

        val name = error.errorCodeName.uppercase()
        val retryable = name.contains("IO") || name.contains("NETWORK") ||
            name.contains("TIMEOUT") || name.contains("UNSUPPORTED") ||
            name.contains("PARSING") || name.contains("SOURCE")
        if (!retryable) return false

        val proxied = proxyFallbackUrl(stream, attempted) ?: return false
        val position = exoPlayer.currentPosition.coerceAtLeast(0L)
        proxyFallbackTried = true
        Log.w(tag, "Direct playback failed (${error.errorCodeName}); retrying via proxy")
        _snapshot.update { it.copy(isBuffering = true, failure = null) }
        startPlayback(proxied, position)
        resetStallWatch(position)
        return true
    }

    private fun restartCurrentPlayback(positionMs: Long) {
        val uri = exoPlayer.currentMediaItem?.localConfiguration?.uri?.toString()
            ?: currentStream?.activeVariant?.playbackUrl
            ?: return
        Log.w(tag, "Restarting stalled playback at ${positionMs}ms")
        _snapshot.update { it.copy(isBuffering = true, failure = null) }
        startPlayback(uri, positionMs)
        resetStallWatch(positionMs)
    }

    private fun resetStallWatch(positionMs: Long = exoPlayer.currentPosition.coerceAtLeast(0L)) {
        val now = SystemClock.elapsedRealtime()
        lastProgressPositionMs = positionMs
        lastProgressAtMs = now
        stallSinceMs = 0L
        lastStallRecoveryAtMs = 0L
        stallRecoveryCount = 0
        healthySinceMs = 0L
    }

    private fun checkStall(positionMs: Long, playbackState: Int) {
        if (playbackState == Player.STATE_ENDED || playbackState == Player.STATE_IDLE) {
            resetStallWatch(positionMs)
            return
        }
        if (!exoPlayer.playWhenReady) {
            resetStallWatch(positionMs)
            return
        }

        val now = SystemClock.elapsedRealtime()
        if (lastProgressPositionMs < 0L) {
            lastProgressPositionMs = positionMs
            lastProgressAtMs = now
            return
        }

        val advanced = positionMs - lastProgressPositionMs > 120L
        if (advanced) {
            lastProgressPositionMs = positionMs
            lastProgressAtMs = now
            stallSinceMs = 0L
            if (healthySinceMs == 0L) {
                healthySinceMs = now
            } else if (
                stallRecoveryCount > 0 &&
                now - healthySinceMs > stallHealthyResetMs
            ) {
                stallRecoveryCount = 0
                lastStallRecoveryAtMs = 0L
                healthySinceMs = now
            }
            return
        }

        if (stallSinceMs == 0L) stallSinceMs = lastProgressAtMs
        if (now - stallSinceMs < stallTimeoutMs) return
        if (now - lastStallRecoveryAtMs < stallRecoveryThrottleMs) return

        lastStallRecoveryAtMs = now
        stallSinceMs = now
        stallRecoveryCount += 1
        val attempt = stallRecoveryCount
        val position = positionMs.coerceAtLeast(0L)

        Log.w(tag, "Silent playback stall detected; recovery attempt $attempt at ${position}ms")

        when (attempt) {
            1 -> {
                val stream = currentStream
                val attempted = stream?.activeVariant?.playbackUrl.orEmpty()
                val proxied = stream?.let { proxyFallbackUrl(it, attempted) }
                if (!proxyFallbackTried && proxied != null) {
                    proxyFallbackTried = true
                    _snapshot.update { it.copy(isBuffering = true, failure = null) }
                    startPlayback(proxied, position)
                    resetStallWatch(position)
                } else {
                    restartCurrentPlayback(position)
                }
            }

            2 -> restartCurrentPlayback(position)

            else -> {
                stallRecoveryCount = 0
                runCatching { exoPlayer.pause() }
                _snapshot.update {
                    it.copy(
                        isBuffering = false,
                        isPlaying = false,
                        failure = PlaybackFailure(
                            title = "Playback interrupted",
                            message = "The stream stopped responding. Try again or choose another server.",
                            code = "STALL_TIMEOUT",
                        ),
                    )
                }
            }
        }
    }

    fun play() {
        if (exoPlayer.playbackState == Player.STATE_ENDED) {
            exoPlayer.seekTo(0)
        }
        exoPlayer.play()
    }

    fun pause() {
        exoPlayer.pause()
    }

    fun togglePlay() {
        if (exoPlayer.isPlaying) pause() else play()
    }

    fun seekTo(positionMs: Long) {
        exoPlayer.seekTo(positionMs.coerceAtLeast(0L))
        refreshProgress()
    }

    fun seekBy(deltaMs: Long) {
        val duration = exoPlayer.duration.takeIf { it != C.TIME_UNSET && it > 0 } ?: Long.MAX_VALUE
        seekTo((exoPlayer.currentPosition + deltaMs).coerceIn(0L, max(0L, duration - 500L)))
    }

    fun retry() {
        exoPlayer.prepare()
        exoPlayer.playWhenReady = true
    }

    fun setSpeed(speed: Float) {
        val clamped = speed.coerceIn(0.25f, 2f)
        exoPlayer.setPlaybackSpeed(clamped)
        _snapshot.update { it.copy(speed = clamped) }
    }

    fun setVideoQuality(height: Int?) {
        if (height != null) {
            val stream = currentStream
            val variant = stream?.allVariants?.firstOrNull {
                it.type == "mp4" && it.quality == height && (stream.allVariants.size > 1)
            }
            if (stream != null && variant != null) {
                val index = stream.allVariants.indexOf(variant)
                if (index >= 0) {
                    manualQuality = true
                    onVariantRequested?.invoke(index)
                    return
                }
            }
        }
        manualQuality = height != null
        val builder = exoPlayer.trackSelectionParameters.buildUpon()
        if (height == null) {
            builder.clearOverridesOfType(C.TRACK_TYPE_VIDEO)
            builder.setMaxVideoSize(4096, autoMaxHeight())
        } else {
            val tracks = exoPlayer.currentTracks
            var override: TrackSelectionOverride? = null
            tracks.groups.forEach { group ->
                if (group.type != C.TRACK_TYPE_VIDEO || override != null) return@forEach
                for (index in 0 until group.length) {
                    if (group.getTrackFormat(index).height == height) {
                        override = TrackSelectionOverride(group.mediaTrackGroup, index)
                        break
                    }
                }
            }
            override?.let { chosen ->
                builder.setOverrideForType(chosen)
                builder.setMaxVideoSize(Int.MAX_VALUE, height)
            }
        }
        exoPlayer.trackSelectionParameters = builder.build()
        updateTracks()
    }

    fun setAudioTrack(id: String) {
        val target = audioTargets[id] ?: return
        audioUserSelected = true
        audioAutoSelectPending = false
        selectAudioTarget(target)
    }

    fun setTextTrack(id: String?) {
        if (id == null) {
            textUserSelected = true
            textAutoSelectPending = false
            textPreference = false
            captionPreferences.saveEnabled(false)
            disableTextTracks()
            return
        }
        val target = textTargets[id] ?: return
        textUserSelected = true
        textAutoSelectPending = false
        textPreference = true
        captionPreferences.saveEnabled(true)
        selectTextTarget(target)
    }

    private fun selectAudioTarget(target: Pair<Int, Int>) {
        val group = exoPlayer.currentTracks.groups.getOrNull(target.first) ?: return
        if (target.second !in 0 until group.length) return
        val builder = exoPlayer.trackSelectionParameters.buildUpon()
            .setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, target.second))
            .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
        group.getTrackFormat(target.second).language
            ?.takeIf { it.isNotBlank() }
            ?.let { builder.setPreferredAudioLanguage(it) }
        exoPlayer.trackSelectionParameters = builder.build()
        updateTracks()
    }

    private fun disableTextTracks() {
        exoPlayer.trackSelectionParameters = exoPlayer.trackSelectionParameters.buildUpon()
            .clearOverridesOfType(C.TRACK_TYPE_TEXT)
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
            .build()
        updateTracks()
    }

    private fun selectTextTarget(target: Pair<Int, Int>) {
        val group = exoPlayer.currentTracks.groups.getOrNull(target.first) ?: return
        if (target.second !in 0 until group.length) return
        val format = group.getTrackFormat(target.second)
        val builder = exoPlayer.trackSelectionParameters.buildUpon()
            .setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, target.second))
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
        format.language?.takeIf { it.isNotBlank() }?.let { builder.setPreferredTextLanguage(it) }
        exoPlayer.trackSelectionParameters = builder.build()
        updateTracks()
    }

    /** Defers a track switch until after the current onTracksChanged callback returns. */
    private fun scheduleTrackChange(block: () -> Unit) {
        scope.launch {
            yield()
            block()
        }
    }

    fun currentPositionMs(): Long = exoPlayer.currentPosition

    fun release() {
        ticker?.cancel()
        scope.cancel()
        exoPlayer.removeListener(listener)
        exoPlayer.release()
    }

    /**
     * The LOW-tier 720p cap can hide every video track a stream actually offers
     * (some sources only ship 1080p). That leaves a black screen with audio, or
     * no playback at all on an emulator. If nothing got selected, drop the cap
     * and let the device try what it has.
     */
    private fun ensureVideoTrackSelected() {
        val hasVideoGroup = exoPlayer.currentTracks.groups.any { it.type == C.TRACK_TYPE_VIDEO }
        if (!hasVideoGroup) return
        val selected = exoPlayer.currentTracks.groups.any { group ->
            group.type == C.TRACK_TYPE_VIDEO && (0 until group.length).any { group.isTrackSelected(it) }
        }
        if (selected) return
        Log.w(tag, "no video track selected after READY; relaxing maxVideoSize")
        exoPlayer.trackSelectionParameters = exoPlayer.trackSelectionParameters.buildUpon()
            .setMaxVideoSize(Int.MAX_VALUE, Int.MAX_VALUE)
            .build()
        updateTracks()
    }

    private fun refreshProgress() {
        val duration = exoPlayer.duration.takeIf { it != C.TIME_UNSET && it > 0 } ?: 0L
        val position = exoPlayer.currentPosition.coerceAtLeast(0L)
        val buffered = exoPlayer.bufferedPosition.coerceAtLeast(0L)
        val videoFormat = exoPlayer.videoFormat
        val activeVideoLabel = videoFormat
            ?.takeIf { it.width > 0 || it.height > 0 }
            ?.let { UiText.qualityLabel(it.width, it.height) }
        _snapshot.update {
            it.copy(
                positionMs = position,
                durationMs = duration,
                bufferedMs = buffered,
                isPlaying = exoPlayer.isPlaying,
                isBuffering = exoPlayer.playbackState == Player.STATE_BUFFERING,
                isEnded = exoPlayer.playbackState == Player.STATE_ENDED,
                speed = exoPlayer.playbackParameters.speed,
                activeVideoHeight = videoFormat?.height,
                activeVideoLabel = activeVideoLabel,
            )
        }
        checkStall(position, exoPlayer.playbackState)
    }

    private fun updateTracks() {
        val tracks = exoPlayer.currentTracks
        val video = linkedMapOf<Int, Int>()
        val audio = mutableListOf<TrackChoice>()
        val text = mutableListOf<TrackChoice>()
        audioTargets.clear()
        textTargets.clear()
        var activeAudioId: String? = null
        var activeTextId: String? = null

        tracks.groups.forEachIndexed { groupIndex, group ->
            when (group.type) {
                C.TRACK_TYPE_VIDEO -> {
                    for (index in 0 until group.length) {
                        val format = group.getTrackFormat(index)
                        val height = format.height
                        if (height > 0) {
                            val width = format.width
                            if (width > (video[height] ?: 0)) video[height] = width
                        }
                    }
                }

                C.TRACK_TYPE_AUDIO -> {
                    for (index in 0 until group.length) {
                        val format = group.getTrackFormat(index)
                        val id = "a:$groupIndex:$index"
                        val label = format.label
                            ?: format.language?.uppercase()
                            ?: "Audio ${audio.size + 1}"
                        audioTargets[id] = groupIndex to index
                        audio += TrackChoice(id, label, format.language)
                        if (group.isTrackSelected(index)) activeAudioId = id
                    }
                }

                C.TRACK_TYPE_TEXT -> {
                    for (index in 0 until group.length) {
                        val format = group.getTrackFormat(index)
                        val id = "t:$groupIndex:$index"
                        val label = format.label
                            ?: format.language?.uppercase()
                            ?: "Subtitles ${text.size + 1}"
                        textTargets[id] = groupIndex to index
                        text += TrackChoice(id, label, format.language)
                        if (group.isTrackSelected(index)) activeTextId = id
                    }
                }
            }
        }

        val videoOptions = listOf(TrackChoice("auto", "Auto", height = null)) +
            video.entries.sortedByDescending { it.key }.map { (height, width) ->
                TrackChoice(
                    id = "v:$height",
                    label = UiText.qualityLabel(width, height),
                    height = height,
                )
            }

        // Pick the intended audio language once tracks are known. Manifests
        // often mark an unrelated dub (e.g. Gujarati) as the default track, so
        // we explicitly override with the title's original language, falling
        // back to English when the original is not offered. A manual choice in
        // the Audio sheet always wins.
        if (audioAutoSelectPending && !audioUserSelected && audio.isNotEmpty()) {
            val preferred = audio.firstOrNull {
                languageMatches(it.language, it.label, preferredAudioLanguage)
            } ?: if (preferredAudioLanguage.isNotBlank()) {
                audio.firstOrNull { languageMatches(it.language, it.label, "en") }
            } else {
                null
            }
            if (preferred != null) {
                audioAutoSelectPending = false
                if (activeAudioId != preferred.id) {
                    val target = audioTargets[preferred.id]
                    if (target != null) scheduleTrackChange { selectAudioTarget(target) }
                }
            } else if (preferredAudioLanguage.isNotBlank()) {
                // No track in the requested language or English; leave the
                // source default alone and stop retrying on every update.
                audioAutoSelectPending = false
            }
        }

        // Subtitles: default to English whenever an English track exists.
        // User "Off" persists as false; an explicit on preference picks English
        // or falls back to the first track.
        if (textAutoSelectPending && !textUserSelected) {
            val preference = textPreference
            val english = text.firstOrNull { languageMatches(it.language, it.label, "en") }
            val chosen = when {
                preference == false -> null
                english != null -> english
                preference == true -> text.firstOrNull()
                else -> null
            }
            if (preference == false || text.isNotEmpty()) {
                textAutoSelectPending = false
                val targetId = chosen?.id
                if (targetId != null) {
                    if (activeTextId != targetId) {
                        val target = textTargets[targetId]
                        if (target != null) scheduleTrackChange { selectTextTarget(target) }
                    }
                } else if (preference != true) {
                    scheduleTrackChange { disableTextTracks() }
                }
            }
        }

        val activeFormat = exoPlayer.videoFormat
        val activeVideoLabel = activeFormat
            ?.takeIf { it.width > 0 || it.height > 0 }
            ?.let { UiText.qualityLabel(it.width, it.height) }
        _snapshot.update {
            it.copy(
                videoOptions = videoOptions,
                audioOptions = audio,
                textOptions = text,
                activeVideoLabel = activeVideoLabel,
                activeAudioId = activeAudioId,
                activeTextId = activeTextId,
                activeVideoHeight = activeFormat?.height,
            )
        }
    }

    private fun StreamResult.mimeType(): String = when (type.lowercase()) {
        "hls" -> MimeTypes.APPLICATION_M3U8
        "dash" -> MimeTypes.APPLICATION_MPD
        "mp4" -> MimeTypes.VIDEO_MP4
        else -> MimeTypes.APPLICATION_M3U8
    }

private fun deviceSupportsHevc(): Boolean {
        return try {
            MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.any { info ->
                !info.isEncoder && info.supportedTypes.any { it.equals("video/hevc", ignoreCase = true) }
            }
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Highest resolution the "Auto" setting may pick. Only genuinely low-tier
     * devices keep the 720p safety cap; capable phones, tablets and TVs follow
     * their display size, allowing 1440p/4K where the screen and stream support
     * it. No delayed 720p -> 1080p upgrade is needed anymore.
     */
    private fun autoMaxHeight(): Int {
        if (tier == DeviceTier.LOW) return 720
        val metrics = appContext.resources.displayMetrics
        val shortSide = minOf(metrics.widthPixels, metrics.heightPixels)
        return when {
            shortSide >= 2000 -> 2160
            shortSide >= 1300 -> 1440
            else -> 1080
        }
    }

    private fun String.mimeType(): String = when (lowercase()) {
        "hls" -> MimeTypes.APPLICATION_M3U8
        "dash" -> MimeTypes.APPLICATION_MPD
        "mp4" -> MimeTypes.VIDEO_MP4
        else -> MimeTypes.APPLICATION_M3U8
    }

    private fun mapFailure(error: PlaybackException): PlaybackFailure {
        val network = error.errorCodeName.contains("IO", ignoreCase = true) ||
            error.errorCodeName.contains("NETWORK", ignoreCase = true) ||
            error.errorCodeName.contains("TIMEOUT", ignoreCase = true)
        val decode = error.errorCodeName.contains("DECOD", ignoreCase = true)
        val unsupported = error.errorCodeName.contains("UNSUPPORTED", ignoreCase = true) ||
            error.errorCodeName.contains("PARSING", ignoreCase = true)
        return when {
            decode -> PlaybackFailure(
                title = "This device cannot decode the stream",
                message = "Try another server or a lower quality stream.",
                code = error.errorCodeName,
            )
            unsupported -> PlaybackFailure(
                title = "This video format is not supported",
                message = "Try another server. Some TVs cannot play every codec.",
                code = error.errorCodeName,
            )
            network -> PlaybackFailure(
                title = "Playback interrupted",
                message = "The stream stopped responding. Try again or choose another server.",
                code = error.errorCodeName,
            )
            else -> PlaybackFailure(
                title = "Playback failed",
                message = "Something went wrong while playing this stream. Try again.",
                code = error.errorCodeName,
            )
        }
    }
}
