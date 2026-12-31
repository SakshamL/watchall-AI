/**
 * Ranking primitives for the discovery shelves.
 *
 * Everything here is pure and cheap: a Bayesian weighted rating, a freshness
 * curve, a genre/collection similarity measure and an MMR re-ranker. The goal
 * is a page that feels hand-picked without any per-user training or backend.
 */

export const GENRE_NAMES = {
  28: "Action",
  12: "Adventure",
  16: "Animation",
  35: "Comedy",
  80: "Crime",
  99: "Documentary",
  18: "Drama",
  10751: "Family",
  14: "Fantasy",
  36: "History",
  27: "Horror",
  10402: "Music",
  9648: "Mystery",
  10749: "Romance",
  878: "Science Fiction",
  10770: "TV Movie",
  53: "Thriller",
  10752: "War",
  37: "Western",
};

const PRIOR_COUNT = 500;
const PRIOR_MEAN = 6.8;

export const weightedRating = (voteAverage, voteCount) => {
  const votes = Number(voteCount) || 0;
  const avg = Number(voteAverage) || 0;
  return (votes / (votes + PRIOR_COUNT)) * avg + (PRIOR_COUNT / (votes + PRIOR_COUNT)) * PRIOR_MEAN;
};

const daysSince = (dateString) => {
  const time = Date.parse(dateString || "");
  if (!Number.isFinite(time)) return 3650;
  return Math.max(0, (Date.now() - time) / 86_400_000);
};

/**
 * 0.55 popularity + 0.35 Bayesian rating + 0.10 freshness.
 * Shelf specs override the weights (new releases lean on freshness, "Free Now"
 * leans on popularity).
 */
export const score = (title, weights = { popularity: 0.55, rating: 0.35, freshness: 0.1 }) => {
  const pop = Math.log(1 + (Number(title.popularity) || 0)) / 10;
  const rating = weightedRating(title.rating, title.voteCount) / 10;
  const freshness = Math.exp(-daysSince(title.date) / 180);
  return (
    (weights.popularity ?? 0) * pop +
    (weights.rating ?? 0) * rating +
    (weights.freshness ?? 0) * freshness
  );
};

const jaccard = (a = [], b = []) => {
  const left = new Set(a);
  const right = new Set(b);
  if (!left.size && !right.size) return 0;
  let intersection = 0;
  left.forEach((value) => {
    if (right.has(value)) intersection += 1;
  });
  return intersection / (left.size + right.size - intersection);
};

export const similarity = (a, b) => {
  const genreScore = jaccard(a.genreIds, b.genreIds);
  const sameCollection =
    a.collectionId && b.collectionId && a.collectionId === b.collectionId ? 1 : 0;
  const sameLanguage = a.language && a.language === b.language ? 1 : 0;
  return 0.6 * genreScore + 0.25 * sameCollection + 0.15 * sameLanguage;
};

/**
 * Maximal marginal relevance: keep the best-scoring titles but penalise a
 * candidate that looks like something already picked. `lambda` near 1 means
 * "trust the score", near 0 means "spread the row out".
 */
export const mmr = (candidates, limit, lambda = 0.75) => {
  const pool = [...candidates];
  const picked = [];
  while (picked.length < limit && pool.length) {
    let bestIndex = 0;
    let bestValue = -Infinity;
    pool.forEach((candidate, index) => {
      const redundancy = picked.length
        ? Math.max(...picked.map((chosen) => similarity(candidate, chosen)))
        : 0;
      const value = lambda * candidate.__score - (1 - lambda) * redundancy;
      if (value > bestValue) {
        bestValue = value;
        bestIndex = index;
      }
    });
    picked.push(pool.splice(bestIndex, 1)[0]);
  }
  return picked;
};

/**
 * Hard guards that stop a row looking like a franchise dump or a single-language
 * bucket. `languageSpecific` rows are exempt from the language cap.
 */
export const applyGuards = (items, { languageSpecific = false } = {}) => {
  const collectionCount = new Map();
  const genreCount = new Map();
  const languageCount = new Map();
  const out = [];

  for (const item of items) {
    if (item.collectionId) {
      const used = collectionCount.get(item.collectionId) || 0;
      if (used >= 2) continue;
    }
    const primaryGenre = item.genreIds?.[0];
    if (primaryGenre) {
      const used = genreCount.get(primaryGenre) || 0;
      if (used >= 3) continue;
    }
    if (!languageSpecific && item.language) {
      const used = languageCount.get(item.language) || 0;
      const allowed = Math.max(3, Math.ceil(items.length * 0.6));
      if (used >= allowed) continue;
    }
    if (item.collectionId) {
      collectionCount.set(item.collectionId, (collectionCount.get(item.collectionId) || 0) + 1);
    }
    if (primaryGenre) genreCount.set(primaryGenre, (genreCount.get(primaryGenre) || 0) + 1);
    if (item.language) languageCount.set(item.language, (languageCount.get(item.language) || 0) + 1);
    out.push(item);
  }
  return out;
};

/**
 * Catalogue-coverage injection: up to two unseen titles are pushed in at
 * position 7+ so the page slowly rotates instead of showing the same 30 cards
 * forever.
 */
export const injectUnseen = (row, unseen, max = 2) => {
  if (!unseen?.length) return row;
  const out = [...row];
  unseen.slice(0, max).forEach((item, index) => {
    const position = Math.min(6 + index, Math.max(0, out.length - 1));
    if (out.some((existing) => existing.key === item.key)) return;
    out.splice(position, 0, item);
  });
  return out.slice(0, Math.max(row.length, 12));
};

const yearOf = (date) => String(date || "").slice(0, 4);

/** Normalises a TMDB list item into the shape every shelf works with. */
export const normalizeTitle = (raw, fallbackType = "movie") => {
  if (!raw || raw.id == null || raw.adult) return null;
  if (raw.media_type === "person") return null;
  const title = raw.title || raw.name || raw.original_title || raw.original_name;
  if (!title) return null;

  const mediaType =
    raw.media_type === "tv" || raw.media_type === "movie"
      ? raw.media_type
      : fallbackType;

  const date = raw.release_date || raw.first_air_date || "";

  return {
    id: raw.id,
    key: `${mediaType}-${raw.id}`,
    mediaType,
    title,
    overview: raw.overview || "",
    posterPath: raw.poster_path || null,
    backdropPath: raw.backdrop_path || null,
    rating: Number(raw.vote_average) || 0,
    voteCount: Number(raw.vote_count) || 0,
    popularity: Number(raw.popularity) || 0,
    language: raw.original_language || "",
    countries: raw.origin_country || [],
    genreIds: raw.genre_ids || [],
    date,
    year: yearOf(date),
    collectionId: raw.belongs_to_collection?.id || null,
  };
};

export const normalizeList = (results, fallbackType = "movie") =>
  (Array.isArray(results) ? results : [])
    .map((item) => normalizeTitle(item, fallbackType))
    .filter(Boolean);

export const genreNames = (ids = []) =>
  ids.map((id) => GENRE_NAMES[id]).filter(Boolean);
