package com.watchall.tv.ui.screens

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.webkit.WebView
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Forward10
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Replay10
import androidx.compose.material.icons.filled.SkipNext
import androidx.compose.material.icons.outlined.Audiotrack
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.HighQuality
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Layers
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Speed
import androidx.compose.material.icons.outlined.Subtitles
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import com.watchall.core.data.Formatters
import com.watchall.core.data.PlayerRequest
import com.watchall.core.data.SourceList
import com.watchall.core.playback.CaptionLayout
import com.watchall.core.playback.CaptionPreferences
import com.watchall.core.playback.CaptionSize
import com.watchall.core.playback.PlaybackSnapshot
import com.watchall.core.playback.PlaybackController
import com.watchall.core.playback.applyCaptionBottomPadding
import com.watchall.core.playback.applyCaptionSize
import com.watchall.core.vm.PlayerUiState
import com.watchall.core.vm.PlayerViewModel
import com.watchall.tv.ui.components.TvActionButton
import com.watchall.tv.ui.components.TvBrand
import com.watchall.tv.ui.components.TvFocusable
import com.watchall.tv.ui.components.TvLoaderMark
import com.watchall.tv.ui.components.TvRemoteImage
import com.watchall.tv.ui.theme.TvColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlin.math.roundToInt

/** Speed steps exposed in the playback speed sheet. */
private val PlayerSpeedOptions = listOf(0.5f, 0.75f, 1f, 1.25f, 1.5f, 2f)

/** Cinematic top/bottom scrim that keeps chrome legible without covering the picture. */
private val PlayerStageScrim = Brush.verticalGradient(
    0f to Color.Black.copy(alpha = 0.74f),
    0.20f to Color.Black.copy(alpha = 0.16f),
    0.46f to Color.Black.copy(alpha = 0.02f),
    0.62f to Color.Black.copy(alpha = 0.10f),
    0.82f to Color.Black.copy(alpha = 0.52f),
    1f to Color.Black.copy(alpha = 0.92f),
)

private val PlayerPrimaryGradient = Brush.linearGradient(
    listOf(Color(0xFF8E80FF), TvColors.Accent, Color(0xFF5A49E6)),
)

private val PlayerPrimaryFocusGradient = Brush.linearGradient(
    listOf(TvColors.AccentBright, TvColors.Accent),
)

private enum class TvPlayerSheet {
    SOURCE,
    QUALITY,
    AUDIO,
    SUBTITLES,
    SPEED,
}

/** Compact, locale-independent speed label: 1 -> "1", 1.5 -> "1.5", 1.25 -> "1.25". */
private fun formatSpeedValue(speed: Float): String {
    val hundredths = (speed * 100f).roundToInt().coerceAtLeast(0)
    val whole = hundredths / 100
    val fraction = hundredths % 100
    return when {
        fraction == 0 -> whole.toString()
        fraction % 10 == 0 -> "$whole.${fraction / 10}"
        else -> "$whole.${fraction / 10}${fraction % 10}"
    }
}

private fun speedIsSelected(current: Float, option: Float): Boolean =
    kotlin.math.abs(current - option) < 0.01f

