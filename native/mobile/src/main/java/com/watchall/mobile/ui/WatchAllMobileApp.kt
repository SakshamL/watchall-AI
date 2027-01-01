package com.watchall.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.Crossfade
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.Explore
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.outlined.BookmarkBorder
import androidx.compose.material.icons.outlined.Explore
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.watchall.core.WatchAllGraph
import com.watchall.core.data.HomeRow
import com.watchall.core.data.MediaType
import com.watchall.core.data.PlayerRequest
import com.watchall.core.data.ResumeEntry
import com.watchall.core.data.SourceList
import com.watchall.core.data.toPlayerRequest
import com.watchall.core.vm.CollectionViewModel
import com.watchall.core.vm.DetailsViewModel
import com.watchall.core.vm.HomeViewModel
import com.watchall.core.vm.PlayerViewModel
import com.watchall.core.vm.SearchViewModel
import com.watchall.core.vm.SettingsViewModel
import com.watchall.mobile.ui.screens.DetailsScreen
import com.watchall.mobile.ui.screens.HomeScreen
import com.watchall.mobile.ui.screens.BrowseScreen
import com.watchall.mobile.ui.screens.CollectionScreen
import com.watchall.mobile.ui.screens.LibraryScreen
import com.watchall.mobile.ui.screens.PlayerScreen
import com.watchall.mobile.ui.screens.SearchScreen
import com.watchall.mobile.ui.screens.SettingsScreen
import com.watchall.mobile.ui.theme.WatchColors

private enum class RootTab(
    val label: String,
    val selectedIcon: ImageVector,
    val icon: ImageVector,
) {
    HOME("Home", Icons.Filled.Home, Icons.Outlined.Home),
    BROWSE("Browse", Icons.Filled.Explore, Icons.Outlined.Explore),
    SEARCH("Search", Icons.Filled.Search, Icons.Outlined.Search),
    LIBRARY("Library", Icons.Filled.Bookmark, Icons.Outlined.BookmarkBorder),
    SETTINGS("Settings", Icons.Filled.Settings, Icons.Outlined.Settings),
}

private sealed interface Overlay {
    data class Details(val mediaId: Int, val mediaType: MediaType) : Overlay
    data class Collection(val row: HomeRow) : Overlay
    data class Player(val request: PlayerRequest, val sessionId: Long) : Overlay
}

