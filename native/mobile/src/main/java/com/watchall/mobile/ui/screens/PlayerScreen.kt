package com.watchall.mobile.ui.screens

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.media.AudioManager
import android.content.pm.ActivityInfo
import android.webkit.WebView
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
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
import androidx.compose.material.icons.automirrored.filled.VolumeUp
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Forward10
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Replay10
import androidx.compose.material.icons.filled.SkipNext
import androidx.compose.material.icons.outlined.Audiotrack
import androidx.compose.material.icons.outlined.Bolt
import androidx.compose.material.icons.outlined.Brightness6
import androidx.compose.material.icons.outlined.Dns
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.FitScreen
import androidx.compose.material.icons.outlined.HighQuality
import androidx.compose.material.icons.outlined.Speed
import androidx.compose.material.icons.outlined.Subtitles
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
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
import com.watchall.core.playback.PlaybackController
import com.watchall.core.playback.PlaybackSnapshot
import com.watchall.core.playback.applyCaptionBottomPadding
import com.watchall.core.playback.applyCaptionSize
import com.watchall.core.vm.PlayerUiState
import com.watchall.core.vm.PlayerViewModel
import com.watchall.mobile.ui.components.BrandLockup
import com.watchall.mobile.ui.components.RemoteImage
import com.watchall.mobile.ui.components.WatchLoaderMark
import com.watchall.mobile.ui.theme.WatchColors
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.roundToInt

private enum class PlayerSheet {
    SOURCE,
    QUALITY,
    AUDIO,
    SUBTITLES,
    SPEED,
}

private val SPEED_OPTIONS = listOf(
    0.5f to "0.5×",
    0.75f to "0.75×",
    1f to "1×",
    1.25f to "1.25×",
    1.5f to "1.5×",
    2f to "2×",
)

private fun speedValueLabel(speed: Float): String =
    SPEED_OPTIONS.firstOrNull { abs(it.first - speed) < 0.01f }?.second ?: "${speed}×"

