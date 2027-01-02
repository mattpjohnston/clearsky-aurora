const exactPushHosts = new Set([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "push.services.mozilla.com",
]);
const wildcardPushHosts = [
  /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.push\.apple\.com$/,
  /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.notify\.windows\.com$/,
];

export function inForecastGrid(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) && lat >= 40 && lat <= 78 && lon >= -35 && lon <= 45;
}

export function parseGridPin(input) {
  if (typeof input !== "string" || input.length > 24 || !/^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/.test(input)) return null;
  const [latText, lonText] = input.split(",");
  const lat = Number(latText);
  const lon = Number(lonText);
  return inForecastGrid(lat, lon) ? { lat, lon, key: input } : null;
}

export function isAllowedPushEndpoint(endpoint, allowedOrigins) {
  if (typeof endpoint !== "string" || endpoint.length === 0 || endpoint.length > 500 || endpoint.trim() !== endpoint)
    return null;
  for (let i = 0; i < endpoint.length; i++) {
    const code = endpoint.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return null;
  }
  const url = URL.parse(endpoint);
  if (!url || url.protocol !== "https:" || url.username || url.password) return null;
  if (Array.isArray(allowedOrigins) && allowedOrigins.includes(url.origin)) return url;
  if (url.port) return null;
  const host = url.hostname.toLowerCase();
  if (!host || host.endsWith(".")) return null;
  if (exactPushHosts.has(host)) return url;
  if (wildcardPushHosts.some((pattern) => pattern.test(host))) return url;
  return null;
}

export function maskPushEndpoint(endpoint) {
  const url = URL.parse(endpoint);
  if (!url) return "push endpoint";
  const tail = url.pathname.replace(/\/+$/, "").replace(/^\/+/, "").slice(-4);
  return tail ? `${url.hostname} (…${tail})` : url.hostname;
}
