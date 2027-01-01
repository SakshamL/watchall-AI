export const config = { runtime: "edge" };

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const TOKEN_PATTERN = /\\"token\\":\\"([^\\"]+)\\"/;

export default async function handler(request) {
  const out = { runtime: "edge", colo: request.headers.get("x-vercel-id") || "", tests: [] };
  try {
    const page = await fetch("https://vidly.pro/movie/1709391", {
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
    });
    const html = await page.text();
    const match = html.match(TOKEN_PATTERN);
    out.page = { status: page.status, bytes: html.length, token: !!match };
    if (match) {
      const qs = new URLSearchParams({
        kind: "movie",
        provider: "",
        t: match[1],
        tmdb: "1709391",
      }).toString();
      const cases = [
        ["noParams", "https://vidly.pro/api/sources"],
        ["normal", `https://vidly.pro/api/sources?${qs}`],
        ["trailing", `https://vidly.pro/api/sources/?${qs}`],
        ["doubleSlash", `https://vidly.pro/api//sources?${qs}`],
        ["dot", `https://vidly.pro/api/./sources?${qs}`],
        ["encodedApi", `https://vidly.pro/%61pi/sources?${qs}`],
        ["encodedSources", `https://vidly.pro/api/%73ources?${qs}`],
        ["encodedSlash", `https://vidly.pro/api%2Fsources?${qs}`],
        ["randomPage", "https://vidly.pro/movie/99999991"],
      ];
      for (const [name, url] of cases) {
        try {
          const started = Date.now();
          const res = await fetch(url, {
            headers: {
              "User-Agent": UA,
              Accept: "application/json, text/plain, */*",
              Referer: "https://vidly.pro/movie/1709391",
              Origin: "https://vidly.pro",
            },
          });
          const text = await res.text();
          out.tests.push({
            name,
            status: res.status,
            ms: Date.now() - started,
            bytes: text.length,
            v1: text.startsWith("v1."),
            snippet: text.startsWith("v1.") ? "" : text.replace(/\s+/g, " ").slice(0, 100),
          });
        } catch (error) {
          out.tests.push({ name, error: String(error?.message || error).slice(0, 100) });
        }
      }
    }
  } catch (error) {
    out.error = String(error?.message || error).slice(0, 200);
  }
  return new Response(JSON.stringify(out), {
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
