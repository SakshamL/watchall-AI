/**
 * VaPlayer anti-bot gate solver.
 *
 * Cloud/datacenter visitors sometimes receive a small custom captcha page
 * instead of the player HTML. The page exposes a `window.VA_CST` config and
 * asks the browser to solve a slide or rotate image puzzle, then exchanges the
 * captcha token for a one-time pass and reloads the player URL with `_cst`.
 *
 * This module performs the same flow server-side with the session cookie from
 * the gated page. Image decoding uses the small pure-JS `jpeg-js` and `pngjs`
 * packages so it works inside Vercel's CommonJS function bundle.
 */

const jpeg = require("jpeg-js");
const { PNG } = require("pngjs");
const { UA, request } = require("./http.cjs");

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }

  absorb(headers) {
    if (!headers) return;
    const raw = headers["set-cookie"] || headers["Set-Cookie"];
    const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const item of list) {
      const first = String(item).split(";")[0];
      const index = first.indexOf("=");
      if (index > 0) {
        this.cookies.set(first.slice(0, index).trim(), first.slice(index + 1).trim());
      }
    }
  }

  header() {
    return [...this.cookies.entries()]
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  }
}

function parseJsonResponse(data) {
  if (data && typeof data === "object" && !Buffer.isBuffer(data)) return data;
  try {
    return JSON.parse(String(data || ""));
  } catch {
    return null;
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function decodeImage(buffer) {
  if (buffer.length > 2 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    const image = jpeg.decode(buffer, {
      useTArray: true,
      formatAsRGBA: true,
      tolerantDecoding: true,
    });
    return { width: image.width, height: image.height, data: image.data };
  }
  const image = PNG.sync.read(buffer);
  return { width: image.width, height: image.height, data: image.data };
}

function toGray(image) {
  const { width, height, data } = image;
  const luma = new Float32Array(width * height);
  for (let index = 0, offset = 0; index < width * height; index += 1, offset += 4) {
    luma[index] =
      (0.299 * data[offset] + 0.587 * data[offset + 1] + 0.114 * data[offset + 2]) /
      255;
  }
  return luma;
}

function alphaMap(image) {
  const { width, height, data } = image;
  const alpha = new Float32Array(width * height);
  for (let index = 0, offset = 3; index < width * height; index += 1, offset += 4) {
    alpha[index] = data[offset] / 255;
  }
  return alpha;
}

function normalizedCorrelation(count, sumA, sumB, sumAA, sumBB, sumAB) {
  if (count < 30) return -2;
  const numerator = count * sumAB - sumA * sumB;
  const denominator = Math.sqrt(
    (count * sumAA - sumA * sumA) * (count * sumBB - sumB * sumB)
  );
  return denominator > 0 ? numerator / denominator : -2;
}

function solveSlide(bgImage, pieceImage, config) {
  const bgGray = toGray(bgImage);
  const pieceGray = toGray(pieceImage);
  const pieceAlpha = alphaMap(pieceImage);
  const box = Number(config.box) || pieceImage.width;
  const y = Number(config.y) || 0;
  const width = Number(config.width) || bgImage.width;
  const pieceWidth = Math.min(pieceImage.width, box);
  const pieceHeight = Math.min(pieceImage.height, box);
  const pixels = [];
  for (let py = 0; py < pieceHeight; py += 1) {
    for (let px = 0; px < pieceWidth; px += 1) {
      const index = py * pieceImage.width + px;
      if (pieceAlpha[index] >= 0.5) {
        pixels.push([px, py, pieceGray[index]]);
      }
    }
  }

  const maxX = Math.max(0, width - pieceWidth);
  let bestScore = -2;
  let bestX = 0;
  for (let x = 0; x <= maxX; x += 1) {
    let count = 0;
    let sumA = 0;
    let sumB = 0;
    let sumAA = 0;
    let sumBB = 0;
    let sumAB = 0;
    for (const [px, py, a] of pixels) {
      const bx = x + px;
      const by = y + py;
      if (bx < 0 || bx >= bgImage.width || by < 0 || by >= bgImage.height) continue;
      const b = bgGray[by * bgImage.width + bx];
      count += 1;
      sumA += a;
      sumB += b;
      sumAA += a * a;
      sumBB += b * b;
      sumAB += a * b;
    }
    const score = normalizedCorrelation(count, sumA, sumB, sumAA, sumBB, sumAB);
    if (score > bestScore) {
      bestScore = score;
      bestX = x;
    }
  }
  return { value: bestX, score: bestScore };
}

function solveRotate(bgImage, circleImage, config) {
  const bgGray = toGray(bgImage);
  const sourceGray = toGray(circleImage);
  const sourceAlpha = alphaMap(circleImage);
  const sourceWidth = circleImage.width;
  const sourceHeight = circleImage.height;
  const size = Number(config.size) || bgImage.width;
  const circle = Number(config.circle) || circleImage.width;
  const offset = Math.floor((size - circle) / 2);
  const center = (circle - 1) / 2;

  const bilinear = (array, alpha, x, y) => {
    if (x < 0 || y < 0 || x > sourceWidth - 1 || y > sourceHeight - 1) return null;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const x1 = Math.min(x0 + 1, sourceWidth - 1);
    const y1 = Math.min(y0 + 1, sourceHeight - 1);
    const fx = x - x0;
    const fy = y - y0;
    const w00 = (1 - fx) * (1 - fy);
    const w10 = fx * (1 - fy);
    const w01 = (1 - fx) * fy;
    const w11 = fx * fy;
    const i00 = y0 * sourceWidth + x0;
    const i10 = y0 * sourceWidth + x1;
    const i01 = y1 * sourceWidth + x0;
    const i11 = y1 * sourceWidth + x1;
    return {
      value:
        array[i00] * w00 + array[i10] * w10 + array[i01] * w01 + array[i11] * w11,
      alpha:
        alpha[i00] * w00 + alpha[i10] * w10 + alpha[i01] * w01 + alpha[i11] * w11,
    };
  };

  const scoreAt = (cssDegrees, stride) => {
    const radians = (cssDegrees * Math.PI) / 180;
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);
    let count = 0;
    let sumA = 0;
    let sumB = 0;
    let sumAA = 0;
    let sumBB = 0;
    let sumAB = 0;
    for (let y = 0; y < circle; y += stride) {
      const bgY = offset + y;
      if (bgY < 0 || bgY >= bgImage.height) continue;
      for (let x = 0; x < circle; x += stride) {
        const bgX = offset + x;
        if (bgX < 0 || bgX >= bgImage.width) continue;
        const dx = x - center;
        const dy = y - center;
        const sx = center + cos * dx + sin * dy;
        const sy = center - sin * dx + cos * dy;
        const sample = bilinear(sourceGray, sourceAlpha, sx, sy);
        if (!sample || sample.alpha < 0.8) continue;
        const b = bgGray[bgY * bgImage.width + bgX];
        count += 1;
        sumA += sample.value;
        sumB += b;
        sumAA += sample.value * sample.value;
        sumBB += b * b;
        sumAB += sample.value * b;
      }
    }
    return normalizedCorrelation(count, sumA, sumB, sumAA, sumBB, sumAB);
  };

  let coarseAngle = 0;
  let coarseScore = -2;
  for (let angle = 0; angle < 360; angle += 2) {
    const score = scoreAt(angle, 4);
    if (score > coarseScore) {
      coarseScore = score;
      coarseAngle = angle;
    }
  }

  let bestAngle = coarseAngle;
  let bestScore = -2;
  for (let step = -12; step <= 12; step += 1) {
    const angle = (((coarseAngle + step * 0.25) % 360) + 360) % 360;
    const score = scoreAt(angle, 1);
    if (score > bestScore) {
      bestScore = score;
      bestAngle = angle;
    }
  }

  // Keep the value in the same [0, 360) range the client slider sends.
  return { value: Math.round(bestAngle * 100) / 100, score: bestScore };
}

async function solveVaPlayerChallenge({
  src,
  gateConfig,
  htmlHeaders,
  referer,
  timeoutMs = 12000,
  note = () => {},
  castOnly = false,
}) {
  const jar = new CookieJar();
  jar.absorb(htmlHeaders);
  const playerOrigin = new URL(src).origin;
  const apiUrl = new URL(
    String(gateConfig.api || "/embed_player_va/captcha/api.php"),
    `${playerOrigin}/`
  ).toString();
  const verifyUrl = new URL(
    String(gateConfig.verify || "/embed_player_va/captcha/verify.php"),
    `${playerOrigin}/`
  ).toString();
  const baseHeaders = {
    "User-Agent": UA,
    Referer: src,
    Origin: playerOrigin,
    Accept: "application/json, text/javascript, */*; q=0.01",
    "X-Requested-With": "XMLHttpRequest",
  };
  const headersFor = (extra = {}) => {
    const merged = {
      ...baseHeaders,
      ...(jar.header() ? { Cookie: jar.header() } : {}),
      ...extra,
    };
    for (const key of Object.keys(merged)) {
      if (merged[key] === undefined) delete merged[key];
    }
    return merged;
  };
  const fetchImage = async (path) => {
    const url = new URL(String(path || ""), `${playerOrigin}/`).toString();
    const response = await request(url, {
      responseType: "arraybuffer",
      headers: headersFor({
        Referer: src,
        Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        "X-Requested-With": undefined,
      }),
      timeout: timeoutMs,
      validateStatus: () => true,
    });
    jar.absorb(response.headers);
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`image_${response.status}`);
    }
    return decodeImage(Buffer.from(response.data));
  };

  const maxAttempts = 2;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const started = Date.now();
    const challengeType = gateConfig.type === "rotate" ? "rotate" : "slide";
    let challenge;
    try {
      const createResponse = await request(
        `${apiUrl}?action=create&type=${challengeType}&_=${started}`,
        {
          headers: headersFor(),
          timeout: timeoutMs,
          validateStatus: () => true,
        }
      );
      jar.absorb(createResponse.headers);
      challenge = parseJsonResponse(createResponse.data);
      if (!challenge || challenge.locked) {
        const waitSeconds = Math.min(
          Math.max(1, Number(challenge && challenge.retry_after) || 2),
          5
        );
        note("captcha", {
          attempt,
          stage: "create",
          status: createResponse.status,
          locked: !!(challenge && challenge.locked),
        });
        if (attempt < maxAttempts) {
          await delay(waitSeconds * 1000);
          continue;
        }
        return null;
      }
    } catch (error) {
      note("captcha", {
        attempt,
        stage: "create",
        status: 0,
        error: error.code || "error",
      });
      if (attempt >= maxAttempts) return null;
      await delay(500);
      continue;
    }

    let solved;
    try {
      if (challenge.type === "rotate") {
        const bg = await fetchImage(challenge.bg);
        const circle = await fetchImage(challenge.img);
        solved = solveRotate(bg, circle, challenge);
      } else {
        const bg = await fetchImage(challenge.bg);
        const piece = await fetchImage(challenge.piece);
        solved = solveSlide(bg, piece, challenge);
      }
    } catch (error) {
      note("captcha", {
        attempt,
        stage: "solve",
        status: 0,
        error: error.code || "error",
      });
      if (attempt >= maxAttempts) return null;
      await delay(500);
      continue;
    }

    const elapsed = Date.now() - started;
    if (elapsed < 700) await delay(700 - elapsed);
    const duration = Date.now() - started;

    let verified = null;
    try {
      const verifyResponse = await request(`${apiUrl}?action=verify`, {
        method: "POST",
        headers: headersFor({
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json, text/javascript, */*; q=0.01",
        }),
        data: new URLSearchParams({
          id: String(challenge.id || ""),
          value: solved.value.toFixed(2),
          duration: String(duration),
        }).toString(),
        timeout: timeoutMs,
        validateStatus: () => true,
      });
      jar.absorb(verifyResponse.headers);
      verified = parseJsonResponse(verifyResponse.data);
      note("captcha", {
        attempt,
        type: challenge.type,
        stage: "verify",
        status: verifyResponse.status,
        ok: !!(verified && verified.success),
      });
    } catch (error) {
      note("captcha", {
        attempt,
        stage: "verify",
        status: 0,
        error: error.code || "error",
      });
      if (attempt >= maxAttempts) return null;
      await delay(500);
      continue;
    }

    if (!verified || !verified.success || !verified.token) {
      if (attempt < maxAttempts) {
        const waitSeconds = Math.min(
          Math.max(1, Number(verified && verified.retry_after) || 2),
          5
        );
        await delay(waitSeconds * 1000);
        continue;
      }
      return null;
    }

    if (castOnly) {
      return {
        captchaToken: String(verified.token),
        jar,
        playerOrigin,
        apiUrl,
      };
    }

    let pass = "";
    try {
      const passResponse = await request(verifyUrl, {
        method: "POST",
        headers: headersFor({
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "*/*",
          "X-Requested-With": undefined,
        }),
        data: new URLSearchParams({ token: String(verified.token) }).toString(),
        timeout: timeoutMs,
        validateStatus: () => true,
      });
      jar.absorb(passResponse.headers);
      const passJson = parseJsonResponse(passResponse.data);
      pass = passJson && passJson.success ? String(passJson.pass || "") : "";
      note("captcha", { attempt, stage: "pass", status: passResponse.status, ok: !!pass });
    } catch (error) {
      note("captcha", {
        attempt,
        stage: "pass",
        status: 0,
        error: error.code || "error",
      });
    }
    if (!pass) {
      if (attempt < maxAttempts) {
        await delay(1000);
        continue;
      }
      return null;
    }

    try {
      const reloadUrl = new URL(src);
      reloadUrl.searchParams.set("_cst", pass);
      const pageResponse = await request(reloadUrl.toString(), {
        headers: {
          "User-Agent": UA,
          Referer: referer || `${playerOrigin}/`,
          Accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          ...(jar.header() ? { Cookie: jar.header() } : {}),
        },
        timeout: timeoutMs,
        validateStatus: () => true,
      });
      jar.absorb(pageResponse.headers);
      const body =
        typeof pageResponse.data === "string"
          ? pageResponse.data
          : String(pageResponse.data || "");
      note("captcha", {
        attempt,
        stage: "reload",
        status: pageResponse.status,
        config: /const\s+CONFIG\s*=/.test(body),
      });
      if (/const\s+CONFIG\s*=/.test(body)) {
        return { status: pageResponse.status, body, cookie: jar.header() };
      }
    } catch (error) {
      note("captcha", {
        attempt,
        stage: "reload",
        status: 0,
        error: error.code || "error",
      });
    }
    if (attempt < maxAttempts) await delay(500);
  }
  return null;
}

