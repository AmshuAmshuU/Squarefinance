// Turns a saved HOUSE location (a Google Maps link, see utils/houseLocation.js) into map coordinates for the Full map's
// "Home" pin. Most links already hold the coordinates (".../maps?q=12.9,77.5"). Short share links (maps.app.goo.gl)
// do not, so they are opened once (only Google addresses are ever followed) and the answer is remembered in memory.
const cache = new Map();
const MAX_CACHE = 2000;

const NUM = "(-?\\d{1,3}(?:\\.\\d+)?)";
const PATTERNS = [
  new RegExp(`!3d${NUM}!4d${NUM}`), // the exact pin of a place
  new RegExp(`[?&](?:q|query|ll|destination|center)=${NUM},\\s*\\+?${NUM}`),
  new RegExp(`/(?:search|place|dir)/${NUM},\\s*\\+?${NUM}`),
  new RegExp(`@${NUM},${NUM}`), // where the map was looking
];

const parse = (text) => {
  let t = String(text || "");
  try { t = decodeURIComponent(t); } catch { /* keep as is */ }
  for (const re of PATTERNS) {
    const m = t.match(re);
    if (!m) continue;
    const lat = parseFloat(m[1]);
    const lng = parseFloat(m[2]);
    if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 && !(lat === 0 && lng === 0)) return { lat, lng };
  }
  return null;
};

const isGoogleHost = (u) => {
  try {
    const h = new URL(u).hostname.toLowerCase();
    return u.startsWith("https://") && (h === "maps.app.goo.gl" || h === "goo.gl" || h === "www.goo.gl" || /(^|\.)google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(h));
  } catch {
    return false;
  }
};

async function houseCoords(link) {
  if (!link) return null;
  if (cache.has(link)) return cache.get(link);
  let c = parse(link);
  let definite = true;
  if (!c && isGoogleHost(link)) {
    let url = link;
    try {
      for (let i = 0; i < 4 && !c; i++) {
        const r = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(6000), headers: { "User-Agent": "Mozilla/5.0" } });
        const next = r.headers.get("location");
        if (!next) {
          if (r.ok) c = parse((await r.text()).slice(0, 300000));
          break;
        }
        url = new URL(next, url).toString();
        if (!isGoogleHost(url)) break;
        c = parse(url);
      }
    } catch {
      definite = false; // network trouble: try again next time
    }
  }
  if (definite) {
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
    cache.set(link, c || null);
  }
  return c || null;
}

module.exports = { houseCoords, parseCoords: parse };
