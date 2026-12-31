package com.watchall.core.playback

import android.content.Context
import androidx.media3.ui.SubtitleView

/**
 * Caption sizes shared by the mobile and TV players. The scales mirror the web
 * player's Small / Default / Large / Extra Large steps (1.27 / 1.55 / 1.98 / 2.4)
 * relative to the default size.
 */
enum class CaptionSize(val id: String, val label: String, val scale: Float) {
    SMALL("small", "Small", 1.27f / 1.55f),
    DEFAULT("default", "Default", 1f),
    LARGE("large", "Large", 1.98f / 1.55f),
    XLARGE("xlarge", "Extra Large", 2.4f / 1.55f);

    companion object {
        fun fromId(value: String?): CaptionSize =
            values().firstOrNull { it.id.equals(value, ignoreCase = true) } ?: DEFAULT
    }
}

/** Layout constants shared by both native players. */
object CaptionLayout {
    const val BASE_BOTTOM_DP = 30f
    const val CONTROLS_GAP_DP = 16f
    const val ANIMATION_DURATION_MS = 320
}

class CaptionPreferences(context: Context) {
    private val prefs = context.applicationContext
        .getSharedPreferences("watchall_native", Context.MODE_PRIVATE)

    fun load(): CaptionSize =
        CaptionSize.fromId(prefs.getString(KEY_CAPTION_SIZE, null))

    fun save(size: CaptionSize) {
        prefs.edit().putString(KEY_CAPTION_SIZE, size.id).apply()
    }

    private companion object {
        const val KEY_CAPTION_SIZE = "player_caption_size"
    }
}

private val appliedCaptionSizes = java.util.WeakHashMap<SubtitleView, CaptionSize>()

/** Applies the chosen size to a Media3 subtitle view. */
fun SubtitleView.applyCaptionSize(size: CaptionSize) {
    if (appliedCaptionSizes[this] == size) return
    appliedCaptionSizes[this] = size
    // Embedded cue font sizes would otherwise override the user's choice.
    setApplyEmbeddedFontSizes(false)
    setFractionalTextSize(SubtitleView.DEFAULT_TEXT_SIZE_FRACTION * size.scale)
}

/**
 * Keeps captions 30dp above the bottom edge regardless of screen size or
 * orientation. Call after layout whenever the view height is available.
 */
fun SubtitleView.applyCaptionBottomPadding() {
    val viewHeight = height
    if (viewHeight <= 0) return
    val density = resources.displayMetrics.density
    setBottomPaddingFraction((CaptionLayout.BASE_BOTTOM_DP * density) / viewHeight)
}
