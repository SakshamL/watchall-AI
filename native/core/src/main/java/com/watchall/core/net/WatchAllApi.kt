package com.watchall.core.net

import com.google.gson.Gson
import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.watchall.core.data.CaptionTrack
import com.watchall.core.data.MediaType
import com.watchall.core.data.ServerInfo
import com.watchall.core.data.SourceList
import com.watchall.core.data.StreamResult
import com.watchall.core.data.StreamVariant
import com.watchall.core.prefs.PreferencesStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.io.IOException
import java.net.SocketTimeoutException
import java.util.Locale

class ExtractionException(
    override val message: String,
    val statusCode: Int = 0,
) : IOException(message)

private data class ServersResponseDto(
    val servers: List<ServerDto> = emptyList(),
    val error: String? = null,
)

private data class ServerDto(
    val name: String = "",
    val label: String = "",
    val language: String = "",
    val mp4: Boolean = false,
    val upscale: Boolean = false,
)

/**
 * One playable URL entry from the extraction payload. The backend can return
 * the same concept as a string, an object or an array of either, so parsing is
 * kept deliberately tolerant instead of mapping onto fixed Gson DTOs.
 */
private data class ExtractEntry(
    val url: String = "",
    val type: String = "",
    val quality: Int = 0,
    val height: Int = 0,
    val codec: String = "",
    val verified: Boolean = true,
    val noReferer: Boolean = false,
    val manifestUrl: String = "",
) {
    val hasQuality: Boolean get() = quality > 0 || height > 0
}

private fun JsonElement?.isNullOrJsonNull(): Boolean = this == null || this.isJsonNull

private fun JsonElement?.textOrNull(): String? {
    val element = this ?: return null
    if (element.isJsonNull) return null
    return try {
        if (element.isJsonPrimitive) element.asString.trim().takeIf { it.isNotEmpty() } else null
    } catch (_: Exception) {
        null
    }
}

private fun JsonObject.text(key: String): String? = get(key).textOrNull()

private fun JsonObject.bool(key: String, default: Boolean = false): Boolean {
    val element = get(key) ?: return default
    if (element.isJsonNull) return default
    return try {
        if (element.isJsonPrimitive) {
            val primitive = element.asJsonPrimitive
            if (primitive.isBoolean) primitive.asBoolean
            else primitive.asString.trim().equals("true", ignoreCase = true)
        } else {
            default
        }
    } catch (_: Exception) {
        default
    }
}

private fun JsonObject.int(key: String): Int {
    val element = get(key) ?: return 0
    if (element.isJsonNull) return 0
    return try {
        if (element.isJsonPrimitive) {
            val primitive = element.asJsonPrimitive
            if (primitive.isNumber) primitive.asInt
            else primitive.asString.trim().toDoubleOrNull()?.toInt() ?: 0
        } else {
            0
        }
    } catch (_: Exception) {
        0
    }
}

private fun JsonObject.array(key: String): JsonArray? {
    val element = get(key)
    return if (element != null && element.isJsonArray) element.asJsonArray else null
}

private fun JsonArray.entries(): List<ExtractEntry> {
    val out = mutableListOf<ExtractEntry>()
    fun add(raw: JsonElement?) {
        val element = raw ?: return
        if (element.isJsonNull) return
        when {
            element.isJsonPrimitive -> {
                val url = element.asString.trim()
                if (url.isNotEmpty()) out += ExtractEntry(url = url, type = "")
            }

            element.isJsonObject -> {
                val obj = element.asJsonObject
                val url = (obj.text("url") ?: obj.text("src") ?: obj.text("file") ?: "").trim()
                if (url.isNotEmpty()) {
                    out += ExtractEntry(
                        url = url,
                        type = obj.text("type") ?: "",
                        quality = obj.int("quality"),
                        height = obj.int("height"),
                        codec = obj.text("codec") ?: "",
                        verified = obj.bool("verified", default = true),
                        noReferer = obj.bool("noReferer"),
                        manifestUrl = obj.text("manifestUrl") ?: "",
                    )
                }
            }

            element.isJsonArray -> element.asJsonArray.forEach { nested -> add(nested) }
        }
    }
    forEach { add(it) }
    return out
}

