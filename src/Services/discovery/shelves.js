/**
 * The fifteen shelves, encoded as data.
 *
 * Genre rows are the filter layer, not the shelf layer: the verticals below are
 * industry/language shelves (Bollywood, South Indian, K-Drama, ...) which is
 * what makes a page read as curated instead of "Popular items".
 */

import { tmdbGet, TTL } from "./tmdb";
import { normalizeList } from "./scoring";

const iso = (offsetDays) => {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return date.toISOString().slice(0, 10);
};

const movie = (params, ttl = TTL.discover) =>
  tmdbGet(
    "/discover/movie",
    {
      include_adult: false,
      language: "en-US",
      sort_by: "popularity.desc",
      ...params,
    },
    ttl,
  ).then((data) => normalizeList(data?.results, "movie"));

const tv = (params, ttl = TTL.discover) =>
  tmdbGet(
    "/discover/tv",
    {
      include_adult: false,
      language: "en-US",
      sort_by: "popularity.desc",
      include_null_first_air_dates: false,
      ...params,
    },
    ttl,
  ).then((data) => normalizeList(data?.results, "tv"));

const trending = (media = "all", window = "week", ttl = TTL.trending) =>
  tmdbGet(`/trending/${media}/${window}`, { language: "en-US" }, ttl).then((data) =>
    normalizeList(data?.results, media === "tv" ? "tv" : "movie"),
  );

const mergeLanguages = async (languages, build) => {
  const pages = await Promise.all(languages.map((language) => build(language)));
  const seen = new Set();
  const merged = [];
  pages.flat().forEach((item) => {
    if (seen.has(item.key)) return;
    seen.add(item.key);
    merged.push(item);
  });
  return merged;
};

export const SOUTH_LANGUAGES = ["ta", "te", "ml", "kn"];

/**
 * Ordered exactly as the brief specifies:
 * hero -> continue -> trending -> new_releases -> free_now -> coming
 *      -> [verticals] -> most_trending
 *
 * `load` is the primary query, `fallback` widens it when fewer than six usable
 * titles come back. A shelf that is still short is dropped by the composer.
 */