@Composable
fun WatchAllMobileApp(graph: WatchAllGraph) {
    var tab by rememberSaveable { mutableStateOf(RootTab.HOME) }
    val overlays = remember { mutableStateListOf<Overlay>() }
    var sessionCounter by remember { mutableLongStateOf(0L) }
    val tabStateHolder = rememberSaveableStateHolder()

    val homeViewModel = watchAllViewModel<HomeViewModel> {
        HomeViewModel(graph.repository)
    }
    val searchViewModel = watchAllViewModel<SearchViewModel> {
        SearchViewModel(graph.repository)
    }

    val topOverlay = overlays.lastOrNull()

    fun refreshAfterPlayer() {
        homeViewModel.refreshContinueWatching()
    }

    fun goBack() {
        val removed = if (overlays.isNotEmpty()) overlays.removeAt(overlays.lastIndex) else null
        if (removed is Overlay.Player) refreshAfterPlayer()
        if (removed == null && tab != RootTab.HOME) tab = RootTab.HOME
    }

    fun openDetails(mediaId: Int, mediaType: MediaType) {
        overlays.add(Overlay.Details(mediaId, mediaType))
    }

    // Play now starts immediately in auto mode, exactly like the web player:
    // the backend walks VidRock -> Movy -> the fast tier and the player fails
    // over to the next provider when a stream cannot be decoded. The source
    // sheet inside the player still lets the viewer pick any list or server.
    fun startPlayback(request: PlayerRequest, source: SourceList) {
        sessionCounter += 1
        overlays.add(Overlay.Player(request.copy(initialSource = source), sessionCounter))
    }

    fun openPlayer(request: PlayerRequest) {
        startPlayback(request, request.initialSource)
    }

    fun resume(entry: ResumeEntry) {
        val request = entry.toPlayerRequest()
        if (request != null) {
            openPlayer(request)
        } else {
            val id = entry.mediaKey.substringAfter('-').substringBefore('-').toIntOrNull()
            if (id != null) openDetails(id, entry.mediaType)
        }
    }

    BackHandler(enabled = overlays.isNotEmpty() || tab != RootTab.HOME) {
        goBack()
    }

    AnimatedContent(
        targetState = topOverlay,
        transitionSpec = {
            // PlayerView is a SurfaceView, so fading it cannot alpha-blend and
            // would show a black flash. Everything else gets a fast 140 ms fade.
            val involvesPlayer = initialState is Overlay.Player || targetState is Overlay.Player
            val transform = if (involvesPlayer) {
                EnterTransition.None togetherWith ExitTransition.None
            } else {
                fadeIn(tween(140)) togetherWith fadeOut(tween(90))
            }
            transform.using(SizeTransform(clip = false))
        },
        label = "mobile-overlay",
    ) { activeOverlay ->
        when (activeOverlay) {
            is Overlay.Details -> {
                val detailsViewModel = watchAllViewModel<DetailsViewModel>(
                    key = "details-${activeOverlay.mediaType.apiValue}-${activeOverlay.mediaId}",
                ) {
                    DetailsViewModel(graph.repository, activeOverlay.mediaId, activeOverlay.mediaType)
                }
                DetailsScreen(
                    viewModel = detailsViewModel,
                    onBack = ::goBack,
                    onPlay = ::openPlayer,
                    onOpenDetails = { media -> openDetails(media.id, media.mediaType) },
                )
            }

            is Overlay.Collection -> {
                val collectionViewModel = watchAllViewModel<CollectionViewModel>(
                    key = "collection-${activeOverlay.row.id}",
                ) {
                    CollectionViewModel(graph.repository, activeOverlay.row)
                }
                CollectionScreen(
                    viewModel = collectionViewModel,
                    onBack = ::goBack,
                    onOpenDetails = { media -> openDetails(media.id, media.mediaType) },
                )
            }

            is Overlay.Player -> {
                val playerViewModel = watchAllViewModel<PlayerViewModel>(
                    key = "player-${activeOverlay.sessionId}",
                ) {
                    PlayerViewModel(graph.repository, activeOverlay.request)
                }
                PlayerScreen(
                    viewModel = playerViewModel,
                    onBack = ::goBack,
                    onNextEpisode = { nextRequest ->
                        sessionCounter += 1
                        val index = overlays.indexOfFirst { it is Overlay.Player }
                        if (index >= 0) {
                            overlays[index] = Overlay.Player(nextRequest, sessionCounter)
                        } else {
                            overlays.add(Overlay.Player(nextRequest, sessionCounter))
                        }
                    },
                )
            }

            null -> {
                Scaffold(
                    modifier = Modifier.fillMaxSize(),
                    containerColor = WatchColors.Ink,
                    contentWindowInsets = WindowInsets(0, 0, 0, 0),
                    bottomBar = {
                        WatchBottomBar(
                            selected = tab,
                            onSelect = { tab = it },
                        )
                    },
                ) { innerPadding ->
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(bottom = innerPadding.calculateBottomPadding()),
                    ) {
                        Crossfade(
                            targetState = tab,
                            animationSpec = tween(durationMillis = 120),
                            label = "mobile-tab",
                        ) { activeTab ->
                            tabStateHolder.SaveableStateProvider(activeTab.name) {
                                when (activeTab) {
                                    RootTab.HOME -> HomeScreen(
                                        viewModel = homeViewModel,
                                        onOpenDetails = { media -> openDetails(media.id, media.mediaType) },
                                        onPlay = ::openPlayer,
                                        onResume = ::resume,
                                        onViewMore = { row -> overlays.add(Overlay.Collection(row)) },
                                        onRemoveContinueWatching = homeViewModel::removeContinueWatching,
                                        onOpenSearch = { tab = RootTab.SEARCH },
                                        onOpenSettings = { tab = RootTab.SETTINGS },
                                    )

                                    RootTab.SEARCH -> SearchScreen(
                                        viewModel = searchViewModel,
                                        onOpenDetails = { media -> openDetails(media.id, media.mediaType) },
                                    )

                                    RootTab.BROWSE -> BrowseScreen(
                                        graph = graph,
                                        onOpenDetails = { media -> openDetails(media.id, media.mediaType) },
                                    )

                                    RootTab.LIBRARY -> LibraryScreen(
                                        repository = graph.repository,
                                        onOpenDetails = { media -> openDetails(media.id, media.mediaType) },
                                        onResume = ::resume,
                                        onContinueWatchingRemoved = homeViewModel::refreshContinueWatching,
                                    )

                                    RootTab.SETTINGS -> {
                                        val settingsViewModel = watchAllViewModel<SettingsViewModel> {
                                            SettingsViewModel(graph.repository)
                                        }
                                        SettingsScreen(viewModel = settingsViewModel)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun WatchBottomBar(
    selected: RootTab,
    onSelect: (RootTab) -> Unit,
) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .background(WatchColors.DeepInk)
            .windowInsetsPadding(WindowInsets.navigationBars)
            .padding(horizontal = 14.dp, vertical = 10.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(64.dp)
                .clip(RoundedCornerShape(24.dp))
                .background(WatchColors.GlassStrong)
                .border(1.dp, WatchColors.Hairline, RoundedCornerShape(24.dp))
                .padding(6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            RootTab.entries.forEach { tab ->
                val active = tab == selected
                val pillColor by animateColorAsState(
                    targetValue = if (active) WatchColors.Accent.copy(alpha = 0.18f) else Color.Transparent,
                    animationSpec = tween(220),
                    label = "nav-pill",
                )
                val contentColor by animateColorAsState(
                    targetValue = if (active) WatchColors.Text else WatchColors.TextMuted,
                    animationSpec = tween(220),
                    label = "nav-content",
                )
                val scale by animateFloatAsState(
                    targetValue = if (active) 1.035f else 1f,
                    animationSpec = tween(220),
                    label = "nav-scale",
                )
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight()
                        .scale(scale)
                        .clip(RoundedCornerShape(18.dp))
                        .background(pillColor)
                        .clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                        ) { onSelect(tab) },
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    Icon(
                        imageVector = if (active) tab.selectedIcon else tab.icon,
                        contentDescription = tab.label,
                        tint = contentColor,
                        modifier = Modifier.size(22.dp),
                    )
                    Text(
                        text = tab.label,
                        color = contentColor,
                        fontSize = 10.5.sp,
                        lineHeight = 13.sp,
                        fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}