async function solveVaPlayerGate(options) {
  return solveVaPlayerChallenge({ ...options, castOnly: false });
}

/**
 * Solve the player captcha and exchange it for a short-lived cast api_token.
 * The token is then traded at each stream host's /generate_cast.php for a
 * 4-hour cast_token that works from any IP (the provider's own cast flow).
 */
async function solveVaPlayerCastToken({
  src,
  htmlHeaders,
  castVerify,
  castTicket,
  timeoutMs = 12000,
  note = () => {},
}) {
  if (!castTicket) return "";
  const challenge = await solveVaPlayerChallenge({
    src,
    gateConfig: { type: "slide", api: "/embed_player_va/captcha/api.php" },
    htmlHeaders,
    timeoutMs,
    note,
    castOnly: true,
  });
  if (!challenge || !challenge.captchaToken) return "";
  const verifyUrl = new URL(
    String(castVerify || "/embed_player_va/captcha/verify_cast.php"),
    `${challenge.playerOrigin}/`
  ).toString();
  try {
    const response = await request(verifyUrl, {
      method: "POST",
      headers: {
        "User-Agent": UA,
        Referer: src,
        Origin: challenge.playerOrigin,
        Accept: "*/*",
        "Content-Type": "application/x-www-form-urlencoded",
        ...(challenge.jar.header() ? { Cookie: challenge.jar.header() } : {}),
      },
      data: new URLSearchParams({
        token: challenge.captchaToken,
        cast_ticket: String(castTicket),
      }).toString(),
      timeout: timeoutMs,
      validateStatus: () => true,
    });
    const json = parseJsonResponse(response.data);
    const castApiToken =
      json && json.success
        ? String(json.castApiToken || json.cast_api_token || json.token || "")
        : "";
    note("castGate", { status: response.status, ok: !!castApiToken });
    return castApiToken;
  } catch (error) {
    note("castGate", { status: 0, ok: false, error: error.code || "error" });
    return "";
  }
}

module.exports = { solveVaPlayerGate, solveVaPlayerCastToken };