@SuppressLint("UnsafeOptInUsageError")
@Composable
fun TvPlayerScreen(
    viewModel: PlayerViewModel,
    onBack: () -> Unit,
    onNextEpisode: (PlayerRequest) -> Unit = {},
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val activity = remember(context) { context.findActivity() }
    val controller = remember { PlaybackController(context) }
    val snapshot by controller.snapshot.collectAsStateWithLifecycle()

    LaunchedEffect(controller) {
        controller.onVariantRequested = { index ->
            viewModel.selectVariant(index, controller.currentPositionMs())
        }
    }

    val snackbarHost = remember { SnackbarHostState() }
    val rootFocus = remember { FocusRequester() }
    val playFocus = remember { FocusRequester() }
    val seekFocus = remember { FocusRequester() }
    val errorFocus = remember { FocusRequester() }
    val sheetFocus = remember { FocusRequester() }
    val topBackFocus = remember { FocusRequester() }
    val topSourceFocus = remember { FocusRequester() }
    val actionFocus = remember { FocusRequester() }
    val subtitlesFocus = remember { FocusRequester() }
    val audioFocus = remember { FocusRequester() }
    val qualityFocus = remember { FocusRequester() }
    val speedFocus = remember { FocusRequester() }
    val nextFocus = remember { FocusRequester() }
    val errorBackFocus = remember { FocusRequester() }

    var controlsVisible by remember { mutableStateOf(true) }
    var seekFocused by remember { mutableStateOf(false) }
    var sheet by remember { mutableStateOf<TvPlayerSheet?>(null) }
    var sheetReturnFocus by remember { mutableStateOf<FocusRequester?>(null) }
    var selectedQuality by remember { mutableStateOf<Int?>(null) }
    var interactionTick by remember { mutableIntStateOf(0) }

    val density = LocalDensity.current
    val captionPreferences = remember(context) { CaptionPreferences(context) }
    var captionSize by remember { mutableStateOf(captionPreferences.load()) }
    var controlsPanelHeightPx by remember { mutableIntStateOf(0) }

    val captionLiftTarget = if (controlsVisible) {
        with(density) { controlsPanelHeightPx.toDp() } +
            (CaptionLayout.TV_CONTROLS_GAP_DP - CaptionLayout.TV_BASE_BOTTOM_DP).dp
    } else {
        0.dp
    }
    val captionLift by animateDpAsState(
        targetValue = captionLiftTarget.coerceAtLeast(0.dp),
        animationSpec = tween(
            durationMillis = CaptionLayout.TV_ANIMATION_DURATION_MS,
            easing = CubicBezierEasing(0.2f, 0.7f, 0.2f, 1f),
        ),
        label = "caption-lift",
    )
    val captionLiftPx = with(density) { captionLift.toPx() }

    val showNextEpisode = snapshot.isEnded && state.nextEpisode != null

    fun openSheet(next: TvPlayerSheet, returnFocus: FocusRequester?) {
        controlsVisible = true
        sheetReturnFocus = returnFocus
        sheet = next
    }

    fun exitPlayer() {
        viewModel.saveProgressAtExit(controller.currentPositionMs(), snapshot.durationMs)
        onBack()
    }

    BackHandler(enabled = sheet == null) { exitPlayer() }

    DisposableEffect(activity) {
        if (activity != null) {
            WindowCompat.getInsetsController(activity.window, activity.window.decorView).apply {
                systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                hide(WindowInsetsCompat.Type.systemBars())
            }
        }
        onDispose {
            viewModel.saveProgressAtExit(controller.currentPositionMs(), controller.snapshot.value.durationMs)
            controller.release()
            if (activity != null) {
                WindowCompat.getInsetsController(activity.window, activity.window.decorView)
                    .show(WindowInsetsCompat.Type.systemBars())
            }
        }
    }

    LaunchedEffect(state.stream?.activeVariant?.playbackUrl, state.loadToken) {
        val stream = state.stream ?: return@LaunchedEffect
        if (stream.type == "embed") return@LaunchedEffect
        controlsVisible = true
        controller.load(
            stream = stream,
            startPositionMs = state.startPositionMs,
            title = viewModel.request.title,
            preferredAudioLanguage = viewModel.request.originalLanguage,
        )
    }

    LaunchedEffect(state.loading) {
        if (state.loading) {
            controller.pause()
            controlsVisible = false
        }
    }

    LaunchedEffect(state.stream?.activeVariant?.playbackUrl, state.loadToken) {
        if (state.stream == null) return@LaunchedEffect
        while (isActive) {
            // Fifteen seconds balances crash-loss against flash writes on cheap TV sticks.
            delay(15_000)
            val current = controller.snapshot.value
            if (current.positionMs > 0 && current.durationMs > 0) {
                viewModel.saveProgress(current.positionMs, current.durationMs)
            }
        }
    }

    LaunchedEffect(state.stream?.activeVariant?.playbackUrl, snapshot.failure) {
        val failure = snapshot.failure ?: return@LaunchedEffect
        if (!state.loading) viewModel.onPlaybackFailure(failure, controller.currentPositionMs())
    }

    LaunchedEffect(state.notice?.id) {
        val notice = state.notice ?: return@LaunchedEffect
        snackbarHost.showSnackbar(notice.text)
        viewModel.clearNotice()
    }

    LaunchedEffect(controlsVisible, snapshot.isPlaying, sheet, interactionTick, seekFocused) {
        if (controlsVisible && snapshot.isPlaying && sheet == null) {
            delay(6_500)
            controlsVisible = false
        }
    }

    // The end screen (replay + next episode) must never be hidden by the auto-hide timer.
    LaunchedEffect(snapshot.isEnded) {
        if (snapshot.isEnded) controlsVisible = true
    }

    LaunchedEffect(controlsVisible, sheet, state.stream, state.hasError, state.loading) {
        when {
            state.hasError && sheet == null -> {
                delay(220)
                runCatching { errorFocus.requestFocus() }
            }

            sheet != null || state.loading -> Unit

            controlsVisible -> {
                delay(110)
                if (sheetReturnFocus == null) {
                    runCatching { playFocus.requestFocus() }
                }
            }

            else -> runCatching { rootFocus.requestFocus() }
        }
    }

    LaunchedEffect(sheet) {
        val returnTo = sheetReturnFocus
        if (sheet != null) {
            delay(170)
            runCatching { sheetFocus.requestFocus() }
        } else if (returnTo != null) {
            controlsVisible = true
            delay(160)
            runCatching { returnTo.requestFocus() }
            sheetReturnFocus = null
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black)
            .focusRequester(rootFocus)
            .onPreviewKeyEvent { event ->
                if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                interactionTick++

                val mediaKey = event.key in setOf(
                    Key.MediaPlayPause,
                    Key.MediaPlay,
                    Key.MediaPause,
                    Key.MediaFastForward,
                    Key.MediaRewind,
                )
                val navigationKey = event.key in setOf(
                    Key.DirectionUp,
                    Key.DirectionDown,
                    Key.DirectionLeft,
                    Key.DirectionRight,
                    Key.DirectionCenter,
                    Key.Enter,
                )

                // Media keys always act on playback and reveal the chrome.
                when (event.key) {
                    Key.MediaPlayPause, Key.MediaPlay, Key.MediaPause -> {
                        controller.togglePlay()
                        controlsVisible = true
                        return@onPreviewKeyEvent true
                    }

                    Key.MediaFastForward -> {
                        controller.seekBy(10_000)
                        controlsVisible = true
                        return@onPreviewKeyEvent true
                    }

                    Key.MediaRewind -> {
                        controller.seekBy(-10_000)
                        controlsVisible = true
                        return@onPreviewKeyEvent true
                    }
                }

                // The first D-pad / OK press while chrome is hidden only reveals it.
                if (
                    !controlsVisible &&
                    sheet == null &&
                    state.stream != null &&
                    !state.hasError &&
                    navigationKey
                ) {
                    controlsVisible = true
                    return@onPreviewKeyEvent true
                }

                // Consume media keys even when a sheet/error is up so they never leak.
                if (mediaKey) return@onPreviewKeyEvent true
                false
            }
            .focusable(),
    ) {
        val embedUrl = state.stream?.takeIf { it.type == "embed" }?.activeVariant?.playbackUrl
        if (embedUrl != null) {
            AndroidView(
                factory = { ctx ->
                    WebView(ctx).apply {
                        settings.javaScriptEnabled = true
                        settings.domStorageEnabled = true
                        loadUrl(embedUrl)
                    }
                },
                modifier = Modifier.fillMaxSize(),
            )
        } else {
            AndroidView(
                factory = { ctx ->
                    PlayerView(ctx).apply {
                        player = controller.player
                        useController = false
                        resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT
                        setShowBuffering(PlayerView.SHOW_BUFFERING_NEVER)
                        keepScreenOn = true
                        isFocusable = false
                        isFocusableInTouchMode = false
                        subtitleView?.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
                            subtitleView?.applyCaptionBottomPadding(CaptionLayout.TV_BASE_BOTTOM_DP)
                        }
                    }
                },
                update = { view ->
                    view.subtitleView?.let { captionView ->
                        captionView.applyCaptionSize(captionSize)
                        captionView.translationY = -captionLiftPx
                    }
                },
                modifier = Modifier.fillMaxSize(),
            )
        }

        if (state.stream != null && !state.hasError) {
            AnimatedVisibility(
                visible = controlsVisible,
                enter = fadeIn(animationSpec = tween(durationMillis = 260)),
                exit = fadeOut(animationSpec = tween(durationMillis = 170)),
            ) {
                Box(Modifier.fillMaxSize()) {
                    Box(
                        Modifier
                            .fillMaxSize()
                            .background(PlayerStageScrim),
                    )

                    PlayerTopBar(
                        request = viewModel.request,
                        state = state,
                        onBack = { exitPlayer() },
                        backFocus = topBackFocus,
                        sourceFocus = topSourceFocus,
                        playFocus = playFocus,
                        onOpenSource = { openSheet(TvPlayerSheet.SOURCE, topSourceFocus) },
                    )

                    PlayerCenterTransport(
                        isPlaying = snapshot.isPlaying,
                        showNext = showNextEpisode,
                        playFocus = playFocus,
                        seekFocus = seekFocus,
                        nextFocus = nextFocus,
                        topFocus = topSourceFocus,
                        onTogglePlay = {
                            interactionTick++
                            controller.togglePlay()
                        },
                        onRewind = {
                            interactionTick++
                            controller.seekBy(-10_000)
                        },
                        onForward = {
                            interactionTick++
                            controller.seekBy(10_000)
                        },
                        onNext = {
                            viewModel.nextEpisodeRequest()?.let(onNextEpisode)
                        },
                    )

                    PlayerBottomDeck(
                        modifier = Modifier
                            .align(Alignment.BottomCenter)
                            .onSizeChanged { controlsPanelHeightPx = it.height },
                        snapshot = snapshot,
                        seekFocus = seekFocus,
                        playFocus = playFocus,
                        actionFocus = actionFocus,
                        subtitlesFocus = subtitlesFocus,
                        audioFocus = audioFocus,
                        qualityFocus = qualityFocus,
                        speedFocus = speedFocus,
                        seekFocused = seekFocused,
                        onSeekFocusChange = {
                            seekFocused = it
                            if (it) interactionTick++
                        },
                        onSeek = { delta ->
                            interactionTick++
                            controller.seekBy(delta)
                        },
                        onTogglePlay = {
                            interactionTick++
                            controller.togglePlay()
                        },
                        onOpenSource = { openSheet(TvPlayerSheet.SOURCE, actionFocus) },
                        onOpenSubtitles = { openSheet(TvPlayerSheet.SUBTITLES, subtitlesFocus) },
                        onOpenAudio = { openSheet(TvPlayerSheet.AUDIO, audioFocus) },
                        onOpenQuality = { openSheet(TvPlayerSheet.QUALITY, qualityFocus) },
                        onOpenSpeed = { openSheet(TvPlayerSheet.SPEED, speedFocus) },
                    )
                }
            }

            // Large center spinner only while chrome is hidden; the deck shows a compact one otherwise.
            if (snapshot.isBuffering && !state.loading && !controlsVisible) {
                TvLoaderMark(
                    modifier = Modifier.align(Alignment.Center),
                    size = 58.dp,
                )
            }
        }

        if (state.loading) {
            PlayerLoadingOverlay(state = state, request = viewModel.request)
        }

        if (state.hasError) {
            PlayerErrorOverlay(
                state = state,
                focusRequester = errorFocus,
                backFocus = errorBackFocus,
                onRetrySource = viewModel::retrySource,
                onRetryPlayback = viewModel::retryPlayback,
                onSwitchList = viewModel::switchList,
                onOpenSource = { openSheet(TvPlayerSheet.SOURCE, null) },
                onBack = { exitPlayer() },
            )
        }

        SnackbarHost(
            hostState = snackbarHost,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(bottom = 188.dp, start = 48.dp, end = 48.dp),
        )
    }

    sheet?.let { activeSheet ->
        Dialog(
            onDismissRequest = { sheet = null },
            properties = DialogProperties(
                usePlatformDefaultWidth = false,
                dismissOnBackPress = true,
                dismissOnClickOutside = false,
            ),
        ) {
            PlayerSettingsSheet(
                initial = activeSheet,
                state = state,
                snapshot = snapshot,
                selectedQuality = selectedQuality,
                sheetFocus = sheetFocus,
                onClose = { sheet = null },
                onSelectQuality = {
                    selectedQuality = it
                    controller.setVideoQuality(it)
                    sheet = null
                },
                onSelectAudio = {
                    controller.setAudioTrack(it)
                    sheet = null
                },
                onSelectText = {
                    controller.setTextTrack(it)
                    sheet = null
                },
                captionSize = captionSize,
                onSelectCaptionSize = { size ->
                    captionSize = size
                    captionPreferences.save(size)
                },
                onSelectSpeed = { speed ->
                    controller.setSpeed(speed)
                },
                onSelectList = { source ->
                    viewModel.rememberPosition(controller.snapshot.value.positionMs)
                    viewModel.switchList(source)
                    sheet = null
                },
            )
        }
    }
}