private fun qualitySummary(
    state: PlayerUiState,
    snapshot: PlaybackSnapshot,
    selectedQuality: Int?,
): String {
    val activeHeight = snapshot.activeVideoHeight
    val selectedOption = snapshot.videoOptions.firstOrNull { it.height == selectedQuality }
    return when {
        selectedQuality != null -> selectedOption?.label ?: "${selectedQuality}p"
        !snapshot.activeVideoLabel.isNullOrBlank() -> "Auto · ${snapshot.activeVideoLabel}"
        activeHeight != null && activeHeight > 0 -> "Auto · ${activeHeight}p"
        else -> "Auto"
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@SuppressLint("UnsafeOptInUsageError")
@Composable
fun PlayerScreen(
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
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    var controlsVisible by remember { mutableStateOf(true) }
    var sheet by remember { mutableStateOf<PlayerSheet?>(null) }
    var selectedQuality by remember { mutableStateOf<Int?>(null) }
    var scrubbing by remember { mutableStateOf(false) }
    var scrubPosition by remember { mutableLongStateOf(0L) }
    var resizeMode by remember { mutableStateOf(AspectRatioFrameLayout.RESIZE_MODE_FIT) }

    val audioManager = remember(context) {
        context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    }
    val scope = rememberCoroutineScope()
    var brightness by remember { mutableFloatStateOf(0.5f) }
    var volume by remember {
        mutableFloatStateOf(
            audioManager.getStreamVolume(AudioManager.STREAM_MUSIC).toFloat() /
                audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1).toFloat(),
        )
    }
    var gestureLabel by remember { mutableStateOf<String?>(null) }
    var gestureJob by remember { mutableStateOf<Job?>(null) }

    val density = LocalDensity.current
    val captionPreferences = remember(context) { CaptionPreferences(context) }
    var captionSize by remember { mutableStateOf(captionPreferences.load()) }
    var controlsPanelHeightPx by remember { mutableIntStateOf(0) }
    val captionLiftTarget = if (controlsVisible) {
        with(density) { controlsPanelHeightPx.toDp() } +
            (CaptionLayout.CONTROLS_GAP_DP - CaptionLayout.BASE_BOTTOM_DP).dp
    } else {
        0.dp
    }
    val captionLift by animateDpAsState(
        targetValue = captionLiftTarget.coerceAtLeast(0.dp),
        animationSpec = tween(
            durationMillis = CaptionLayout.ANIMATION_DURATION_MS,
            easing = CubicBezierEasing(0.2f, 0.7f, 0.2f, 1f),
        ),
        label = "caption-lift",
    )
    val captionLiftPx = with(density) { captionLift.toPx() }

    fun exitPlayer() {
        viewModel.saveProgressAtExit(controller.currentPositionMs(), snapshot.durationMs)
        onBack()
    }

    fun cycleResize() {
        resizeMode = when (resizeMode) {
            AspectRatioFrameLayout.RESIZE_MODE_FIT -> AspectRatioFrameLayout.RESIZE_MODE_FILL
            AspectRatioFrameLayout.RESIZE_MODE_FILL -> AspectRatioFrameLayout.RESIZE_MODE_ZOOM
            AspectRatioFrameLayout.RESIZE_MODE_ZOOM -> AspectRatioFrameLayout.RESIZE_MODE_FIT
            else -> AspectRatioFrameLayout.RESIZE_MODE_FIT
        }
    }

    val resizeLabel = when (resizeMode) {
        AspectRatioFrameLayout.RESIZE_MODE_FIT -> "Fit"
        AspectRatioFrameLayout.RESIZE_MODE_FILL -> "Crop"
        AspectRatioFrameLayout.RESIZE_MODE_ZOOM -> "Zoom"
        else -> "Fit"
    }

    BackHandler(enabled = sheet == null) { exitPlayer() }

    DisposableEffect(activity) {
        val previousOrientation = activity?.requestedOrientation
        if (activity != null) {
            activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            WindowCompat.getInsetsController(activity.window, activity.window.decorView).apply {
                systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                hide(WindowInsetsCompat.Type.systemBars())
            }
        }
        onDispose {
            viewModel.saveProgressAtExit(
                controller.currentPositionMs(),
                controller.snapshot.value.durationMs,
            )
            controller.release()
            if (activity != null) {
                activity.requestedOrientation =
                    previousOrientation ?: ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                WindowCompat.getInsetsController(activity.window, activity.window.decorView)
                    .show(WindowInsetsCompat.Type.systemBars())
            }
        }
    }

    LaunchedEffect(state.loadToken, state.stream?.activeVariant?.playbackUrl) {
        val stream = state.stream ?: return@LaunchedEffect
        if (stream.type == "embed") return@LaunchedEffect
        controller.load(
            stream = stream,
            startPositionMs = state.startPositionMs,
            title = viewModel.request.title,
            preferredAudioLanguage = viewModel.request.originalLanguage,
        )
    }

    LaunchedEffect(state.loading) {
        if (state.loading) controller.pause()
    }

    LaunchedEffect(state.stream?.activeVariant?.playbackUrl) {
        if (state.stream == null) return@LaunchedEffect
        while (isActive) {
            // Fifteen seconds keeps resume points fresh without rewriting the
            // stored list every few seconds on slow hardware.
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
        controlsVisible = true
        snackbarHost.showSnackbar(notice.text)
        viewModel.clearNotice()
    }

    LaunchedEffect(controlsVisible, snapshot.isPlaying, sheet, scrubbing) {
        if (controlsVisible && snapshot.isPlaying && sheet == null && !scrubbing) {
            delay(4_200)
            controlsVisible = false
        }
    }

    // Reveal the transport (and the Next Episode action) when playback ends,
    // even if the chrome had auto-hidden during the final seconds.
    LaunchedEffect(snapshot.isEnded) {
        if (snapshot.isEnded) controlsVisible = true
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black),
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
                        resizeMode = resizeMode
                        setShowBuffering(PlayerView.SHOW_BUFFERING_NEVER)
                        keepScreenOn = true
                        subtitleView?.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
                            subtitleView?.applyCaptionBottomPadding()
                        }
                    }
                },
                update = { view ->
                    view.resizeMode = resizeMode
                    view.subtitleView?.let { captionView ->
                        captionView.applyCaptionSize(captionSize)
                        captionView.translationY = -captionLiftPx
                    }
                },
                modifier = Modifier.fillMaxSize(),
            )
        }

        if (state.stream != null && !state.hasError) {
            // Brightness (left half) / volume (right half) vertical drag.
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .pointerInput(Unit) {
                        val h = size.height.toFloat().coerceAtLeast(1f)
                        val w = size.width.toFloat().coerceAtLeast(1f)
                        var dragStartX = 0f
                        var totalDrag = 0f
                        var dragStartBrightness = brightness
                        var dragStartVolume = volume
                        detectVerticalDragGestures(
                            onDragStart = { offset ->
                                dragStartX = offset.x
                                totalDrag = 0f
                                dragStartBrightness = brightness
                                dragStartVolume = volume
                            },
                            onVerticalDrag = { _, dragAmount ->
                                totalDrag += dragAmount
                                val delta = -totalDrag / h
                                if (dragStartX < w / 2f) {
                                    val next = (dragStartBrightness + delta).coerceIn(0.1f, 1f)
                                    brightness = next
                                    activity?.window?.let { window ->
                                        val attrs = window.attributes
                                        attrs.screenBrightness = next
                                        window.attributes = attrs
                                    }
                                    gestureLabel = "Brightness ${(next * 100).toInt()}%"
                                } else {
                                    val maxVol = audioManager
                                        .getStreamMaxVolume(AudioManager.STREAM_MUSIC)
                                        .coerceAtLeast(1)
                                    val nextVol = ((dragStartVolume + delta) * maxVol)
                                        .toInt()
                                        .coerceIn(0, maxVol)
                                    audioManager.setStreamVolume(
                                        AudioManager.STREAM_MUSIC,
                                        nextVol,
                                        0,
                                    )
                                    volume = nextVol.toFloat() / maxVol
                                    gestureLabel = "Volume ${(volume * 100).toInt()}%"
                                }
                                gestureJob?.cancel()
                                gestureJob = scope.launch {
                                    delay(900)
                                    gestureLabel = null
                                }
                            },
                        )
                    }
                    .pointerInput(Unit) {
                        detectTapGestures { controlsVisible = !controlsVisible }
                    },
            )

            AnimatedVisibility(
                visible = controlsVisible,
                enter = fadeIn(tween(280)),
                exit = fadeOut(tween(180)),
                modifier = Modifier.fillMaxSize(),
            ) {
                CinematicScrim()
            }

            AnimatedVisibility(
                visible = controlsVisible,
                enter = fadeIn(tween(260)) +
                    slideInVertically(tween(300, easing = CubicBezierEasing(0.2f, 0.8f, 0.2f, 1f))) {
                        -it / 2
                    },
                exit = fadeOut(tween(160)) + slideOutVertically(tween(200)) { -it / 2 },
                modifier = Modifier.align(Alignment.TopCenter),
            ) {
                PlayerTopBar(
                    request = viewModel.request,
                    state = state,
                    onBack = { exitPlayer() },
                    onOpenSource = { sheet = PlayerSheet.SOURCE },
                )
            }

            AnimatedVisibility(
                visible = controlsVisible,
                enter = fadeIn(tween(240)),
                exit = fadeOut(tween(150)),
                modifier = Modifier.align(Alignment.Center),
            ) {
                CenterTransport(
                    isPlaying = snapshot.isPlaying,
                    isEnded = snapshot.isEnded,
                    showNext = snapshot.isEnded && state.nextEpisode != null,
                    onTogglePlay = {
                        controlsVisible = true
                        controller.togglePlay()
                    },
                    onRewind = {
                        controlsVisible = true
                        controller.seekBy(-10_000)
                    },
                    onForward = {
                        controlsVisible = true
                        controller.seekBy(10_000)
                    },
                    onNext = {
                        viewModel.nextEpisodeRequest()?.let(onNextEpisode)
                    },
                )
            }

            AnimatedVisibility(
                visible = controlsVisible,
                enter = fadeIn(tween(260)) +
                    slideInVertically(tween(320, easing = CubicBezierEasing(0.2f, 0.8f, 0.2f, 1f))) {
                        it / 2
                    },
                exit = fadeOut(tween(160)) + slideOutVertically(tween(200)) { it / 2 },
                modifier = Modifier.align(Alignment.BottomCenter),
            ) {
                PlayerBottomBar(
                    modifier = Modifier.onSizeChanged { controlsPanelHeightPx = it.height },
                    state = state,
                    snapshot = snapshot,
                    selectedQuality = selectedQuality,
                    resizeLabel = resizeLabel,
                    speed = snapshot.speed,
                    scrubbing = scrubbing,
                    scrubPosition = scrubPosition,
                    onScrubStart = {
                        scrubbing = true
                        scrubPosition = snapshot.positionMs
                        controlsVisible = true
                    },
                    onScrub = { scrubPosition = it },
                    onScrubFinished = {
                        controller.seekTo(scrubPosition)
                        scrubbing = false
                        controlsVisible = true
                    },
                    onOpenSource = {
                        controlsVisible = true
                        sheet = PlayerSheet.SOURCE
                    },
                    onOpenSubtitles = { sheet = PlayerSheet.SUBTITLES },
                    onOpenAudio = { sheet = PlayerSheet.AUDIO },
                    onOpenQuality = { sheet = PlayerSheet.QUALITY },
                    onOpenSpeed = { sheet = PlayerSheet.SPEED },
                    onCycleResize = { cycleResize() },
                )
            }

            gestureLabel?.let { label ->
                GestureHud(
                    label = label,
                    modifier = Modifier.align(Alignment.Center),
                )
            }

            if (snapshot.isBuffering && !state.loading) {
                Box(
                    modifier = Modifier
                        .align(Alignment.Center)
                        .size(84.dp)
                        .clip(CircleShape)
                        .background(Color.Black.copy(alpha = 0.32f)),
                    contentAlignment = Alignment.Center,
                ) {
                    WatchLoaderMark(size = 52.dp)
                }
            }
        }

        if (state.loading) {
            PlayerLoadingOverlay(state = state, request = viewModel.request)
        }

        if (state.hasError) {
            PlayerErrorOverlay(
                state = state,
                onRetrySource = viewModel::retrySource,
                onRetryPlayback = viewModel::retryPlayback,
                onOtherSource = viewModel::tryOtherSource,
                onSwitchList = viewModel::switchList,
                onOpenSource = { sheet = PlayerSheet.SOURCE },
                onBack = { exitPlayer() },
            )
        }

        SnackbarHost(
            hostState = snackbarHost,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .windowInsetsPadding(WindowInsets.navigationBars)
                .padding(bottom = 118.dp),
        ) { data ->
            Snackbar(
                snackbarData = data,
                containerColor = WatchColors.GlassStrong,
                contentColor = Color.White,
                actionColor = WatchColors.AccentBright,
                shape = RoundedCornerShape(14.dp),
            )
        }
    }

    sheet?.let { activeSheet ->
        ModalBottomSheet(
            onDismissRequest = {
                sheet = null
                controlsVisible = true
            },
            sheetState = sheetState,
            containerColor = WatchColors.Surface,
            contentColor = WatchColors.Text,
            shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
            dragHandle = {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 12.dp, bottom = 2.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Box(
                        modifier = Modifier
                            .width(42.dp)
                            .height(5.dp)
                            .clip(CircleShape)
                            .background(WatchColors.HairlineStrong),
                    )
                }
            },
        ) {
            PlayerSheetPanel(
                sheet = activeSheet,
                state = state,
                snapshot = snapshot,
                selectedQuality = selectedQuality,
                captionSize = captionSize,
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
                onSelectCaptionSize = { size ->
                    captionSize = size
                    captionPreferences.save(size)
                },
                onSelectSpeed = { controller.setSpeed(it) },
                onSelectList = { list ->
                    viewModel.rememberPosition(controller.snapshot.value.positionMs)
                    viewModel.switchList(list)
                    sheet = null
                },
                onSelectServer = { name ->
                    viewModel.rememberPosition(controller.snapshot.value.positionMs)
                    viewModel.selectServer(name)
                    sheet = null
                },
                onDismiss = {
                    sheet = null
                    controlsVisible = true
                },
            )
        }
    }
}

