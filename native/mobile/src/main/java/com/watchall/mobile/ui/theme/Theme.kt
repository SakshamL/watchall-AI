package com.watchall.mobile.ui.theme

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
 * WatchAll's mobile design tokens.
 *
 * The palette is intentionally close to a cinema screen: near-black surfaces,
 * restrained elevated cards, crisp white type and one confident indigo accent.
 * Teal is reserved for progress/success moments so the UI never feels rainbow.
 */
object WatchColors {
    val Ink = Color(0xFF07080D)
    val DeepInk = Color(0xFF040509)
    val Surface = Color(0xFF0D0F16)
    val SurfaceElevated = Color(0xFF12151F)
    val Card = Color(0xFF151925)
    val CardHigh = Color(0xFF202536)
    val Cyan = Color(0xFF7567F8)
    val Accent = Color(0xFF6D5DF6)
    val AccentBright = Color(0xFF9A8CFF)
    val AccentSoft = Color(0x266D5DF6)
    val Teal = Color(0xFF35D3C0)
    val Violet = Color(0xFFA78BFA)
    val Coral = Color(0xFFFF5C73)
    val Danger = Color(0xFFFF5C73)
    val Amber = Color(0xFFFFC857)
    val Text = Color(0xFFF8F9FD)
    val TextSecondary = Color(0xFFC2C7D6)
    val TextMuted = Color(0xFF8B93A7)
    val TextFaint = Color(0xFF626B80)
    val Hairline = Color(0x14FFFFFF)
    val HairlineStrong = Color(0x24FFFFFF)
    val Glass = Color(0xB810131C)
    val GlassStrong = Color(0xE611141D)
    val Scrim = Color(0x99000000)
    val Success = Color(0xFF45D6A4)

    // Backwards-compatible aliases used by older screens.
    val Focus = AccentBright
}

private val colors = darkColorScheme(
    primary = WatchColors.Accent,
    onPrimary = Color.White,
    primaryContainer = Color(0xFF241F55),
    onPrimaryContainer = WatchColors.AccentBright,
    secondary = WatchColors.Teal,
    onSecondary = Color(0xFF031512),
    tertiary = WatchColors.Amber,
    background = WatchColors.Ink,
    onBackground = WatchColors.Text,
    surface = WatchColors.Surface,
    onSurface = WatchColors.Text,
    surfaceVariant = WatchColors.Card,
    onSurfaceVariant = WatchColors.TextMuted,
    outline = Color(0xFF343B4F),
    outlineVariant = WatchColors.Hairline,
    error = WatchColors.Coral,
    onError = Color.White,
)

private val typography = Typography().run {
    copy(
        displayLarge = displayLarge.copy(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.Bold,
            letterSpacing = (-1.8).sp,
        ),
        displayMedium = displayMedium.copy(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.Bold,
            letterSpacing = (-1.2).sp,
        ),
        displaySmall = displaySmall.copy(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.Bold,
            letterSpacing = (-0.8).sp,
        ),
        headlineLarge = headlineLarge.copy(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.Bold,
            letterSpacing = (-0.7).sp,
        ),
        headlineMedium = headlineMedium.copy(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.Bold,
            letterSpacing = (-0.45).sp,
        ),
        headlineSmall = headlineSmall.copy(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = (-0.25).sp,
        ),
        titleLarge = titleLarge.copy(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = (-0.15).sp,
        ),
        titleMedium = titleMedium.copy(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = 0.sp,
        ),
        titleSmall = titleSmall.copy(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = 0.1.sp,
        ),
        bodyLarge = bodyLarge.copy(lineHeight = 24.sp, letterSpacing = 0.1.sp),
        bodyMedium = bodyMedium.copy(lineHeight = 21.sp, letterSpacing = 0.1.sp),
        bodySmall = bodySmall.copy(lineHeight = 17.sp, letterSpacing = 0.15.sp),
        labelLarge = labelLarge.copy(fontWeight = FontWeight.Bold, letterSpacing = 0.2.sp),
        labelMedium = labelMedium.copy(fontWeight = FontWeight.SemiBold, letterSpacing = 0.25.sp),
        labelSmall = labelSmall.copy(fontWeight = FontWeight.SemiBold, letterSpacing = 0.5.sp),
    )
}

private val shapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(12.dp),
    medium = RoundedCornerShape(18.dp),
    large = RoundedCornerShape(24.dp),
    extraLarge = RoundedCornerShape(32.dp),
)

@Composable
fun WatchAllTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = colors,
        typography = typography,
        shapes = shapes,
        content = content,
    )
}

val HeroTitleStyle = TextStyle(
    fontFamily = FontFamily.SansSerif,
    fontWeight = FontWeight.Bold,
    fontSize = 40.sp,
    lineHeight = 43.sp,
    letterSpacing = (-1.4).sp,
)
