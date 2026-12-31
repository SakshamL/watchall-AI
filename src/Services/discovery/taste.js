/**
 * Local taste profile built from the availability ledger (titles the viewer
 * opened) and resume points. No login, no server, no model.
 *
 * Recency weighting: today 1.0, 30 days 0.4, 90 days 0.15, older 0.05.
 */

import { availabilityEntries } from "./availability";
import { resumeKey } from "../../Components/Player/playerUtils";

const recencyWeight = (at) => {
  const days = Math.max(0, (Date.now() - (at || 0)) / 86_400_000);
  if (days <= 1) return 1;
  if (days <= 30) return 0.4 + 0.6 * (1 - days / 30);
  if (days <= 90) return 0.15 + 0.25 * (1 - (days - 30) / 60);
  return 0.05;
};

const bump = (map, key, amount) => {
  if (!key) return;
  map.set(key, (map.get(key) || 0) + amount);
};

const top = (map, count) =>
  [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, count).map(([key]) => key);

const resumeIds = () => {
  try {
    const prefix = resumeKey("");
    return Object.keys(window.localStorage)
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length))
      .map((raw) => raw.replace(/^movie-/, "").split("-")[0])
      .filter((id) => /^\d+$/.test(id))
      .map(Number);
  } catch {
    return [];
  }
};

export const buildTaste = () => {
  const entries = availabilityEntries();
  const genres = new Map();
  const languages = new Map();
  const countries = new Map();

  entries.forEach((entry) => {
    const weight = recencyWeight(entry.at);
    (entry.genreIds || []).forEach((id) => bump(genres, id, weight));
    bump(languages, entry.language, weight);
    (entry.countries || []).forEach((code) => bump(countries, code, weight));
  });

  const resume = resumeIds();
  resume.forEach((id, index) => {
    const entry = entries.find((candidate) => candidate.id === id);
    if (!entry) return;
    const weight = 0.8 / (index + 1);
    (entry.genreIds || []).forEach((genre) => bump(genres, genre, weight));
    bump(languages, entry.language, weight);
  });

  return {
    topGenres: top(genres, 3),
    topLanguages: top(languages, 3),
    topCountries: top(countries, 3),
    recentTitles: entries.slice(0, 12),
    // Personal rows only switch on after five real interactions, so a brand-new
    // viewer never sees a "Because you watched" row built from one click.
    plays: entries.length,
    hasProfile: entries.length >= 5,
  };
};
