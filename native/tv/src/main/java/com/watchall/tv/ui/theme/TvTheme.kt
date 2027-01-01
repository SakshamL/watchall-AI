package com.watchall.tv.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Ten-foot UI tokens. Focus is the primary navigation language: surfaces stay
 * quiet and the focused card/control lifts with a bright border and soft glow.
 */
object TvColors {
    val Ink = Color(0xFF07080D)
    val DeepInk = Color(0xFF040509)
    val Surface = Color(0xFF0D0F17)
    val SurfaceElevated = Color(0xFF121520)
    val Card = Color(0xFF151927)
    val CardHigh = Color(0xFF23283A)
    val Cyan = Color(0xFF8B7CFF)
    val Accent = Color(0xFF7C6CFF)
    val AccentBright = Color(0xFFA99CFF)
    val AccentSoft = Color(0x297C6CFF)
    val Teal = Color(0xFF42D9C5)
    val Violet = Color(0xFFB39DFF)
    val Coral = Color(0xFFFF6178)
    val Danger = Color(0xFFFF6178)
    val Amber = Color(0xFFFFC857)
    val Text = Color(0xFFF8F9FD)
    val TextSecondary = Color(0xFFC6CAD8)
    val TextMuted = Color(0xFF929AAF)
    val TextFaint = Color(0xFF626B82)
    val Hairline = Color(0x16FFFFFF)
    val HairlineStrong = Color(0x28FFFFFF)
    val Glass = Color(0xCC0D1019)
    val GlassStrong = Color(0xF010131E)
    val Scrim = Color(0xB3000000)
    val Success = Color(0xFF45D6A4)
}

private val colors = darkColorScheme(
    primary = TvColors.Accent,
    onPrimary = Color.White,
    primaryContainer = Color(0xFF28225E),
    onPrimaryContainer = TvColors.AccentBright,
    secondary = TvColors.Teal,
    onSecondary = Color(0xFF031713),
    tertiary = TvColors.Amber,
    background = TvColors.Ink,
    onBackground = TvColors.Text,
    surface = TvColors.Surface,
    onSurface = TvColors.Text,
    surfaceVariant = TvColors.Card,
    onSurfaceVariant = TvColors.TextMuted,
    outline = Color(0xFF3A4157),
    outlineVariant = TvColors.Hairline,
    error = TvColors.Coral,
    onError = Color.White,
)

/**
 * TV type scale.
 *
 * Android TV reports roughly 960 x 540 dp at 1080p. Sizes are compact enough
 * to fit dense shelves but bold enough to read from a couch.
 */
private val typography = Typography().run {
    copy(
        displayLarge = TextStyle(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.Bold,
            fontSize = 44.sp,
            lineHeight = 52.sp,
            letterSpacing = (-0.8).sp,
        ),
        displayMedium = TextStyle(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.Bold,
            fontSize = 36.sp,
            lineHeight = 44.sp,
            letterSpacing = (-0.5).sp,
        ),
        displaySmall = TextStyle(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.Bold,
            fontSize = 30.sp,
            lineHeight = 38.sp,
            letterSpacing = (-0.3).sp,
        ),
        headlineLarge = TextStyle(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.Bold,
            fontSize = 27.sp,
            lineHeight = 35.sp,
            letterSpacing = (-0.35).sp,
        ),
        headlineMedium = TextStyle(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.SemiBold,
            fontSize = 22.sp,
            lineHeight = 29.sp,
            letterSpacing = (-0.2).sp,
        ),
        headlineSmall = TextStyle(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.SemiBold,
            fontSize = 19.sp,
            lineHeight = 26.sp,
            letterSpacing = (-0.1).sp,
        ),
        titleLarge = TextStyle(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.SemiBold,
            fontSize = 17.sp,
            lineHeight = 23.sp,
            letterSpacing = 0.sp,
        ),
        titleMedium = TextStyle(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.Medium,
            fontSize = 15.sp,
            lineHeight = 21.sp,
            letterSpacing = 0.1.sp,
        ),
        titleSmall = TextStyle(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.Medium,
            fontSize = 14.sp,
            lineHeight = 19.sp,
            letterSpacing = 0.1.sp,
        ),
        bodyLarge = TextStyle(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.Normal,
            fontSize = 14.sp,
            lineHeight = 21.sp,
            letterSpacing = 0.1.sp,
        ),
        bodyMedium = TextStyle(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.Normal,
            fontSize = 13.sp,
            lineHeight = 19.sp,
            letterSpacing = 0.1.sp,
        ),
        bodySmall = TextStyle(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.Normal,
            fontSize = 12.sp,
            lineHeight = 17.sp,
            letterSpacing = 0.15.sp,
        ),
        labelLarge = TextStyle(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.Bold,
            fontSize = 13.sp,
            lineHeight = 18.sp,
            letterSpacing = 0.25.sp,
        ),
        labelMedium = TextStyle(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.SemiBold,
            fontSize = 12.sp,
            lineHeight = 16.sp,
            letterSpacing = 0.35.sp,
        ),
        labelSmall = TextStyle(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.SemiBold,
            fontSize = 10.sp,
            lineHeight = 14.sp,
            letterSpacing = 0.7.sp,
        ),
    )
}

private val shapes = Shapes(
    extraSmall = RoundedCornerShape(7.dp),
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(14.dp),
    large = RoundedCornerShape(18.dp),
    extraLarge = RoundedCornerShape(24.dp),
)

@Composable
fun WatchAllTvTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = colors,
        typography = typography,
        shapes = shapes,
        content = content,
    )
}
