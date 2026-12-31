package com.watchall.core

import android.content.Context
import com.watchall.core.discovery.Analytics
import com.watchall.core.discovery.AvailabilityLedger
import com.watchall.core.net.TmdbClient
import com.watchall.core.net.WatchAllApi
import com.watchall.core.net.configureHttpCache
import com.watchall.core.prefs.PreferencesStore
import com.watchall.core.repo.FeedCache
import com.watchall.core.repo.WatchAllRepository

class WatchAllGraph(context: Context) {
    val appContext: Context = context.applicationContext
    init {
        configureHttpCache(appContext.cacheDir)
    }
    val preferences = PreferencesStore(appContext)
    val api = WatchAllApi(preferences)
    val feedCache = FeedCache(appContext)
    val availability = AvailabilityLedger(appContext)
    val analytics = Analytics(appContext)
    val repository = WatchAllRepository(
        tmdb = TmdbClient(),
        api = api,
        preferences = preferences,
        feedCache = feedCache,
        availability = availability,
        analytics = analytics,
    )
}
