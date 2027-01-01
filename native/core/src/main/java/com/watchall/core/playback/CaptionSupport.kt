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

    // Big-screen safe area: TVs overscan the bottom edge, and the 10-foot UI
    // deck is taller than the phone transport. A higher resting line plus a
    // larger gap keeps captions clear of both the bezel and the controls.
    const val TV_BASE_BOTTOM_DP = 56f
    const val TV_CONTROLS_GAP_DP = 24f
    const val TV_ANIMATION_DURATION_MS = 240
}

class CaptionPreferences(context: Context) {
    private val prefs = context.applicationContext
        .getSharedPreferences("watchall_native", Context.MODE_PRIVATE)

    fun load(): CaptionSize =
        CaptionSize.fromId(prefs.getString(KEY_CAPTION_SIZE, null))

    fun save(size: CaptionSize) {
        prefs.edit().putString(KEY_CAPTION_SIZE, size.id).apply()
    }

    /**
     * Tri-state caption choice:
     *  - null  -> automatic (English when available, otherwise off)
     *  - true  -> captions on (English when available, otherwise the first track)
     *  - false -> user explicitly turned captions off
     */
    fun loadEnabled(): Boolean? {
        if (!prefs.contains(KEY_CAPTION_ENABLED)) return null
        return prefs.getBoolean(KEY_CAPTION_ENABLED, true)
    }

    fun saveEnabled(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_CAPTION_ENABLED, enabled).apply()
    }

    private companion object {
        const val KEY_CAPTION_SIZE = "player_caption_size"
        const val KEY_CAPTION_ENABLED = "player_captions_enabled"
    }
}

private val LANGUAGE_ALIASES = mapOf(
    "hi" to listOf("hi", "hin", "hindi"),
    "en" to listOf("en", "eng", "english"),
    "ta" to listOf("ta", "tam", "tamil"),
    "te" to listOf("te", "tel", "telugu"),
    "ml" to listOf("ml", "mal", "malayalam"),
    "kn" to listOf("kn", "kan", "kannada"),
    "bn" to listOf("bn", "ben", "bengali"),
    "mr" to listOf("mr", "mar", "marathi"),
    "gu" to listOf("gu", "guj", "gujarati"),
    "pa" to listOf("pa", "pan", "punjabi"),
    "ur" to listOf("ur", "urd", "urdu"),
    "or" to listOf("or", "ori", "odia", "oriya"),
    "as" to listOf("as", "asm", "assamese"),
    "ne" to listOf("ne", "nep", "nepali"),
    "si" to listOf("si", "sin", "sinhala", "sinhalese"),
    "fr" to listOf("fr", "fre", "fra", "french"),
    "es" to listOf("es", "spa", "spanish"),
    "de" to listOf("de", "ger", "deu", "german"),
    "ja" to listOf("ja", "jpn", "japanese"),
    "ko" to listOf("ko", "kor", "korean"),
    "zh" to listOf("zh", "chi", "zho", "chinese", "mandarin"),
    "ar" to listOf("ar", "ara", "arabic"),
    "ru" to listOf("ru", "rus", "russian"),
    "pt" to listOf("pt", "por", "portuguese"),
    "tr" to listOf("tr", "tur", "turkish"),
    "id" to listOf("id", "ind", "indonesian"),
    "th" to listOf("th", "tha", "thai"),
    "vi" to listOf("vi", "vie", "vietnamese"),
)

private val LANGUAGE_ALIAS_LOOKUP: Map<String, String> = buildMap {
    LANGUAGE_ALIASES.forEach { (code, aliases) ->
        put(code, code)
        aliases.forEach { alias -> put(alias, code) }
    }
}

private fun canonicalLanguage(value: String?): String? {
    val text = value?.trim()?.lowercase().orEmpty()
    if (text.isBlank()) return null
    LANGUAGE_ALIAS_LOOKUP[text]?.let { return it }
    val tokens = text.split(Regex("[^a-z]+")).filter { it.isNotBlank() }
    tokens.firstNotNullOfOrNull { LANGUAGE_ALIAS_LOOKUP[it] }?.let { return it }
    return text.split(Regex("[-_]")).firstOrNull()?.takeIf { it.isNotBlank() }
}

/**
 * Matches a Media3 track's language code or label against a requested language
 * (code or full name). Used for original-audio selection and English-first
 * subtitles so names like "Hindi · 1080p" work the same as "hi".
 */
fun languageMatches(trackLanguage: String?, trackLabel: String?, requested: String?): Boolean {
    val wanted = canonicalLanguage(requested) ?: return false
    val candidates = listOfNotNull(trackLanguage, trackLabel).filter { it.isNotBlank() }
    return candidates.any { value ->
        if (canonicalLanguage(value) == wanted) return@any true
        val tokens = value.lowercase().split(Regex("[^a-z]+")).filter { it.isNotBlank() }
        tokens.any { token -> LANGUAGE_ALIAS_LOOKUP[token] == wanted || token == wanted }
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
 * Keeps captions above the bottom edge regardless of screen size or
 * orientation. Call after layout whenever the view height is available.
 */
fun SubtitleView.applyCaptionBottomPadding(
    baseBottomDp: Float = CaptionLayout.BASE_BOTTOM_DP,
) {
    val viewHeight = height
    if (viewHeight <= 0) return
    val density = resources.displayMetrics.density
    val fraction = (baseBottomDp * density) / viewHeight
    setBottomPaddingFraction(fraction.coerceIn(0f, 0.85f))
}