export const CONTENT_SHELVES = [
  {
    id: "trending",
    title: "Trending Now",
    emoji: "🔥",
    eyebrow: "What everyone is watching this week",
    accent: "from-orange-300 to-rose-600",
    kind: "row",
    limit: 18,
    load: () => trending("all", "week"),
    fallback: () => movie({ sort_by: "popularity.desc" }),
  },
  {
    id: "new_releases",
    title: "Fresh in Cinemas",
    emoji: "🎬",
    eyebrow: "Released in the last 45 days",
    accent: "from-cyan-300 to-blue-600",
    kind: "row",
    limit: 18,
    weights: { popularity: 0.2, rating: 0.1, freshness: 0.7 },
    load: () =>
      movie({
        sort_by: "primary_release_date.desc",
        "primary_release_date.gte": iso(-45),
        "primary_release_date.lte": iso(0),
        "vote_count.gte": 20,
      }),
    fallback: () =>
      movie({
        sort_by: "primary_release_date.desc",
        "primary_release_date.gte": iso(-120),
        "primary_release_date.lte": iso(0),
        "vote_count.gte": 5,
      }),
  },
  {
    id: "coming",
    title: "Coming Soon",
    emoji: "⏳",
    eyebrow: "Counting down to release",
    accent: "from-violet-300 to-indigo-700",
    kind: "countdown",
    limit: 14,
    sort: "date-asc",
    load: () =>
      movie({
        sort_by: "primary_release_date.asc",
        "primary_release_date.gte": iso(0),
        "primary_release_date.lte": iso(60),
        "vote_count.gte": 0,
      }),
    fallback: () =>
      movie({
        sort_by: "primary_release_date.asc",
        "primary_release_date.gte": iso(0),
        "primary_release_date.lte": iso(120),
      }),
  },
  {
    id: "bollywood",
    title: "Bollywood",
    emoji: "🎭",
    eyebrow: "Hindi cinema, front and centre",
    accent: "from-rose-400 to-red-700",
    kind: "row",
    limit: 18,
    languageSpecific: true,
    load: () =>
      movie({
        with_original_language: "hi",
        "vote_count.gte": 10,
      }),
    fallback: () =>
      movie({
        with_original_language: "hi",
        with_genres: 18,
        "vote_count.gte": 5,
      }),
  },
  {
    id: "south_indian",
    title: "South Indian",
    emoji: "🌶️",
    eyebrow: "Tamil · Telugu · Malayalam · Kannada",
    accent: "from-emerald-300 to-teal-600",
    kind: "row",
    limit: 18,
    languageSpecific: true,
    load: () =>
      mergeLanguages(SOUTH_LANGUAGES, (language) =>
        movie({ with_original_language: language, "vote_count.gte": 15 }),
      ),
    fallback: () =>
      mergeLanguages(SOUTH_LANGUAGES, (language) =>
        movie({ with_original_language: language, sort_by: "vote_count.desc" }),
      ),
  },
  {
    id: "indian_tv",
    title: "Indian Drama",
    emoji: "📺",
    eyebrow: "Serialised stories from India",
    accent: "from-amber-300 to-orange-600",
    kind: "row",
    limit: 18,
    languageSpecific: true,
    load: () => tv({ with_original_language: "hi", "vote_count.gte": 5 }),
    fallback: () => tv({ with_origin_country: "IN", "vote_count.gte": 5 }),
  },
  {
    id: "hollywood",
    title: "Hollywood",
    emoji: "🎥",
    eyebrow: "English-language crowd pleasers",
    accent: "from-sky-300 to-indigo-600",
    kind: "row",
    limit: 18,
    languageSpecific: true,
    load: () => movie({ with_original_language: "en", "vote_count.gte": 50 }),
    fallback: () => movie({ with_original_language: "en", with_genres: "28|35" }),
  },
  {
    id: "anime",
    title: "Top Anime",
    emoji: "🌸",
    eyebrow: "Japanese animation, series first",
    accent: "from-pink-300 to-fuchsia-700",
    kind: "row",
    limit: 18,
    languageSpecific: true,
    load: () =>
      tv({ with_genres: 16, with_origin_country: "JP", "vote_count.gte": 20 }),
    fallback: () => movie({ with_genres: 16, "vote_count.gte": 50 }),
  },
  {
    id: "kdrama",
    title: "Original K-Dramas",
    emoji: "🇰🇷",
    eyebrow: "Korean series worth the binge",
    accent: "from-cyan-300 to-teal-700",
    kind: "row",
    limit: 18,
    languageSpecific: true,
    load: () => tv({ with_origin_country: "KR", "vote_count.gte": 10 }),
    fallback: () => tv({ with_original_language: "ko", "vote_count.gte": 10 }),
  },
  {
    id: "cdrama",
    title: "Original C-Dramas",
    emoji: "🏮",
    eyebrow: "Chinese series, subtitled",
    accent: "from-red-300 to-rose-700",
    kind: "row",
    limit: 18,
    languageSpecific: true,
    load: () => tv({ with_origin_country: "CN", "vote_count.gte": 10 }),
    fallback: () => tv({ with_original_language: "zh", "vote_count.gte": 10 }),
  },
  {
    id: "western_tv",
    title: "Western TV",
    emoji: "🍿",
    eyebrow: "The shows everyone quotes",
    accent: "from-lime-300 to-emerald-600",
    kind: "row",
    limit: 18,
    languageSpecific: true,
    load: () => tv({ with_original_language: "en", "vote_count.gte": 100 }),
    fallback: () => tv({ with_origin_country: "US", "vote_count.gte": 50 }),
  },
  {
    id: "most_trending",
    title: "Most Trending",
    emoji: "📈",
    eyebrow: "Today's biggest jumps",
    accent: "from-yellow-300 to-amber-600",
    kind: "ranked",
    limit: 10,
    load: () => trending("all", "day"),
    fallback: () => trending("all", "week"),
  },
];

/** Hero picks: trending titles that actually have a 16:9 backdrop. */
export const loadHero = async () => {
  const lists = await Promise.all([
    trending("all", "week").catch(() => []),
    movie({
      sort_by: "popularity.desc",
      "primary_release_date.gte": iso(-60),
      "primary_release_date.lte": iso(0),
    }).catch(() => []),
  ]);
  const seen = new Set();
  return lists
    .flat()
    .filter((item) => item.backdropPath)
    .filter((item) => {
      if (seen.has(item.key)) return false;
      seen.add(item.key);
      return true;
    })
    .slice(0, 6);
};