/* ---------------------------------------------------------------------------------------------- */
/* Top bar                                                                                        */
/* ---------------------------------------------------------------------------------------------- */

@Composable
private fun PlayerTopBar(
    request: PlayerRequest,
    state: PlayerUiState,
    onBack: () -> Unit,
    backFocus: FocusRequester,
    sourceFocus: FocusRequester,
    playFocus: FocusRequester,
    onOpenSource: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .windowInsetsPadding(
                WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top),
            )
            .padding(start = 44.dp, end = 44.dp, top = 20.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PlayerGlassCircleButton(
            icon = Icons.AutoMirrored.Filled.ArrowBack,
            contentDescription = "Back",
            onClick = onBack,
            size = 52.dp,
            focusRequester = backFocus,
            rightFocusRequester = sourceFocus,
            downFocusRequester = playFocus,
        )
        Spacer(Modifier.width(20.dp))
        Column(Modifier.weight(1f)) {
            Text(
                text = "NOW PLAYING",
                style = MaterialTheme.typography.labelSmall.copy(
                    fontSize = 10.sp,
                    letterSpacing = 2.4.sp,
                ),
                color = TvColors.AccentBright,
                maxLines = 1,
            )
            Spacer(Modifier.height(3.dp))
            Text(
                text = request.title,
                style = MaterialTheme.typography.headlineLarge.copy(
                    fontSize = 30.sp,
                    lineHeight = 36.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = (-0.4).sp,
                ),
                color = TvColors.Text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (request.subtitle.isNotBlank()) {
                Spacer(Modifier.height(2.dp))
                Text(
                    text = request.subtitle,
                    style = MaterialTheme.typography.bodyMedium.copy(fontSize = 14.sp),
                    color = TvColors.TextSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        Spacer(Modifier.width(20.dp))
        PlayerSourceChip(
            label = state.activeSourceName ?: state.sourceList.displayName,
            onClick = onOpenSource,
            focusRequester = sourceFocus,
            leftFocusRequester = backFocus,
            downFocusRequester = playFocus,
        )
    }
}

@Composable
private fun PlayerSourceChip(
    label: String,
    onClick: () -> Unit,
    focusRequester: FocusRequester,
    leftFocusRequester: FocusRequester,
    downFocusRequester: FocusRequester,
) {
    var focused by remember { mutableStateOf(false) }
    TvFocusable(
        onClick = onClick,
        modifier = Modifier.height(50.dp),
        shape = RoundedCornerShape(15.dp),
        focusRequester = focusRequester,
        scaleOnFocus = 1.05f,
        containerColor = TvColors.Glass,
        focusedContainerColor = TvColors.Accent.copy(alpha = 0.22f),
        borderColor = TvColors.HairlineStrong,
        focusBorderColor = TvColors.AccentBright,
        leftFocusRequester = leftFocusRequester,
        downFocusRequester = downFocusRequester,
        onFocusChange = { focused = it },
    ) {
        Row(
            modifier = Modifier
                .fillMaxHeight()
                .padding(horizontal = 18.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier
                    .size(8.dp)
                    .clip(CircleShape)
                    .background(if (focused) TvColors.AccentBright else TvColors.Success),
            )
            Spacer(Modifier.width(10.dp))
            Icon(
                imageVector = Icons.Outlined.Layers,
                contentDescription = null,
                tint = if (focused) TvColors.AccentBright else TvColors.TextSecondary,
                modifier = Modifier.size(19.dp),
            )
            Spacer(Modifier.width(9.dp))
            Text(
                text = label,
                style = MaterialTheme.typography.labelLarge.copy(fontSize = 14.sp),
                color = if (focused) Color.White else TvColors.Text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** Circular glass icon button used in the top bar and sheet header. */
@Composable
private fun PlayerGlassCircleButton(
    icon: ImageVector,
    contentDescription: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    size: androidx.compose.ui.unit.Dp = 48.dp,
    focusRequester: FocusRequester? = null,
    leftFocusRequester: FocusRequester? = null,
    rightFocusRequester: FocusRequester? = null,
    upFocusRequester: FocusRequester? = null,
    downFocusRequester: FocusRequester? = null,
) {
    TvFocusable(
        onClick = onClick,
        modifier = modifier.size(size),
        shape = CircleShape,
        focusRequester = focusRequester,
        scaleOnFocus = 1.09f,
        containerColor = Color.White.copy(alpha = 0.08f),
        focusedContainerColor = TvColors.Accent,
        borderColor = Color.White.copy(alpha = 0.16f),
        focusBorderColor = TvColors.AccentBright,
        leftFocusRequester = leftFocusRequester,
        rightFocusRequester = rightFocusRequester,
        upFocusRequester = upFocusRequester,
        downFocusRequester = downFocusRequester,
    ) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Icon(
                imageVector = icon,
                contentDescription = contentDescription,
                tint = Color.White,
                modifier = Modifier.size(size * 0.44f),
            )
        }
    }
}

/* ---------------------------------------------------------------------------------------------- */
/* Center transport                                                                               */
/* ---------------------------------------------------------------------------------------------- */

@Composable
private fun PlayerCenterTransport(
    isPlaying: Boolean,
    showNext: Boolean,
    playFocus: FocusRequester,
    seekFocus: FocusRequester,
    nextFocus: FocusRequester,
    topFocus: FocusRequester,
    onTogglePlay: () -> Unit,
    onRewind: () -> Unit,
    onForward: () -> Unit,
    onNext: () -> Unit,
) {
    val transportDown = if (showNext) nextFocus else seekFocus
    Column(
        modifier = Modifier.fillMaxSize(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(44.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            PlayerTransportButton(
                icon = Icons.Filled.Replay10,
                contentDescription = "Rewind 10 seconds",
                onClick = onRewind,
                size = 72,
                upFocus = topFocus,
                downFocus = transportDown,
            )
            PlayerTransportButton(
                icon = if (isPlaying) Icons.Filled.Pause else Icons.Filled.PlayArrow,
                contentDescription = if (isPlaying) "Pause" else "Play",
                onClick = onTogglePlay,
                size = 96,
                primary = true,
                focusRequester = playFocus,
                upFocus = topFocus,
                downFocus = transportDown,
            )
            PlayerTransportButton(
                icon = Icons.Filled.Forward10,
                contentDescription = "Forward 10 seconds",
                onClick = onForward,
                size = 72,
                upFocus = topFocus,
                downFocus = transportDown,
            )
        }

        if (showNext) {
            Spacer(Modifier.height(26.dp))
            PlayerNextEpisodeCard(
                focusRequester = nextFocus,
                upFocus = playFocus,
                downFocus = seekFocus,
                onClick = onNext,
            )
        }
    }
}

@Composable
private fun PlayerTransportButton(
    icon: ImageVector,
    contentDescription: String,
    onClick: () -> Unit,
    size: Int,
    primary: Boolean = false,
    focusRequester: FocusRequester? = null,
    upFocus: FocusRequester? = null,
    downFocus: FocusRequester? = null,
) {
    var focused by remember { mutableStateOf(false) }
    TvFocusable(
        onClick = onClick,
        modifier = Modifier.size(size.dp),
        shape = CircleShape,
        focusRequester = focusRequester,
        scaleOnFocus = if (primary) 1.08f else 1.10f,
        containerColor = if (primary) Color.Transparent else Color.Black.copy(alpha = 0.42f),
        focusedContainerColor = if (primary) Color.Transparent else TvColors.Accent.copy(alpha = 0.30f),
        containerBrush = if (primary) PlayerPrimaryGradient else null,
        focusedContainerBrush = if (primary) PlayerPrimaryFocusGradient else null,
        borderColor = if (primary) Color.White.copy(alpha = 0.22f) else Color.White.copy(alpha = 0.14f),
        focusBorderColor = Color.White,
        upFocusRequester = upFocus,
        downFocusRequester = downFocus,
        onFocusChange = { focused = it },
    ) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Icon(
                imageVector = icon,
                contentDescription = contentDescription,
                tint = when {
                    primary -> Color.White
                    focused -> TvColors.AccentBright
                    else -> Color.White.copy(alpha = 0.92f)
                },
                modifier = Modifier.size((size * if (primary) 0.44f else 0.42f).dp),
            )
        }
    }
}

@Composable
private fun PlayerNextEpisodeCard(
    focusRequester: FocusRequester,
    upFocus: FocusRequester,
    downFocus: FocusRequester,
    onClick: () -> Unit,
) {
    TvFocusable(
        onClick = onClick,
        modifier = Modifier
            .width(372.dp)
            .height(62.dp),
        shape = RoundedCornerShape(18.dp),
        focusRequester = focusRequester,
        scaleOnFocus = 1.045f,
        containerColor = TvColors.GlassStrong,
        focusedContainerColor = TvColors.Accent.copy(alpha = 0.24f),
        borderColor = TvColors.HairlineStrong,
        focusBorderColor = TvColors.AccentBright,
        upFocusRequester = upFocus,
        downFocusRequester = downFocus,
    ) {
        Row(
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier
                    .size(40.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(PlayerPrimaryGradient),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    Icons.Filled.SkipNext,
                    contentDescription = null,
                    tint = Color.White,
                    modifier = Modifier.size(24.dp),
                )
            }
            Spacer(Modifier.width(13.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    text = "UP NEXT",
                    style = MaterialTheme.typography.labelSmall.copy(letterSpacing = 1.6.sp),
                    color = TvColors.AccentBright,
                    maxLines = 1,
                )
                Text(
                    text = "Play next episode",
                    style = MaterialTheme.typography.titleMedium.copy(fontSize = 15.sp),
                    color = TvColors.Text,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Icon(
                Icons.Filled.PlayArrow,
                contentDescription = null,
                tint = Color.White,
                modifier = Modifier.size(26.dp),
            )
        }
    }
}

/* ---------------------------------------------------------------------------------------------- */
/* Bottom deck                                                                                    */
/* ---------------------------------------------------------------------------------------------- */

@Composable
private fun PlayerBottomDeck(
    modifier: Modifier = Modifier,
    snapshot: PlaybackSnapshot,
    seekFocus: FocusRequester,
    playFocus: FocusRequester,
    actionFocus: FocusRequester,
    subtitlesFocus: FocusRequester,
    audioFocus: FocusRequester,
    qualityFocus: FocusRequester,
    speedFocus: FocusRequester,
    seekFocused: Boolean,
    onSeekFocusChange: (Boolean) -> Unit,
    onSeek: (Long) -> Unit,
    onTogglePlay: () -> Unit,
    onOpenSource: () -> Unit,
    onOpenSubtitles: () -> Unit,
    onOpenAudio: () -> Unit,
    onOpenQuality: () -> Unit,
    onOpenSpeed: () -> Unit,
) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .windowInsetsPadding(
                WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom),
            )
            .padding(start = 44.dp, end = 44.dp, top = 12.dp, bottom = 26.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.width(26.dp), contentAlignment = Alignment.Center) {
                if (snapshot.isBuffering) {
                    TvLoaderMark(size = 21.dp)
                }
            }
            Text(
                text = Formatters.time(snapshot.positionMs),
                style = MaterialTheme.typography.labelLarge.copy(
                    fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold,
                ),
                color = Color.White,
            )
            Spacer(Modifier.width(14.dp))
            PlayerSeekBar(
                modifier = Modifier.weight(1f),
                snapshot = snapshot,
                focusRequester = seekFocus,
                upFocusRequester = playFocus,
                downFocusRequester = actionFocus,
                focused = seekFocused,
                onFocusChange = onSeekFocusChange,
                onSeek = onSeek,
                onTogglePlay = onTogglePlay,
            )
            Spacer(Modifier.width(14.dp))
            Text(
                text = Formatters.time(snapshot.durationMs),
                style = MaterialTheme.typography.labelLarge.copy(fontSize = 14.sp),
                color = TvColors.TextSecondary,
            )
        }

        // Fixed-height slot so showing the hint never shifts the action row.
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(20.dp)
                .padding(start = 26.dp),
            contentAlignment = Alignment.CenterStart,
        ) {
            if (seekFocused) {
                PlayerSeekHint()
            }
        }

        Spacer(Modifier.height(9.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(11.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            PlayerActionChip(
                icon = Icons.Outlined.Layers,
                label = "Source",
                onClick = onOpenSource,
                focusRequester = actionFocus,
                upFocusRequester = seekFocus,
            )
            PlayerActionChip(
                icon = Icons.Outlined.Subtitles,
                label = "Subtitles",
                onClick = onOpenSubtitles,
                active = snapshot.activeTextId != null,
                focusRequester = subtitlesFocus,
                upFocusRequester = seekFocus,
            )
            PlayerActionChip(
                icon = Icons.Outlined.Audiotrack,
                label = "Audio",
                onClick = onOpenAudio,
                focusRequester = audioFocus,
                upFocusRequester = seekFocus,
            )
            PlayerActionChip(
                icon = Icons.Outlined.HighQuality,
                label = "Quality",
                onClick = onOpenQuality,
                active = snapshot.activeVideoHeight != null,
                focusRequester = qualityFocus,
                upFocusRequester = seekFocus,
            )
            PlayerActionChip(
                icon = Icons.Outlined.Speed,
                label = if (speedIsSelected(snapshot.speed, 1f)) {
                    "Speed"
                } else {
                    "Speed ${formatSpeedValue(snapshot.speed)}×"
                },
                onClick = onOpenSpeed,
                active = !speedIsSelected(snapshot.speed, 1f),
                focusRequester = speedFocus,
                upFocusRequester = seekFocus,
            )
        }
    }
}

@Composable
private fun PlayerSeekHint() {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(
            Icons.Filled.Replay10,
            contentDescription = null,
            tint = TvColors.AccentBright,
            modifier = Modifier.size(15.dp),
        )
        Spacer(Modifier.width(4.dp))
        Text(
            "10 seconds",
            style = MaterialTheme.typography.labelSmall.copy(fontSize = 11.sp),
            color = TvColors.TextSecondary,
        )
        Spacer(Modifier.width(16.dp))
        Icon(
            Icons.Filled.Forward10,
            contentDescription = null,
            tint = TvColors.AccentBright,
            modifier = Modifier.size(15.dp),
        )
        Spacer(Modifier.width(4.dp))
        Text(
            "10 seconds",
            style = MaterialTheme.typography.labelSmall.copy(fontSize = 11.sp),
            color = TvColors.TextSecondary,
        )
        Spacer(Modifier.width(18.dp))
        Box(
            Modifier
                .clip(RoundedCornerShape(5.dp))
                .background(Color.White.copy(alpha = 0.10f))
                .border(1.dp, TvColors.HairlineStrong, RoundedCornerShape(5.dp))
                .padding(horizontal = 7.dp, vertical = 1.dp),
        ) {
            Text(
                "OK",
                style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.sp),
                color = TvColors.TextSecondary,
                fontWeight = FontWeight.Bold,
            )
        }
        Spacer(Modifier.width(7.dp))
        Text(
            "Play / Pause",
            style = MaterialTheme.typography.labelSmall.copy(fontSize = 11.sp),
            color = TvColors.TextSecondary,
        )
    }
}