/** Parses a field that may be a single URL string, an object or an array of either. */
private fun JsonElement?.toEntries(defaultType: String = ""): List<ExtractEntry> {
    val element = this ?: return emptyList()
    if (element.isJsonNull) return emptyList()
    return when {
        element.isJsonArray -> element.asJsonArray.entries().map {
            if (it.type.isBlank()) it.copy(type = defaultType) else it
        }

        element.isJsonObject -> {
            val obj = element.asJsonObject
            val url = (obj.text("url") ?: obj.text("src") ?: "").trim()
            if (url.isEmpty()) {
                emptyList()
            } else {
                listOf(
                    ExtractEntry(
                        url = url,
                        type = obj.text("type") ?: defaultType,
                        quality = obj.int("quality"),
                        height = obj.int("height"),
                        codec = obj.text("codec") ?: "",
                        verified = obj.bool("verified", default = true),
                        noReferer = obj.bool("noReferer"),
                        manifestUrl = obj.text("manifestUrl") ?: "",
                    ),
                )
            }
        }

        element.isJsonPrimitive -> {
            val url = element.asString.trim()
            if (url.isEmpty()) emptyList() else listOf(ExtractEntry(url = url, type = defaultType))
        }

        else -> emptyList()
    }
}

class WatchAllApi(
    private val preferences: PreferencesStore,
) {
    private val gson = Gson()

    fun normalizeBaseUrl(raw: String): String {
        val trimmed = raw.trim().trimEnd('/')
        if (trimmed.isBlank()) return preferences.currentSettings().defaultApiBaseUrl
        val withScheme = when {
            trimmed.startsWith("http://") || trimmed.startsWith("https://") -> trimmed
            isLocalAddress(trimmed) -> "http://$trimmed"
            else -> "https://$trimmed"
        }
        return withScheme.toHttpUrlOrNull()?.toString()?.trimEnd('/')
            ?: withScheme.trimEnd('/')
    }

    private fun isLocalAddress(value: String): Boolean {
        val host = value.substringBefore('/').substringBefore(':').lowercase()
        return host == "localhost" ||
            host == "127.0.0.1" ||
            host == "10.0.2.2" ||
            host.startsWith("192.168.") ||
            host.startsWith("10.") ||
            host.startsWith("172.16.") ||
            host.startsWith("172.17.") ||
            host.startsWith("172.18.") ||
            host.startsWith("172.19.") ||
            host.startsWith("172.2") ||
            host.startsWith("172.30.") ||
            host.startsWith("172.31.") ||
            host.endsWith(".local")
    }

    fun baseUrl(): String = normalizeBaseUrl(preferences.currentSettings().apiBaseUrl)

    private fun endpoint(path: String): HttpUrl =
        (baseUrl() + "/" + path.trimStart('/')).toHttpUrl()

    private fun resolveRelative(raw: String): String {
        val value = raw.trim()
        if (value.startsWith("http://") || value.startsWith("https://")) return value
        if (value.startsWith("//")) return "https:" + value
        if (value.startsWith("/")) return baseUrl() + value
        return baseUrl() + "/" + value
    }

    private fun proxyUrl(rawUrl: String, type: String, referer: String): String {
        if (rawUrl.contains("/api/proxy") || rawUrl.contains("/api/p/")) return rawUrl
        return endpoint("api/proxy").newBuilder()
            .addQueryParameter("url", rawUrl)
            .addQueryParameter("type", type)
            .apply {
                if (referer.isNotBlank()) addQueryParameter("referer", referer)
            }
            .build()
            .toString()
    }

    /** Absolute, pre-signed playback URL from the extraction response. */
    private fun signedFor(raw: String?): String =
        raw?.trim()?.takeIf { it.isNotBlank() }?.let { resolveRelative(it) } ?: ""

    suspend fun servers(): List<ServerInfo> = withContext(Dispatchers.IO) {
        val url = endpoint("api/servers")
        val body = backendHttpClient.getText(url)
        val dto = gson.fromJson(body, ServersResponseDto::class.java)
        if (dto.error != null && dto.servers.isEmpty()) {
            throw ExtractionException(dto.error)
        }
        dto.servers
            .filter { it.name.isNotBlank() }
            .map {
                ServerInfo(
                    name = it.name,
                    label = it.label.ifBlank { it.name },
                    language = it.language,
                )
            }
    }

    suspend fun extract(
        mediaId: Int,
        mediaType: MediaType,
        source: SourceList,
        language: String = "",
        server: String? = null,
        seasonNumber: Int? = null,
        episodeNumber: Int? = null,
        exclude: List<String> = emptyList(),
        title: String = "",
        year: String = "",
        timeoutMs: Long = 15_000L,
    ): StreamResult = try {
        withTimeout(timeoutMs.coerceAtLeast(1_000L)) {
            extractInternal(
                mediaId = mediaId,
                mediaType = mediaType,
                source = source,
                language = language,
                server = server,
                seasonNumber = seasonNumber,
                episodeNumber = episodeNumber,
                exclude = exclude,
                title = title,
                year = year,
            )
        }
    } catch (error: TimeoutCancellationException) {
        throw ExtractionException("Request timed out.")
    }

    private suspend fun extractInternal(
        mediaId: Int,
        mediaType: MediaType,
        source: SourceList,
        language: String,
        server: String?,
        seasonNumber: Int?,
        episodeNumber: Int?,
        exclude: List<String>,
        title: String,
        year: String,
    ): StreamResult = withContext(Dispatchers.IO) {
        if (mediaType == MediaType.TV && !source.supportsTv) {
            throw ExtractionException("Server 2 is available for movies only.")
        }

        val builder = endpoint("api/extract").newBuilder()
            .addQueryParameter("tmdb", mediaId.toString())
            .addQueryParameter("type", mediaType.apiValue)
            .addQueryParameter("source", source.apiId)
        if (language.isNotBlank()) builder.addQueryParameter("lang", language)
        if (!server.isNullOrBlank() && source == SourceList.SERVER_ONE) {
            builder.addQueryParameter("srv", server.replace(Regex("[^A-Za-z]"), ""))
        }
        // Server 3 matches on the canonical title and release year, exactly
        // like the web player's extraction request.
        if (source == SourceList.SERVER_THREE) {
            if (title.isNotBlank()) builder.addQueryParameter("title", title)
            if (year.isNotBlank()) builder.addQueryParameter("year", year)
        }
        // Auto mode walks the backend chain. Passing the sources that already
        // failed lets the next pass skip them and try a different provider.
        if (source == SourceList.AUTO) {
            val excluded = exclude
                .map { it.trim().lowercase() }
                .filter { it.isNotBlank() && it != "auto" }
                .distinct()
            if (excluded.isNotEmpty()) {
                builder.addQueryParameter("exclude", excluded.joinToString(","))
            }
        }
        if (mediaType == MediaType.TV) {
            if (seasonNumber != null) builder.addQueryParameter("season", seasonNumber.toString())
            if (episodeNumber != null) builder.addQueryParameter("episode", episodeNumber.toString())
        }

        val url = builder.build()
        val body: String
        try {
            body = backendHttpClient.getText(url)
        } catch (error: HttpStatusException) {
            val message = parseExtractionError(error.responseBody)
            throw ExtractionException(message, error.statusCode)
        } catch (error: CancellationException) {
            throw error
        } catch (error: SocketTimeoutException) {
            throw ExtractionException("Request timed out.")
        } catch (error: IOException) {
            throw ExtractionException(
                error.message?.takeIf { it.isNotBlank() }
                    ?: "The WatchAll server could not be reached. Check its address in Settings.",
            )
        }

        val root = try {
            JsonParser.parseString(body).asJsonObject
        } catch (_: Exception) {
            throw ExtractionException("The stream server sent an unexpected response.")
        }

        val error = root.text("error")
        val rawText = root.text("streamUrl").orEmpty()
        if (error != null && rawText.isBlank()) {
            throw ExtractionException(error)
        }
        if (rawText.isBlank()) {
            throw ExtractionException("The stream server did not return a playable video.")
        }

        val generatedId = root.text("videoId") ?: ""
        val generatedToken = root.text("token") ?: ""
        val generatedExpiry = root.text("expiresAt") ?: ""
        val captionsUrl = root.text("captionsUrl")?.let { resolveRelative(it) } ?: ""
        val referer = root.text("referer").orEmpty()
        val originalUrl = resolveRelative(rawText)
        val declaredType = normalizeType(root.text("type"))
        val type = declaredType
            .ifBlank { inferType(originalUrl) }
            .ifBlank { sniffType(originalUrl) }
            .ifBlank { "hls" }
        val resolvedSource = root.text("source")?.trim().orEmpty().ifBlank { source.apiId }
        val captions = parseCaptions(root.get("captions"), referer)
        val serverName = root.text("server")

        if (type == "embed") {
            return@withContext StreamResult(
                playbackUrl = originalUrl,
                originalUrl = originalUrl,
                type = "embed",
                server = serverName,
                source = source,
                resolvedSource = resolvedSource,
                referer = referer,
                variants = emptyList(),
                variantIndex = 0,
                captionsUrl = captionsUrl,
                captions = captions,
                manifestUrl = signedFor(root.text("manifestUrl")),
                videoId = generatedId,
                token = generatedToken,
                expiresAt = generatedExpiry,
                noReferer = root.bool("primaryNoReferer") || root.bool("noReferer"),
            )
        }

        val forceProxy = root.bool("forceProxy")
        val proxyOnly = root.bool("proxyOnly")
        val primaryNoReferer = root.bool("primaryNoReferer") || root.bool("noReferer")
        val signedManifest = signedFor(root.text("manifestUrl"))

        val primary = ExtractEntry(
            url = rawText,
            type = root.text("type").orEmpty(),
            verified = true,
            noReferer = primaryNoReferer,
            manifestUrl = signedManifest,
        )
        val candidates = root.get("candidates")?.toEntries().orEmpty()
        val streams = root.get("streams")?.toEntries("mp4").orEmpty()
        val dash = root.get("dash")?.toEntries("dash").orEmpty()
        val hls = root.get("hls")?.toEntries("hls").orEmpty()
        val mp4 = root.get("mp4")?.toEntries("mp4").orEmpty()

        val variants = mutableListOf<StreamVariant>()
        val seenOriginal = mutableSetOf<String>()

        fun addEntry(entry: ExtractEntry, isPrimary: Boolean = false) {
            val entryUrl = entry.url.trim()
            if (entryUrl.isBlank()) return
            val resolved = resolveRelative(entryUrl)
            if (!seenOriginal.add(resolved)) return
            val variantType = normalizeType(entry.type)
                .ifBlank { inferType(resolved) }
                .ifBlank { if (isPrimary) type else "mp4" }
            val signed = signedFor(entry.manifestUrl)
            val noReferer = if (isPrimary) primaryNoReferer || entry.noReferer else entry.noReferer
            val quality = entry.quality.takeIf { it > 0 }
                ?: entry.height.takeIf { it > 0 }
                ?: qualityFromUrl(resolved)
            val codec = entry.codec.ifBlank { codecFromUrl(resolved) }

            fun push(playback: String) {
                if (playback.isBlank()) return
                if (variants.any { it.playbackUrl == playback }) return
                variants += StreamVariant(
                    playbackUrl = playback,
                    originalUrl = resolved,
                    type = variantType,
                    quality = quality,
                    codec = codec,
                    verified = entry.verified,
                    manifestUrl = signed,
                    noReferer = noReferer,
                )
            }

            // Mirror the web player: when the backend marks a stream as
            // proxy-required, the pre-signed playback URL is the primary
            // source. Keeping the direct CDN URL right after it as a fallback
            // lets ExoPlayer recover if the backend hop is unavailable.
            when {
                variantType == "embed" -> push(resolved)
                proxyOnly -> push(signed.ifBlank { proxyUrl(resolved, variantType, referer) })
                forceProxy -> {
                    val proxied = signed.ifBlank { proxyUrl(resolved, variantType, referer) }
                    push(proxied)
                    if (signed.isNotBlank() && resolved != proxied) push(resolved)
                }
                else -> push(resolved)
            }
        }

        addEntry(primary, isPrimary = true)
        candidates.forEach { addEntry(it) }
        streams.forEach { addEntry(it) }
        dash.forEach { addEntry(it) }
        hls.forEach { addEntry(it) }
        mp4.forEach { addEntry(it) }

        if (variants.isEmpty()) {
            val fallback = if (forceProxy || proxyOnly) {
                signedManifest.ifBlank { proxyUrl(originalUrl, type, referer) }
            } else {
                originalUrl
            }
            variants += StreamVariant(
                playbackUrl = fallback,
                originalUrl = originalUrl,
                type = type,
                quality = qualityFromUrl(originalUrl),
                codec = codecFromUrl(originalUrl),
                verified = true,
                manifestUrl = signedManifest,
                noReferer = primaryNoReferer,
            )
        }

        StreamResult(
            playbackUrl = variants.first().playbackUrl,
            originalUrl = originalUrl,
            type = type,
            server = serverName,
            source = source,
            resolvedSource = resolvedSource,
            referer = referer,
            variants = variants,
            variantIndex = 0,
            captionsUrl = captionsUrl,
            captions = captions,
            manifestUrl = signedManifest,
            videoId = generatedId,
            token = generatedToken,
            expiresAt = generatedExpiry,
            noReferer = primaryNoReferer,
        )
    }

    private fun parseCaptions(raw: JsonElement?, referer: String): List<CaptionTrack> {
        val element = raw ?: return emptyList()
        if (element.isJsonNull || !element.isJsonArray) return emptyList()
        val out = mutableListOf<CaptionTrack>()
        element.asJsonArray.forEach { item ->
            if (item == null || item.isJsonNull) return@forEach
            if (item.isJsonPrimitive) {
                val raw = item.asString.trim()
                if (raw.isNotBlank()) {
                    val resolved = resolveRelative(raw)
                    out += CaptionTrack(
                        url = resolved,
                        label = "Subtitles",
                        language = "",
                        format = if (resolved.substringBefore('?').endsWith(".srt", true)) "srt" else "vtt",
                    )
                }
                return@forEach
            }
            if (!item.isJsonObject) return@forEach
            val obj = item.asJsonObject
            val raw = (obj.text("url") ?: obj.text("src") ?: obj.text("subtitleUrl")
                ?: obj.text("captionUrl") ?: obj.text("fileUrl") ?: "").trim()
            if (raw.isBlank()) return@forEach
            val resolved = resolveRelative(raw)
            val label = obj.text("label") ?: obj.text("name") ?: obj.text("title") ?: "Subtitles"
            val language = obj.text("language") ?: obj.text("lang")
                ?: obj.text("languageCode") ?: obj.text("locale") ?: ""
            val format = obj.text("format")
                ?: if (resolved.substringBefore('?').endsWith(".srt", true)) "srt" else "vtt"
            out += CaptionTrack(
                url = resolved,
                label = label,
                language = language,
                format = format,
            )
        }
        return out
    }

    private fun qualityFromUrl(value: String): Int {
        val match = Regex("(?:^|[^\\d])(2160|1440|1080|720|480|360|240)p(?:[^\\d]|\$)", RegexOption.IGNORE_CASE)
            .find(value)
        if (match != null) return match.groupValues[1].toIntOrNull() ?: 0
        val lower = value.lowercase()
        return when {
            "4k" in lower || "uhd" in lower -> 2160
            "fhd" in lower -> 1080
            "hd" in lower -> 720
            else -> 0
        }
    }

    private fun codecFromUrl(value: String): String {
        val lower = value.lowercase()
        return when {
            "hevc" in lower || "h265" in lower || "x265" in lower || "h.265" in lower -> "hevc"
            "h264" in lower || "avc" in lower || "x264" in lower || "h.264" in lower -> "h264"
            "av1" in lower -> "av1"
            else -> ""
        }
    }

    private fun parseExtractionError(body: String): String {
        return try {
            val root = JsonParser.parseString(body).asJsonObject
            root.text("error")?.takeIf { it.isNotBlank() }
                ?: "This server list could not find a playable stream. Try another list."
        } catch (_: Exception) {
            "This server list could not find a playable stream. Try another list."
        }
    }

    private fun normalizeType(value: String?): String {
        return when (value?.trim()?.lowercase(Locale.ROOT)) {
            "hls", "m3u8" -> "hls"
            "dash", "mpd" -> "dash"
            "mp4", "video" -> "mp4"
            "embed" -> "embed"
            else -> ""
        }
    }

    private fun inferType(url: String): String {
        val path = url.substringBefore('?').substringBefore('#').lowercase(Locale.ROOT)
        return when {
            path.endsWith(".m3u8") -> "hls"
            path.endsWith(".mpd") -> "dash"
            path.endsWith(".mp4") || path.endsWith(".m4v") || path.endsWith(".webm") -> "mp4"
            else -> ""
        }
    }

    private suspend fun sniffType(url: String): String {
        return try {
            val infoUrl = endpoint("api/media-info").newBuilder()
                .addQueryParameter("url", url)
                .build()
            val body = backendHttpClient.getText(infoUrl)
            val root = JsonParser.parseString(body).asJsonObject
            val contentType = root.text("contentType").orEmpty().lowercase(Locale.ROOT)
            when {
                contentType.contains("mpegurl") || contentType.contains("m3u8") -> "hls"
                contentType.contains("dash+xml") || contentType.contains("mpd") -> "dash"
                contentType.startsWith("video/") || contentType.contains("octet-stream") -> "mp4"
                else -> ""
            }
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            ""
        }
    }
}