/* ------------------------------------------------------------------ */
/* Cinematic chrome                                                    */
/* ------------------------------------------------------------------ */

@Composable
private fun CinematicScrim() {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    0f to Color.Black.copy(alpha = 0.72f),
                    0.20f to Color.Black.copy(alpha = 0.28f),
                    0.46f to Color.Transparent,
                    0.70f to Color.Transparent,
                    1f to Color.Black.copy(alpha = 0.88f),
                ),
            ),
    )
}

@Composable
private fun PlayerTopBar(
    request: PlayerRequest,
    state: PlayerUiState,
    onBack: () -> Unit,
    onOpenSource: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .windowInsetsPadding(
                WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top),
            )
            .padding(start = 14.dp, end = 16.dp, top = 10.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        GlassCircleButton(
            icon = Icons.AutoMirrored.Filled.ArrowBack,
            contentDescription = "Back",
            onClick = onBack,
            size = 42.dp,
            iconSize = 22.dp,
        )
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(
                text = request.title,
                style = MaterialTheme.typography.titleMedium,
                fontSize = 17.sp,
                color = Color.White,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = request.subtitle,
                style = MaterialTheme.typography.labelMedium,
                fontSize = 12.sp,
                color = WatchColors.TextSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Spacer(Modifier.width(10.dp))
        SourcePill(
            name = state.activeSourceName ?: state.sourceList.displayName,
            onClick = onOpenSource,
        )
    }
}

@Composable
private fun SourcePill(name: String, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .height(40.dp)
            .clip(CircleShape)
            .background(WatchColors.Glass)
            .border(1.dp, WatchColors.HairlineStrong, CircleShape)
            .clickable(onClick = onClick)
            .padding(horizontal = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = Icons.Outlined.Dns,
            contentDescription = null,
            tint = WatchColors.AccentBright,
            modifier = Modifier.size(16.dp),
        )
        Spacer(Modifier.width(7.dp))
        Text(
            text = name,
            style = MaterialTheme.typography.labelMedium,
            color = Color.White,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.widthIn(max = 150.dp),
        )
    }
}