@Composable
private fun PlayerSeekBar(
    snapshot: PlaybackSnapshot,
    focusRequester: FocusRequester,
    upFocusRequester: FocusRequester,
    downFocusRequester: FocusRequester,
    focused: Boolean,
    onFocusChange: (Boolean) -> Unit,
    onSeek: (Long) -> Unit,
    onTogglePlay: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val progress = if (snapshot.durationMs > 0) {
        (snapshot.positionMs.toFloat() / snapshot.durationMs).coerceIn(0f, 1f)
    } else {
        0f
    }
    val buffered = if (snapshot.durationMs > 0) {
        (snapshot.bufferedMs.toFloat() / snapshot.durationMs).coerceIn(0f, 1f)
    } else {
        0f
    }
    val trackHeight by animateDpAsState(
        targetValue = if (focused) 8.dp else 6.dp,
        animationSpec = tween(durationMillis = 170),
        label = "seek-track",
    )
    val thumbSize by animateDpAsState(
        targetValue = if (focused) 22.dp else 15.dp,
        animationSpec = tween(durationMillis = 170),
        label = "seek-thumb",
    )
    val density = LocalDensity.current

    Box(
        modifier = modifier
            .height(48.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(
                if (focused) TvColors.Accent.copy(alpha = 0.10f) else Color.Transparent,
            )
            .border(
                width = if (focused) 1.5.dp else 1.dp,
                color = if (focused) TvColors.Accent.copy(alpha = 0.65f) else Color.Transparent,
                shape = RoundedCornerShape(14.dp),
            )
            .focusProperties {
                up = upFocusRequester
                down = downFocusRequester
            }
            .focusRequester(focusRequester)
            .onFocusChanged { onFocusChange(it.isFocused) }
            .onPreviewKeyEvent { event ->
                if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                when (event.key) {
                    Key.DirectionLeft -> {
                        onSeek(-10_000)
                        true
                    }

                    Key.DirectionRight -> {
                        onSeek(10_000)
                        true
                    }

                    Key.DirectionCenter, Key.Enter -> {
                        onTogglePlay()
                        true
                    }

                    else -> false
                }
            }
            .focusable(),
        contentAlignment = Alignment.Center,
    ) {
        BoxWithConstraints(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .height(30.dp),
            contentAlignment = Alignment.CenterStart,
        ) {
            val trackWidthPx = with(density) { maxWidth.toPx() }
            val thumbPx = with(density) { thumbSize.toPx() }
            val travelPx = (trackWidthPx - thumbPx).coerceAtLeast(0f)

            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(trackHeight)
                    .clip(CircleShape)
                    .background(Color.White.copy(alpha = 0.15f)),
            )
            Box(
                modifier = Modifier
                    .fillMaxWidth(buffered)
                    .height(trackHeight)
                    .clip(CircleShape)
                    .background(Color.White.copy(alpha = 0.28f)),
            )
            Box(
                modifier = Modifier
                    .fillMaxWidth(progress)
                    .height(trackHeight)
                    .clip(CircleShape)
                    .background(
                        Brush.horizontalGradient(listOf(TvColors.Accent, TvColors.Teal)),
                    ),
            )
            Box(
                modifier = Modifier
                    .align(Alignment.CenterStart)
                    .offset {
                        IntOffset((travelPx * progress).roundToInt(), 0)
                    }
                    .size(thumbSize)
                    .clip(CircleShape)
                    .background(TvColors.AccentBright)
                    .border(
                        width = if (focused) 3.dp else 2.dp,
                        color = Color.White,
                        shape = CircleShape,
                    ),
            )
        }
    }
}

