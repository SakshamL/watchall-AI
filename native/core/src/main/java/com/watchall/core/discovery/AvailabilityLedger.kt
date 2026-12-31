package com.watchall.core.discovery

import android.content.Context
import com.google.gson.Gson
import com.google.gson.reflect.TypeToken
import com.watchall.core.data.MediaSummary
import java.io.File

/**
 * On-device ledger of titles the viewer has actually opened or played.
 *
 * This app has no owned catalogue, so "is this title playable?" cannot come
 * from TMDB. The ledger records every title that reached the details or
 * player screen and powers the "Ready to Play" shelf and the local taste
 * profile. It never leaves the device.
 */
class AvailabilityLedger(context: Context) {
    private val file = File(context.applicationContext.filesDir, "availability_ledger.json")
    private val gson = Gson()
    private val lock = Any()

    fun read(): List<MediaSummary> = synchronized(lock) {
        if (!file.exists()) return emptyList()
        runCatching {
            val type = object : TypeToken<List<MediaSummary>>() {}.type
            gson.fromJson<List<MediaSummary>>(file.readText(), type) ?: emptyList()
        }.getOrDefault(emptyList())
    }

    fun record(media: MediaSummary) {
        if (media.id <= 0) return
        synchronized(lock) {
            val current = read().toMutableList()
            val index = current.indexOfFirst { it.key == media.key }
            if (index >= 0) current[index] = media else current.add(0, media)
            val trimmed = current.take(300)
            file.writeText(gson.toJson(trimmed))
        }
    }

    fun keys(): Set<String> = read().map { it.key }.toSet()
}
