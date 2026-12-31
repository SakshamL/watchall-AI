package com.watchall.core.discovery

import com.watchall.core.data.MediaSummary
import kotlin.math.exp
import kotlin.math.ln

object DiscoveryScoring {
    private const val PRIOR_COUNT = 500.0
    private const val PRIOR_MEAN = 6.8

    fun weightedRating(voteAvg: Double, voteCount: Int): Double {
        val v = voteCount.toDouble()
        return (v / (v + PRIOR_COUNT)) * voteAvg + (PRIOR_COUNT / (v + PRIOR_COUNT)) * PRIOR_MEAN
    }

    fun daysSince(date: String): Double {
        if (date.isBlank()) return 3650.0
        return try {
            val parsed = java.time.LocalDate.parse(date.take(10))
            java.time.temporal.ChronoUnit.DAYS.between(parsed, java.time.LocalDate.now()).toDouble().coerceAtLeast(0.0)
        } catch (e: Exception) {
            3650.0
        }
    }

    fun score(t: MediaSummary, weights: Triple<Double, Double, Double> = Triple(0.55, 0.35, 0.10)): Double {
        val pop = ln(1.0 + t.popularity) / 10.0
        val rating = weightedRating(t.rating, t.voteCount) / 10.0
        val freshness = exp(-daysSince(t.releaseDate.ifBlank { t.year }) / 180.0)
        return weights.first * pop + weights.second * rating + weights.third * freshness
    }

    fun similarity(a: MediaSummary, b: MediaSummary): Double {
        val ga = a.genreIds.toSet()
        val gb = b.genreIds.toSet()
        val union = ga.union(gb).size.coerceAtLeast(1)
        val jaccard = ga.intersect(gb).size.toDouble() / union
        val sameCollection = if (a.collectionId != null && a.collectionId == b.collectionId) 1.0 else 0.0
        val sameLanguage = if (a.originalLanguage.isNotBlank() && a.originalLanguage == b.originalLanguage) 1.0 else 0.0
        return 0.6 * jaccard + 0.25 * sameCollection + 0.15 * sameLanguage
    }

    fun mmr(candidates: List<MediaSummary>, scoreFn: (MediaSummary) -> Double, k: Int, lambda: Double = 0.75): List<MediaSummary> {
        val pool = candidates.toMutableList()
        val selected = mutableListOf<MediaSummary>()
        while (selected.size < k && pool.isNotEmpty()) {
            val bestIndex = pool.indices.maxByOrNull { i ->
                val c = pool[i]
                val redundancy = if (selected.isEmpty()) 0.0 else selected.maxOf { sim -> similarity(c, sim) }
                lambda * scoreFn(c) - (1 - lambda) * redundancy
            } ?: break
            selected += pool.removeAt(bestIndex)
        }
        return selected
    }

    fun applyGuards(items: List<MediaSummary>, languageSpecific: Boolean): List<MediaSummary> {
        val collectionCount = mutableMapOf<Int, Int>()
        val genreCount = mutableMapOf<Int, Int>()
        val languageCount = mutableMapOf<String, Int>()
        val out = mutableListOf<MediaSummary>()
        for (item in items) {
            if (item.collectionId != null) {
                val used = collectionCount[item.collectionId] ?: 0
                if (used >= 2) continue
            }
            val primaryGenre = item.genreIds.firstOrNull()
            if (primaryGenre != null) {
                val used = genreCount[primaryGenre] ?: 0
                if (used >= 3) continue
            }
            if (!languageSpecific && item.originalLanguage.isNotBlank()) {
                val used = languageCount[item.originalLanguage] ?: 0
                val allowed = (items.size * 0.6).toInt().coerceAtLeast(3)
                if (used >= allowed) continue
            }
            if (item.collectionId != null) collectionCount[item.collectionId!!] = (collectionCount[item.collectionId!!] ?: 0) + 1
            if (primaryGenre != null) genreCount[primaryGenre] = (genreCount[primaryGenre] ?: 0) + 1
            if (item.originalLanguage.isNotBlank()) languageCount[item.originalLanguage] = (languageCount[item.originalLanguage] ?: 0) + 1
            out += item
        }
        return out
    }

    fun injectUnseen(row: List<MediaSummary>, unseen: List<MediaSummary>, max: Int = 2): List<MediaSummary> {
        if (unseen.isEmpty()) return row
        val out = row.toMutableList()
        unseen.shuffled().take(max).forEachIndexed { i, t ->
            if (out.any { it.key == t.key }) return@forEachIndexed
            val pos = (6 + i).coerceAtMost(out.size.coerceAtLeast(1) - 1).coerceAtLeast(0)
            out.add(pos, t)
        }
        return out.take(row.size.coerceAtLeast(12))
    }

    fun dedupeFranchise(items: List<MediaSummary>, seed: MediaSummary): List<MediaSummary> {
        val normalize: (String) -> String = { value ->
            value.lowercase().replace(Regex("\\[[^]]*]"), " ").replace(Regex("[^a-z0-9]+"), " ").trim()
        }
        val seedTitle = normalize(seed.displayTitle)
        val seenCollections = mutableSetOf<Int>()
        val seenTitles = mutableSetOf<String>()
        return items.filter { item ->
            if (item.collectionId != null) {
                if (item.collectionId == seed.collectionId) return@filter false
                if (!seenCollections.add(item.collectionId!!)) return@filter false
            }
            val title = normalize(item.displayTitle)
            if (title.isBlank() || title == seedTitle || !seenTitles.add(title)) return@filter false
            true
        }
    }
}