@Composable
private fun PlayerActionChip(
    icon: ImageVector,
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    active: Boolean = false,
    focusRequester: FocusRequester? = null,
    upFocusRequester: FocusRequester? = null,
) {
    var focused by remember { mutableStateOf(false) }
    TvFocusable(
        onClick = onClick,
        modifier = modifier.height(52.dp),
        shape = RoundedCornerShape(15.dp),
        focusRequester = focusRequester,
        scaleOnFocus = 1.07f,
        containerColor = if (active) TvColors.AccentSoft else Color.White.copy(alpha = 0.055f),
        focusedContainerColor = if (active) {
            TvColors.Accent.copy(alpha = 0.26f)
        } else {
            TvColors.Accent.copy(alpha = 0.18f)
        },
        borderColor = if (active) TvColors.Accent.copy(alpha = 0.55f) else TvColors.HairlineStrong,
        focusBorderColor = TvColors.AccentBright,
        upFocusRequester = upFocusRequester,
        onFocusChange = { focused = it },
    ) {
        Row(
            modifier = Modifier
                .fillMaxHeight()
                .padding(horizontal = 17.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = when {
                    focused -> Color.White
                    active -> TvColors.AccentBright
                    else -> TvColors.TextSecondary
                },
                modifier = Modifier.size(21.dp),
            )
            Spacer(Modifier.width(9.dp))
            Text(
                text = label,
                style = MaterialTheme.typography.labelLarge.copy(fontSize = 13.sp),
                color = when {
                    focused -> Color.White
                    active -> TvColors.AccentBright
                    else -> TvColors.TextSecondary
                },
                maxLines = 1,
            )
            if (active) {
                Spacer(Modifier.width(8.dp))
                Box(
                    Modifier
                        .size(7.dp)
                        .clip(CircleShape)
                        .background(TvColors.Teal),
                )
            }
        }
    }
}

/* ---------------------------------------------------------------------------------------------- */
/* Loading                                                                                        */
/* ---------------------------------------------------------------------------------------------- */

