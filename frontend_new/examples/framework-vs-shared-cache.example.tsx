/**
 * ILLUSTRATIVE ONLY — not loaded by any page.
 *
 * Side-by-side of the same fund-directory SWR behaviour:
 *   A) what this PR implemented (vanilla shared modules)
 *   B) what a React + TanStack Query rewrite of the same feature would look like
 *
 * Open this file when comparing "抽公共缓存" vs "上框架重构".
 */

/* ============================================================================
 * A) Current approach after this PR (no framework)
 * ---------------------------------------------------------------------------
 * scripts/cache.js              → TTL / storage / in-flight dedupe
 * scripts/fund-directory.js     → GET /fund_name_list + compact localStorage
 * scripts/search.js             → UI only; calls FundMasterFundDirectory
 * scripts/portfolio-overview.js → UI only; same FundMasterFundDirectory
 *
 * Runtime shape:
 *
 *   const funds = await FundMasterFundDirectory.getUniverse();
 *   // 1) memory hit
 *   // 2) else localStorage hit (paint immediately; refresh if stale)
 *   // 3) else network; concurrent callers share one Promise
 *
 * Cost: ~200 lines of shared helpers. No build step, no npm, pages stay MPA.
 * ============================================================================

export type FundRow = {
  code: string;
  name: string;
  type: string;
  pinyinAbbr: string;
  pinyinFull: string;
};

/* ============================================================================
 * B) Equivalent with React + TanStack Query
 * ---------------------------------------------------------------------------
 * You would typically still keep the compact localStorage persistence as a
 * Query persister; Query itself replaces the hand-rolled fresh/stale/inflight
 * state machine and wires loading/error into components.
 * ============================================================================

// Pseudo-imports — this file is documentation, not a build target.
// import { useQuery } from "@tanstack/react-query";
// import { FundMasterAPI } from "./api";

async function fetchFundDirectory(): Promise<FundRow[]> {
  // Same network call the vanilla module makes today.
  const rows = await (globalThis as any).FundMasterAPI.market.getFundNameList();
  return rows.map((record: Record<string, unknown>) => ({
    code: String(record["基金代码"] || record.fund_code || record.code || ""),
    name: String(record["基金简称"] || record.name || ""),
    type: String(record["类型"] || record.fund_type || "Fund"),
    pinyinAbbr: String(record["拼音缩写"] || record.pinyin_abbr || ""),
    pinyinFull: String(record["拼音全称"] || record.pinyin_full || ""),
  })).filter((item: FundRow) => item.code && item.name);
}

export function useFundDirectory() {
  // Conceptual only:
  // return useQuery({
  //   queryKey: ["fund-directory"],
  //   queryFn: fetchFundDirectory,
  //   staleTime: 24 * 60 * 60 * 1000,
  //   gcTime: 24 * 60 * 60 * 1000,
  //   // optional: persistQueryClient → localStorage key fundmaster:fund-directory:v1
  // });
  return { data: [] as FundRow[], isLoading: false, isFetching: false, error: null as Error | null };
}

export function FundSearchBox() {
  const { data: funds = [], isLoading, error } = useFundDirectory();
  // In a real SPA, search UI + Portfolio "Add Holding" would both call
  // useFundDirectory() and automatically share one cache entry, one in-flight
  // request, and one stale-while-revalidate lifecycle — without inventing
  // FundMasterFundDirectory yourself.
  void funds;
  void isLoading;
  void error;
  return null;
}

/*
 * Difference that matters for this repo
 * -------------------------------------
 * Shared cache helpers  → fix the duplicated hand-written cache smell now.
 * Framework + Query     → same caching idea, plus component reuse, typed hooks,
 *                         build tooling, and a SPA navigation model. Worth it
 *                         when Portfolio becomes real multi-user state and many
 *                         screens share live server data; overkill if the only
 *                         pain was copy-pasted localStorage TTL code.
 */
