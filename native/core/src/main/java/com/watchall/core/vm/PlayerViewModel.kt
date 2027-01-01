package com.watchall.core.vm

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.watchall.core.data.MediaType
import com.watchall.core.data.NextEpisode
import com.watchall.core.data.PlaybackFailure
import com.watchall.core.data.PlayerRequest
import com.watchall.core.data.ResumeEntry
import com.watchall.core.data.ServerInfo
import com.watchall.core.data.SourceList
import com.watchall.core.data.StreamResult
import com.watchall.core.net.ExtractionException
import com.watchall.core.repo.WatchAllRepository
import com.watchall.core.util.UiText
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** Playback at or past this fraction of the runtime counts as finished. */
private const val WATCHED_THRESHOLD = 0.90f

/**
 * Canonical Auto/fallback order. The native player walks these parent sources
 * itself so it matches the web player even when the backend's shorter auto
 * chain omits Viduki/Vidnest.
 */
private val AUTO_CHAIN = SourceList.autoOrder.map { it.apiId }

/**
 * Per-source extraction budget, matching the web player's SOURCE_TIMEOUTS.
 * Without this a single slow provider could hold up the whole Auto walk for
 * the full HTTP client timeout while faster sources were still waiting.
 */
private fun sourceTimeoutMs(source: SourceList): Long = when (source) {
    SourceList.VIDLY -> 30_000L
    SourceList.VAPLAYER -> 30_000L
    SourceList.VIDROCK -> 18_000L
    SourceList.MOVY -> 18_000L
    SourceList.SERVER_ONE -> 45_000L
    SourceList.SERVER_TWO -> 35_000L
    SourceList.NETMIRROR -> 15_000L
    SourceList.SERVER_THREE -> 20_000L
    SourceList.KHDHUB -> 25_000L
    SourceList.HDHUB4U -> 25_000L
    SourceList.VIXSRC -> 20_000L
    SourceList.AUTO -> 60_000L
}

data class SourceFailure(
    val title: String,
    val message: String,
)

data class PlayerNotice(
    val id: Long = System.currentTimeMillis(),
    val text: String,
    val tone: NoticeTone = NoticeTone.DEFAULT,
)

enum class NoticeTone {
    DEFAULT,
    SUCCESS,
    ERROR,
}

data class PlayerUiState(
    val sourceList: SourceList = SourceList.SERVER_ONE,
    val availableSources: List<SourceList> = SourceList.entries,
    val servers: List<ServerInfo> = emptyList(),
    val serversLoading: Boolean = true,
    val stream: StreamResult? = null,
    val loading: Boolean = true,
    val loadingMessage: String = "Getting your stream ready…",
    val sourceError: SourceFailure? = null,
    val playbackFailure: PlaybackFailure? = null,
    val failedLists: Set<SourceList> = emptySet(),
    val activeServer: String? = null,
    /** Canonical parent source currently playing; drives the Playing/Other UI grouping. */
    val activeSource: SourceList? = null,
    /** Human-readable generic name of the source that is actually playing. */
    val activeSourceName: String? = null,
    val switchingServer: String? = null,
    val notice: PlayerNotice? = null,
    val startPositionMs: Long = 0L,
    val nextEpisode: NextEpisode? = null,
    /**
     * Bumped every time a stream finishes loading. The player screen keys its
     * "load this stream" effect on it, so retrying a title that resolves to the
     * exact same URL still restarts playback instead of leaving the old failed
     * player on screen.
     */
    val loadToken: Long = 0L,
) {
    val currentListFailed: Boolean get() = failedLists.contains(sourceList)
    val otherSource: SourceList? get() = availableSources.firstOrNull { it != sourceList }
    val bothListsFailed: Boolean
        get() = availableSources.isNotEmpty() && failedLists.containsAll(availableSources)
    val hasError: Boolean get() = sourceError != null || playbackFailure != null
}