@Composable
private fun CenterTransport(
    isPlaying: Boolean,
    isEnded: Boolean,
    showNext: Boolean,
    onTogglePlay: () -> Unit,
    onRewind: () -> Unit,
    onForward: () -> Unit,
    onNext: () -> Unit,
) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Row(
            horizontalArrangement = Arrangement.Center,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            GlassCircleButton(
                icon = Icons.Filled.Replay10,
                contentDescription = "Rewind 10 seconds",
                onClick = onRewind,
                size = 56.dp,
                iconSize = 28.dp,
            )
            Spacer(Modifier.width(28.dp))
            GlassCircleButton(
                icon = if (isPlaying) Icons.Filled.Pause else Icons.Filled.PlayArrow,
                contentDescription = if (isPlaying) {
                    "Pause"
                } else if (isEnded) {
                    "Replay"
                } else {
                    "Play"
                },
                onClick = onTogglePlay,
                size = 72.dp,
                iconSize = 38.dp,
                primary = true,
            )
            Spacer(Modifier.width(28.dp))
            GlassCircleButton(
                icon = Icons.Filled.Forward10,
                contentDescription = "Forward 10 seconds",
                onClick = onForward,
                size = 56.dp,
                iconSize = 28.dp,
            )
        }

        if (showNext) {
            Spacer(Modifier.height(22.dp))
            NextEpisodeButton(onClick = onNext)
        }
    }
}

@Composable
private fun NextEpisodeButton(onClick: () -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed) 0.96f else 1f,
        animationSpec = tween(150),
        label = "next-scale",
    )
    Row(
        modifier = Modifier
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .height(48.dp)
            .clip(RoundedCornerShape(24.dp))
            .background(Color.White)
            .clickable(
                interactionSource = interaction,
                indication = null,
                onClick = onClick,
            )
            .padding(horizontal = 24.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = Icons.Filled.SkipNext,
            contentDescription = null,
            tint = Color.Black,
            modifier = Modifier.size(22.dp),
        )
        Spacer(Modifier.width(8.dp))
        Text(
            text = "Next Episode",
            color = Color.Black,
            fontWeight = FontWeight.Bold,
            style = MaterialTheme.typography.labelLarge,
        )
    }
}

@Composable
private fun GlassCircleButton(
    icon: ImageVector,
    contentDescription: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    size: androidx.compose.ui.unit.Dp = 52.dp,
    iconSize: androidx.compose.ui.unit.Dp = 26.dp,
    primary: Boolean = false,
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed) 0.9f else 1f,
        animationSpec = tween(150),
        label = "glass-scale",
    )
    Box(
        modifier = modifier
            .size(size)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .then(
                if (primary) {
                    Modifier.shadow(18.dp, CircleShape)
                } else {
                    Modifier
                },
            )
            .clip(CircleShape)
            .then(
                if (primary) {
                    Modifier.background(
                        Brush.linearGradient(
                            listOf(WatchColors.Accent, WatchColors.AccentBright),
                        ),
                    )
                } else {
                    Modifier.background(Color.White.copy(alpha = 0.10f))
                },
            )
            .then(
                if (primary) {
                    Modifier
                } else {
                    Modifier.border(1.dp, Color.White.copy(alpha = 0.16f), CircleShape)
                },
            )
            .clickable(
                interactionSource = interaction,
                indication = null,
                onClick = onClick,
            ),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            imageVector = icon,
            contentDescription = contentDescription,
            tint = Color.White,
            modifier = Modifier.size(iconSize),
        )
    }
}

/* ------------------------------------------------------------------ */
/* Bottom timeline + action row                                        */
/* ------------------------------------------------------------------ */

@Composable
private fun PlayerBottomBar(
    modifier: Modifier = Modifier,
    state: PlayerUiState,
    snapshot: PlaybackSnapshot,
    selectedQuality: Int?,
    resizeLabel: String,
    speed: Float,
    scrubbing: Boolean,
    scrubPosition: Long,
    onScrubStart: () -> Unit,
    onScrub: (Long) -> Unit,
    onScrubFinished: () -> Unit,
    onOpenSource: () -> Unit,
    onOpenSubtitles: () -> Unit,
    onOpenAudio: () -> Unit,
    onOpenQuality: () -> Unit,
    onOpenSpeed: () -> Unit,
    onCycleResize: () -> Unit,
) {
    val duration = snapshot.durationMs.coerceAtLeast(1L)
    val displayedPosition = if (scrubbing) scrubPosition else snapshot.positionMs
    val clampedPosition = displayedPosition.coerceIn(0L, duration)
    val buffered = snapshot.bufferedMs.coerceIn(0L, duration)

    val subtitlesActive = snapshot.activeTextId != null
    val qualityActive = selectedQuality != null
    val speedActive = abs(speed - 1f) > 0.01f
    val fitActive = resizeLabel != "Fit"
    val sourceActive = state.sourceList != SourceList.AUTO

    Column(
        modifier = modifier
            .fillMaxWidth()
            .windowInsetsPadding(
                WindowInsets.safeDrawing.only(
                    WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom,
                ),
            )
            .padding(start = 18.dp, end = 18.dp, top = 2.dp, bottom = 10.dp),
    ) {
        PlayerTimeline(
            positionMs = clampedPosition,
            durationMs = duration,
            bufferedMs = buffered,
            scrubbing = scrubbing,
            onScrubStart = onScrubStart,
            onScrub = onScrub,
            onScrubFinished = onScrubFinished,
        )

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 1.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = Formatters.time(clampedPosition),
                style = MaterialTheme.typography.labelMedium,
                fontSize = 12.sp,
                color = Color.White,
            )
            Spacer(Modifier.weight(1f))
            Text(
                text = "−${Formatters.time((duration - clampedPosition).coerceAtLeast(0L))}",
                style = MaterialTheme.typography.labelMedium,
                fontSize = 12.sp,
                color = WatchColors.TextSecondary,
            )
            Spacer(Modifier.width(10.dp))
            Text(
                text = Formatters.time(snapshot.durationMs),
                style = MaterialTheme.typography.labelMedium,
                fontSize = 12.sp,
                color = WatchColors.TextFaint,
            )
        }

        Spacer(Modifier.height(9.dp))

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ActionPill(
                icon = Icons.Outlined.Dns,
                label = "Source",
                onClick = onOpenSource,
                active = sourceActive,
            )
            ActionPill(
                icon = Icons.Outlined.Subtitles,
                label = "Subtitles",
                onClick = onOpenSubtitles,
                active = subtitlesActive,
            )
            ActionPill(
                icon = Icons.Outlined.Audiotrack,
                label = "Audio",
                onClick = onOpenAudio,
            )
            ActionPill(
                icon = Icons.Outlined.HighQuality,
                label = "Quality",
                onClick = onOpenQuality,
                active = qualityActive,
            )
            ActionPill(
                icon = Icons.Outlined.Speed,
                label = if (speedActive) speedValueLabel(speed) else "Speed",
                onClick = onOpenSpeed,
                active = speedActive,
            )
            ActionPill(
                icon = Icons.Outlined.FitScreen,
                label = resizeLabel,
                onClick = onCycleResize,
                active = fitActive,
            )
        }
    }
}

