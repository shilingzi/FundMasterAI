/**
 * Shared fund-name directory loader.
 *
 * Top-bar search and Portfolio Overview "Add Holding" previously each owned a
 * copy of the localStorage SWR cache for GET /fund_name_list. Both now go
 * through this module so TTL, compact row format, and in-flight dedupe stay
 * consistent across pages.
 */
(function (window) {
  "use strict";

  const api = window.FundMasterAPI;
  const cacheApi = window.FundMasterCache;
  if (!cacheApi) {
    console.error("FundMasterCache is required before fund-directory.js");
    return;
  }

  const CACHE_KEY = "fundmaster:fund-directory:v1";
  const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

  const bucket = cacheApi.createBucket({
    key: CACHE_KEY,
    storage: "local",
    ttlMs: CACHE_TTL_MS,
    timestampKey: "savedAt",
    validate(entry) {
      return Array.isArray(entry?.rows) && entry.rows.length > 0;
    },
  });

  let memoryFunds = null;

  function pick(record, keys, fallback = "") {
    for (const key of keys) {
      if (record && record[key] !== undefined && record[key] !== null && record[key] !== "") {
        return String(record[key]);
      }
    }
    return fallback;
  }

  function normalizeFund(record) {
    return {
      code: pick(record, ["基金代码", "fund_code", "code", "symbol"]),
      name: pick(record, ["基金简称", "基金名称", "name", "fund_name", "short_name"]),
      type: pick(record, ["类型", "fund_type", "type"], "Fund"),
      pinyinAbbr: pick(record, ["拼音缩写", "pinyin_abbr"]),
      pinyinFull: pick(record, ["拼音全称", "pinyin_full"]),
    };
  }

  function rowsToFunds(rows) {
    return (Array.isArray(rows) ? rows : [])
      .map((row) => ({
        code: String(row?.[0] || ""),
        name: String(row?.[1] || ""),
        type: String(row?.[2] || "Fund"),
        pinyinAbbr: String(row?.[3] || ""),
        pinyinFull: "",
      }))
      .filter((item) => item.code && item.name);
  }

  function fundsToRows(funds) {
    return funds.map((item) => [item.code, item.name, item.type, item.pinyinAbbr]);
  }

  function readCache() {
    const entry = bucket.read();
    if (!entry) return null;
    const funds = rowsToFunds(entry.rows);
    if (!funds.length) return null;
    return {
      funds,
      fresh: bucket.isFresh(entry),
    };
  }

  function writeCache(funds) {
    bucket.write({ rows: fundsToRows(funds) });
  }

  function refresh() {
    return bucket.shareInflight(async () => {
      if (!api?.market?.getFundNameList) {
        throw new Error("Fund search API is unavailable");
      }
      const rows = await api.market.getFundNameList();
      if (!Array.isArray(rows) || !rows.length) {
        throw new Error("Fund directory returned no records");
      }
      const funds = rows.map(normalizeFund).filter((item) => item.code && item.name);
      if (!funds.length) {
        throw new Error("Fund directory contained no usable records");
      }
      memoryFunds = funds;
      writeCache(funds);
      return funds;
    });
  }

  async function getUniverse() {
    if (Array.isArray(memoryFunds)) return memoryFunds;

    const cached = readCache();
    if (cached) {
      memoryFunds = cached.funds;
      if (!cached.fresh) {
        refresh().catch((error) => {
          console.error("Fund directory background refresh failed; using cached data:", error);
        });
      }
      return memoryFunds;
    }

    return refresh();
  }

  function normalizeQuery(value) {
    return String(value || "").trim().toLowerCase();
  }

  function searchRank(item, query) {
    const code = normalizeQuery(item.code);
    const name = normalizeQuery(item.name);
    const pinyinAbbr = normalizeQuery(item.pinyinAbbr);
    const pinyinFull = normalizeQuery(item.pinyinFull);
    if (code.startsWith(query)) return 0;
    if (name.startsWith(query)) return 1;
    if (pinyinAbbr.startsWith(query) || pinyinFull.startsWith(query)) return 2;
    if ([code, name, pinyinAbbr, pinyinFull].some((value) => value.includes(query))) return 3;
    return Number.POSITIVE_INFINITY;
  }

  function findMatches(universe, query) {
    const normalized = normalizeQuery(query);
    if (!normalized) return [];
    return universe
      .map((item, index) => ({ item, index, rank: searchRank(item, normalized) }))
      .filter((entry) => Number.isFinite(entry.rank))
      .sort((left, right) => left.rank - right.rank || left.index - right.index)
      .map((entry) => entry.item);
  }

  window.FundMasterFundDirectory = {
    cacheKey: CACHE_KEY,
    ttlMs: CACHE_TTL_MS,
    normalizeFund,
    getUniverse,
    refresh,
    findMatches,
    hasMemory() {
      return Array.isArray(memoryFunds);
    },
  };
})(window);