@Composable
private fun PlayerLoadingOverlay(
    state: PlayerUiState,
    request: PlayerRequest,
) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(TvColors.DeepInk),
    ) {
        // Optional cinematic backdrop; the heavy scrim keeps the loading copy readable.
        TvRemoteImage(
            path = request.backdropPath,
            contentDescription = null,
            size = "w1280",
            modifier = Modifier.fillMaxSize(),
        )
        Box(
            Modifier
                .fillMaxSize()
                .background(
                    Brush.verticalGradient(
                        listOf(
                            Color.Black.copy(alpha = 0.82f),
                            Color.Black.copy(alpha = 0.72f),
                            Color.Black.copy(alpha = 0.92f),
                        ),
                    ),
                ),
        )

        Row(
            modifier = Modifier
                .align(Alignment.TopStart)
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
                .padding(start = 44.dp, top = 26.dp),
        ) {
            TvBrand()
        }

        Column(
            modifier = Modifier
                .align(Alignment.Center)
                .padding(horizontal = 64.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            TvLoaderMark(size = 72.dp)
            Spacer(Modifier.height(28.dp))
            Text(
                text = state.loadingMessage.ifBlank { "Getting your stream ready…" },
                style = MaterialTheme.typography.headlineMedium.copy(
                    fontSize = 24.sp,
                    lineHeight = 31.sp,
                    fontWeight = FontWeight.Bold,
                ),
                color = TvColors.Text,
                textAlign = TextAlign.Center,
            )
            Spacer(Modifier.height(10.dp))
            Text(
                text = listOf(request.title, request.subtitle)
                    .filter { it.isNotBlank() }
                    .joinToString("  ·  "),
                style = MaterialTheme.typography.bodyLarge.copy(fontSize = 15.sp),
                color = TvColors.TextSecondary,
                textAlign = TextAlign.Center,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(26.dp))
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(TvColors.Glass)
                    .border(1.dp, TvColors.HairlineStrong, RoundedCornerShape(999.dp))
                    .padding(horizontal = 18.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    Icons.Outlined.Info,
                    contentDescription = null,
                    tint = TvColors.AccentBright,
                    modifier = Modifier.size(17.dp),
                )
                Spacer(Modifier.width(9.dp))
                Text(
                    text = playerSourceHint(state),
                    style = MaterialTheme.typography.labelMedium.copy(fontSize = 12.5.sp),
                    color = TvColors.TextSecondary,
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
}

private fun playerSourceHint(state: PlayerUiState): String = when (state.sourceList) {
    SourceList.SERVER_TWO -> "Server 2 can take up to 30 seconds to find a stream."
    SourceList.SERVER_THREE -> "Server 3 matches this exact title."
    SourceList.AUTO -> "Auto tries the fastest available servers in order."
    else -> "Contacting the server and selecting the best stream."
}

/* ---------------------------------------------------------------------------------------------- */
/* Error                                                                                          */
/* ---------------------------------------------------------------------------------------------- */

@Composable
private fun PlayerErrorOverlay(
    state: PlayerUiState,
    focusRequester: FocusRequester,
    backFocus: FocusRequester,
    onRetrySource: () -> Unit,
    onRetryPlayback: () -> Unit,
    onSwitchList: (SourceList) -> Unit,
    onOpenSource: () -> Unit,
    onBack: () -> Unit,
) {
    val sourceError = state.sourceError
    val playbackFailure = state.playbackFailure
    val other = state.otherSource
    val both = state.bothListsFailed

    val title = sourceError?.title ?: playbackFailure?.title ?: "Playback unavailable"
    val message = buildString {
        append(sourceError?.message ?: playbackFailure?.message ?: "Something went wrong.")
        if (both) {
            append("\n\nBoth server lists could not play this title. You can retry either one.")
        }
    }
    val code = playbackFailure?.code.orEmpty()

    val primaryLabel: String
    val primaryAction: () -> Unit
    val secondaryLabel: String?
    val secondaryAction: (() -> Unit)?

    if (sourceError != null) {
        if (other != null && !both) {
            primaryLabel = "Try ${other.displayName}"
            primaryAction = { onSwitchList(other) }
            secondaryLabel = "Try again"
            secondaryAction = onRetrySource
        } else {
            primaryLabel = "Try again"
            primaryAction = onRetrySource
            secondaryLabel = if (both && other != null) "Try ${other.displayName} again" else null
            secondaryAction = if (both && other != null) {
                { onSwitchList(other) }
            } else {
                null
            }
        }
    } else {
        primaryLabel = "Try again"
        primaryAction = onRetryPlayback
        secondaryLabel = other?.let {
            if (both) "Try ${it.displayName} again" else "Try ${it.displayName}"
        }
        secondaryAction = other?.let { { onSwitchList(it) } }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.radialGradient(
                    listOf(TvColors.SurfaceElevated, TvColors.DeepInk, Color.Black),
                ),
            )
            .windowInsetsPadding(WindowInsets.safeDrawing),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 72.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Box(
                Modifier
                    .size(82.dp)
                    .clip(RoundedCornerShape(26.dp))
                    .background(TvColors.Danger.copy(alpha = 0.14f))
                    .border(1.dp, TvColors.Danger.copy(alpha = 0.45f), RoundedCornerShape(26.dp)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    Icons.Outlined.ErrorOutline,
                    contentDescription = null,
                    tint = TvColors.Danger,
                    modifier = Modifier.size(44.dp),
                )
            }
            Spacer(Modifier.height(22.dp))
            Text(
                text = title,
                style = MaterialTheme.typography.headlineLarge.copy(
                    fontSize = 32.sp,
                    lineHeight = 39.sp,
                    fontWeight = FontWeight.Bold,
                ),
                color = TvColors.Text,
                textAlign = TextAlign.Center,
            )
            Spacer(Modifier.height(12.dp))
            Text(
                text = message,
                style = MaterialTheme.typography.bodyLarge.copy(fontSize = 15.sp, lineHeight = 23.sp),
                color = TvColors.TextSecondary,
                textAlign = TextAlign.Center,
            )
            if (code.isNotBlank()) {
                Spacer(Modifier.height(14.dp))
                Box(
                    Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .background(Color.White.copy(alpha = 0.06f))
                        .border(1.dp, TvColors.Hairline, RoundedCornerShape(8.dp))
                        .padding(horizontal = 12.dp, vertical = 5.dp),
                ) {
                    Text(
                        text = "ERROR CODE  ·  $code",
                        style = MaterialTheme.typography.labelSmall.copy(letterSpacing = 1.1.sp),
                        color = TvColors.TextFaint,
                        textAlign = TextAlign.Center,
                    )
                }
            }
            Spacer(Modifier.height(30.dp))
            Row(
                horizontalArrangement = Arrangement.spacedBy(13.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (secondaryLabel != null && secondaryAction != null) {
                    TvActionButton(
                        label = secondaryLabel,
                        onClick = secondaryAction,
                        downFocusRequester = backFocus,
                    )
                }
                TvActionButton(
                    label = primaryLabel,
                    onClick = primaryAction,
                    primary = true,
                    focusRequester = focusRequester,
                    downFocusRequester = backFocus,
                )
                TvActionButton(
                    label = "Sources",
                    onClick = onOpenSource,
                    downFocusRequester = backFocus,
                )
            }
            Spacer(Modifier.height(14.dp))
            TvActionButton(
                label = "Back to browse",
                onClick = onBack,
                focusRequester = backFocus,
                upFocusRequester = focusRequester,
            )
        }
    }
}

/* ---------------------------------------------------------------------------------------------- */
/* Settings sheet                                                                                 */
/* ---------------------------------------------------------------------------------------------- */

private fun playerSheetHeader(menu: TvPlayerSheet?): Pair<String, String> = when (menu) {
    TvPlayerSheet.SOURCE -> "SERVER" to "Source"
    TvPlayerSheet.QUALITY -> "VIDEO" to "Quality"
    TvPlayerSheet.AUDIO -> "SOUND" to "Audio"
    TvPlayerSheet.SUBTITLES -> "CAPTIONS" to "Subtitles"
    TvPlayerSheet.SPEED -> "PLAYBACK" to "Speed"
    null -> "PLAYER" to "Playback settings"
}

@Composable
private fun PlayerSettingsSheet(
    initial: TvPlayerSheet,
    state: PlayerUiState,
    snapshot: PlaybackSnapshot,
    selectedQuality: Int?,
    sheetFocus: FocusRequester,
    onClose: () -> Unit,
    onSelectQuality: (Int?) -> Unit,
    onSelectAudio: (String) -> Unit,
    onSelectText: (String?) -> Unit,
    captionSize: CaptionSize,
    onSelectCaptionSize: (CaptionSize) -> Unit,
    onSelectSpeed: (Float) -> Unit,
    onSelectList: (SourceList) -> Unit,
) {
    var activeMenu by remember(initial) { mutableStateOf<TvPlayerSheet?>(initial) }
    val headerBackFocus = remember { FocusRequester() }
    val headerCloseFocus = remember { FocusRequester() }

    // Moving between the hub and a category re-attaches sheetFocus to the new first row.
    LaunchedEffect(activeMenu) {
        delay(80)
        runCatching { sheetFocus.requestFocus() }
    }

    val (overline, title) = playerSheetHeader(activeMenu)

    Column(
        modifier = Modifier
            .width(820.dp)
            .heightIn(max = 586.dp)
            .clip(RoundedCornerShape(24.dp))
            .background(
                Brush.verticalGradient(
                    listOf(TvColors.SurfaceElevated, TvColors.Surface),
                ),
            )
            .border(1.dp, TvColors.HairlineStrong, RoundedCornerShape(24.dp))
            .verticalScroll(rememberScrollState())
            .padding(start = 22.dp, end = 22.dp, top = 20.dp, bottom = 22.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (activeMenu != null) {
                PlayerGlassCircleButton(
                    icon = Icons.AutoMirrored.Filled.ArrowBack,
                    contentDescription = "Back to all settings",
                    onClick = { activeMenu = null },
                    size = 42.dp,
                    focusRequester = headerBackFocus,
                    rightFocusRequester = headerCloseFocus,
                    downFocusRequester = sheetFocus,
                )
                Spacer(Modifier.width(14.dp))
            } else {
                Box(
                    Modifier
                        .size(42.dp)
                        .clip(RoundedCornerShape(13.dp))
                        .background(TvColors.AccentSoft),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.Outlined.Settings,
                        contentDescription = null,
                        tint = TvColors.AccentBright,
                        modifier = Modifier.size(22.dp),
                    )
                }
                Spacer(Modifier.width(14.dp))
            }
            Column(Modifier.weight(1f)) {
                Text(
                    text = overline,
                    style = MaterialTheme.typography.labelSmall.copy(letterSpacing = 2.sp),
                    color = TvColors.AccentBright,
                    maxLines = 1,
                )
                Text(
                    text = title,
                    style = MaterialTheme.typography.headlineSmall.copy(
                        fontSize = 23.sp,
                        lineHeight = 29.sp,
                        fontWeight = FontWeight.Bold,
                    ),
                    color = TvColors.Text,
                    maxLines = 1,
                )
            }
            Spacer(Modifier.width(14.dp))
            PlayerGlassCircleButton(
                icon = Icons.Filled.Close,
                contentDescription = "Close settings",
                onClick = onClose,
                size = 42.dp,
                focusRequester = headerCloseFocus,
                leftFocusRequester = if (activeMenu != null) headerBackFocus else null,
                downFocusRequester = sheetFocus,
            )
        }

        Spacer(Modifier.height(16.dp))
        Box(
            Modifier
                .fillMaxWidth()
                .height(1.dp)
                .background(TvColors.HairlineStrong),
        )
        Spacer(Modifier.height(12.dp))

        when (activeMenu) {
            null -> PlayerSettingsHub(
                state = state,
                snapshot = snapshot,
                selectedQuality = selectedQuality,
                firstFocus = sheetFocus,
                onOpen = { activeMenu = it },
            )

            TvPlayerSheet.SOURCE -> PlayerSourcePage(
                state = state,
                firstFocus = sheetFocus,
                onSelectList = onSelectList,
            )

            TvPlayerSheet.QUALITY -> PlayerQualityPage(
                state = state,
                snapshot = snapshot,
                selectedQuality = selectedQuality,
                firstFocus = sheetFocus,
                onSelectQuality = onSelectQuality,
            )

            TvPlayerSheet.AUDIO -> PlayerAudioPage(
                snapshot = snapshot,
                firstFocus = sheetFocus,
                onSelectAudio = onSelectAudio,
            )

            TvPlayerSheet.SUBTITLES -> PlayerSubtitlesPage(
                snapshot = snapshot,
                captionSize = captionSize,
                sheetFocus = sheetFocus,
                onSelectCaptionSize = onSelectCaptionSize,
                onSelectText = onSelectText,
            )

            TvPlayerSheet.SPEED -> PlayerSpeedPage(
                snapshot = snapshot,
                firstFocus = sheetFocus,
                onSelectSpeed = onSelectSpeed,
            )
        }
    }
}

@Composable
private fun PlayerSettingsHub(
    state: PlayerUiState,
    snapshot: PlaybackSnapshot,
    selectedQuality: Int?,
    firstFocus: FocusRequester,
    onOpen: (TvPlayerSheet) -> Unit,
) {
    val activeHeight = snapshot.activeVideoHeight
    val selectedOption = snapshot.videoOptions.firstOrNull { it.height == selectedQuality }
    val qualityValue = when {
        selectedQuality != null -> selectedOption?.label ?: "${selectedQuality}p"
        !snapshot.activeVideoLabel.isNullOrBlank() -> "Auto · ${snapshot.activeVideoLabel}"
        activeHeight != null && activeHeight > 0 -> "Auto · ${activeHeight}p"
        else -> "Auto"
    }
    val audioTrack = snapshot.audioOptions.firstOrNull { it.id == snapshot.activeAudioId }
    val subtitleTrack = snapshot.textOptions.firstOrNull { it.id == snapshot.activeTextId }
    val source = state.activeSource ?: state.sourceList.takeIf { it != SourceList.AUTO }
    val speedValue = if (speedIsSelected(snapshot.speed, 1f)) {
        "Normal"
    } else {
        "${formatSpeedValue(snapshot.speed)}×"
    }

    PlayerHubRow(
        icon = Icons.Outlined.Layers,
        title = "Source",
        value = source?.displayName ?: "Auto",
        onClick = { onOpen(TvPlayerSheet.SOURCE) },
        focusRequester = firstFocus,
    )
    PlayerHubRow(
        icon = Icons.Outlined.HighQuality,
        title = "Quality",
        value = qualityValue,
        onClick = { onOpen(TvPlayerSheet.QUALITY) },
    )
    PlayerHubRow(
        icon = Icons.Outlined.Audiotrack,
        title = "Audio",
        value = audioTrack?.label ?: "Default",
        onClick = { onOpen(TvPlayerSheet.AUDIO) },
    )
    PlayerHubRow(
        icon = Icons.Outlined.Subtitles,
        title = "Subtitles",
        value = subtitleTrack?.label ?: "Off",
        onClick = { onOpen(TvPlayerSheet.SUBTITLES) },
    )
    PlayerHubRow(
        icon = Icons.Outlined.Speed,
        title = "Speed",
        value = speedValue,
        onClick = { onOpen(TvPlayerSheet.SPEED) },
    )
}

@Composable
private fun PlayerHubRow(
    icon: ImageVector,
    title: String,
    value: String,
    onClick: () -> Unit,
    focusRequester: FocusRequester? = null,
) {
    TvFocusable(
        onClick = onClick,
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp),
        shape = RoundedCornerShape(15.dp),
        focusRequester = focusRequester,
        scaleOnFocus = 1.015f,
        containerColor = Color.White.copy(alpha = 0.045f),
        focusedContainerColor = TvColors.Accent.copy(alpha = 0.17f),
        borderColor = TvColors.Hairline,
        focusBorderColor = TvColors.AccentBright,
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 15.dp, vertical = 13.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier
                    .size(38.dp)
                    .clip(RoundedCornerShape(11.dp))
                    .background(TvColors.AccentSoft),
                contentAlignment = Alignment.Center,
            ) {
                Icon(icon, contentDescription = null, tint = TvColors.AccentBright, modifier = Modifier.size(20.dp))
            }
            Spacer(Modifier.width(14.dp))
            Text(
                text = title,
                style = MaterialTheme.typography.titleMedium.copy(fontSize = 16.sp),
                color = TvColors.Text,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = value,
                style = MaterialTheme.typography.labelMedium.copy(fontSize = 13.sp),
                color = TvColors.TextMuted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 250.dp),
                textAlign = TextAlign.End,
            )
            Spacer(Modifier.width(8.dp))
            Icon(
                Icons.Filled.ChevronRight,
                contentDescription = null,
                tint = TvColors.TextFaint,
                modifier = Modifier.size(22.dp),
            )
        }
    }
}

