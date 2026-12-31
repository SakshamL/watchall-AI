import React, { useEffect, useMemo, useState } from "react";
import HomeRow from "../Components/HomeRow";
import HomePosterCard from "../Components/HomePosterCard";
import { movieAPI } from "../Services/api";
import { composeHome } from "../Services/discovery/composer";
import { recordAvailability } from "../Services/discovery/availability";
import {
  trackCardClick,
  trackCardImpression,
  trackRowImpression,
} from "../Services/discovery/analytics";
import {
  formatTime,
  lookupSourceId,
  resumeKey,
  sourceAliasFor,
} from "../Components/Player/playerUtils";

const PERSONAL_ROWS = new Set(["because_you_watched", "picked_for_you"]);

function RowSection({ row, index }) {
  useEffect(() => {
    trackRowImpression(row.id, index, row.items.length);
    row.items
      .slice(0, 8)
      .forEach((item, position) => trackCardImpression(row.id, item.id, position));
    // A shelf's identity and contents are fixed for this render pass.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.id]);

  if (!row.items.length) return null;

  return (
    <HomeRow
      title={`${row.emoji ? `${row.emoji} ` : ""}${row.title}`}
      eyebrow={row.eyebrow}
      accent={row.accent}
      moreLink={PERSONAL_ROWS.has(row.id) ? "" : `/collection/${row.id}`}
      loading={false}
    >
      {row.items.map((item, position) => (
        <div
          key={`${row.id}-${item.key || item.id}`}
          className={`flex flex-shrink-0 items-end ${
            row.kind === "ranked"
              ? "w-[270px]"
              : "w-[152px] sm:w-[168px] md:w-[180px]"
          }`}
        >
          <HomePosterCard
            item={item}
            mediaType={item.mediaType}
            rank={row.kind === "ranked" ? position + 1 : 0}
            onOpen={() => {
              recordAvailability(item, item.mediaType);
              trackCardClick(row.id, item.id, position);
            }}
          />
        </div>
      ))}
    </HomeRow>
  );
}

function RowsSkeleton() {
  return (
    <>
      {["trending", "fresh", "coming"].map((id, index) => (
        <HomeRow
          key={id}
          title="Curating your shelves…"
          eyebrow=""
          accent={index === 0 ? "from-orange-300 to-rose-600" : "from-cyan-300 to-indigo-600"}
          loading
          skeletonCount={8}
          skeletonVariant="poster"
        />
      ))}
    </>
  );
}

const parseResumeMediaKey = (rawId) => {
  const movieMatch = rawId.match(/^movie-(\d+)$/);
  if (movieMatch) {
    return {
      mediaType: "movie",
      id: movieMatch[1],
      season: null,
      episode: null,
    };
  }

  const tvMatch = rawId.match(/^tv-(\d+)-s(\d+)e(\d+)$/i);
  if (tvMatch) {
    return {
      mediaType: "tv",
      id: tvMatch[1],
      season: Number(tvMatch[2]),
      episode: Number(tvMatch[3]),
    };
  }

  return null;
};

const readResumeEntries = () => {
  try {
    const prefix = resumeKey("");
    return Object.keys(window.localStorage)
      .filter((key) => key.startsWith(prefix))
      .map((key) => {
        const rawId = key.slice(prefix.length);
        const media = parseResumeMediaKey(rawId);
        if (!media) return null;
        try {
          const value = JSON.parse(window.localStorage.getItem(key));
          const position = Number(value?.position);
          const updated = Number(value?.updated);
          if (!media.id || !Number.isFinite(position) || position <= 5) {
            return null;
          }
          return {
            ...media,
            position,
            updated: Number.isFinite(updated) ? updated : 0,
            server: lookupSourceId(value?.server) || "",
          };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.updated - a.updated)
      .slice(0, 8);
  } catch {
    return [];
  }
};

const resumeLinkFor = (entry) => {
  const params = new URLSearchParams();
  if (entry.mediaType === "tv") {
    params.set("season", String(entry.season || 1));
    params.set("episode", String(entry.episode || 1));
  }
  if (entry.server) {
    params.set("source", sourceAliasFor(entry.server));
  }
  const query = params.toString();
  return `/${entry.mediaType}/${entry.id}/watch${query ? `?${query}` : ""}`;
};

function ContinueWatchingRow() {
  const [items, setItems] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const entries = useMemo(readResumeEntries, []);

  useEffect(() => {
    let alive = true;
    if (!entries.length) {
      setLoaded(true);
      return undefined;
    }

    Promise.all(
      entries.map(async (entry) => {
        const details =
          entry.mediaType === "tv"
            ? await movieAPI.getTvDetails(entry.id)
            : await movieAPI.getMovieDetails(entry.id);
        if (!details) return null;
        const runtimeMinutes =
          entry.mediaType === "tv"
            ? Number(details.episode_run_time?.[0] || 0)
            : Number(details.runtime || 0);
        const runtimeSeconds = runtimeMinutes * 60;
        if (Number.isFinite(runtimeSeconds) && runtimeSeconds > 0) {
          if (entry.position >= runtimeSeconds - 15) return null;
        }
        return {
          ...details,
          resumeMediaType: entry.mediaType,
          resumePosition: entry.position,
          resumeServer: entry.server,
          resumeSeason: entry.season,
          resumeEpisode: entry.episode,
          progress:
            Number.isFinite(runtimeSeconds) && runtimeSeconds > 0
              ? entry.position / runtimeSeconds
              : null,
        };
      }),
    )
      .then((results) => {
        if (alive) setItems(results.filter(Boolean));
      })
      .catch(() => {
        if (alive) setItems([]);
      })
      .finally(() => {
        if (alive) setLoaded(true);
      });

    return () => {
      alive = false;
    };
  }, [entries]);

  if (!loaded || items.length === 0) return null;

  return (
    <HomeRow
      title="Continue Watching"
      eyebrow="Pick up where you left off"
      accent="from-cyan-300 to-indigo-500"
      moreLink=""
      loading={false}
    >
      {items.map((item) => (
        <div
          key={`continue-${item.resumeMediaType}-${item.id}-${item.resumeSeason || 0}-${item.resumeEpisode || 0}`}
          className="w-[152px] flex-shrink-0 sm:w-[168px] md:w-[180px]"
        >
          <HomePosterCard
            item={item}
            mediaType={item.resumeMediaType || "movie"}
            progress={item.progress}
            resumeAt={formatTime(item.resumePosition)}
            to={resumeLinkFor({
              mediaType: item.resumeMediaType || "movie",
              id: item.id,
              season: item.resumeSeason,
              episode: item.resumeEpisode,
              server: item.resumeServer,
            })}
          />
        </div>
      ))}
    </HomeRow>
  );
}

function HomeRows() {
  const [feed, setFeed] = useState({ loading: true, rows: [], error: false });

  useEffect(() => {
    let alive = true;
    composeHome()
      .then((result) => {
        if (!alive) return;
        setFeed({ loading: false, rows: result.rows, error: false });
      })
      .catch(() => {
        if (!alive) return;
        setFeed({ loading: false, rows: [], error: true });
      });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <>
      <ContinueWatchingRow />

      {feed.loading ? <RowsSkeleton /> : null}

      {feed.rows.map((row, index) => (
        <RowSection key={row.id} row={row} index={index} />
      ))}

      {!feed.loading && feed.rows.length === 0 ? (
        <p className="mt-10 text-center text-sm text-white/50">
          The shelves could not be loaded right now. Check your connection and
          refresh.
        </p>
      ) : null}

      <div className="mb-6 mt-4 flex flex-col items-center gap-2 border-t border-white/5 pt-6 text-center">
        <p className="text-[11px] text-white/35">
          This product uses the TMDB API but is not endorsed or certified by
          TMDB.
        </p>
        <p className="text-[10px] uppercase tracking-[0.22em] text-white/20">
          Metadata by TMDB · WatchAll curates the shelves on your device
        </p>
      </div>
    </>
  );
}

export default HomeRows;