@Composable
private fun PlayerTimeline(
    positionMs: Long,
    durationMs: Long,
    bufferedMs: Long,
    scrubbing: Boolean,
    onScrubStart: () -> Unit,
    onScrub: (Long) -> Unit,
    onScrubFinished: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val density = LocalDensity.current
    val thumbSize by animateDpAsState(
        targetValue = if (scrubbing) 18.dp else 14.dp,
        animationSpec = tween(160),
        label = "timeline-thumb",
    )
    val trackHeight by animateDpAsState(
        targetValue = if (scrubbing) 6.dp else 4.dp,
        animationSpec = tween(160),
        label = "timeline-track",
    )
    var widthPx by remember { mutableIntStateOf(0) }

    // Always invoke the latest callbacks from the long-lived gesture detector.
    val latestStart by rememberUpdatedState(onScrubStart)
    val latestScrub by rememberUpdatedState(onScrub)
    val latestFinished by rememberUpdatedState(onScrubFinished)

    val playedFraction = (positionMs.toFloat() / durationMs.toFloat()).coerceIn(0f, 1f)
    val bufferedFraction = (bufferedMs.toFloat() / durationMs.toFloat()).coerceIn(0f, 1f)
    val thumbPx = with(density) { thumbSize.toPx() }

    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(30.dp)
            .onSizeChanged { widthPx = it.width }
            .pointerInput(durationMs) {
                val total = durationMs.coerceAtLeast(1L)
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    val trackWidth = size.width.toFloat().coerceAtLeast(1f)
                    fun xToMs(x: Float): Long =
                        ((x / trackWidth).coerceIn(0f, 1f) * total).toLong()

                    latestStart()
                    latestScrub(xToMs(down.position.x))
                    down.consume()

                    try {
                        while (true) {
                            val event = awaitPointerEvent()
                            val change = event.changes.firstOrNull() ?: continue
                            latestScrub(xToMs(change.position.x))
                            change.consume()
                            if (!change.pressed) break
                        }
                    } finally {
                        // Always commit/reset scrub state even if the gesture is cancelled.
                        latestFinished()
                    }
                }
            },
        contentAlignment = Alignment.CenterStart,
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(trackHeight)
                .clip(CircleShape)
                .background(Color.White.copy(alpha = 0.18f)),
        )
        Box(
            modifier = Modifier
                .fillMaxWidth(bufferedFraction)
                .height(trackHeight)
                .clip(CircleShape)
                .background(Color.White.copy(alpha = 0.30f)),
        )
        Box(
            modifier = Modifier
                .fillMaxWidth(playedFraction)
                .height(trackHeight)
                .clip(CircleShape)
                .background(
                    Brush.horizontalGradient(
                        listOf(WatchColors.Accent, WatchColors.AccentBright),
                    ),
                ),
        )
        Box(
            modifier = Modifier
                .offset {
                    IntOffset(
                        x = (playedFraction * widthPx.toFloat() - thumbPx / 2f).roundToInt(),
                        y = 0,
                    )
                }
                .size(thumbSize)
                .shadow(8.dp, CircleShape)
                .clip(CircleShape)
                .background(Color.White),
        )
    }
}

@Composable
private fun ActionPill(
    icon: ImageVector,
    label: String,
    onClick: () -> Unit,
    active: Boolean = false,
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed) 0.94f else 1f,
        animationSpec = tween(140),
        label = "action-scale",
    )
    Row(
        modifier = Modifier
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clip(CircleShape)
            .then(
                if (active) {
                    Modifier.background(WatchColors.AccentSoft)
                } else {
                    Modifier.background(Color.White.copy(alpha = 0.07f))
                },
            )
            .then(
                if (active) {
                    Modifier.border(1.dp, WatchColors.Accent.copy(alpha = 0.45f), CircleShape)
                } else {
                    Modifier
                },
            )
            .clickable(
                interactionSource = interaction,
                indication = null,
                onClick = onClick,
            )
            .padding(horizontal = 13.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = if (active) WatchColors.AccentBright else Color.White.copy(alpha = 0.88f),
            modifier = Modifier.size(17.dp),
        )
        Spacer(Modifier.width(6.dp))
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            fontSize = 12.sp,
            color = if (active) {
                WatchColors.AccentBright
            } else {
                Color.White.copy(alpha = 0.9f)
            },
            maxLines = 1,
        )
    }
}

@Composable
private fun GestureHud(label: String, modifier: Modifier = Modifier) {
    val percent = label
        .substringAfterLast(' ', missingDelimiterValue = "")
        .removeSuffix("%")
        .toIntOrNull()
    val isBrightness = label.startsWith("Brightness")
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(18.dp))
            .background(WatchColors.GlassStrong)
            .border(1.dp, WatchColors.HairlineStrong, RoundedCornerShape(18.dp))
            .padding(horizontal = 20.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = if (isBrightness) {
                Icons.Outlined.Brightness6
            } else {
                Icons.AutoMirrored.Filled.VolumeUp
            },
            contentDescription = null,
            tint = Color.White,
            modifier = Modifier.size(24.dp),
        )
        Spacer(Modifier.width(13.dp))
        Column {
            Text(
                text = label,
                color = Color.White,
                style = MaterialTheme.typography.labelLarge,
                fontSize = 13.sp,
            )
            if (percent != null) {
                Spacer(Modifier.height(7.dp))
                LinearProgressIndicator(
                    progress = { (percent / 100f).coerceIn(0f, 1f) },
                    modifier = Modifier
                        .width(128.dp)
                        .height(4.dp)
                        .clip(CircleShape),
                    color = WatchColors.AccentBright,
                    trackColor = Color.White.copy(alpha = 0.18f),
                    drawStopIndicator = {},
                )
            }
        }
    }
}

