package com.watchall.core.discovery

import com.watchall.core.data.HomeFeed
import com.watchall.core.data.HomeRow
import com.watchall.core.data.MediaSummary
import com.watchall.core.data.MediaType
import com.watchall.core.net.TmdbClient
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlin.math.exp

private data class ShelfSpec(
    val id: String,
    val title: String,
    val emoji: String,
    val eyebrow: String,
    val accent: String,
    val kind: String,
    val languageSpecific: Boolean = false,
    val weights: Triple<Double, Double, Double> = Triple(0.55, 0.35, 0.10),
    val limit: Int = 18,
    val load: suspend () -> List<MediaSummary>,
    val fallback: (suspend () -> List<MediaSummary>)? = null,
)

private suspend fun <T> safe(block: suspend () -> T): T? =
    try { block() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { null }

private fun todayIso(): String = java.time.LocalDate.now().toString()
private fun daysIso(offset: Int): String = java.time.LocalDate.now().plusDays(offset.toLong()).toString()

private fun rankAndTrim(candidates: List<MediaSummary>, spec: ShelfSpec): List<MediaSummary> {
    val seen = mutableSetOf<String>()
    val scored = candidates
        .filter { !it.posterPath.isNullOrBlank() || !it.backdropPath.isNullOrBlank() }
        .filter { seen.add(it.key) }
        .map { it to DiscoveryScoring.score(it, spec.weights) }
        .sortedByDescending { it.second }
        .map { it.first }

    val diverse = if (spec.kind == "countdown") {
        scored
    } else {
        DiscoveryScoring.mmr(scored, { m -> DiscoveryScoring.score(m, spec.weights) }, (spec.limit * 2).coerceAtMost(scored.size).coerceAtLeast(1), 0.75)
    }
    val guarded = DiscoveryScoring.applyGuards(diverse, spec.languageSpecific)
    return guarded.take(spec.limit)
}

private suspend fun composeShelf(spec: ShelfSpec): HomeRow? {
    var items = rankAndTrim(safe { spec.load() } ?: emptyList(), spec)
    if (items.size < 6 && spec.fallback != null) {
        items = rankAndTrim(safe { spec.fallback!!() } ?: emptyList(), spec)
    }
    if (items.size < 6) return null
    return HomeRow(
        id = spec.id,
        title = "${spec.emoji} ${spec.title}",
        emoji = spec.emoji,
        eyebrow = spec.eyebrow,
        items = items,
        query = null,
        ranked = spec.kind == "ranked",
    )
}

private fun buildReadyRow(entries: List<MediaSummary>): HomeRow? {
    if (entries.size < 6) return null
    return HomeRow(
        id = "ready",
        title = "▶️ Ready to Play",
        emoji = "▶️",
        eyebrow = "Titles that worked on this device",
        items = entries.take(14),
        ranked = false,
    )
}

suspend fun moreLikeThis(seed: MediaSummary, tmdb: TmdbClient, limit: Int): List<MediaSummary> {
    val type = seed.mediaType
    val similar = safe { tmdb.similar(seed.id, type) } ?: emptyList()
    val recs = safe { tmdb.recommendations(seed.id, type) } ?: emptyList()
    val kwIds = safe { tmdb.keywords(seed.id, type) } ?: emptyList()
    val kwLists = kwIds.take(2).map { kw ->
        safe { tmdb.discover(type, listOf("with_keywords" to kw.toString(), "sort_by" to "vote_count.desc", "vote_count.gte" to "50")) } ?: emptyList()
    }
    val primaryGenre = seed.genreIds.firstOrNull()
    val genreList = if (primaryGenre != null) {
        safe { tmdb.discover(type, listOf("with_genres" to primaryGenre.toString(), "with_original_language" to seed.originalLanguage, "vote_count.gte" to "50")) } ?: emptyList()
    } else emptyList()

    val seen = mutableSetOf<String>()
    var pool = (similar + recs + kwLists.flatten() + genreList).filter { item ->
        if (item.id == seed.id || !seen.add(item.key)) return@filter false
        if (item.voteCount < 50) return@filter false
        if (item.posterPath.isNullOrBlank() || item.releaseDate.isBlank()) return@filter false
        true
    }
    pool = DiscoveryScoring.dedupeFranchise(pool, seed)

    val scoreFn: (MediaSummary) -> Double = { item ->
        0.4 * DiscoveryScoring.similarity(seed, item) +
            0.3 * DiscoveryScoring.score(item) +
            0.2 * (if (item.originCountry.firstOrNull() == seed.originCountry.firstOrNull() && seed.originCountry.isNotEmpty()) 1.0 else 0.0) +
            0.1 * (if (item.originalLanguage == seed.originalLanguage && seed.originalLanguage.isNotBlank()) 1.0 else 0.0)
    }
    val scored = pool.map { it to scoreFn(it) }.sortedByDescending { it.second }.map { it.first }
    val diverse = DiscoveryScoring.mmr(scored, scoreFn, scored.size.coerceAtMost(40).coerceAtLeast(1), 0.8)
    val guarded = DiscoveryScoring.applyGuards(diverse, false)
    return guarded.take(limit)
}

private suspend fun personalRows(taste: TasteProfile, tmdb: TmdbClient): List<HomeRow> {
    if (!taste.hasProfile) return emptyList()
    val rows = mutableListOf<HomeRow>()
    val recent = taste.recentTitles.firstOrNull()
    if (recent != null) {
        val related = moreLikeThis(recent, tmdb, 14)
        if (related.size >= 6) {
            rows += HomeRow(
                id = "because_you_watched",
                title = "✨ Because you watched ${recent.displayTitle.take(30)}",
                emoji = "✨",
                eyebrow = "Picked from the same world",
                items = related,
                ranked = false,
            )
        }
    }
    val genre = taste.topGenres.firstOrNull()
    val language = taste.topLanguages.firstOrNull()
    if (rows.size < 3 && (genre != null || language != null)) {
        val mediaType = recent?.mediaType ?: MediaType.MOVIE
        val params = mutableListOf<Pair<String, String>>()
        if (genre != null) params += "with_genres" to genre.toString()
        if (language != null) params += "with_original_language" to language
        params += "vote_count.gte" to "50"
        val picked = safe { tmdb.discover(mediaType, params) } ?: emptyList()
        val spec = ShelfSpec(
            id = "picked_for_you",
            title = "Picked for You",
            emoji = "🎯",
            eyebrow = "Based on what you have been opening",
            accent = "from-fuchsia-300 to-purple-700",
            kind = "row",
            languageSpecific = true,
            weights = Triple(0.55, 0.35, 0.10),
            limit = 16,
            load = { picked },
        )
        val items = rankAndTrim(picked, spec)
        if (items.size >= 6) {
            rows += HomeRow(
                id = "picked_for_you",
                title = "🎯 Picked for You",
                emoji = "🎯",
                eyebrow = "Based on what you have been opening",
                items = items,
                ranked = false,
            )
        }
    }
    return rows.take(3)
}

private fun applyPageCap(rows: List<HomeRow>): List<HomeRow> {
    val counts = mutableMapOf<String, Int>()
    return rows.map { row ->
        val items = row.items.filter { item ->
            val used = counts[item.key] ?: 0
            if (used >= 3) false else {
                counts[item.key] = used + 1
                true
            }
        }
        row.copy(items = items)
    }.filter { it.items.size >= 6 }
}

private fun buildShelves(tmdb: TmdbClient): List<ShelfSpec> {
    val southLanguages = listOf("ta", "te", "ml", "kn")
    suspend fun mergeLanguages(languages: List<String>, build: suspend (String) -> List<MediaSummary>): List<MediaSummary> {
        val pages = languages.map { lang -> safe { build(lang) } ?: emptyList() }
        val seen = mutableSetOf<String>()
        val merged = mutableListOf<MediaSummary>()
        pages.flatten().forEach { if (seen.add(it.key)) merged += it }
        return merged
    }

    return listOf(
        ShelfSpec(
            id = "trending", title = "Trending Now", emoji = "🔥",
            eyebrow = "What everyone is watching this week",
            accent = "from-orange-300 to-rose-600", kind = "row", limit = 18,
            load = { safe { tmdb.trendingAll("week") } ?: emptyList() },
            fallback = { safe { tmdb.discover(MediaType.MOVIE, listOf("sort_by" to "popularity.desc")) } ?: emptyList() },
        ),
        ShelfSpec(
            id = "new_releases", title = "Fresh in Cinemas", emoji = "🎬",
            eyebrow = "Released in the last 45 days",
            accent = "from-cyan-300 to-blue-600", kind = "row", limit = 18,
            weights = Triple(0.20, 0.10, 0.70),
            load = {
                safe { tmdb.discover(MediaType.MOVIE, listOf(
                    "sort_by" to "primary_release_date.desc",
                    "primary_release_date.gte" to daysIso(-45),
                    "primary_release_date.lte" to todayIso(),
                    "vote_count.gte" to "20",
                )) } ?: emptyList()
            },
            fallback = {
                safe { tmdb.discover(MediaType.MOVIE, listOf(
                    "sort_by" to "primary_release_date.desc",
                    "primary_release_date.gte" to daysIso(-120),
                    "primary_release_date.lte" to todayIso(),
                    "vote_count.gte" to "5",
                )) } ?: emptyList()
            },
        ),
        ShelfSpec(
            id = "coming", title = "Coming Soon", emoji = "⏳",
            eyebrow = "Counting down to release",
            accent = "from-violet-300 to-indigo-700", kind = "countdown", limit = 14,
            load = {
                safe { tmdb.discover(MediaType.MOVIE, listOf(
                    "sort_by" to "primary_release_date.asc",
                    "primary_release_date.gte" to todayIso(),
                    "primary_release_date.lte" to daysIso(60),
                    "vote_count.gte" to "0",
                )) } ?: emptyList()
            },
            fallback = {
                safe { tmdb.discover(MediaType.MOVIE, listOf(
                    "sort_by" to "primary_release_date.asc",
                    "primary_release_date.gte" to todayIso(),
                    "primary_release_date.lte" to daysIso(120),
                )) } ?: emptyList()
            },
        ),
        ShelfSpec(
            id = "bollywood", title = "Bollywood", emoji = "🎭",
            eyebrow = "Hindi cinema, front and centre",
            accent = "from-rose-400 to-red-700", kind = "row", limit = 18,
            languageSpecific = true,
            load = { safe { tmdb.discover(MediaType.MOVIE, listOf("with_original_language" to "hi", "vote_count.gte" to "10")) } ?: emptyList() },
            fallback = { safe { tmdb.discover(MediaType.MOVIE, listOf("with_original_language" to "hi", "with_genres" to "18", "vote_count.gte" to "5")) } ?: emptyList() },
        ),
        ShelfSpec(
            id = "south_indian", title = "South Indian", emoji = "🌶️",
            eyebrow = "Tamil · Telugu · Malayalam · Kannada",
            accent = "from-emerald-300 to-teal-600", kind = "row", limit = 18,
            languageSpecific = true,
            load = { mergeLanguages(southLanguages) { lang -> tmdb.discover(MediaType.MOVIE, listOf("with_original_language" to lang, "vote_count.gte" to "15")) } },
            fallback = { mergeLanguages(southLanguages) { lang -> tmdb.discover(MediaType.MOVIE, listOf("with_original_language" to lang, "sort_by" to "vote_count.desc")) } },
        ),
        ShelfSpec(
            id = "indian_tv", title = "Indian Drama", emoji = "📺",
            eyebrow = "Serialised stories from India",
            accent = "from-amber-300 to-orange-600", kind = "row", limit = 18,
            languageSpecific = true,
            load = { safe { tmdb.discover(MediaType.TV, listOf("with_original_language" to "hi", "vote_count.gte" to "5")) } ?: emptyList() },
            fallback = { safe { tmdb.discover(MediaType.TV, listOf("with_origin_country" to "IN", "vote_count.gte" to "5")) } ?: emptyList() },
        ),
        ShelfSpec(
            id = "hollywood", title = "Hollywood", emoji = "🎥",
            eyebrow = "English-language crowd pleasers",
            accent = "from-sky-300 to-indigo-600", kind = "row", limit = 18,
            languageSpecific = true,
            load = { safe { tmdb.discover(MediaType.MOVIE, listOf("with_original_language" to "en", "vote_count.gte" to "50")) } ?: emptyList() },
            fallback = { safe { tmdb.discover(MediaType.MOVIE, listOf("with_original_language" to "en", "with_genres" to "28|35")) } ?: emptyList() },
        ),
        ShelfSpec(
            id = "anime", title = "Top Anime", emoji = "🌸",
            eyebrow = "Japanese animation, series first",
            accent = "from-pink-300 to-fuchsia-700", kind = "row", limit = 18,
            languageSpecific = true,
            load = { safe { tmdb.discover(MediaType.TV, listOf("with_genres" to "16", "with_origin_country" to "JP", "vote_count.gte" to "20")) } ?: emptyList() },
            fallback = { safe { tmdb.discover(MediaType.MOVIE, listOf("with_genres" to "16", "vote_count.gte" to "50")) } ?: emptyList() },
        ),
        ShelfSpec(
            id = "kdrama", title = "Original K-Dramas", emoji = "🇰🇷",
            eyebrow = "Korean series worth the binge",
            accent = "from-cyan-300 to-teal-700", kind = "row", limit = 18,
            languageSpecific = true,
            load = { safe { tmdb.discover(MediaType.TV, listOf("with_origin_country" to "KR", "vote_count.gte" to "10")) } ?: emptyList() },
            fallback = { safe { tmdb.discover(MediaType.TV, listOf("with_original_language" to "ko", "vote_count.gte" to "10")) } ?: emptyList() },
        ),
        ShelfSpec(
            id = "cdrama", title = "Original C-Dramas", emoji = "🏮",
            eyebrow = "Chinese series, subtitled",
            accent = "from-red-300 to-rose-700", kind = "row", limit = 18,
            languageSpecific = true,
            load = { safe { tmdb.discover(MediaType.TV, listOf("with_origin_country" to "CN", "vote_count.gte" to "10")) } ?: emptyList() },
            fallback = { safe { tmdb.discover(MediaType.TV, listOf("with_original_language" to "zh", "vote_count.gte" to "10")) } ?: emptyList() },
        ),
        ShelfSpec(
            id = "western_tv", title = "Western TV", emoji = "🍿",
            eyebrow = "The shows everyone quotes",
            accent = "from-lime-300 to-emerald-600", kind = "row", limit = 18,
            languageSpecific = true,
            load = { safe { tmdb.discover(MediaType.TV, listOf("with_original_language" to "en", "vote_count.gte" to "100")) } ?: emptyList() },
            fallback = { safe { tmdb.discover(MediaType.TV, listOf("with_origin_country" to "US", "vote_count.gte" to "50")) } ?: emptyList() },
        ),
        ShelfSpec(
            id = "most_trending", title = "Most Trending", emoji = "📈",
            eyebrow = "Today's biggest jumps",
            accent = "from-yellow-300 to-amber-600", kind = "ranked", limit = 10,
            load = { safe { tmdb.trendingAll("day") } ?: emptyList() },
            fallback = { safe { tmdb.trendingAll("week") } ?: emptyList() },
        ),
    )
}

suspend fun composeHome(
    tmdb: TmdbClient,
    availability: AvailabilityLedger,
    preferences: com.watchall.core.prefs.PreferencesStore,
): HomeFeed = coroutineScope {
    val taste = TasteBuilder.build(availability.read(), preferences.continueWatching().map { it.mediaId })
    val hero = (safe { tmdb.trendingAll("week") } ?: emptyList())
        .filter { !it.backdropPath.isNullOrBlank() }
        .distinctBy { it.key }
        .take(6)
        .ifEmpty { (safe { tmdb.featured() } ?: emptyList()).take(6) }

    val shelves = buildShelves(tmdb)
    val shelfResults = shelves.map { spec -> async { composeShelf(spec) } }.awaitAll()
    val byId = linkedMapOf<String, HomeRow>()
    shelves.forEachIndexed { index, spec ->
        shelfResults[index]?.let { byId[spec.id] = it }
    }
    val ready = buildReadyRow(availability.read())
    if (ready != null) byId["ready"] = ready

    val personal = personalRows(taste, tmdb)

    val orderedIds = listOf(
        "trending", "new_releases", "ready", "coming", "bollywood", "south_indian",
        "indian_tv", "hollywood", "anime", "kdrama", "cdrama", "western_tv", "most_trending",
    )
    val rows = mutableListOf<HomeRow>()
    personal.forEach { rows += it }
    orderedIds.forEach { id -> byId[id]?.let { rows += it } }

    val capped = applyPageCap(rows)
    val shown = capped.flatMap { it.items }.map { it.key }.toSet()
    val unseen = (byId["most_trending"]?.items ?: emptyList()).filter { it.key !in shown }
    val finalRows = capped.map { row ->
        if (row.items.size >= 10) row.copy(items = DiscoveryScoring.injectUnseen(row.items, unseen, 2)) else row
    }
    val finalCapped = applyPageCap(finalRows)

    if (hero.isEmpty() && finalCapped.isEmpty()) {
        throw IllegalStateException("WatchAll could not load the catalogue. Check your connection and TMDB configuration.")
    }
    HomeFeed(featured = hero, rows = finalCapped)
}
