export const config = { runtime: "edge" };

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const TOKEN_PATTERN = /\\"token\\":\\"([^\\"]+)\\"/;

export default async function handler(request) {
  const out = { runtime: "edge", colo: request.headers.get("x-vercel-id") || "" };
  try {
    const path = new URL(request.url).searchParams.get("path") || "/movie/1709391";
    const page = await fetch(`https://vidly.pro${path}`, {
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
    });
    const html = await page.text();
    const match = html.match(TOKEN_PATTERN);
    out.page = {
      status: page.status,
      bytes: html.length,
      cfCache: page.headers.get("cf-cache-status") || "",
      token: !!match,
    };
    if (match) {
      const params = new URLSearchParams({
        kind: "movie",
        provider: "",
        t: match[1],
        tmdb: "1709391",
      });
      const api = await fetch(`https://vidly.pro/api/sources?${params}`, {
        headers: {
          "User-Agent": UA,
          Referer: "https://vidly.pro/movie/1709391",
          Origin: "https://vidly.pro",
          Accept: "application/json, text/plain, */*",
        },
      });
      const text = await api.text();
      out.sources = {
        status: api.status,
        bytes: text.length,
        cfCache: api.headers.get("cf-cache-status") || "",
        cfMitigated: api.headers.get("cf-mitigated") || "",
        v1: text.startsWith("v1."),
        snippet: text.replace(/\s+/g, " ").slice(0, 220),
      };
    }
  } catch (error) {
    out.error = String(error?.message || error).slice(0, 200);
  }
  return new Response(JSON.stringify(out), {
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
