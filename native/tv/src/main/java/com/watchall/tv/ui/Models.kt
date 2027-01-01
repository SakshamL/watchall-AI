package com.watchall.tv.ui

import com.watchall.core.data.MediaDetails
import com.watchall.core.data.MediaSummary
import com.watchall.core.data.PlayerRequest
import com.watchall.core.data.SourceList

fun MediaSummary.toPlayerRequest(
    initialSource: SourceList = SourceList.AUTO,
): PlayerRequest = PlayerRequest(
    mediaId = id,
    title = displayTitle,
    mediaType = mediaType,
    posterPath = posterPath,
    backdropPath = backdropPath,
    originalLanguage = originalLanguage,
    releaseYear = year,
    initialSource = initialSource,
)

fun MediaDetails.toPlayerRequest(
    seasonNumber: Int? = null,
    episodeNumber: Int? = null,
    episodeTitle: String? = null,
    initialSource: SourceList = SourceList.AUTO,
): PlayerRequest = PlayerRequest(
    mediaId = id,
    title = displayTitle,
    mediaType = mediaType,
    posterPath = posterPath,
    backdropPath = backdropPath,
    originalLanguage = originalLanguage,
    releaseYear = year,
    seasonNumber = seasonNumber,
    episodeNumber = episodeNumber,
    episodeTitle = episodeTitle,
    initialSource = initialSource,
)
