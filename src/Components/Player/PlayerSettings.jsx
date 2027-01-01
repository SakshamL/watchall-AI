import { useState } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Server,
  X,
} from "lucide-react";
import {
  CAPTION_SIZES,
  qualityLabel,
  serverDisplayName,
} from "./playerUtils";

const MENU_ITEMS = [
  { id: "quality", title: "Quality" },
  { id: "audio", title: "Audio" },
  { id: "subtitles", title: "Subtitles" },
  { id: "servers", title: "Servers" },
];

export default function PlayerSettings({
  snapshot,
  servers,
  serversReady,
  activeServer,
  switchingServer,
  onSelectServer,
  onClose,
  onAction,
  captionSize = "default",
  settingsRef,
}) {
  const [view, setView] = useState("main");

  const qualities = [...(snapshot.qualities || [])].sort(
    (a, b) =>
      (b.height || b.bitrate || 0) - (a.height || a.bitrate || 0)
  );
  const currentQuality = qualities.find((item) => item.id === snapshot.quality);
  const activeQuality = qualities.find(
    (item) => item.height === snapshot.activeQualityHeight
  );
  const playingQualityLabel =
    currentQuality
      ? qualityLabel(currentQuality)
      : activeQuality
        ? qualityLabel(activeQuality)
        : snapshot.activeQualityHeight
          ? `${snapshot.activeQualityHeight}p`
          : qualities[0]
            ? qualityLabel(qualities[0])
            : "";
  const currentAudio =
    snapshot.audioTracks?.[snapshot.audioTrack] || null;
  const currentSubtitle =
    snapshot.textTrack === -1
      ? null
      : snapshot.textTracks?.[snapshot.textTrack] || null;

  const qualityValue =
    snapshot.quality === -1
      ? `Auto${playingQualityLabel ? ` · ${playingQualityLabel}` : ""}`
      : qualityLabel(currentQuality);
  const audioValue = currentAudio
    ? currentAudio.label || currentAudio.language || "Audio"
    : "Default";
  const subtitleValue = currentSubtitle
    ? currentSubtitle.label || currentSubtitle.language || "Subtitles"
    : "Off";
  const serverValue = serverDisplayName(activeServer) || "—";

  const menuValue = {
    quality: qualityValue,
    audio: audioValue,
    subtitles: subtitleValue,
    servers: serverValue,
  };

  const handleActionClick = (event) => {
    const target = event.target.closest("[data-action]");
    if (!target) return;
    const action = target.getAttribute("data-action");
    const value = target.getAttribute("data-value");
    if (action === "server") {
      if (!switchingServer) {
        onSelectServer(value);
        onClose();
      }
      return;
    }
    onAction(action, value);
  };

  const activeServerEntry =
    servers.find((server) => server.name === activeServer) || null;
  const otherServers = servers.filter(
    (server) => server.name !== activeServer
  );

  const renderServerRow = (server) => {
    const isActive = server.name === activeServer;
    const isSwitching = switchingServer === server.name;
    return (
      <button
        key={server.name}
        type="button"
        className={`wa-option-row wa-server-row ${isActive ? "is-active" : ""}`}
        data-focusable="true"
        data-action="server"
        data-value={server.alias || server.name}
        disabled={!!switchingServer}
        aria-pressed={isActive}
      >
        <span className="wa-server-name">
          <Server size={16} />
          {server.label || serverDisplayName(server.name)}
        </span>
        <span className="wa-option-meta">
          {isSwitching ? (
            <Loader2 size={16} className="wa-spin" />
          ) : isActive ? (
            <Check size={18} aria-label="Playing" />
          ) : null}
        </span>
      </button>
    );
  };

  const renderMainMenu = () => (
    <div className="wa-menu-panel" key="main">
      {MENU_ITEMS.map((item) => (
        <button
          key={item.id}
          type="button"
          className="wa-option-row wa-menu-row"
          data-focusable="true"
          onClick={() => setView(item.id)}
        >
          <span className="wa-menu-title">{item.title}</span>
          <span className="wa-menu-trailing">
            <span className="wa-menu-value">{menuValue[item.id]}</span>
            <ChevronRight size={18} aria-hidden="true" />
          </span>
        </button>
      ))}
    </div>
  );

  const renderQuality = () => (
    <div className="wa-menu-panel" key="quality">
      <button
        type="button"
        className={`wa-option-row ${snapshot.quality === -1 ? "is-active" : ""}`}
        aria-pressed={snapshot.quality === -1}
        data-focusable="true"
        data-action="quality"
        data-value="-1"
      >
        <span className="wa-quality-option">
          Auto
          {snapshot.quality === -1 && playingQualityLabel ? (
            <span className="wa-quality-live">
              Playing {playingQualityLabel}
            </span>
          ) : null}
        </span>
        <span className="wa-option-meta">
          {snapshot.quality === -1 ? <Check size={18} /> : null}
        </span>
      </button>
      {qualities.map((quality) => (
        <button
          key={quality.id}
          type="button"
          className={`wa-option-row ${snapshot.quality === quality.id ? "is-active" : ""}`}
          data-focusable="true"
          data-action="quality"
          data-value={quality.id}
          aria-pressed={snapshot.quality === quality.id}
        >
          <span>{qualityLabel(quality)}</span>
          <span className="wa-option-meta">
            {snapshot.quality === quality.id ? <Check size={18} /> : null}
          </span>
        </button>
      ))}
    </div>
  );

  const renderAudio = () => (
    <div className="wa-menu-panel" key="audio">
      {snapshot.audioTracks.length === 0 ? (
        <p className="wa-empty-row">
          {snapshot.status === "idle" || snapshot.status === "loading"
            ? "Audio tracks will appear when the stream loads."
            : "This stream has no alternate audio tracks."}
        </p>
      ) : (
        snapshot.audioTracks.map((track, index) => (
          <button
            key={`${track.label}-${index}`}
            type="button"
            className={`wa-option-row ${snapshot.audioTrack === index ? "is-active" : ""}`}
            data-focusable="true"
            data-action="audio"
            data-value={index}
            aria-pressed={snapshot.audioTrack === index}
          >
            <span>
              {track.label || track.language || `Audio ${index + 1}`}
              {track.language ? (
                <span className="wa-option-sub">{track.language}</span>
              ) : null}
            </span>
            <span className="wa-option-meta">
              {snapshot.audioTrack === index ? <Check size={18} /> : null}
            </span>
          </button>
        ))
      )}
    </div>
  );

  const renderSubtitles = () => (
    <div className="wa-menu-panel" key="subtitles">
      <div className="wa-caption-size-group">
        <p className="wa-server-group-heading">Caption Size</p>
        <div
          className="wa-caption-size-options"
          role="group"
          aria-label="Caption size"
        >
          {CAPTION_SIZES.map((size) => (
            <button
              key={size.id}
              type="button"
              className={`wa-chip ${captionSize === size.id ? "is-active" : ""}`}
              data-focusable="true"
              data-action="caption-size"
              data-value={size.id}
              aria-pressed={captionSize === size.id}
            >
              {size.label}
            </button>
          ))}
        </div>
      </div>
      <button
        type="button"
        className={`wa-option-row ${snapshot.textTrack === -1 ? "is-active" : ""}`}
        data-focusable="true"
        data-action="text"
        data-value="-1"
        aria-pressed={snapshot.textTrack === -1}
      >
        <span>Off</span>
        <span className="wa-option-meta">
          {snapshot.textTrack === -1 ? <Check size={18} /> : null}
        </span>
      </button>
      {snapshot.textTracks.map((track, index) => (
        <button
          key={`${track.label}-${index}`}
          type="button"
          className={`wa-option-row ${snapshot.textTrack === index ? "is-active" : ""}`}
          data-focusable="true"
          data-action="text"
          data-value={index}
          aria-pressed={snapshot.textTrack === index}
        >
          <span>
            {track.label || track.language || `Subtitles ${index + 1}`}
            {track.language ? (
              <span className="wa-option-sub">{track.language}</span>
            ) : null}
          </span>
          <span className="wa-option-meta">
            {snapshot.textTrack === index ? <Check size={18} /> : null}
          </span>
        </button>
      ))}
      {snapshot.textTracks.length === 0 ? (
        <p className="wa-empty-row">No subtitles available for this stream.</p>
      ) : null}
    </div>
  );

  const renderServers = () => (
    <div className="wa-menu-panel" key="servers">
      {!serversReady ? (
        <p className="wa-empty-row">Loading servers…</p>
      ) : null}
      {serversReady && servers.length === 0 ? (
        <p className="wa-empty-row">No servers are available.</p>
      ) : null}

      {servers.length > 0 ? (
        <>
          {activeServerEntry ? (
            <div className="wa-server-group wa-server-group-playing">
              <p className="wa-server-group-heading">Playing</p>
              <div className="wa-sheet-list">
                {renderServerRow(activeServerEntry)}
              </div>
            </div>
          ) : null}

          <div className="wa-server-group wa-server-group-other">
            <p className="wa-server-group-heading">Other Servers</p>
            <div className="wa-sheet-list">
              {otherServers.map(renderServerRow)}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );

  const titles = {
    main: "Options",
    quality: "Quality",
    audio: "Audio",
    subtitles: "Subtitles",
    servers: "Servers",
  };

  return (
    <div className="wa-sheet-layer">
      <button
        type="button"
        className="wa-sheet-backdrop"
        aria-label="Close settings"
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        ref={settingsRef}
        className="wa-sheet wa-mega-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wa-settings-title"
        onClick={handleActionClick}
      >
        <div className="wa-sheet-drag" aria-hidden="true" />
        <div className="wa-sheet-header wa-mega-header">
          {view !== "main" ? (
            <button
              type="button"
              className="wa-icon-btn wa-menu-back"
              onClick={() => setView("main")}
              aria-label="Back to options"
              data-focusable="true"
            >
              <ChevronLeft size={22} />
            </button>
          ) : null}
          <h2 id="wa-settings-title">{titles[view]}</h2>
          <button
            type="button"
            className="wa-icon-btn wa-sheet-close"
            onClick={onClose}
            aria-label="Close settings"
            data-focusable="true"
          >
            <X size={22} />
          </button>
        </div>

        <div className="wa-sheet-body wa-mega-body">
          {view === "main" ? renderMainMenu() : null}
          {view === "quality" ? renderQuality() : null}
          {view === "audio" ? renderAudio() : null}
          {view === "subtitles" ? renderSubtitles() : null}
          {view === "servers" ? renderServers() : null}
        </div>
      </div>
    </div>
  );
}
