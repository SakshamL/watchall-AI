export const config = { runtime: "edge" };

export default async function handler() {
  const base = "https://vidly.pro";
  const pageUrl = `${base}/movie/27205`;
  const ua =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  const out = {};
  try {
    const page = await fetch(pageUrl, {
      headers: {
        "user-agent": ua,
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
    });
    const html = await page.text();
    const token = (html.match(/\\"token\\":\\"([^\\"]+)\\"/) || [])[1] || "";
    out.page = {
      status: page.status,
      len: html.length,
      token: token.slice(0, 20),
      cfMitigated: page.headers.get("cf-mitigated") || "",
    };
    const apiUrl = `${base}/api/sources?kind=movie&provider=&t=${encodeURIComponent(token)}&tmdb=27205`;
    const api = await fetch(apiUrl, {
      headers: {
        "user-agent": ua,
        referer: pageUrl,
        origin: base,
        accept: "application/json, text/plain, */*",
      },
    });
    const body = await api.text();
    out.api = {
      status: api.status,
      headers: {
        server: api.headers.get("server") || "",
        cfRay: api.headers.get("cf-ray") || "",
        cfMitigated: api.headers.get("cf-mitigated") || "",
        contentType: api.headers.get("content-type") || "",
      },
      len: body.length,
      body: body.slice(0, 160),
    };
  } catch (error) {
    out.error = String(error && error.message ? error.message : error);
  }
  return new Response(JSON.stringify(out), {
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
