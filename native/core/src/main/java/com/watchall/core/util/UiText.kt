package com.watchall.core.util

import com.watchall.core.data.SourceList
import com.watchall.core.net.ExtractionException
import com.watchall.core.net.HttpStatusException
import com.watchall.core.net.TmdbConfigurationException
import java.io.IOException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import kotlin.math.abs

object UiText {
    private val qualityWidthTiers = listOf(
        3840 to "4K",
        2560 to "1440p",
        1920 to "1080p",
        1280 to "720p",
        854 to "480p",
        640 to "360p",
        426 to "240p",
    )

    private val qualityHeightTiers = listOf(
        2160 to "4K",
        1440 to "1440p",
        1080 to "1080p",
        720 to "720p",
        480 to "480p",
        360 to "360p",
        240 to "240p",
    )

    /**
     * Standard quality tiers use the video width first because widescreen
     * encodes report a shorter height than their tier (1080p at 1920x804,
     * 720p at 1280x536). Fall back to height when width is unavailable.
     */
    fun qualityLabel(width: Int, height: Int): String {
        val tiers = if (width > 0) qualityWidthTiers else qualityHeightTiers
        val value = if (width > 0) width else height
        if (value > 0) {
            return tiers.minByOrNull { abs(value - it.first) }?.second ?: "${height}p"
        }
        return if (height > 0) "${height}p" else "Auto"
    }

    fun sourceName(name: String?): String {
        if (name.isNullOrBlank()) return SourceList.AUTO.displayName
        return when (name.trim().lowercase()) {
            "auto", "fastest", "0" -> SourceList.AUTO.displayName
            "viduki", "1", "server1", "server list 1" -> SourceList.SERVER_ONE.displayName
            "vidnest", "2", "server2", "server list 2" -> SourceList.SERVER_TWO.displayName
            "netnaija", "server3", "vidsrc", "consumet", "flixhq", "3", "4", "server list 3" ->
                SourceList.SERVER_THREE.displayName
            "movy", "9", "server4" -> SourceList.MOVY.displayName
            "vidrock", "10", "server5" -> SourceList.VIDROCK.displayName
            "vidly", "11", "server6" -> SourceList.VIDLY.displayName
            "netmirror", "5", "server7" -> SourceList.NETMIRROR.displayName
            "khdhub", "4khdhub", "6", "server8" -> SourceList.KHDHUB.displayName
            "vixsrc", "7", "server9" -> SourceList.VIXSRC.displayName
            "hdhub4u", "8", "server10" -> SourceList.HDHUB4U.displayName
            "vaplayer", "server11", "server 11" -> SourceList.VAPLAYER.displayName
            else -> name
        }
    }

    fun sanitize(message: String): String =
        message
            .replace("Server List 1", SourceList.SERVER_ONE.displayName, ignoreCase = true)
            .replace("Server List 2", SourceList.SERVER_TWO.displayName, ignoreCase = true)
            .replace("Server List 3", SourceList.SERVER_THREE.displayName, ignoreCase = true)
            .replace("Vidnest", SourceList.SERVER_TWO.displayName, ignoreCase = true)
            .replace("Viduki", SourceList.SERVER_ONE.displayName, ignoreCase = true)
            .replace("Netnaija", SourceList.SERVER_THREE.displayName, ignoreCase = true)
            .replace("VidSrc", SourceList.SERVER_THREE.displayName, ignoreCase = true)
            .replace("NetMirror", SourceList.NETMIRROR.displayName, ignoreCase = true)
            .replace("4KHDHub", SourceList.KHDHUB.displayName, ignoreCase = true)
            .replace("VixSrc", SourceList.VIXSRC.displayName, ignoreCase = true)
            .replace("HDHub4u", SourceList.HDHUB4U.displayName, ignoreCase = true)
            .replace("VaPlayer", SourceList.VAPLAYER.displayName, ignoreCase = true)
            .replace("VidAPI", SourceList.VAPLAYER.displayName, ignoreCase = true)
            .replace("Movy", SourceList.MOVY.displayName, ignoreCase = true)
            .replace("VidRock", SourceList.VIDROCK.displayName, ignoreCase = true)
            .replace("Vidly", SourceList.VIDLY.displayName, ignoreCase = true)
            .replace(Regex("\\b(?:Leon|Jill|Ada|Claire|Sherry|Ethan|Chris|Wesker|Grace|Ashley)\\b"), SourceList.SERVER_ONE.displayName)

    fun friendlyError(error: Throwable): String {
        val message = when (error) {
            is TmdbConfigurationException -> error.message ?: "The TMDB API key is missing."
            is ExtractionException -> error.message
            is HttpStatusException -> when (error.statusCode) {
                401, 403 -> "The TMDB API key is missing or invalid."
                404 -> "That title could not be found."
                429 -> "Too many requests right now. Please wait a moment and try again."
                else -> "The service returned an error (${error.statusCode}). Please try again."
            }
            is UnknownHostException -> "No connection to the server. Check your network and server address."
            is SocketTimeoutException -> "The server took too long to respond. Please try again."
            is IOException -> "The connection was interrupted. Check your network and try again."
            else -> error.message ?: "Something went wrong. Please try again."
        }
        return sanitize(message)
    }

    fun connectionLabel(url: String): String = url.removePrefix("http://").removePrefix("https://")
}