@Composable
private fun PlayerSourcePage(
    state: PlayerUiState,
    firstFocus: FocusRequester,
    onSelectList: (SourceList) -> Unit,
) {
    val activeParent = state.activeSource
        ?: state.sourceList.takeIf { it != SourceList.AUTO }
    val parentSources = state.availableSources.filter { it != SourceList.AUTO }
    val playingSource = parentSources.firstOrNull { it == activeParent }

    PlayerSheetOption(
        title = SourceList.AUTO.displayName,
        subtitle = SourceList.AUTO.hint,
        selected = state.sourceList == SourceList.AUTO,
        onClick = { onSelectList(SourceList.AUTO) },
        focusRequester = firstFocus,
    )

    if (playingSource != null) {
        Spacer(Modifier.height(12.dp))
        PlayerSheetGroupHeader("Playing now")
        PlayerSheetStatusRow(
            title = playingSource.displayName,
            subtitle = playingSource.hint,
        )
        Spacer(Modifier.height(8.dp))
        PlayerSheetDivider()
    }

    Spacer(Modifier.height(10.dp))
    PlayerSheetGroupHeader("Other servers")
    parentSources
        .filter { it != activeParent }
        .forEach { source ->
            PlayerSheetOption(
                title = source.displayName,
                subtitle = source.hint,
                selected = false,
                onClick = { onSelectList(source) },
            )
        }
}