/* ------------------------------------------------------------------ */
/* Loading + error states                                              */
/* ------------------------------------------------------------------ */

@Composable
private fun PlayerLoadingOverlay(
    state: PlayerUiState,
    request: PlayerRequest,
) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black),
    ) {
        RemoteImage(
            path = request.backdropPath,
            contentDescription = null,
            modifier = Modifier.fillMaxSize(),
            size = "w1280",
        )
        // Heavy cinematic scrim so the loader and copy stay legible over art.
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = 0.55f)),
        )
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(
                    Brush.verticalGradient(
                        listOf(
                            Color.Black.copy(alpha = 0.78f),
                            Color.Black.copy(alpha = 0.42f),
                            Color.Black.copy(alpha = 0.86f),
                        ),
                    ),
                ),
        )

        Row(
            modifier = Modifier
                .align(Alignment.TopStart)
                .windowInsetsPadding(
                    WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top),
                )
                .padding(18.dp),
        ) {
            BrandLockup(compact = true)
        }

        Column(
            modifier = Modifier
                .align(Alignment.Center)
                .widthIn(max = 470.dp)
                .padding(horizontal = 36.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            WatchLoaderMark(size = 64.dp)
            Spacer(Modifier.height(24.dp))
            Text(
                text = state.loadingMessage.ifBlank { "Getting your stream ready…" },
                style = MaterialTheme.typography.titleLarge,
                color = Color.White,
                textAlign = TextAlign.Center,
            )
            Spacer(Modifier.height(8.dp))
            Text(
                text = "${request.title} · ${request.subtitle}",
                style = MaterialTheme.typography.bodyMedium,
                color = WatchColors.TextSecondary,
                textAlign = TextAlign.Center,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(20.dp))
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(14.dp))
                    .background(Color.Black.copy(alpha = 0.34f))
                    .border(1.dp, WatchColors.Hairline, RoundedCornerShape(14.dp))
                    .padding(horizontal = 16.dp, vertical = 10.dp),
            ) {
                Text(
                    text = when {
                        state.sourceList == SourceList.SERVER_TWO ->
                            "Server 2 can take up to 30 seconds to find a stream."
                        state.sourceList == SourceList.SERVER_THREE ->
                            "Server 3 matches this exact title."
                        else ->
                            "Choosing the best available player. This usually takes a few seconds."
                    },
                    style = MaterialTheme.typography.labelSmall,
                    color = WatchColors.TextSecondary.copy(alpha = 0.85f),
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
}

@Composable
private fun PlayerErrorOverlay(
    state: PlayerUiState,
    onRetrySource: () -> Unit,
    onRetryPlayback: () -> Unit,
    onOtherSource: () -> Unit,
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
            if (both && other != null) {
                secondaryLabel = "Try ${other.displayName} again"
                secondaryAction = { onSwitchList(other) }
            } else {
                secondaryLabel = null
                secondaryAction = null
            }
        }
    } else {
        primaryLabel = "Try again"
        primaryAction = onRetryPlayback
        if (other != null) {
            secondaryLabel = if (both) {
                "Try ${other.displayName} again"
            } else {
                "Try ${other.displayName}"
            }
            secondaryAction = { onSwitchList(other) }
        } else {
            secondaryLabel = null
            secondaryAction = null
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    listOf(WatchColors.DeepInk, Color.Black),
                ),
            )
            .windowInsetsPadding(WindowInsets.safeDrawing),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(
                    Brush.radialGradient(
                        listOf(
                            WatchColors.Accent.copy(alpha = 0.12f),
                            Color.Transparent,
                        ),
                    ),
                ),
        )

        GlassCircleButton(
            icon = Icons.AutoMirrored.Filled.ArrowBack,
            contentDescription = "Back",
            onClick = onBack,
            modifier = Modifier
                .align(Alignment.TopStart)
                .padding(16.dp),
            size = 42.dp,
            iconSize = 22.dp,
        )

        Column(
            modifier = Modifier
                .align(Alignment.Center)
                .widthIn(max = 460.dp)
                .padding(horizontal = 28.dp, vertical = 12.dp)
                .verticalScroll(rememberScrollState()),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(28.dp))
                    .background(WatchColors.GlassStrong)
                    .border(1.dp, WatchColors.HairlineStrong, RoundedCornerShape(28.dp))
                    .padding(26.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box(
                    modifier = Modifier
                        .size(66.dp)
                        .clip(CircleShape)
                        .background(WatchColors.Danger.copy(alpha = 0.14f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = Icons.Outlined.ErrorOutline,
                        contentDescription = null,
                        tint = WatchColors.Danger,
                        modifier = Modifier.size(34.dp),
                    )
                }
                Spacer(Modifier.height(18.dp))
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleLarge,
                    color = WatchColors.Text,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(8.dp))
                Text(
                    text = message,
                    style = MaterialTheme.typography.bodyMedium,
                    color = WatchColors.TextSecondary,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(22.dp))

                ErrorPrimaryButton(text = primaryLabel, onClick = primaryAction)

                if (secondaryLabel != null && secondaryAction != null) {
                    Spacer(Modifier.height(10.dp))
                    ErrorSecondaryButton(text = secondaryLabel, onClick = secondaryAction)
                }

                Spacer(Modifier.height(12.dp))

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    ErrorGhostButton(
                        text = "Sources",
                        icon = Icons.Outlined.Dns,
                        onClick = onOpenSource,
                        modifier = Modifier.weight(1f),
                    )
                    if (other != null) {
                        ErrorGhostButton(
                            text = "Try other",
                            icon = Icons.Outlined.Bolt,
                            onClick = onOtherSource,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ErrorPrimaryButton(text: String, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(50.dp)
            .clip(RoundedCornerShape(16.dp))
            .background(
                Brush.horizontalGradient(
                    listOf(WatchColors.Accent, WatchColors.AccentBright),
                ),
            )
            .clickable(onClick = onClick),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = text,
            color = Color.White,
            fontWeight = FontWeight.Bold,
            style = MaterialTheme.typography.labelLarge,
        )
    }
}

@Composable
private fun ErrorSecondaryButton(text: String, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(48.dp)
            .clip(RoundedCornerShape(16.dp))
            .background(Color.White.copy(alpha = 0.07f))
            .border(1.dp, WatchColors.HairlineStrong, RoundedCornerShape(16.dp))
            .clickable(onClick = onClick),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = text,
            color = WatchColors.Text,
            fontWeight = FontWeight.SemiBold,
            style = MaterialTheme.typography.labelLarge,
        )
    }
}