class PlayerViewModel(
    private val repository: WatchAllRepository,
    val request: PlayerRequest,
) : ViewModel() {
    private val availableSources = SourceList.available(request.mediaType)
    private val initialSource = request.initialSource
        .takeIf { it in availableSources }
        ?: availableSources.first()

    private val initialResume = repository.resume(request.mediaKey)
    private var requestedServer: String? = request.initialServer
    private var rememberedPositionMs: Long = initialResume?.positionMs ?: 0L
    private var autoFallbackUsed = false
    private var extractionJob: Job? = null
    /** Sources the auto chain already failed on during this playback session. */
    private val autoExcluded = mutableSetOf<String>()
    private var autoResolvedSource: String? = null
    private var progressJob: Job? = null
    private var resumeFallbackActive = request.resumeFallback && initialSource != SourceList.AUTO
    private val resumeTriedSources = linkedSetOf<SourceList>().apply {
        if (request.resumeFallback && initialSource != SourceList.AUTO) add(initialSource)
    }

    private val _state = MutableStateFlow(
        PlayerUiState(
            sourceList = initialSource,
            availableSources = availableSources,
            startPositionMs = rememberedPositionMs,
        ),
    )
    val state: StateFlow<PlayerUiState> = _state.asStateFlow()

    init {
        loadServers()
        loadNextEpisode()
        extractCurrent()
    }

    private fun loadNextEpisode() {
        if (request.mediaType != MediaType.TV) return
        val season = request.seasonNumber ?: 1
        val episode = request.episodeNumber ?: 1
        viewModelScope.launch {
            val details = runCatching { repository.details(request.mediaId, MediaType.TV) }.getOrNull()
                ?: return@launch
            val currentSeason = details.seasons.firstOrNull { it.seasonNumber == season }
            val next = if (currentSeason != null && episode < currentSeason.episodeCount) {
                NextEpisode(season, episode + 1)
            } else {
                details.seasons
                    .filter { it.seasonNumber > season && it.episodeCount > 0 }
                    .minByOrNull { it.seasonNumber }
                    ?.let { nextSeason ->
                        NextEpisode(nextSeason.seasonNumber, 1)
                    }
            }
            if (next != null) {
                _state.value = _state.value.copy(nextEpisode = next)
            }
        }
    }

    fun nextEpisodeRequest(): PlayerRequest? {
        val next = _state.value.nextEpisode ?: return null
        val current = _state.value
        // Auto must stay Auto across episodes. The concrete source that played
        // the previous episode is only a resolution detail; forcing the next
        // episode onto it would skip the canonical Auto traversal if that source
        // does not carry the next episode.
        val source = when {
            current.sourceList == SourceList.AUTO || request.initialSource == SourceList.AUTO ->
                SourceList.AUTO
            else ->
                current.activeSource ?: request.initialSource
        }
        return request.copy(
            seasonNumber = next.seasonNumber,
            episodeNumber = next.episodeNumber,
            episodeTitle = next.title ?: "Episode ${next.episodeNumber}",
            initialSource = source,
            resumeFallback = false,
        )
    }

    fun rememberPosition(positionMs: Long) {
        if (positionMs > 0) rememberedPositionMs = positionMs
    }

    fun loadServers() {
        viewModelScope.launch {
            runCatching { repository.servers() }
                .onSuccess { servers ->
                    _state.value = _state.value.copy(
                        servers = servers,
                        serversLoading = false,
                    )
                }
                .onFailure {
                    _state.value = _state.value.copy(serversLoading = false)
                }
        }
    }

    fun retrySource() {
        autoFallbackUsed = false
        autoExcluded.clear()
        autoResolvedSource = null
        resumeTriedSources.clear()
        resumeTriedSources.add(state.value.sourceList)
        extractCurrent()
    }

    fun retryPlayback() {
        state.value.playbackFailure ?: return
        autoExcluded.clear()
        _state.value = _state.value.copy(playbackFailure = null)
        extractCurrent()
    }

    fun selectVariant(index: Int, positionMs: Long = 0L) {
        if (positionMs > 0L) rememberedPositionMs = positionMs
        val current = state.value
        val stream = current.stream ?: return
        val next = stream.withVariant(index)
        if (next.variantIndex == stream.variantIndex) return
        if (positionMs > 0L) rememberedPositionMs = positionMs
        _state.value = current.copy(
            stream = next,
            loading = false,
            playbackFailure = null,
            startPositionMs = if (positionMs > 0L) positionMs else current.startPositionMs,
            notice = PlayerNotice(text = "Switching to ${next.activeVariant.label}…"),
        )
    }

    fun switchList(next: SourceList) {
        if (next !in availableSources || next == state.value.sourceList) return
        requestedServer = null
        autoFallbackUsed = false
        autoExcluded.clear()
        autoResolvedSource = null
        resumeFallbackActive = false
        resumeTriedSources.clear()
        extractCurrent(next)
    }

    private fun nextResumeSource(failed: SourceList?): SourceList? {
        if (!resumeFallbackActive) return null
        failed?.let { resumeTriedSources.add(it) }
        val next = SourceList.autoOrder.firstOrNull { candidate ->
            candidate in availableSources && candidate !in resumeTriedSources
        }
        if (next == null) {
            resumeFallbackActive = false
        } else {
            resumeTriedSources.add(next)
        }
        return next
    }

    fun tryOtherSource() {
        state.value.otherSource?.let { switchList(it) }
    }

    fun selectServer(name: String) {
        if (name.isBlank()) return
        val mapped = SourceList.fromApi(name)
        if (mapped != SourceList.AUTO) {
            switchList(mapped)
        }
    }

    fun onPlaybackFailure(failure: PlaybackFailure, positionMs: Long = 0L) {
        if (positionMs > 0L) rememberedPositionMs = positionMs
        val current = state.value
        if (current.loading) return

        val stream = current.stream
        if (stream != null && stream.variantIndex + 1 < stream.allVariants.size) {
            val next = stream.withVariant(stream.variantIndex + 1)
            autoFallbackUsed = false
            _state.value = current.copy(
                stream = next,
                loading = false,
                playbackFailure = null,
                failedLists = current.failedLists,
                activeServer = current.activeServer,
                switchingServer = null,
                startPositionMs = if (positionMs > 0L) positionMs else current.startPositionMs,
                notice = PlayerNotice(
                    text = "${failure.title}. Trying ${next.activeVariant.label}…",
                    tone = NoticeTone.ERROR,
                ),
            )
            return
        }

        if (current.sourceList != SourceList.AUTO) {
            val resumeNext = nextResumeSource(current.sourceList)
            if (resumeNext != null) {
                _state.value = current.copy(
                    playbackFailure = null,
                    switchingServer = null,
                    notice = PlayerNotice(
                        text = "${failure.title}. Trying ${resumeNext.displayName}…",
                        tone = NoticeTone.ERROR,
                    ),
                )
                extractCurrent(
                    resumeNext,
                    notice = PlayerNotice(
                        text = "${failure.title}. Trying ${resumeNext.displayName}…",
                        tone = NoticeTone.ERROR,
                    ),
                )
                return
            }
        }

        if (current.sourceList == SourceList.AUTO) {
            // Web parity: a codec/network failure in auto mode excludes the
            // source that just failed and runs the chain again. The user only
            // sees an error after every source has been tried.
            val resolved = (autoResolvedSource ?: stream?.resolvedSource)
                ?.trim()
                ?.lowercase()
                ?.takeIf { it.isNotBlank() && it != "auto" }
            val newlyExcluded = resolved != null && autoExcluded.add(resolved)
            val remaining = AUTO_CHAIN.filter { it !in autoExcluded }
            if (newlyExcluded && remaining.isNotEmpty()) {
                _state.value = current.copy(
                    playbackFailure = null,
                    switchingServer = null,
                )
                extractCurrent(
                    SourceList.AUTO,
                    notice = PlayerNotice(
                        text = "${failure.title}. Trying next server…",
                        tone = NoticeTone.ERROR,
                    ),
                )
                return
            }
        }

        _state.value = current.copy(
            playbackFailure = failure,
            failedLists = current.failedLists + current.sourceList,
            loading = false,
            activeServer = null,
            activeSource = null,
            activeSourceName = null,
            switchingServer = null,
        )
    }

    fun clearNotice() {
        _state.value = _state.value.copy(notice = null)
    }

    fun saveProgress(positionMs: Long, durationMs: Long) {
        if (positionMs <= 0L) return
        rememberPosition(positionMs)
        val current = _state.value
        val activeSource = current.activeSource
            ?: current.stream?.let { stream ->
                if (stream.source == SourceList.AUTO) {
                    SourceList.fromApi(stream.resolvedSource).takeUnless { it == SourceList.AUTO }
                } else {
                    stream.source
                }
            }
            ?: current.sourceList.takeUnless { it == SourceList.AUTO }
        val entry = ResumeEntry(
            mediaKey = request.mediaKey,
            title = request.title,
            subtitle = request.subtitle,
            posterPath = request.posterPath,
            backdropPath = request.backdropPath,
            mediaType = request.mediaType,
            mediaId = request.mediaId,
            originalLanguage = request.originalLanguage,
            seasonNumber = request.seasonNumber,
            episodeNumber = request.episodeNumber,
            episodeTitle = request.episodeTitle,
            positionMs = positionMs,
            durationMs = durationMs,
            sourceApiId = activeSource?.apiId,
        )
        repository.saveProgress(entry)
        val finished = durationMs > 0L && positionMs.toFloat() / durationMs >= WATCHED_THRESHOLD
        if (finished) {
            repository.markWatched(entry)
            repository.clearProgress(entry.mediaKey)
        }
    }

    fun saveProgressAtExit(positionMs: Long, durationMs: Long) {
        if (positionMs > 5_000L && durationMs > 0L) {
            saveProgress(positionMs, durationMs)
        }
    }

    private fun serverLabel(name: String): String =
        state.value.servers.firstOrNull { it.name == name }?.label?.takeIf { it.isNotBlank() } ?: name

    private fun loadingMessage(source: SourceList, server: String?): String {
        return when {
            source == SourceList.AUTO -> {
                val next = AUTO_CHAIN.firstOrNull { it !in autoExcluded }
                if (next != null) {
                    "Checking ${UiText.sourceName(next)}…"
                } else {
                    "Finding your stream…"
                }
            }
            source == SourceList.SERVER_THREE -> "Matching this title…"
            !server.isNullOrBlank() -> "Opening ${UiText.sourceName(server)}…"
            else -> "Finding your stream…"
        }
    }

    /**
     * Generic label shown in the player chrome. Internal provider/sub-server
     * names are intentionally never appended.
     */
    private fun activeSourceLabel(source: SourceList, stream: StreamResult): String {
        val resolved = if (source == SourceList.AUTO) {
            stream.resolvedSource.takeIf { it.isNotBlank() && it != "auto" }
        } else {
            source.apiId
        }
        return UiText.sourceName(resolved ?: source.apiId)
    }

    private fun resolveActiveSource(requested: SourceList, stream: StreamResult): SourceList {
        if (requested != SourceList.AUTO) return requested
        return SourceList.fromApi(stream.resolvedSource)
            .takeIf { it != SourceList.AUTO }
            ?: requested
    }

    private fun startAutoProgress() {
        progressJob?.cancel()
        progressJob = viewModelScope.launch {
            var step = 0
            while (true) {
                val names = AUTO_CHAIN.filter { it !in autoExcluded }
                if (names.isEmpty()) break
                val name = names[step % names.size]
                _state.value = _state.value.copy(loadingMessage = "Checking ${UiText.sourceName(name)}…")
                step += 1
                kotlinx.coroutines.delay(1_500)
            }
        }
    }

    private fun stopAutoProgress() {
        progressJob?.cancel()
        progressJob = null
    }

    private fun extractCurrent(
        nextSource: SourceList = state.value.sourceList,
        notice: PlayerNotice? = null,
    ) {
        extractionJob?.cancel()
        stopAutoProgress()
        val current = _state.value
        val server = requestedServer
        val startAt = rememberedPositionMs
        _state.value = current.copy(
            sourceList = nextSource,
            stream = null,
            loading = true,
            loadingMessage = loadingMessage(nextSource, server),
            sourceError = null,
            playbackFailure = null,
            switchingServer = server,
            activeServer = null,
            activeSourceName = null,
            startPositionMs = startAt,
            notice = notice,
        )
        extractionJob = viewModelScope.launch {
            try {
                val successful: Pair<SourceList, StreamResult> = if (nextSource == SourceList.AUTO) {
                    // Walk the same canonical parent order as web instead of
                    // relying on the backend's shorter auto provider chain.
                    val order = SourceList.autoOrder.filter { candidate ->
                        candidate in availableSources && candidate.apiId !in autoExcluded
                    }
                    var lastError: Exception? = null
                    var result: Pair<SourceList, StreamResult>? = null
                    for (candidate in order) {
                        _state.value = _state.value.copy(
                            loadingMessage = "Checking ${UiText.sourceName(candidate.apiId)}…",
                        )
                        try {
                            val candidateStream = repository.extract(
                                mediaId = request.mediaId,
                                mediaType = request.mediaType,
                                source = candidate,
                                language = request.originalLanguage,
                                seasonNumber = request.seasonNumber,
                                episodeNumber = request.episodeNumber,
                                title = request.title,
                                year = request.releaseYear,
                                timeoutMs = sourceTimeoutMs(candidate),
                            )
                            result = candidate to candidateStream
                            break
                        } catch (error: CancellationException) {
                            throw error
                        } catch (error: Exception) {
                            lastError = error
                        }
                    }
                    result ?: throw ExtractionException(
                        "None of the available servers returned a playable stream. " +
                            "Check your connection, then retry or choose a specific server.",
                    ).also {
                        // Keep the final provider error available for debugging without
                        // showing a misleading last-server message to the viewer.
                        if (lastError != null) it.initCause(lastError)
                    }
                } else {
                    nextSource to repository.extract(
                        mediaId = request.mediaId,
                        mediaType = request.mediaType,
                        source = nextSource,
                        language = request.originalLanguage,
                        server = server,
                        seasonNumber = request.seasonNumber,
                        episodeNumber = request.episodeNumber,
                        title = request.title,
                        year = request.releaseYear,
                        timeoutMs = sourceTimeoutMs(nextSource),
                    )
                }

                val stream = successful.second
                val effectiveSource = successful.first
                stopAutoProgress()
                if (nextSource == SourceList.AUTO) {
                    // Remember the concrete parent that answered so a decode
                    // failure can exclude it from the next Auto pass.
                    autoResolvedSource = effectiveSource.apiId
                }
                requestedServer = server
                _state.value = _state.value.copy(
                    stream = stream,
                    loading = false,
                    sourceError = null,
                    playbackFailure = null,
                    failedLists = _state.value.failedLists - nextSource,
                    activeServer = effectiveSource.apiId,
                    activeSource = effectiveSource,
                    activeSourceName = activeSourceLabel(effectiveSource, stream),
                    switchingServer = null,
                    loadingMessage = "",
                    startPositionMs = rememberedPositionMs,
                    loadToken = _state.value.loadToken + 1,
                )
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                stopAutoProgress()

                // Continue Watching / deep-linked resume launches first try the
                // remembered server, then walk the canonical fallback order.
                val fallback = if (nextSource != SourceList.AUTO) {
                    nextResumeSource(nextSource)
                } else {
                    null
                }
                if (fallback != null) {
                    extractCurrent(
                        fallback,
                        notice = PlayerNotice(
                            text = "That server is unavailable. Trying ${fallback.displayName}…",
                            tone = NoticeTone.ERROR,
                        ),
                    )
                    return@launch
                }

                _state.value = _state.value.copy(
                    loading = false,
                    stream = null,
                    sourceError = SourceFailure(
                        title = if (nextSource == SourceList.AUTO) "No playable stream found" else "Unable to start playback",
                        message = UiText.friendlyError(error),
                    ),
                    playbackFailure = null,
                    failedLists = _state.value.failedLists + nextSource,
                    activeServer = null,
                    activeSource = null,
                    activeSourceName = null,
                    switchingServer = null,
                )
            }
        }
    }
}
