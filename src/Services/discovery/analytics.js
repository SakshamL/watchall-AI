/**
 * Six analytics events, stored locally.
 *
 * There is no analytics backend and no third-party SDK: events are appended to
 * a bounded ring buffer in localStorage so the owner can inspect row CTR and
 * coverage from the browser console with `window.watchAllAnalytics.report()`.
 */

const KEY = "watchall:analytics:v1";
const MAX_EVENTS = 800;

const read = () => {
  try {
    const raw = JSON.parse(window.localStorage.getItem(KEY) || "[]");
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
};

const write = (events) => {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(events.slice(-MAX_EVENTS)));
  } catch {
    /* storage full or disabled: analytics must never break playback */
  }
};

export const track = (event, props = {}) => {
  const entry = { event, at: Date.now(), ...props };
  write([...read(), entry]);
  if (import.meta.env.DEV) {
    // Helps while tuning rows; stripped from production builds.
    console.debug("[watchall]", event, props);
  }
  return entry;
};

export const trackRowImpression = (rowId, position, items) =>
  track("row_impression", { row_id: rowId, position, items });

export const trackCardImpression = (rowId, tmdbId, position) =>
  track("card_impression", { row_id: rowId, tmdb_id: tmdbId, position });

export const trackCardClick = (rowId, tmdbId, position) =>
  track("card_click", { row_id: rowId, tmdb_id: tmdbId, position });

export const trackPlayStart = (tmdbId, rowId) =>
  track("play_start", { tmdb_id: tmdbId, row_id: rowId });

export const trackPlayProgress = (tmdbId, pct) =>
  track("play_progress", { tmdb_id: tmdbId, pct });

export const trackPlayComplete = (tmdbId) =>
  track("play_complete", { tmdb_id: tmdbId });

export const trackRowMoreClick = (rowId) => track("row_more_click", { row_id: rowId });

export const trackSearch = (query, clicked) => track("search", { q: query, clicked });

export const readEvents = () => read();

export const clearEvents = () => write([]);

/** Console report: impressions, clicks and CTR per row. */
export const report = () => {
  const events = read();
  const rows = new Map();
  const bump = (id, field) => {
    if (!id) return;
    const entry = rows.get(id) || { impressions: 0, clicks: 0, plays: 0 };
    entry[field] += 1;
    rows.set(id, entry);
  };
  events.forEach((event) => {
    if (event.event === "row_impression") bump(event.row_id, "impressions");
    if (event.event === "card_click") bump(event.row_id, "clicks");
    if (event.event === "play_start") bump(event.row_id, "plays");
  });
  return [...rows.entries()]
    .map(([row, value]) => ({
      row,
      ...value,
      ctr: value.impressions ? +(value.clicks / value.impressions).toFixed(3) : 0,
    }))
    .sort((a, b) => b.ctr - a.ctr);
};

if (typeof window !== "undefined") {
  window.watchAllAnalytics = { read: readEvents, report, clear: clearEvents };
}