@Composable
private fun PlayerQualityPage(
    state: PlayerUiState,
    snapshot: PlaybackSnapshot,
    selectedQuality: Int?,
    firstFocus: FocusRequester,
    onSelectQuality: (Int?) -> Unit,
) {
    val activeQualityLabel = snapshot.activeVideoLabel?.takeIf { it.isNotBlank() }
        ?: snapshot.activeVideoHeight?.takeIf { it > 0 }?.let { "${it}p" }

    PlayerSheetOption(
        title = "Auto",
        subtitle = if (selectedQuality == null && activeQualityLabel != null) {
            "Playing $activeQualityLabel"
        } else {
            "Best available quality"
        },
        selected = selectedQuality == null,
        onClick = { onSelectQuality(null) },
        focusRequester = firstFocus,
    )

    val variants = state.stream?.allVariants
        ?.filter { it.type == "mp4" && it.quality > 0 }
        ?.distinctBy { it.quality }
        ?: emptyList()
    if (variants.isNotEmpty()) {
        Spacer(Modifier.height(12.dp))
        PlayerSheetGroupHeader("Stream variants")
        variants.forEach { variant ->
            PlayerSheetOption(
                title = variant.label,
                subtitle = "Direct stream",
                selected = selectedQuality == variant.quality,
                onClick = { onSelectQuality(variant.quality) },
            )
        }
    }

    val tracks = snapshot.videoOptions.filter { it.height != null }
    if (tracks.isNotEmpty()) {
        Spacer(Modifier.height(12.dp))
        PlayerSheetGroupHeader("Player tracks")
        tracks.forEach { option ->
            PlayerSheetOption(
                title = option.label,
                subtitle = "Adaptive video track",
                selected = selectedQuality == option.height,
                onClick = { onSelectQuality(option.height) },
            )
        }
    }
}

@Composable
private fun PlayerAudioPage(
    snapshot: PlaybackSnapshot,
    firstFocus: FocusRequester,
    onSelectAudio: (String) -> Unit,
) {
    if (snapshot.audioOptions.isEmpty()) {
        PlayerSheetOption(
            title = "Default audio",
            subtitle = "Only one track is available",
            selected = true,
            onClick = {},
            focusRequester = firstFocus,
        )
    } else {
        snapshot.audioOptions.forEachIndexed { index, track ->
            PlayerSheetOption(
                title = track.label,
                subtitle = track.language?.uppercase().orEmpty(),
                selected = track.id == snapshot.activeAudioId,
                onClick = { onSelectAudio(track.id) },
                focusRequester = if (index == 0) firstFocus else null,
            )
        }
    }
}

@Composable
private fun PlayerSubtitlesPage(
    snapshot: PlaybackSnapshot,
    captionSize: CaptionSize,
    sheetFocus: FocusRequester,
    onSelectCaptionSize: (CaptionSize) -> Unit,
    onSelectText: (String?) -> Unit,
) {
    PlayerSheetGroupHeader("Caption size")
    CaptionSize.values().forEachIndexed { index, size ->
        PlayerSheetOption(
            title = size.label,
            subtitle = "",
            selected = captionSize == size,
            onClick = { onSelectCaptionSize(size) },
            // The first focusable row owns the sheet's initial focus requester.
            focusRequester = if (index == 0) sheetFocus else null,
        )
    }

    Spacer(Modifier.height(10.dp))
    PlayerSheetDivider()
    Spacer(Modifier.height(10.dp))
    PlayerSheetGroupHeader("Tracks")

    PlayerSheetOption(
        title = "Off",
        subtitle = "Hide subtitles",
        selected = snapshot.activeTextId == null,
        onClick = { onSelectText(null) },
    )

    if (snapshot.textOptions.isEmpty()) {
        Text(
            text = "No subtitle tracks are available for this stream.",
            style = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp),
            color = TvColors.TextMuted,
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 12.dp),
        )
    } else {
        snapshot.textOptions.forEach { track ->
            PlayerSheetOption(
                title = track.label,
                subtitle = track.language?.uppercase().orEmpty(),
                selected = track.id == snapshot.activeTextId,
                onClick = { onSelectText(track.id) },
            )
        }
    }
}

@Composable
private fun PlayerSpeedPage(
    snapshot: PlaybackSnapshot,
    firstFocus: FocusRequester,
    onSelectSpeed: (Float) -> Unit,
) {
    PlayerSheetGroupHeader("Playback speed")
    PlayerSpeedOptions.forEachIndexed { index, speed ->
        val isNormal = speedIsSelected(speed, 1f)
        PlayerSheetOption(
            title = if (isNormal) "Normal" else "${formatSpeedValue(speed)}× speed",
            subtitle = when {
                speed < 1f -> "Slower playback"
                speed > 1f -> "Faster playback"
                else -> "Default speed"
            },
            selected = speedIsSelected(snapshot.speed, speed),
            onClick = { onSelectSpeed(speed) },
            focusRequester = if (index == 0) firstFocus else null,
        )
    }
}

@Composable
private fun PlayerSheetGroupHeader(text: String) {
    Text(
        text = text.uppercase(),
        style = MaterialTheme.typography.labelSmall.copy(
            fontSize = 10.5.sp,
            letterSpacing = 1.5.sp,
        ),
        color = TvColors.AccentBright,
        modifier = Modifier.padding(start = 12.dp, end = 12.dp, top = 4.dp, bottom = 6.dp),
    )
}

@Composable
private fun PlayerSheetDivider() {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 8.dp)
            .height(1.dp)
            .background(TvColors.HairlineStrong),
    )
}

/** Non-focusable status row for the currently playing source. */
@Composable
private fun PlayerSheetStatusRow(
    title: String,
    subtitle: String,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 13.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyLarge.copy(fontSize = 15.sp),
                color = TvColors.Text,
                fontWeight = FontWeight.SemiBold,
            )
            if (subtitle.isNotBlank()) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.labelSmall.copy(fontSize = 11.5.sp),
                    color = TvColors.TextMuted,
                )
            }
        }
        Box(
            Modifier
                .clip(RoundedCornerShape(999.dp))
                .background(TvColors.Success.copy(alpha = 0.16f))
                .padding(horizontal = 10.dp, vertical = 4.dp),
        ) {
            Text(
                "PLAYING",
                style = MaterialTheme.typography.labelSmall.copy(letterSpacing = 1.2.sp),
                color = TvColors.Success,
            )
        }
    }
}

@Composable
private fun PlayerSheetOption(
    title: String,
    subtitle: String,
    selected: Boolean,
    onClick: () -> Unit,
    focusRequester: FocusRequester? = null,
) {
    TvFocusable(
        onClick = onClick,
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 3.dp),
        shape = RoundedCornerShape(14.dp),
        focusRequester = focusRequester,
        scaleOnFocus = 1.012f,
        containerColor = if (selected) TvColors.Accent.copy(alpha = 0.12f) else Color.Transparent,
        focusedContainerColor = TvColors.Accent.copy(alpha = 0.20f),
        borderColor = if (selected) TvColors.Accent.copy(alpha = 0.30f) else Color.Transparent,
        focusBorderColor = TvColors.AccentBright,
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.bodyLarge.copy(fontSize = 15.5.sp),
                    color = TvColors.Text,
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (subtitle.isNotBlank()) {
                    Text(
                        text = subtitle,
                        style = MaterialTheme.typography.labelSmall.copy(fontSize = 11.5.sp),
                        color = TvColors.TextMuted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (selected) {
                Spacer(Modifier.width(10.dp))
                Box(
                    Modifier
                        .size(26.dp)
                        .clip(CircleShape)
                        .background(TvColors.Accent),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.Filled.Check,
                        contentDescription = "Selected",
                        tint = Color.White,
                        modifier = Modifier.size(17.dp),
                    )
                }
            }
        }
    }
}

/* ---------------------------------------------------------------------------------------------- */
/* Helpers                                                                                        */
/* ---------------------------------------------------------------------------------------------- */

private fun Context.findActivity(): Activity? {
    var current = this
    while (current is ContextWrapper) {
        if (current is Activity) return current
        current = current.baseContext
    }
    return current as? Activity
}
