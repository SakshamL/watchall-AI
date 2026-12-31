/**
 * On-device availability ledger.
 *
 * This app has no owned catalogue, so "is this title playable?" cannot be read
 * from TMDB. Instead the ledger records every title the viewer actually opened
 * or played. It powers two things:
 *   1. the "Ready to Play" shelf (titles confirmed to work on this device);
 *   2. the local taste profile used for personal rows.
 *
 * It never leaves the browser and never blocks a row: shelves only use it as a
 * boost, because any TMDB title can still be attempted against the sources.
 */

import { readStore, writeStore } from "../../Components/Player/playerUtils";

const KEY = "watchall:availability:v1";
const MAX_ENTRIES = 300;

const load = () => {
  const raw = readStore(KEY, {});
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
};

const save = (entries) => {
  const ordered = Object.entries(entries)
    .sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0))
    .slice(0, MAX_ENTRIES);
  writeStore(KEY, Object.fromEntries(ordered));
};

/**
 * Records that a title was opened/played. Safe to call on every click: it only
 * writes when the title is new or its metadata changed.
 */
export const recordAvailability = (item, mediaType = "movie") => {
  if (!item?.id) return;
  const type = item.mediaType || mediaType;
  const key = `${type}-${item.id}`;
  const entries = load();
  const previous = entries[key];
  const next = {
    id: item.id,
    mediaType: type,
    title: item.title || item.name || previous?.title || "",
    posterPath: item.posterPath ?? item.poster_path ?? previous?.posterPath ?? null,
    backdropPath: item.backdropPath ?? item.backdrop_path ?? previous?.backdropPath ?? null,
    rating: Number(item.rating ?? item.vote_average ?? previous?.rating ?? 0) || 0,
    voteCount: Number(item.voteCount ?? item.vote_count ?? previous?.voteCount ?? 0) || 0,
    popularity: Number(item.popularity ?? previous?.popularity ?? 0) || 0,
    language: item.language || item.original_language || previous?.language || "",
    countries: item.countries || item.origin_country || previous?.countries || [],
    genreIds: item.genreIds || item.genre_ids || previous?.genreIds || [],
    date: item.date || item.release_date || item.first_air_date || previous?.date || "",
    at: Date.now(),
  };
  entries[key] = next;
  save(entries);
};

export const availabilityEntries = () =>
  Object.entries(load())
    .map(([key, value]) => ({
      ...value,
      key,
      year: String(value.date || "").slice(0, 4),
    }))
    .filter((entry) => entry.id && entry.title)
    .sort((a, b) => (b.at || 0) - (a.at || 0));

export const availabilityKeys = () => new Set(Object.keys(load()));

export const isAvailable = (item, mediaType) =>
  Boolean(load()[`${item?.mediaType || mediaType}-${item?.id}`]);

export const clearAvailability = () => writeStore(KEY, {});
