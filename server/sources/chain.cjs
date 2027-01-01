/**
 * Source chain.
 *
 * Order (from the streaming research):
 *   1. NetMirror   — direct MP4, CORS-open, ~1 s
 *   2. Netnaija    — direct MP4, CORS-open, ~1–3 s (already integrated)
 *   3. 4KHDHub     — 1080p H.264, 3–8 s scrape
 *   4. VixSrc      — HLS ladder, Cloudflare-protected
 *
 * 1 and 2 are hedged (run together, first success wins) because both are fast
 * and they cover different catalogues. 3 and 4 only run when the fast tier fails.
 */

const { resolveNetMirror } = require("./netmirror.cjs");
const { resolveKhdHub } = require("./khdhub.cjs");
const { resolveHdhub4u } = require("./hdhub4u.cjs");
const { resolveVixSrc } = require("./vixsrc.cjs");
const { resolveMovy } = require("./movy.cjs");
const { resolveVidRock } = require("./vidrock.cjs");

const FAST_TIER_MS = Number(process.env.CHAIN_FAST_MS) || 7000;
const KHUB_MS = Number(process.env.CHAIN_KHDHUB_MS) || 10000;
const VIXSRC_MS = Number(process.env.CHAIN_VIXSRC_MS) || 8000;
const VIDLY_MS = Number(process.env.CHAIN_VIDLY_MS) || 12000;

function timed(name, task, diagnostics) {
  const started = Date.now();
  return Promise.resolve()
    .then(task)
    .then((value) => {
      diagnostics.push({ source: name, ms: Date.now() - started, ok: !!value });
      return value;
    })
    .catch((error) => {
      diagnostics.push({
        source: name,
        ms: Date.now() - started,
        ok: false,
        error: String(error?.message || error).slice(0, 120),
      });
      return null;
    });
}

function hedge(tasks, budgetMs) {
  return new Promise((resolve) => {
    let settled = false;
    let pending = tasks.length;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), budgetMs);

    tasks.forEach((task) => {
      Promise.resolve(task)
        .then((value) => {
          if (value) {
            clearTimeout(timer);
            finish(value);
            return;
          }
          pending -= 1;
          if (pending === 0) {
            clearTimeout(timer);
            finish(null);
          }
        })
        .catch(() => {
          pending -= 1;
          if (pending === 0) {
            clearTimeout(timer);
            finish(null);
          }
        });
    });
  });
}

function withTimeout(promise, ms) {
  return Promise.race([
    Promise.resolve(promise),
    new Promise((resolve) => setTimeout(() => resolve(null), ms)),
  ]);
}

async function resolveChain(
  params,
  {
    resolveNetnaija,
    resolveHdhub4uFn,
    resolveMovyFn,
    resolveVidRockFn,
    resolveVidlyFn,
    resolveVaPlayerFn,
  } = {}
) {
  const diagnostics = [];
  const started = Date.now();
  const excluded = new Set(params.exclude || []);

  // VidRock is tried FIRST in auto mode, then VaPlayer (Server 11), then
  // Movy, then Vidly, then the hedged fast tier.
  let result = null;
  if (resolveVidRockFn && !excluded.has("vidrock")) {
    result = await timed(
      "vidrock",
      () => withTimeout(resolveVidRockFn(params), Number(process.env.CHAIN_VIDROCK_MS) || 9000),
      diagnostics
    );
  }

  if (!result && resolveVaPlayerFn && !excluded.has("vaplayer")) {
    result = await timed(
      "vaplayer",
      () =>
        withTimeout(
          resolveVaPlayerFn(params),
          Number(process.env.CHAIN_VAPLAYER_MS) || 20000
        ),
      diagnostics
    );
  }

  if (!result && resolveMovyFn && !excluded.has("movy")) {
    result = await timed(
      "movy",
      () => withTimeout(resolveMovyFn(params), Number(process.env.CHAIN_MOVY_MS) || 9000),
      diagnostics
    );
  }

  if (!result && resolveVidlyFn && !excluded.has("vidly")) {
    result = await timed(
      "vidly",
      () => withTimeout(resolveVidlyFn(params), VIDLY_MS),
      diagnostics
    );
  }

  if (!result) {
    const fastTasks = [];
    if (!excluded.has("netmirror")) {
      fastTasks.push(timed("netmirror", () => resolveNetMirror(params), diagnostics));
    }
    if (resolveNetnaija && !excluded.has("netnaija")) {
      fastTasks.push(timed("netnaija", () => resolveNetnaija(params), diagnostics));
    }
    if (!fastTasks.length) fastTasks.push(Promise.resolve(null));
    result = await hedge(fastTasks, FAST_TIER_MS);
  }

  if (!result && !excluded.has("khdhub")) {
    result = await timed(
      "khdhub",
      () => withTimeout(resolveKhdHub(params), KHUB_MS),
      diagnostics
    );
  }

  if (!result && resolveHdhub4uFn && !excluded.has("hdhub4u")) {
    result = await timed(
      "hdhub4u",
      () => withTimeout(resolveHdhub4uFn(params), KHUB_MS),
      diagnostics
    );
  }

  if (!result && !excluded.has("vixsrc")) {
    result = await timed(
      "vixsrc",
      () => withTimeout(resolveVixSrc(params), VIXSRC_MS),
      diagnostics
    );
  }

  return {
    result,
    diagnostics,
    ms: Date.now() - started,
  };
}

module.exports = { resolveChain };