@Composable
private fun ErrorGhostButton(
    text: String,
    icon: ImageVector,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .height(46.dp)
            .clip(RoundedCornerShape(15.dp))
            .background(Color.White.copy(alpha = 0.05f))
            .border(1.dp, WatchColors.Hairline, RoundedCornerShape(15.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = WatchColors.AccentBright,
            modifier = Modifier.size(17.dp),
        )
        Spacer(Modifier.width(7.dp))
        Text(
            text = text,
            color = WatchColors.TextSecondary,
            fontWeight = FontWeight.SemiBold,
            style = MaterialTheme.typography.labelMedium,
            maxLines = 1,
        )
    }
}

/* ------------------------------------------------------------------ */
/* Bottom sheets                                                       */
/* ------------------------------------------------------------------ */

@Composable
private fun PlayerSheetPanel(
    sheet: PlayerSheet,
    state: PlayerUiState,
    snapshot: PlaybackSnapshot,
    selectedQuality: Int?,
    captionSize: CaptionSize,
    onSelectQuality: (Int?) -> Unit,
    onSelectAudio: (String) -> Unit,
    onSelectText: (String?) -> Unit,
    onSelectCaptionSize: (CaptionSize) -> Unit,
    onSelectSpeed: (Float) -> Unit,
    onSelectList: (SourceList) -> Unit,
    onSelectServer: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val title = when (sheet) {
        PlayerSheet.SOURCE -> "Source"
        PlayerSheet.QUALITY -> "Quality"
        PlayerSheet.AUDIO -> "Audio"
        PlayerSheet.SUBTITLES -> "Subtitles"
        PlayerSheet.SPEED -> "Playback speed"
    }
    val subtitle = when (sheet) {
        PlayerSheet.SOURCE -> state.activeSourceName ?: state.sourceList.displayName
        PlayerSheet.QUALITY -> qualitySummary(state, snapshot, selectedQuality)
        PlayerSheet.AUDIO ->
            snapshot.audioOptions.firstOrNull { it.id == snapshot.activeAudioId }?.label
                ?: "Default"
        PlayerSheet.SUBTITLES ->
            snapshot.textOptions.firstOrNull { it.id == snapshot.activeTextId }?.label
                ?: "Off"
        PlayerSheet.SPEED -> speedValueLabel(snapshot.speed)
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(start = 14.dp, end = 14.dp, top = 2.dp, bottom = 28.dp),
    ) {
        SheetHeader(title = title, subtitle = subtitle, onClose = onDismiss)

        when (sheet) {
            PlayerSheet.SOURCE -> SourceSheet(
                state = state,
                onSelectList = onSelectList,
                onSelectServer = onSelectServer,
                onDismiss = onDismiss,
            )

            PlayerSheet.QUALITY -> QualitySheet(
                state = state,
                snapshot = snapshot,
                selectedQuality = selectedQuality,
                onSelectQuality = onSelectQuality,
            )

            PlayerSheet.AUDIO -> AudioSheet(
                snapshot = snapshot,
                onSelectAudio = onSelectAudio,
            )

            PlayerSheet.SUBTITLES -> SubtitlesSheet(
                snapshot = snapshot,
                captionSize = captionSize,
                onSelectCaptionSize = onSelectCaptionSize,
                onSelectText = onSelectText,
            )

            PlayerSheet.SPEED -> SpeedSheet(
                currentSpeed = snapshot.speed,
                onSelectSpeed = onSelectSpeed,
            )
        }
    }
}

@Composable
private fun SheetHeader(title: String, subtitle: String, onClose: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 8.dp, end = 4.dp, top = 4.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleLarge,
                color = WatchColors.Text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (subtitle.isNotBlank()) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.labelMedium,
                    color = WatchColors.TextMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        Box(
            modifier = Modifier
                .size(36.dp)
                .clip(CircleShape)
                .background(Color.White.copy(alpha = 0.06f))
                .clickable(onClick = onClose),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                imageVector = Icons.Filled.Close,
                contentDescription = "Close",
                tint = WatchColors.TextSecondary,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}

@Composable
private fun SheetGroupHeader(text: String) {
    Text(
        text = text.uppercase(),
        style = MaterialTheme.typography.labelSmall,
        color = WatchColors.AccentBright,
        letterSpacing = 1.4.sp,
        modifier = Modifier.padding(start = 10.dp, top = 14.dp, bottom = 6.dp),
    )
}

@Composable
private fun SheetHint(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodySmall,
        color = WatchColors.TextMuted,
        modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
    )
}

@Composable
private fun SheetDivider() {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 8.dp, horizontal = 4.dp)
            .height(1.dp)
            .background(WatchColors.Hairline),
    )
}

