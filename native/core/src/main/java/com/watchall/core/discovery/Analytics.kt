package com.watchall.core.discovery

import android.content.Context
import com.google.gson.Gson
import java.io.File

/**
 * Minimal on-device event buffer. Mirrors the web analytics helper so the same
 * six events exist on every platform without a backend.
 */
class Analytics(context: Context) {
    private val file = File(context.applicationContext.filesDir, "analytics_events.json")
    private val gson = Gson()
    private val lock = Any()

    data class Event(val event: String, val at: Long = System.currentTimeMillis(), val props: Map<String, Any?> = emptyMap())

    fun log(event: String, props: Map<String, Any?> = emptyMap()) {
        synchronized(lock) {
            val current = read().toMutableList()
            current += Event(event, System.currentTimeMillis(), props)
            val trimmed = current.takeLast(800)
            file.writeText(gson.toJson(trimmed))
        }
    }

    fun read(): List<Event> = synchronized(lock) {
        if (!file.exists()) return emptyList()
        runCatching {
            val type = object : com.google.gson.reflect.TypeToken<List<Event>>() {}.type
            gson.fromJson<List<Event>>(file.readText(), type) ?: emptyList()
        }.getOrDefault(emptyList())
    }
}
