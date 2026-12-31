package com.watchall.core.repo

import com.watchall.core.data.AppSettings
import com.watchall.core.data.HomeFeed
import com.watchall.core.data.HomeRow
import com.watchall.core.data.HomeRowQuery
import com.watchall.core.data.MediaDetails
import com.watchall.core.data.MediaSummary
import com.watchall.core.data.MediaType
import com.watchall.core.data.ResumeEntry
import com.watchall.core.data.SeasonDetails
import com.watchall.core.data.ServerInfo
import com.watchall.core.data.SourceList
import com.watchall.core.data.StreamResult
import com.watchall.core.data.WatchedEntry
import com.watchall.core.data.WatchlistItem
import com.watchall.core.net.TmdbClient
import com.watchall.core.net.WatchAllApi
import com.watchall.core.prefs.PreferencesStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext

class WatchAllRepository(
    private val tmdb: TmdbClient,
    private val api: WatchAllApi,
    private val preferences: PreferencesStore,
    private val feedCache: FeedCache,
    private val availability: com.watchall.core.discovery.AvailabilityLedger,
    private val analytics: com.watchall.core.discovery.Analytics,
) {
    val settings: StateFlow<AppSettings> = preferences.settings

    /**
     * The home feed from the previous launch, if there is one. The home screen
     * paints this immediately so a cold start never shows an empty skeleton
     * while ten TMDB requests are in flight.
     */
    suspend fun cachedHome(): HomeFeed? = withContext(Dispatchers.IO) {
        feedCache.read()?.feed
    }

    suspend fun home(): HomeFeed {
        val feed = fetchHome()
        withContext(Dispatchers.IO) { feedCache.write(feed) }
        return feed
    }

    private suspend fun fetchHome(): HomeFeed {
        // The discovery composer usually fills every shelf. If a network or
        // TMDB hiccup leaves it with only the hero (or no rows at all), fall
        // back to the simpler curated rows so the home screen is never blank.
        var failure: Exception? = null
        val discovery = try {
            com.watchall.core.discovery.composeHome(tmdb, availability, preferences)
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            failure = error
            null
        }
        if (discovery != null && discovery.rows.size >= 3) return discovery

        val fallback = try {
            fallbackHome(discovery?.featured.orEmpty())
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            null
        }
        if (fallback != null && fallback.rows.isNotEmpty()) return fallback
        failure?.let { throw it }
        return discovery ?: throw IllegalStateException(
            "WatchAll could not load the catalogue. Check your connection and TMDB configuration.",
        )
    }

    /**
     * Curated rows used only when the discovery composer cannot fill at least
     * three shelves. Each row is a single TMDB query, so this path is cheap and
     * keeps the home screen useful on a poor connection.
     */
    private suspend fun fallbackHome(hero: List<MediaSummary>): HomeFeed = coroutineScope {
        val rows = homeRowSpecs().map { spec ->
            async {
                val query = spec.query
                val items = if (spec.groups.isNotEmpty()) {
                    groupedRow(spec.groups)
                } else {
                    safe { tmdb.rowPage(query, 1).first }.orEmpty()
                }
                val cleaned = items
                    .filter { !it.posterPath.isNullOrBlank() }
                    .distinctBy { it.key }
                if (cleaned.size < 6) {
                    null
                } else {
                    HomeRow(
                        id = spec.id,
                        title = spec.title,
                        eyebrow = spec.eyebrow,
                        items = cleaned.take(spec.limit ?: 18),
                        query = query,
                        ranked = spec.ranked,
                    )
                }
            }
        }.awaitAll().filterNotNull()
        HomeFeed(featured = hero, rows = rows)
    }

    suspend fun collection(
        row: HomeRow,
        page: Int,
        genreId: Int? = null,
        year: Int? = null,
    ): Pair<List<MediaSummary>, Int> {
        val query = row.query
            ?: throw IllegalStateException("This collection cannot be opened yet.")
        return tmdb.rowPage(query, page, genreId, year)
    }

    suspend fun catalog(
        type: MediaType,
        language: String?,
        genreId: Int?,
        year: Int?,
        page: Int,
    ): Pair<List<MediaSummary>, Int> =
        tmdb.catalog(type, language, genreId, year, page)

    suspend fun genres(type: MediaType) = tmdb.genres(type)

    suspend fun search(query: String): List<MediaSummary> =
        tmdb.search(query).also { preferences.rememberSearch(query) }

    fun recentSearches(): List<String> = preferences.recentSearches()

    fun removeRecentSearch(query: String) = preferences.removeRecentSearch(query)

    fun clearRecentSearches() = preferences.clearRecentSearches()

    suspend fun details(id: Int, type: MediaType): MediaDetails =
        tmdb.details(id, type).also { details ->
            availability.record(
                MediaSummary(
                    id = details.id,
                    title = details.title,
                    overview = details.overview,
                    posterPath = details.posterPath,
                    backdropPath = details.backdropPath,
                    rating = details.rating,
                    year = details.year,
                    mediaType = type,
                    originalLanguage = details.originalLanguage,
                    genreIds = details.genres.map { it.id },
                    voteCount = details.voteCount,
                    popularity = 0.0,
                    originCountry = emptyList(),
                    collectionId = null,
                    releaseDate = details.releaseDate,
                )
            )
            analytics.log("detail_open", mapOf("tmdb_id" to id, "media_type" to type.apiValue))
        }

    /**
     * The "More like this" row, loaded separately once the details screen is
     * already on screen.
     */
    suspend fun related(details: MediaDetails): List<MediaSummary> =
        com.watchall.core.discovery.moreLikeThis(
            MediaSummary(
                id = details.id,
                title = details.title,
                overview = details.overview,
                posterPath = details.posterPath,
                backdropPath = details.backdropPath,
                rating = details.rating,
                year = details.year,
                mediaType = details.mediaType,
                originalLanguage = details.originalLanguage,
                genreIds = details.genres.map { it.id },
                voteCount = details.voteCount,
                releaseDate = details.releaseDate,
            ),
            tmdb,
            18,
        )

    suspend fun personCredits(personId: Int): List<MediaSummary> {
        if (personId <= 0) return emptyList()
        return tmdb.personCredits(personId)
    }

    suspend fun season(id: Int, seasonNumber: Int): SeasonDetails = tmdb.season(id, seasonNumber)

    suspend fun servers(): List<ServerInfo> = api.servers()

    suspend fun extract(
        mediaId: Int,
        mediaType: MediaType,
        source: SourceList,
        language: String,
        server: String? = null,
        seasonNumber: Int? = null,
        episodeNumber: Int? = null,
        exclude: List<String> = emptyList(),
    ): StreamResult {
        val result = api.extract(
            mediaId = mediaId,
            mediaType = mediaType,
            source = source,
            language = language,
            server = server,
            seasonNumber = seasonNumber,
            episodeNumber = episodeNumber,
            exclude = exclude,
        )
        // Embed streams play in a WebView/iframe and must not be proxied.
        // Direct CDN playback is preferred for everything else; the player
        // retries through the signed backend URL automatically if the CDN
        // rejects ExoPlayer's direct request.
        if (result.type.equals("embed", ignoreCase = true)) return result
        return result
    }

    fun resume(mediaKey: String): ResumeEntry? = preferences.resume(mediaKey)

    fun continueWatching(): List<ResumeEntry> = preferences.continueWatching()

    fun saveProgress(entry: ResumeEntry) = preferences.saveResume(entry)

    fun clearProgress(mediaKey: String) = preferences.removeResume(mediaKey)

    fun watched(): List<WatchedEntry> = preferences.watched()

    fun markWatched(entry: ResumeEntry) = preferences.markWatched(entry)

    fun removeWatched(mediaKey: String) = preferences.removeWatched(mediaKey)

    fun watchlist(): List<WatchlistItem> = preferences.watchlist()

    fun isWatchlisted(media: MediaSummary): Boolean = preferences.isWatchlisted(media)

    fun toggleWatchlist(media: MediaSummary): Boolean {
        availability.record(media)
        return preferences.toggleWatchlist(media)
    }

    fun currentSettings(): AppSettings = preferences.currentSettings()

    fun updateApiBaseUrl(raw: String): AppSettings = preferences.updateApiBaseUrl(raw)

    fun resetApiBaseUrl(): AppSettings = preferences.resetApiBaseUrl()

    fun normalizeApiBaseUrl(raw: String): String = preferences.normalizeBaseUrl(raw)

    suspend fun testConnection(): List<ServerInfo> = api.servers()

    private suspend fun groupedRow(groups: List<HomeRowGroup>): List<MediaSummary> =
        coroutineScope {
            val pages = groups.map { group ->
                async { safe { tmdb.rowPage(group.query, 1).first }.orEmpty() }
            }
            val seen = mutableSetOf<String>()
            val merged = mutableListOf<MediaSummary>()
            groups.forEachIndexed { index, group ->
                var taken = 0
                for (item in pages[index].await()) {
                    if (taken >= group.limit) break
                    if (item.posterPath.isNullOrBlank()) continue
                    if (!seen.add(item.key)) continue
                    merged += item
                    taken += 1
                }
            }
            merged
        }

    private fun homeRowSpecs(): List<HomeRowSpec> {
        val indianMovies = listOf("hi", "en", "pa", "te", "ta", "ml", "kn")
        // Now Playing is a Delhi-first mix: Hindi, then English, Punjabi and the
        // rest of India. Each group keeps its own popularity order.
        val nowPlayingWindow = HomeRowQuery(
            mediaType = MediaType.MOVIE,
            releaseTypes = "3",
            releaseWindowDays = 90,
            minVoteCount = 1,
        )
        fun nowPlayingGroup(languages: List<String>) =
            nowPlayingWindow.copy(languages = languages)
        return listOf(
            HomeRowSpec(
                id = "top-10",
                title = "Top 10 Today",
                eyebrow = "The whole country is watching",
                query = HomeRowQuery(
                    mediaType = MediaType.MOVIE,
                    languages = indianMovies,
                    releaseTypes = "2|3|4",
                    releaseWindowDays = 90,
                    sortBy = "popularity.desc",
                    minVoteCount = 20,
                ),
                ranked = true,
                limit = 10,
            ),
            HomeRowSpec(
                id = "now-playing",
                title = "Now Playing",
                eyebrow = "Hindi first · then English · Punjabi · pan-India",
                query = nowPlayingGroup(
                    listOf(
                        "hi", "en", "pa", "te", "ta", "ml", "kn",
                        "mr", "bn", "gu", "ur", "or", "as", "ne", "si",
                    ),
                ),
                limit = 18,
                groups = listOf(
                    HomeRowGroup(nowPlayingGroup(listOf("hi")), 7),
                    HomeRowGroup(nowPlayingGroup(listOf("en")), 4),
                    HomeRowGroup(nowPlayingGroup(listOf("pa")), 3),
                    HomeRowGroup(
                        nowPlayingGroup(listOf("te", "ta", "ml", "kn", "mr", "bn", "gu", "ur", "or", "as", "ne", "si")),
                        4,
                    ),
                ),
            ),
            HomeRowSpec(
                id = "hindi",
                title = "Blockbuster Hindi",
                eyebrow = "Big-screen favourites",
                query = HomeRowQuery(
                    mediaType = MediaType.MOVIE,
                    languages = listOf("hi"),
                    releaseTypes = "2|3|4",
                    releaseWindowDays = 180,
                    minVoteCount = 20,
                ),
            ),
            HomeRowSpec(
                id = "english",
                title = "English Picks",
                eyebrow = "Critically loved",
                query = HomeRowQuery(
                    mediaType = MediaType.MOVIE,
                    languages = listOf("en"),
                    releaseTypes = "2|3|4",
                    releaseWindowDays = 180,
                    minVoteCount = 30,
                ),
            ),
            HomeRowSpec(
                id = "south",
                title = "South Indian Hits",
                eyebrow = "The stories everyone is talking about",
                query = HomeRowQuery(
                    mediaType = MediaType.MOVIE,
                    languages = listOf("te", "ta", "ml", "kn"),
                    releaseTypes = "2|3|4",
                    releaseWindowDays = 180,
                    minVoteCount = 15,
                ),
            ),
            HomeRowSpec(
                id = "punjabi",
                title = "Latest Punjabi",
                eyebrow = "Fresh releases",
                query = HomeRowQuery(
                    mediaType = MediaType.MOVIE,
                    languages = listOf("pa"),
                    releaseTypes = "2|3|4",
                    sortBy = "release_date.desc",
                ),
            ),
            HomeRowSpec(
                id = "acclaimed",
                title = "Critically Acclaimed",
                eyebrow = "The ones worth staying up for",
                query = HomeRowQuery(
                    mediaType = MediaType.MOVIE,
                    languages = indianMovies,
                    sortBy = "vote_average.desc",
                    minVoteCount = 500,
                    minRating = 7.5,
                ),
            ),
            HomeRowSpec(
                id = "tv",
                title = "Trending TV",
                eyebrow = "Binge-worthy series",
                query = HomeRowQuery(
                    mediaType = MediaType.TV,
                    path = "trending/tv/week",
                ),
            ),
            HomeRowSpec(
                id = "top-rated-series",
                title = "Top Rated Series",
                eyebrow = "New worlds, one episode at a time",
                query = HomeRowQuery(
                    mediaType = MediaType.TV,
                    sortBy = "vote_average.desc",
                    minVoteCount = 1000,
                    minRating = 8.0,
                ),
            ),
        )
    }

    private suspend fun <T> safe(block: suspend () -> T): T? =
        try {
            block()
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            null
        }
}

private data class HomeRowSpec(
    val id: String,
    val title: String,
    val eyebrow: String,
    val query: HomeRowQuery,
    val ranked: Boolean = false,
    val limit: Int? = null,
    val groups: List<HomeRowGroup> = emptyList(),
)

private data class HomeRowGroup(
    val query: HomeRowQuery,
    val limit: Int,
)
