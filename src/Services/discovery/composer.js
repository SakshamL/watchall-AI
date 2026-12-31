/**
 * The composer turns shelf specs into a finished home feed.
 *
 * Rules it enforces, in order:
 *   1. every row is full (>= 6 items) — fallback query first, then drop the row;
 *   2. nothing is duplicated inside a row, and no title appears in more than
 *      three rows on the page;
 *   3. rows are ordered hero -> continue -> personal -> trending -> new
 *      releases -> ready to play -> coming soon -> verticals -> most trending;
 *   4. personal rows only appear after five real interactions.
 */

import { TTL, tmdbGet } from "./tmdb";
import {
  applyGuards,
  injectUnseen,
  mmr,
  normalizeList,
  score,
  similarity,
} from "./scoring";
import { CONTENT_SHELVES, loadHero } from "./shelves";
import { availabilityEntries } from "./availability";
import { buildTaste } from "./taste";

export const MIN_ITEMS = 6;
const MMR_LIMIT = 40;

const rankAndTrim = (candidates, spec, limit) => {
  const seen = new Set();
  const scored = [];
  candidates.forEach((item) => {
    if (!item || seen.has(item.key)) return;
    if (!item.posterPath && !item.backdropPath) return;
    seen.add(item.key);
    scored.push({ ...item, __score: score(item, spec.weights) });
  });

  if (spec.sort === "date-asc") {
    return scored
      .filter((item) => item.date)
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(0, limit);
  }

  scored.sort((a, b) => b.__score - a.__score);
  const diverse = mmr(scored, Math.min(scored.length, MMR_LIMIT), 0.75);
  const guarded = applyGuards(diverse, { languageSpecific: spec.languageSpecific });
  return guarded.slice(0, limit);
};

const withBadge = (items, badgeFor) =>
  items.map((item, index) => ({ ...item, __badge: badgeFor?.(item, index) || "" }));

const shelfRow = (spec, items) => ({
  id: spec.id,
  title: spec.title,
  emoji: spec.emoji || "",
  eyebrow: spec.eyebrow || "",
  accent: spec.accent || "from-cyan-300 to-indigo-600",
  kind: spec.kind || "row",
  items,
});

const composeShelf = async (spec) => {
  let items = [];
  try {
    items = rankAndTrim(await spec.load(), spec, spec.limit || 18);
  } catch {
    items = [];
  }

  if (items.length < MIN_ITEMS && spec.fallback) {
    try {
      items = rankAndTrim(await spec.fallback(), spec, spec.limit || 18);
    } catch {
      /* keep whatever the first query returned */
    }
  }

  if (items.length < MIN_ITEMS) return null;

  if (spec.kind === "countdown") {
    items = withBadge(items, (item) => {
      const date = new Date(`${item.date}T00:00:00`);
      if (Number.isNaN(date.getTime())) return "";
      return date.toLocaleDateString(undefined, { month: "short", day: "numeric" }).toUpperCase();
    });
  }

  return shelfRow(spec, items);
};

/** Titles the viewer has already opened/played on this device. */
const buildReadyRow = () => {
  const entries = availabilityEntries();
  if (entries.length < MIN_ITEMS) return null;
  const items = entries.slice(0, 14).map((entry) => ({
    id: entry.id,
    key: entry.key,
    mediaType: entry.mediaType,
    title: entry.title,
    overview: "",
    posterPath: entry.posterPath,
    backdropPath: entry.backdropPath,
    rating: entry.rating,
    voteCount: entry.voteCount,
    popularity: entry.popularity,
    language: entry.language,
    countries: entry.countries || [],
    genreIds: entry.genreIds || [],
    date: entry.date || "",
    year: entry.year || "",
    collectionId: null,
    __badge: "Ready",
  }));
  return {
    id: "ready",
    title: "Ready to Play",
    emoji: "▶️",
    eyebrow: "Titles that worked on this device",
    accent: "from-emerald-300 to-teal-600",
    kind: "row",
    items,
  };
};

const discoverBy = async (mediaType, params) =>
  normalizeList(
    (
      await tmdbGet(
        `/discover/${mediaType}`,
        {
          include_adult: false,
          language: "en-US",
          sort_by: "popularity.desc",
          ...params,
        },
        TTL.discover,
      )
    )?.results,
    mediaType,
  );

const dedupeFranchise = (items, seed) => {
  const normalize = (value) =>
    String(value || "")
      .toLowerCase()
      .replace(/\[[^\]]*]/g, " ")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const seedTitle = normalize(seed.title);
  const seenCollections = new Set();
  const seenTitles = new Set();
  return items.filter((item) => {
    if (item.collectionId) {
      if (item.collectionId === seed.collectionId) return false;
      if (seenCollections.has(item.collectionId)) return false;
      seenCollections.add(item.collectionId);
    }
    const title = normalize(item.title);
    if (!title) return false;
    if (title === seedTitle || seenTitles.has(title)) return false;
    seenTitles.add(title);
    return true;
  });
};

/**
 * Metadata clustering for "More like this": TMDB similar + recommendations +
 * keyword search, then similarity-weighted scoring and MMR.
 */