@Composable
private fun SheetOptionRow(
    title: String,
    subtitle: String,
    selected: Boolean,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 2.dp)
            .clip(RoundedCornerShape(16.dp))
            .then(
                if (selected) {
                    Modifier.background(WatchColors.AccentSoft)
                } else {
                    Modifier
                },
            )
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyMedium,
                color = if (enabled) WatchColors.Text else WatchColors.TextFaint,
                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (subtitle.isNotBlank()) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.labelSmall,
                    color = WatchColors.TextMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (selected) {
            Spacer(Modifier.width(10.dp))
            Icon(
                imageVector = Icons.Filled.Check,
                contentDescription = "Selected",
                tint = WatchColors.AccentBright,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}

@Composable
private fun SourceSheet(
    state: PlayerUiState,
    onSelectList: (SourceList) -> Unit,
    onSelectServer: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val activeParent = state.activeSource
        ?: state.sourceList.takeIf { it != SourceList.AUTO }
    val parentSources = state.availableSources.filter { it != SourceList.AUTO }
    val playingSource = parentSources.firstOrNull { it == activeParent }

    SheetOptionRow(
        title = SourceList.AUTO.displayName,
        subtitle = SourceList.AUTO.hint,
        selected = state.sourceList == SourceList.AUTO,
        onClick = {
            if (state.sourceList != SourceList.AUTO) {
                onSelectList(SourceList.AUTO)
            } else {
                onDismiss()
            }
        },
    )

    if (playingSource != null) {
        SheetGroupHeader("Playing")
        SheetOptionRow(
            title = playingSource.displayName,
            subtitle = playingSource.hint,
            selected = true,
            onClick = onDismiss,
        )
    }

    SheetGroupHeader("Other Servers")
    val others = parentSources.filter { it != activeParent }
    if (others.isEmpty()) {
        SheetHint("No other servers are available for this title.")
    } else {
        others.forEach { source ->
            SheetOptionRow(
                title = source.displayName,
                subtitle = source.hint,
                selected = false,
                // selectServer maps the canonical provider id (or server alias)
                // onto the same SourceList switch path used by the web player.
                onClick = { onSelectServer(source.apiId) },
            )
        }
    }
}

@Composable
private fun QualitySheet(
    state: PlayerUiState,
    snapshot: PlaybackSnapshot,
    selectedQuality: Int?,
    onSelectQuality: (Int?) -> Unit,
) {
    val activeQualityLabel = snapshot.activeVideoLabel?.takeIf { it.isNotBlank() }
        ?: snapshot.activeVideoHeight?.takeIf { it > 0 }?.let { "${it}p" }

    SheetOptionRow(
        title = "Auto",
        subtitle = if (selectedQuality == null && activeQualityLabel != null) {
            "Playing $activeQualityLabel"
        } else {
            "Let WatchAll choose the best quality"
        },
        selected = selectedQuality == null,
        onClick = { onSelectQuality(null) },
    )

    state.stream?.allVariants
        ?.filter { it.type == "mp4" && it.quality > 0 }
        ?.distinctBy { it.quality }
        ?.forEach { variant ->
            SheetOptionRow(
                title = variant.label,
                subtitle = "Stream variant",
                selected = selectedQuality == variant.quality,
                onClick = { onSelectQuality(variant.quality) },
            )
        }

    if (snapshot.videoOptions.size <= 1 && (state.stream?.allVariants?.size ?: 0) <= 1) {
        SheetHint("Quality options appear once the stream is ready.")
    }

    snapshot.videoOptions
        .filter { it.height != null }
        .forEach { option ->
            SheetOptionRow(
                title = option.label,
                subtitle = "Video track",
                selected = selectedQuality == option.height,
                onClick = { onSelectQuality(option.height) },
            )
        }
}

@Composable
private fun AudioSheet(
    snapshot: PlaybackSnapshot,
    onSelectAudio: (String) -> Unit,
) {
    if (snapshot.audioOptions.isEmpty()) {
        SheetOptionRow(
            title = "Default audio",
            subtitle = "Only one track is available",
            selected = true,
            enabled = false,
            onClick = {},
        )
    } else {
        snapshot.audioOptions.forEach { track ->
            SheetOptionRow(
                title = track.label,
                subtitle = track.language?.uppercase().orEmpty(),
                selected = track.id == snapshot.activeAudioId,
                onClick = { onSelectAudio(track.id) },
            )
        }
    }
}

@Composable
private fun SubtitlesSheet(
    snapshot: PlaybackSnapshot,
    captionSize: CaptionSize,
    onSelectCaptionSize: (CaptionSize) -> Unit,
    onSelectText: (String?) -> Unit,
) {
    SheetGroupHeader("Caption Size")
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        CaptionSize.values().forEach { size ->
            CaptionSizeChip(
                label = size.label,
                selected = captionSize == size,
                onClick = { onSelectCaptionSize(size) },
            )
        }
    }

    SheetDivider()

    SheetOptionRow(
        title = "Off",
        subtitle = "Hide subtitles",
        selected = snapshot.activeTextId == null,
        onClick = { onSelectText(null) },
    )

    if (snapshot.textOptions.isEmpty()) {
        SheetHint("No subtitle tracks are available for this stream.")
    } else {
        snapshot.textOptions.forEach { track ->
            SheetOptionRow(
                title = track.label,
                subtitle = track.language?.uppercase().orEmpty(),
                selected = track.id == snapshot.activeTextId,
                onClick = { onSelectText(track.id) },
            )
        }
    }
}

@Composable
private fun CaptionSizeChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(12.dp))
            .then(
                if (selected) {
                    Modifier.background(WatchColors.AccentSoft)
                } else {
                    Modifier.background(Color.White.copy(alpha = 0.05f))
                },
            )
            .border(
                width = 1.dp,
                color = if (selected) {
                    WatchColors.Accent.copy(alpha = 0.55f)
                } else {
                    WatchColors.Hairline
                },
                shape = RoundedCornerShape(12.dp),
            )
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 9.dp),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            color = if (selected) WatchColors.AccentBright else WatchColors.TextSecondary,
        )
    }
}

@Composable
private fun SpeedSheet(
    currentSpeed: Float,
    onSelectSpeed: (Float) -> Unit,
) {
    SheetGroupHeader("Playback Speed")
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SPEED_OPTIONS.chunked(3).forEach { rowOptions ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                rowOptions.forEach { (value, label) ->
                    val selected = abs(currentSpeed - value) < 0.01f
                    SpeedChip(
                        label = label,
                        selected = selected,
                        onClick = { onSelectSpeed(value) },
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }
    }
    SheetHint("Speed applies immediately and is kept for this playback.")
}

@Composable
private fun SpeedChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier
            .height(48.dp)
            .clip(RoundedCornerShape(14.dp))
            .then(
                if (selected) {
                    Modifier.background(WatchColors.AccentSoft)
                } else {
                    Modifier.background(Color.White.copy(alpha = 0.05f))
                },
            )
            .border(
                width = 1.dp,
                color = if (selected) {
                    WatchColors.Accent.copy(alpha = 0.55f)
                } else {
                    WatchColors.Hairline
                },
                shape = RoundedCornerShape(14.dp),
            )
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelLarge,
            color = if (selected) WatchColors.AccentBright else WatchColors.TextSecondary,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.SemiBold,
        )
    }
}

private fun Context.findActivity(): Activity? {
    var current = this
    while (current is ContextWrapper) {
        if (current is Activity) return current
        current = current.baseContext
    }
    return current as? Activity
}
