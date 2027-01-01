export const config = { runtime: "edge" };

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const TOKEN_PATTERN = /\\"token\\":\\"([^\\"]+)\\"/;

function clean(text) {
  return String(text || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export default async function handler(request) {
  const out = { runtime: "edge", colo: request.headers.get("x-vercel-id") || "" };
  try {
    const trace = await fetch("https://vidly.pro/cdn-cgi/trace");
    out.trace = clean(await trace.text()).slice(0, 500);
    const pageRes = await fetch("https://vidly.pro/movie/1709391", {
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
    });
    const html = await pageRes.text();
    const match = html.match(TOKEN_PATTERN);
    const cookie = pageRes.headers.get("set-cookie") || "";
    out.page = {
      status: pageRes.status,
      bytes: html.length,
      token: !!match,
      cookie: !!cookie,
      cfCache: pageRes.headers.get("cf-cache-status") || "",
    };
    if (match) {
      const qs = new URLSearchParams({
        kind: "movie",
        provider: "",
        t: match[1],
        tmdb: "1709391",
      }).toString();
      const res = await fetch(`https://vidly.pro/api/sources?${qs}`, {
        headers: {
          "User-Agent": UA,
          Accept: "application/json, text/plain, */*",
          Referer: "https://vidly.pro/movie/1709391",
          Origin: "https://vidly.pro",
          ...(cookie ? { Cookie: cookie } : {}),
        },
      });
      const text = await res.text();
      out.api = {
        status: res.status,
        bytes: text.length,
        cfMitigated: res.headers.get("cf-mitigated") || "",
        headers: Object.fromEntries(res.headers.entries()),
        text: clean(text).slice(0, 900),
      };
    }
  } catch (error) {
    out.error = String(error?.message || error).slice(0, 200);
  }
  return new Response(JSON.stringify(out), {
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
