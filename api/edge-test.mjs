export const config = { runtime: "edge" };

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const TOKEN_PATTERN = /\\"token\\":\\"([^\\"]+)\\"/;

export default async function handler(request) {
  const out = { runtime: "edge", colo: request.headers.get("x-vercel-id") || "", tests: [] };
  const run = async (name, url, init = {}) => {
    try {
      const started = Date.now();
      const res = await fetch(url, { ...init, headers: { "User-Agent": UA, Accept: "application/json, text/plain, */*", ...(init.headers || {}) } });
      const text = await res.text();
      out.tests.push({
        name,
        status: res.status,
        ms: Date.now() - started,
        bytes: text.length,
        v1: text.includes("v1."),
        snippet: text.includes("v1.") ? "" : text.replace(/\s+/g, " ").slice(0, 120),
      });
    } catch (error) {
      out.tests.push({ name, error: String(error?.message || error).slice(0, 100) });
    }
  };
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
      const apiUrl = `https://vidly.pro/api/sources?${qs}`;
      const baseHeaders = {
        Accept: "application/json, text/plain, */*",
        Referer: "https://vidly.pro/movie/1709391",
        Origin: "https://vidly.pro",
      };
      const uas = {
        googlebot: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
        bingbot: "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
        curl: "curl/8.7.1",
        empty: "",
        facebook: "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
        twitterbot: "Twitterbot/1.0",
        applebot: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
        androidTv: "Mozilla/5.0 (Linux; Android 12; Chromecast) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      };
      for (const [name, ua] of Object.entries(uas)) {
        await run(`ua:${name}`, apiUrl, { headers: { ...baseHeaders, "User-Agent": ua } });
      }
      await run("method:POST", apiUrl, { method: "POST", headers: baseHeaders });
      await run("header:xff", apiUrl, { headers: { ...baseHeaders, "X-Forwarded-For": "8.8.8.8" } });
      await run("proxy:corsEu", `https://cors.eu.org/${apiUrl}`);
      await run("proxy:allorigins", `https://api.allorigins.win/raw?url=${encodeURIComponent(apiUrl)}`);
      await run("proxy:codetabs", `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(apiUrl)}`);
    }
  } catch (error) {
    out.error = String(error?.message || error).slice(0, 200);
  }
  return new Response(JSON.stringify(out), {
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