export const moreLikeThis = async (seed, limit = 12) => {
  if (!seed?.id) return [];
  const type = seed.mediaType || "movie";

  const fetchList = (suffix) =>
    tmdbGet(`/${type}/${seed.id}/${suffix}`, { language: "en-US" }, TTL.similar)
      .then((data) => normalizeList(data?.results, type))
      .catch(() => []);

  const keywordPath = type === "tv" ? `/tv/${seed.id}/keywords` : `/movie/${seed.id}/keywords`;
  const keywordsPromise = tmdbGet(keywordPath, {}, TTL.similar)
    .then((data) => data?.keywords || data?.results || [])
    .catch(() => []);

  const [similar, recommendations, keywords] = await Promise.all([
    fetchList("similar"),
    fetchList("recommendations"),
    keywordsPromise,
  ]);

  const keywordLists = await Promise.all(
    keywords.slice(0, 2).map((keyword) =>
      discoverBy(type, {
        with_keywords: keyword.id,
        sort_by: "vote_count.desc",
        "vote_count.gte": 50,
      }).catch(() => []),
    ),
  );

  const primaryGenre = seed.genreIds?.[0];
  const genreList = primaryGenre
    ? await discoverBy(type, {
        with_genres: primaryGenre,
        with_original_language: seed.language || undefined,
        "vote_count.gte": 50,
      }).catch(() => [])
    : [];

  let pool = [...similar, ...recommendations, ...keywordLists.flat(), ...genreList];
  const seen = new Set();
  pool = pool.filter((item) => {
    if (!item || item.id === seed.id || seen.has(item.key)) return false;
    if (item.voteCount < 50) return false;
    if (!item.posterPath || !item.date) return false;
    seen.add(item.key);
    return true;
  });
  pool = dedupeFranchise(pool, seed);

  const scored = pool
    .map((item) => ({
      ...item,
      __score:
        0.4 * similarity(seed, item) +
        0.3 * score(item) +
        0.2 * (item.countries?.[0] && item.countries[0] === seed.countries?.[0] ? 1 : 0) +
        0.1 * (item.language && item.language === seed.language ? 1 : 0),
    }))
    .sort((a, b) => b.__score - a.__score);

  return applyGuards(mmr(scored, Math.min(scored.length, 40), 0.8), {
    languageSpecific: false,
  }).slice(0, limit);
};

const shortTitle = (title) => {
  const text = String(title || "").trim();
  return text.length > 34 ? `${text.slice(0, 31)}…` : text;
};

const personalRows = async (taste) => {
  if (!taste.hasProfile) return [];
  const rows = [];
  const recent = taste.recentTitles[0];

  if (recent) {
    const related = await moreLikeThis(recent, 14).catch(() => []);
    if (related.length >= MIN_ITEMS) {
      rows.push({
        id: "because_you_watched",
        title: `Because you watched ${shortTitle(recent.title)}`,
        emoji: "✨",
        eyebrow: "Picked from the same world",
        accent: "from-cyan-300 to-indigo-600",
        kind: "row",
        items: related,
      });
    }
  }

  const genre = taste.topGenres[0];
  const language = taste.topLanguages[0];
  if (rows.length < 3 && (genre || language)) {
    const mediaType = recent?.mediaType || "movie";
    const picked = await discoverBy(mediaType, {
      with_genres: genre || undefined,
      with_original_language: language || undefined,
      "vote_count.gte": 50,
      sort_by: "vote_count.desc",
    }).catch(() => []);
    const items = rankAndTrim(picked, { weights: undefined, languageSpecific: true }, 16);
    if (items.length >= MIN_ITEMS) {
      rows.push({
        id: "picked_for_you",
        title: "Picked for You",
        emoji: "🎯",
        eyebrow: "Based on what you have been opening",
        accent: "from-fuchsia-300 to-purple-700",
        kind: "row",
        items,
      });
    }
  }

  return rows.slice(0, 3);
};

const applyPageCap = (rows, maxPerTitle = 3) => {
  const counts = new Map();
  return rows
    .map((row) => {
      const items = row.items.filter((item) => {
        const used = counts.get(item.key) || 0;
        if (used >= maxPerTitle) return false;
        counts.set(item.key, used + 1);
        return true;
      });
      return { ...row, items };
    })
    .filter((row) => row.items.length >= MIN_ITEMS);
};

const ORDER = [
  "trending",
  "new_releases",
  "ready",
  "coming",
  "bollywood",
  "south_indian",
  "indian_tv",
  "hollywood",
  "anime",
  "kdrama",
  "cdrama",
  "western_tv",
  "most_trending",
];

/**
 * Builds the whole home page. Any shelf that fails is simply absent; a page
 * with twelve full rows is the target, never fifteen with holes.
 */
export const composeHome = async () => {
  const taste = buildTaste();

  const [hero, ...shelfResults] = await Promise.all([
    loadHero().catch(() => []),
    ...CONTENT_SHELVES.map((spec) => composeShelf(spec)),
    personalRows(taste).catch(() => []),
  ]);

  const personal = shelfResults.pop() || [];
  const byId = new Map();
  CONTENT_SHELVES.forEach((spec, index) => {
    const row = shelfResults[index];
    if (row) byId.set(spec.id, row);
  });
  const ready = buildReadyRow();
  if (ready) byId.set("ready", ready);

  const rows = [];
  personal.forEach((row) => rows.push(row));
  ORDER.forEach((id) => {
    const row = byId.get(id);
    if (row) rows.push(row);
  });

  // Catalogue coverage: force up to two unseen titles into deeper rows.
  const shown = new Set(rows.flatMap((row) => row.items.map((item) => item.key)));
  const unseen = (byId.get("most_trending")?.items || []).filter(
    (item) => !shown.has(item.key),
  );
  const covered = rows.map((row) =>
    row.items.length >= 10
      ? { ...row, items: injectUnseen(row.items, unseen, 2) }
      : row,
  );

  return {
    hero,
    rows: applyPageCap(covered),
    generatedAt: new Date().toISOString(),
  };
};
