package com.watchall.core.discovery

import com.watchall.core.data.MediaSummary

data class TasteProfile(
    val topGenres: List<Int>,
    val topLanguages: List<String>,
    val topCountries: List<String>,
    val recentTitles: List<MediaSummary>,
    val plays: Int,
) {
    val hasProfile: Boolean get() = plays >= 5
}

object TasteBuilder {
    fun build(entries: List<MediaSummary>, resumeIds: List<Int> = emptyList()): TasteProfile {
        val genreWeights = linkedMapOf<Int, Double>()
        val languageWeights = linkedMapOf<String, Double>()
        val countryWeights = linkedMapOf<String, Double>()

        fun bumpGenre(key: Int?, amount: Double) {
            if (key == null) return
            genreWeights[key] = (genreWeights[key] ?: 0.0) + amount
        }
        fun bumpLanguage(key: String?, amount: Double) {
            if (key.isNullOrBlank()) return
            languageWeights[key] = (languageWeights[key] ?: 0.0) + amount
        }
        fun bumpCountry(key: String?, amount: Double) {
            if (key.isNullOrBlank()) return
            countryWeights[key] = (countryWeights[key] ?: 0.0) + amount
        }

        entries.forEachIndexed { index, entry ->
            val weight = when {
                index == 0 -> 1.0
                index < 5 -> 0.7
                index < 15 -> 0.4
                else -> 0.15
            }
            entry.genreIds.forEach { bumpGenre(it, weight) }
            bumpLanguage(entry.originalLanguage, weight)
            entry.originCountry.forEach { bumpCountry(it, weight) }
        }

        resumeIds.forEachIndexed { index, id ->
            val entry = entries.firstOrNull { it.id == id } ?: return@forEachIndexed
            val weight = 0.8 / (index + 1)
            entry.genreIds.forEach { bumpGenre(it, weight) }
            bumpLanguage(entry.originalLanguage, weight)
        }

        return TasteProfile(
            topGenres = genreWeights.entries.sortedByDescending { it.value }.take(3).map { it.key },
            topLanguages = languageWeights.entries.sortedByDescending { it.value }.take(3).map { it.key },
            topCountries = countryWeights.entries.sortedByDescending { it.value }.take(3).map { it.key },
            recentTitles = entries.take(12),
            plays = entries.size,
        )
    }
}
