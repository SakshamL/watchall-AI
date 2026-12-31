/**
 * Collection pages behind every "More" link on the discovery shelves.
 *
 * Each entry pages through the same query as its home row, so a "More" link
 * always has a real destination and never dead-ends.
 */

import { tmdbGet } from "./tmdb";

const iso = (offsetDays) => {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return date.toISOString().slice(0, 10);
};

const page = (path, params) => (pageNumber = 1) =>
  tmdbGet(path, { include_adult: false, language: "en-US", page: pageNumber, ...params });

const discover = (mediaType, params) => page(`/discover/${mediaType}`, params);

const SOUTH = "ta|te|ml|kn";

export const DISCOVERY_COLLECTIONS = [
  {
    id: "trending",
    title: "Trending Now",
    eyebrow: "What everyone is watching this week",
    description:
      "The titles climbing the global charts right now, refreshed every few hours.",
    mediaType: "movie",
    variant: "poster",
    accent: "from-orange-300 to-rose-600",
    fetchPage: page("/trending/all/week", {}),
  },
  {
    id: "new_releases",
    title: "Fresh in Cinemas",
    eyebrow: "Released in the last 45 days",
    description:
      "New theatrical releases, ranked so a well-reviewed film beats a barely-seen one.",
    mediaType: "movie",
    variant: "poster",
    accent: "from-cyan-300 to-blue-600",
    fetchPage: discover("movie", {
      sort_by: "primary_release_date.desc",
      "primary_release_date.gte": iso(-45),
      "primary_release_date.lte": iso(0),
      "vote_count.gte": 20,
    }),
  },
  {
    id: "coming",
    title: "Coming Soon",
    eyebrow: "Counting down to release",
    description: "Films arriving in the next two months, soonest first.",
    mediaType: "movie",
    variant: "poster",
    accent: "from-violet-300 to-indigo-700",
    fetchPage: discover("movie", {
      sort_by: "primary_release_date.asc",
      "primary_release_date.gte": iso(0),
      "primary_release_date.lte": iso(60),
    }),
  },
  {
    id: "bollywood",
    title: "Bollywood",
    eyebrow: "Hindi cinema, front and centre",
    description: "Hindi-language films with a real audience behind them.",
    mediaType: "movie",
    variant: "poster",
    accent: "from-rose-400 to-red-700",
    fetchPage: discover("movie", {
      with_original_language: "hi",
      "vote_count.gte": 10,
    }),
  },
  {
    id: "south_indian",
    title: "South Indian",
    eyebrow: "Tamil · Telugu · Malayalam · Kannada",
    description:
      "The four South Indian film industries in one list, sorted by what people are watching.",
    mediaType: "movie",
    variant: "poster",
    accent: "from-emerald-300 to-teal-600",
    fetchPage: discover("movie", {
      with_original_language: SOUTH,
      "vote_count.gte": 15,
    }),
  },
  {
    id: "indian_tv",
    title: "Indian Drama",
    eyebrow: "Serialised stories from India",
    description: "Hindi-language series with enough episodes to settle in for.",
    mediaType: "tv",
    variant: "poster",
    accent: "from-amber-300 to-orange-600",
    fetchPage: discover("tv", {
      with_original_language: "hi",
      include_null_first_air_dates: false,
      "vote_count.gte": 5,
    }),
  },
  {
    id: "hollywood",
    title: "Hollywood",
    eyebrow: "English-language crowd pleasers",
    description: "English-language films, filtered so the list stays watchable.",
    mediaType: "movie",
    variant: "poster",
    accent: "from-sky-300 to-indigo-600",
    fetchPage: discover("movie", {
      with_original_language: "en",
      "vote_count.gte": 50,
    }),
  },
  {
    id: "anime",
    title: "Top Anime",
    eyebrow: "Japanese animation, series first",
    description: "Animated series from Japan with a real following.",
    mediaType: "tv",
    variant: "poster",
    accent: "from-pink-300 to-fuchsia-700",
    fetchPage: discover("tv", {
      with_genres: 16,
      with_origin_country: "JP",
      include_null_first_air_dates: false,
      "vote_count.gte": 20,
    }),
  },
  {
    id: "kdrama",
    title: "Original K-Dramas",
    eyebrow: "Korean series worth the binge",
    description: "Korean series, from romance to revenge.",
    mediaType: "tv",
    variant: "poster",
    accent: "from-cyan-300 to-teal-700",
    fetchPage: discover("tv", {
      with_origin_country: "KR",
      include_null_first_air_dates: false,
      "vote_count.gte": 10,
    }),
  },
  {
    id: "cdrama",
    title: "Original C-Dramas",
    eyebrow: "Chinese series, subtitled",
    description: "Chinese series across costume drama, mystery and romance.",
    mediaType: "tv",
    variant: "poster",
    accent: "from-red-300 to-rose-700",
    fetchPage: discover("tv", {
      with_origin_country: "CN",
      include_null_first_air_dates: false,
      "vote_count.gte": 10,
    }),
  },
  {
    id: "western_tv",
    title: "Western TV",
    eyebrow: "The shows everyone quotes",
    description: "English-language series with a large, established audience.",
    mediaType: "tv",
    variant: "poster",
    accent: "from-lime-300 to-emerald-600",
    fetchPage: discover("tv", {
      with_original_language: "en",
      include_null_first_air_dates: false,
      "vote_count.gte": 100,
    }),
  },
  {
    id: "most_trending",
    title: "Most Trending",
    eyebrow: "Today's biggest jumps",
    description: "The ten titles moving fastest today.",
    mediaType: "movie",
    variant: "ranked",
    limit: 10,
    accent: "from-yellow-300 to-amber-600",
    fetchPage: page("/trending/all/day", {}),
  },
];

export const findDiscoveryCollection = (id) =>
  DISCOVERY_COLLECTIONS.find((spec) => spec.id === id) || null;
