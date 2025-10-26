import fs from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import pino from "pino";
import { DEFAULT_CONFIG, REQUEST_TIMEOUT_MS } from "./config.js";

const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  transport: process.env.NODE_ENV === "development" ? { target: "pino-pretty" } : undefined
});

async function ensureFetch() {
  if (typeof globalThis.fetch === "function") {
    return globalThis.fetch;
  }
  const { default: fetch } = await import("node-fetch");
  return fetch;
}

async function fetchJson(url, options = {}) {
  const fetch = await ensureFetch();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeout ?? REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        "Accept": "application/json",
        ...(options.headers ?? {})
      }
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Request failed ${response.status} ${response.statusText}: ${text}`);
    }

    return response.json();
  } finally {
    clearTimeout(timeout);
  }
}

async function loadCache(filePath) {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw);
  } catch (error) {
    if (error.code === "ENOENT") {
      return { spot: {}, futures: {} };
    }
    throw error;
  }
}

async function saveCache(filePath, cache) {
  await fs.writeFile(filePath, JSON.stringify(cache, null, 2));
}

function filterByQuoteAssets(listings, quoteAssets) {
  if (!quoteAssets?.length) {
    return listings;
  }
  const allow = new Set(quoteAssets);
  return listings.filter((item) => allow.has(item.quoteAsset));
}

function getRecentListings(listings, recentDays, now = Date.now()) {
  if (!recentDays || recentDays <= 0) {
    return listings;
  }
  const threshold = now - recentDays * 24 * 60 * 60 * 1000;
  return listings.filter((item) => (item.listDate ?? item.onboardDate ?? 0) >= threshold);
}

function chunk(arr, size) {
  const chunks = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

function normaliseTickerStats(ticker) {
  return {
    symbol: ticker.symbol,
    priceChangePercent: Number(ticker.priceChangePercent ?? ticker.priceChange ?? 0),
    lastPrice: Number(ticker.lastPrice ?? ticker.markPrice ?? 0),
    quoteVolume: Number(ticker.quoteVolume ?? ticker.volume ?? 0),
    highPrice: Number(ticker.highPrice ?? 0),
    lowPrice: Number(ticker.lowPrice ?? 0),
    openPrice: Number(ticker.openPrice ?? 0),
    closeTime: ticker.closeTime ? new Date(ticker.closeTime) : undefined
  };
}

class BinanceMonitor {
  constructor(config = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.cache = { spot: {}, futures: {} };
    this.running = false;
  }

  async init() {
    this.cache = await loadCache(this.config.cacheFile);
  }

  async fetchSpotListings() {
    const { spotBaseUrl } = this.config;
    const data = await fetchJson(`${spotBaseUrl}/api/v3/exchangeInfo`);
    return data.symbols.map((symbol) => ({
      symbol: symbol.symbol,
      status: symbol.status,
      baseAsset: symbol.baseAsset,
      quoteAsset: symbol.quoteAsset,
      listDate: symbol.listDate ?? symbol.onboardDate ?? 0
    }));
  }

  async fetchFuturesListings() {
    const { futuresBaseUrl } = this.config;
    const data = await fetchJson(`${futuresBaseUrl}/fapi/v1/exchangeInfo`);
    return data.symbols.map((symbol) => ({
      symbol: symbol.symbol,
      status: symbol.status,
      baseAsset: symbol.baseAsset,
      quoteAsset: symbol.quoteAsset,
      onboardDate: symbol.onboardDate ?? symbol.listDate ?? 0
    }));
  }

  async fetchTickers(baseUrl, path, symbols) {
    if (!symbols.length) {
      return [];
    }

    const batches = chunk(symbols, 100);
    const results = [];

    for (const batch of batches) {
      const query = encodeURIComponent(JSON.stringify(batch));
      const url = `${baseUrl}${path}?symbols=${query}`;
      const tickers = await fetchJson(url);
      for (const ticker of tickers) {
        results.push(normaliseTickerStats(ticker));
      }
      await delay(100);
    }

    return results;
  }

  detectNewListings(type, listings) {
    const cachePartition = this.cache[type] ?? {};
    const newlyListed = [];

    for (const item of listings) {
      const refDate = item.listDate ?? item.onboardDate ?? 0;
      const cachedValue = cachePartition[item.symbol];
      if (!cachedValue || cachedValue !== refDate) {
        newlyListed.push(item);
        cachePartition[item.symbol] = refDate;
      }
    }

    this.cache[type] = cachePartition;
    return newlyListed;
  }

  summariseStats(label, listings, tickers) {
    const tickerBySymbol = new Map();
    for (const ticker of tickers) {
      tickerBySymbol.set(ticker.symbol, ticker);
    }

    const enriched = listings.map((listing) => ({
      ...listing,
      stats: tickerBySymbol.get(listing.symbol)
    }));

    const topVolume = [...enriched]
      .filter((item) => item.stats)
      .sort((a, b) => (b.stats.quoteVolume ?? 0) - (a.stats.quoteVolume ?? 0))
      .slice(0, this.config.topVolumeCount);

    const topMovers = [...enriched]
      .filter((item) => item.stats)
      .sort((a, b) => Math.abs(b.stats.priceChangePercent ?? 0) - Math.abs(a.stats.priceChangePercent ?? 0))
      .slice(0, this.config.topVolumeCount);

    return {
      label,
      totalListed: listings.length,
      withStats: enriched.filter((item) => item.stats).length,
      topVolume,
      topMovers
    };
  }

  formatListingLog(type, items) {
    if (!items.length) {
      return;
    }

    logger.info({
      type,
      count: items.length,
      symbols: items.map((item) => ({
        symbol: item.symbol,
        quoteAsset: item.quoteAsset,
        listedAt: new Date(item.listDate ?? item.onboardDate ?? 0).toISOString()
      }))
    }, `Detected ${items.length} new ${type} listings`);
  }

  async runOnce() {
    const { quoteAssets, recentDays, spotBaseUrl, futuresBaseUrl } = this.config;
    const now = Date.now();

    const [spotListingsRaw, futuresListingsRaw] = await Promise.all([
      this.fetchSpotListings(),
      this.fetchFuturesListings()
    ]);

    const spotListings = filterByQuoteAssets(spotListingsRaw.filter((item) => item.status === "TRADING"), quoteAssets);
    const futuresListings = filterByQuoteAssets(futuresListingsRaw.filter((item) => item.status === "TRADING"), quoteAssets);

    const recentSpotListings = getRecentListings(spotListings, recentDays, now);
    const recentFuturesListings = getRecentListings(futuresListings, recentDays, now);

    const newSpot = this.detectNewListings("spot", recentSpotListings);
    const newFutures = this.detectNewListings("futures", recentFuturesListings);

    this.formatListingLog("spot", newSpot);
    this.formatListingLog("futures", newFutures);

    const spotTickerSymbols = recentSpotListings.map((item) => item.symbol);
    const futuresTickerSymbols = recentFuturesListings.map((item) => item.symbol);

    const [spotTickers, futuresTickers] = await Promise.all([
      this.fetchTickers(spotBaseUrl, "/api/v3/ticker/24hr", spotTickerSymbols),
      this.fetchTickers(futuresBaseUrl, "/fapi/v1/ticker/24hr", futuresTickerSymbols)
    ]);

    const spotSummary = this.summariseStats("spot", recentSpotListings, spotTickers);
    const futuresSummary = this.summariseStats("futures", recentFuturesListings, futuresTickers);

    const report = {
      generatedAt: new Date(now).toISOString(),
      newSpotCount: newSpot.length,
      newFuturesCount: newFutures.length,
      spotSummary,
      futuresSummary
    };

    logger.info(report, "Binance listings report");

    await saveCache(this.config.cacheFile, this.cache);
    return report;
  }

  async watch() {
    if (this.running) {
      throw new Error("Monitor is already running");
    }
    this.running = true;
    await this.init();

    const execute = async () => {
      try {
        await this.runOnce();
      } catch (error) {
        logger.error({ err: error }, "Monitor run failed");
      }
    };

    await execute();

    const loop = async () => {
      while (this.running) {
        await delay(this.config.intervalMs);
        await execute();
      }
    };

    loop().catch((error) => {
      logger.error({ err: error }, "Monitor loop crashed");
    });
  }

  stop() {
    this.running = false;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const monitor = new BinanceMonitor();
  monitor.watch().catch((error) => {
    logger.error({ err: error }, "Failed to start Binance monitor");
    process.exitCode = 1;
  });
}

export default BinanceMonitor;
