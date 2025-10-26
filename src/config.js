export const DEFAULT_CONFIG = {
  intervalMs: parseInt(process.env.BINANCE_MONITOR_INTERVAL_MS ?? "60000", 10),
  recentDays: parseInt(process.env.BINANCE_MONITOR_RECENT_DAYS ?? "30", 100),
  quoteAssets: (process.env.BINANCE_MONITOR_QUOTES ?? "USDT,BUSD,FDUSD,USDC").split(",").map((asset) => asset.trim()).filter(Boolean),
  spotBaseUrl: process.env.BINANCE_SPOT_BASE_URL ?? "https://api.binance.com",
  futuresBaseUrl: process.env.BINANCE_FUTURES_BASE_URL ?? "https://fapi.binance.com",
  topVolumeCount: parseInt(process.env.BINANCE_MONITOR_TOP_VOLUME ?? "10", 10),
  cacheFile: process.env.BINANCE_MONITOR_CACHE ?? "./binance-listings-cache.json"
};

export const REQUEST_TIMEOUT_MS = parseInt(process.env.BINANCE_MONITOR_TIMEOUT_MS ?? "10000", 10);
