(function (window, document) {
  "use strict";

  const api = window.FundMasterAPI;
  const cacheApi = window.FundMasterCache;
  if (!api || !cacheApi) return;

  const NEWS_LEADER_BASKET = [
    { symbol: "600036", sector: "FINANCIALS" },
    { symbol: "600519", sector: "CONSUMER" },
    { symbol: "300750", sector: "NEW ENERGY" },
    { symbol: "600030", sector: "BROKERAGE" },
    { symbol: "601857", sector: "ENERGY" },
    { symbol: "600276", sector: "HEALTHCARE" },
  ];
  const NEWS_BASKET_KEY = NEWS_LEADER_BASKET.map((leader) => `${leader.symbol}:${leader.sector}`).join("|");
  const MARKET_HUB_CACHE_TTL_MS = 5 * 60 * 1000;
  const DEFAULT_FUND_CODE = "510300";

  const newsCache = cacheApi.createBucket({
    key: "fundmaster:news-feed:v1",
    storage: "session",
    ttlMs: 5 * 60 * 1000,
    version: 1,
    timestampKey: "updatedAt",
    validate(entry) {
      return entry?.basketKey === NEWS_BASKET_KEY
        && Array.isArray(entry?.items)
        && Number.isFinite(Number(entry?.updatedAt));
    },
    warnRead: "News cache is unavailable:",
    warnWrite: "News cache could not be updated:",
  });

  const macroCache = cacheApi.createBucket({
    key: "fundmaster:macro-releases:v1",
    storage: "session",
    ttlMs: 60 * 60 * 1000,
    version: 1,
    timestampKey: "updatedAt",
    validate(entry) {
      return Array.isArray(entry?.observations)
        && entry.observations.some((item) => item && item.row)
        && Number.isFinite(Number(entry?.updatedAt));
    },
    warnRead: "Macro cache is unavailable:",
    warnWrite: "Macro cache could not be updated:",
  });

  const marketHubCache = cacheApi.createBucket({
    key: "fundmaster:market-hub:v1",
    storage: "session",
    ttlMs: MARKET_HUB_CACHE_TTL_MS,
    version: 1,
    timestampKey: "updatedAt",
    warnRead: "Market Hub cache is unavailable:",
    warnWrite: "Market Hub cache could not be updated:",
  });

  function text(value, fallback = "--") {
    if (value === null || value === undefined || value === "") return fallback;
    return String(value);
  }

  function escapeHtml(value) {
    return text(value, "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeUrl(value) {
    const url = text(value, "#");
    if (url === "#" || /^https?:\/\//i.test(url)) return url;
    return "#";
  }

  function pick(record, keys, fallback = undefined) {
    if (!record) return fallback;
    for (const key of keys) {
      if (record[key] !== null && record[key] !== undefined && record[key] !== "") {
        return record[key];
      }
    }
    return fallback;
  }

  function numberValue(value) {
    if (typeof value === "number") return value;
    const parsed = Number(String(value || "").replace(/[%+,]/g, ""));
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function booleanValue(value) {
    if (typeof value === "boolean") return value;
    if (typeof value === "number") return value === 1;
    return String(value || "").trim().toLowerCase() === "true";
  }

  function formatPercent(value) {
    const n = numberValue(value);
    const sign = n > 0 ? "+" : "";
    return `${sign}${n.toFixed(2)}%`;
  }

  function formatMarketValue(value) {
    if (value === null || value === undefined || value === "") return "--";
    const n = Number(String(value ?? "").replace(/,/g, ""));
    if (!Number.isFinite(n)) return "--";
    return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }

  function setStatus(target, message, isError = false) {
    const node = typeof target === "string" ? document.querySelector(target) : target;
    if (!node) return;
    node.textContent = message;
    node.classList.toggle("api-status--error", isError);
  }

  function normalizeIndexQuote(item) {
    return {
      ticker: pick(item, ["ticker", "symbol", "stock_code", "代码"], ""),
      name: pick(item, ["name", "short_name", "stock_name", "名称"], "Global Index"),
      region: pick(item, ["region", "地区"], ""),
      price: pick(item, ["price", "last_price", "latest_price", "regularMarketPrice", "最新价", "现价"], null),
      change_pct: numberValue(pick(item, ["change_pct", "changePercent", "percent_change", "涨跌幅", "涨幅"], 0)),
    };
  }

  function marketHubCacheSource(source) {
    if (
      !Array.isArray(source?.items)
      || !source.items.length
      || !Number.isFinite(Number(source?.updatedAt))
    ) {
      return null;
    }
    return {
      items: source.items,
      updatedAt: Number(source.updatedAt),
    };
  }

  function readMarketHubCache() {
    const cached = marketHubCache.read();
    if (!cached) return null;
    const major = marketHubCacheSource(cached.major);
    const ranking = marketHubCacheSource(cached.ranking);
    if (!major && !ranking) return null;
    return {
      version: cached.version,
      major,
      ranking,
    };
  }

  function writeMarketHubCache(patch) {
    marketHubCache.write(patch, { merge: true, touch: false });
  }

  function marketHubCacheSourceIsFresh(source) {
    return cacheApi.isFresh(source, MARKET_HUB_CACHE_TTL_MS, "updatedAt");
  }

  function renderMajorIndexCards(quotes, sourceLabel) {
    document.querySelectorAll(".mh-indices .mh-index").forEach((card, index) => {
      const quote = quotes[index];
      if (!quote) return;
      const normalized = normalizeIndexQuote(quote);
      const title = card.querySelector("h4");
      const price = card.querySelector(".mh-index__v");
      const percent = card.querySelector(".mh-index__p");
      if (title) title.textContent = normalized.name;
      if (price) price.textContent = formatMarketValue(normalized.price);
      if (percent) {
        percent.textContent = formatPercent(normalized.change_pct);
        percent.classList.remove("muted");
        percent.classList.toggle("pos", normalized.change_pct >= 0);
        percent.classList.toggle("neg", normalized.change_pct < 0);
      }
    });
    const clock = document.querySelector(".mh-clock__time");
    if (clock) clock.textContent = sourceLabel;
  }

  function renderMarketRanking(rows, sourceLabel) {
    const rankedIndices = rows
      .map(normalizeIndexQuote)
      .filter((item) => item.ticker || item.name);
    if (!rankedIndices.length) return [];

    renderMarketPerformance(rankedIndices);
    renderMarketMovers(rankedIndices);
    renderMarketBreadth(rankedIndices);
    const legend = document.querySelector(".mh-legend__vol");
    const coverage = document.querySelector(".mh-sectors");
    if (legend) legend.textContent = `${rankedIndices.length} ${sourceLabel.toLowerCase()} quotes`;
    if (coverage) coverage.innerHTML = `<span>${rankedIndices.length} verified indices</span><span>Daily change ranking</span>`;
    return rankedIndices;
  }

  async function fetchMajorIndexQuotes() {
    const tickers = ["^GSPC", "^IXIC", "^FTSE", "^N225"];
    const rows = await api.global.getIndexQuotesFromList(tickers);
    const batchQuotes = Array.isArray(rows) ? rows : [];
    const batchByTicker = new Map(
      batchQuotes
        .map((item) => [String(pick(item, ["ticker", "symbol"], "")).toUpperCase(), item])
        .filter(([ticker]) => ticker)
    );

    // The batch endpoint normally contains every requested quote. Only call
    // the slower detail endpoint for genuinely missing tickers instead of
    // blocking the whole page on four redundant upstream requests.
    const missingTickers = tickers.filter((ticker) => !batchByTicker.has(ticker));
    const detailResults = await Promise.allSettled(
      missingTickers.map((ticker) => api.global.getIndexInfo(ticker))
    );
    const detailByTicker = new Map();
    missingTickers.forEach((ticker, index) => {
      const result = detailResults[index];
      if (result?.status === "fulfilled" && result.value) detailByTicker.set(ticker, result.value);
    });
    const quotes = tickers
      .map((ticker, index) => batchByTicker.get(ticker) || detailByTicker.get(ticker) || batchQuotes[index] || null)
      .filter(Boolean)
      .map(normalizeIndexQuote);
    if (!quotes.length) throw new Error("Major index API returned no data");
    return quotes;
  }

  function renderMarketPerformance(rows) {
    const heat = document.querySelector("[data-market-heat]");
    if (!heat || !rows.length) return;

    const topRows = rows
      .map(normalizeIndexQuote)
      .filter((item) => item.ticker || item.name)
      .sort((a, b) => b.change_pct - a.change_pct)
      .slice(0, 16);

    heat.innerHTML = topRows
      .map((item) => {
        const positive = item.change_pct >= 0;
        const details = [item.name, item.region].filter(Boolean).join(" · ");
        return `<div class="mh-cell ${positive ? "pos" : "neg"}"><span>${escapeHtml(item.ticker)}</span><em>${formatPercent(item.change_pct)}</em><small>${escapeHtml(details)} · ${escapeHtml(formatMarketValue(item.price))}</small></div>`;
      })
      .join("");
  }

  function renderMarketMovers(rows) {
    const movers = document.querySelector("[data-market-movers]");
    if (!movers || !rows.length) return;

    const sorted = rows
      .map(normalizeIndexQuote)
      .filter((item) => item.ticker || item.name)
      .sort((a, b) => b.change_pct - a.change_pct);

    const gainers = sorted.filter((item) => item.change_pct > 0).slice(0, 5);
    const decliners = sorted
      .filter((item) => item.change_pct < 0)
      .sort((a, b) => a.change_pct - b.change_pct)
      .slice(0, 5);

    function renderList(title, items, cls, emptyMessage) {
      const body = items.length
        ? `<ul>${items.map((item) => `<li class="${cls}"><span>${escapeHtml(item.name)}</span><strong>${formatPercent(item.change_pct)}</strong></li>`).join("")}</ul>`
        : `<p class="data-unavailable">${escapeHtml(emptyMessage)}</p>`;
      return `<section class="mh-mover-group"><h4>${escapeHtml(title)}</h4>${body}</section>`;
    }

    movers.innerHTML = `${renderList("Top Gainers", gainers, "pos", "No advancing indices in the current universe.")}${renderList("Top Decliners", decliners, "neg", "No declining indices in the current universe.")}`;
  }

  function renderMarketBreadth(rows) {
    const panel = document.querySelector("[data-market-breadth]");
    if (!panel) return;

    const indices = rows
      .map(normalizeIndexQuote)
      .filter((item) => item.ticker || item.name);
    const coverage = panel.querySelector("[data-breadth-coverage]");
    const ratio = panel.querySelector("[data-breadth-ratio]");
    const up = panel.querySelector("[data-breadth-up]");
    const flat = panel.querySelector("[data-breadth-flat]");
    const down = panel.querySelector("[data-breadth-down]");
    const stats = panel.querySelector("[data-breadth-stats]");
    const upBar = panel.querySelector("[data-breadth-up-bar]");
    const flatBar = panel.querySelector("[data-breadth-flat-bar]");
    const downBar = panel.querySelector("[data-breadth-down-bar]");

    if (!indices.length) {
      if (coverage) coverage.textContent = "Ranking unavailable";
      if (ratio) ratio.textContent = "--";
      if (up) up.textContent = "--";
      if (flat) flat.textContent = "--";
      if (down) down.textContent = "--";
      if (stats) stats.textContent = "No verified index breadth is available.";
      [upBar, flatBar, downBar].forEach((bar) => {
        if (bar) bar.style.width = "0%";
      });
      return;
    }

    const changes = indices.map((item) => item.change_pct);
    const advancing = changes.filter((change) => change > 0).length;
    const declining = changes.filter((change) => change < 0).length;
    const unchanged = indices.length - advancing - declining;
    const average = changes.reduce((sum, change) => sum + change, 0) / changes.length;
    const ordered = changes.slice().sort((a, b) => a - b);
    const middle = Math.floor(ordered.length / 2);
    const median = ordered.length % 2
      ? ordered[middle]
      : (ordered[middle - 1] + ordered[middle]) / 2;

    if (coverage) coverage.textContent = `${indices.length}-index universe`;
    if (ratio) ratio.textContent = `${advancing}/${indices.length}`;
    if (up) up.textContent = String(advancing);
    if (flat) flat.textContent = String(unchanged);
    if (down) down.textContent = String(declining);
    if (stats) stats.textContent = `Median ${formatPercent(median)} · Average ${formatPercent(average)}`;
    if (upBar) upBar.style.width = `${advancing / indices.length * 100}%`;
    if (flatBar) flatBar.style.width = `${unchanged / indices.length * 100}%`;
    if (downBar) downBar.style.width = `${declining / indices.length * 100}%`;
    panel.setAttribute(
      "aria-label",
      `Global market breadth: ${advancing} advancing, ${unchanged} unchanged, ${declining} declining indices.`
    );
  }

  async function loadMarketHub() {
    const root = document.querySelector(".content--market-hub");
    if (!root) return;

    const cached = readMarketHubCache();
    const cachedMajor = cached?.major?.items || [];
    const cachedRanking = cached?.ranking?.items || [];
    const majorIsFresh = marketHubCacheSourceIsFresh(cached?.major);
    const rankingIsFresh = marketHubCacheSourceIsFresh(cached?.ranking);
    let quoteCount = cachedMajor.length;
    let rankingCount = cachedRanking.length;

    if (cachedMajor.length) renderMajorIndexCards(cachedMajor, "Cached");
    if (cachedRanking.length) renderMarketRanking(cachedRanking, "Cached");

    if (majorIsFresh && rankingIsFresh) {
      setStatus(
        "[data-api-status='market']",
        `Cached · ${quoteCount} major index quotes · ${rankingCount}-index ranking`
      );
      return;
    }

    setStatus(
      "[data-api-status='market']",
      cachedMajor.length || cachedRanking.length
        ? "Cached market data · refreshing in background..."
        : "Connecting to market backend..."
    );

    // Start stale or missing sources together. Each source has its own cache
    // timestamp, so a healthy feed never waits for or invalidates the other.
    const majorRequest = majorIsFresh
      ? Promise.resolve({ rows: cachedMajor, error: null, fromCache: true })
      : fetchMajorIndexQuotes()
        .then((rows) => ({ rows, error: null, fromCache: false }))
        .catch((error) => ({ rows: [], error, fromCache: false }));
    const rankingRequest = rankingIsFresh
      ? Promise.resolve({ rows: cachedRanking, error: null, fromCache: true })
      : api.global.getIndexRank()
        .then((rows) => ({ rows, error: null, fromCache: false }))
        .catch((error) => ({ rows: [], error, fromCache: false }));
    let majorError = null;
    let rankingError = null;
    const applyMajorResult = majorRequest.then((majorResult) => {
      majorError = majorResult.error;
      if (!majorError) {
        const quotes = Array.isArray(majorResult.rows)
          ? majorResult.rows.map(normalizeIndexQuote).filter((item) => item.ticker || item.name)
          : [];
        if (quotes.length) {
          quoteCount = quotes.length;
          renderMajorIndexCards(quotes, majorResult.fromCache ? "Cached" : "Live");
          if (!majorResult.fromCache) {
            writeMarketHubCache({ major: { items: quotes, updatedAt: Date.now() } });
          }
        } else {
          majorError = new Error("Major index API returned no data");
        }
      }
      if (majorError && !cachedMajor.length) {
        quoteCount = 0;
        document.querySelectorAll(".mh-indices .mh-index").forEach((card) => {
          const price = card.querySelector(".mh-index__v");
          const percent = card.querySelector(".mh-index__p");
          if (price) price.textContent = "--";
          if (percent) {
            percent.textContent = "Unavailable";
            percent.className = "mh-index__p muted";
          }
        });
        const clock = document.querySelector(".mh-clock__time");
        if (clock) clock.textContent = "Partial";
      }
    });

    const applyRankingResult = rankingRequest.then((rankingResult) => {
      rankingError = rankingResult.error;
      if (!rankingError) {
        const rankedIndices = Array.isArray(rankingResult.rows)
          ? renderMarketRanking(rankingResult.rows, rankingResult.fromCache ? "Cached" : "Live")
          : [];
        if (rankedIndices.length) {
          rankingCount = rankedIndices.length;
          if (!rankingResult.fromCache) {
            writeMarketHubCache({ ranking: { items: rankedIndices, updatedAt: Date.now() } });
          }
        } else {
          rankingError = new Error("Global index ranking returned no data");
        }
      }
      if (rankingError && !cachedRanking.length) {
        rankingCount = 0;
        renderMarketBreadth([]);
        const heat = document.querySelector("[data-market-heat]");
        const movers = document.querySelector("[data-market-movers]");
        const legend = document.querySelector(".mh-legend__vol");
        const coverage = document.querySelector(".mh-sectors");
        if (heat) heat.innerHTML = '<div class="data-loading-state">Global index ranking is unavailable.</div>';
        if (movers) movers.innerHTML = '<div class="data-loading-state data-loading-state--compact">No verified global index movers available.</div>';
        if (legend) legend.textContent = "Ranking unavailable";
        if (coverage) coverage.innerHTML = '<span>Major quote cards remain independent</span>';
      }
    });

    // Rendering and cache writes happen in each task as soon as that source
    // resolves; this final wait is only for the combined status message.
    await Promise.all([applyMajorResult, applyRankingResult]);

    const usedFallback = (majorError && cachedMajor.length) || (rankingError && cachedRanking.length);
    const hasBothSources = quoteCount && rankingCount;
    const combinedSourceLabel = usedFallback || majorIsFresh || rankingIsFresh ? "available" : "live";
    const statusMessage = hasBothSources
      ? `${usedFallback ? "Cached fallback · " : ""}${quoteCount} major index quotes · ${rankingCount}-index ranking ${combinedSourceLabel}`
      : quoteCount
        ? `${quoteCount} major index quotes available · global ranking unavailable`
        : rankingCount
          ? `${rankingCount}-index ranking available · major quote cards unavailable`
          : `Market data unavailable: ${majorError?.message || rankingError?.message || "unknown error"}`;
    setStatus("[data-api-status='market']", statusMessage, Boolean(majorError || rankingError));
  }

  function newsSymbols(item) {
    return Array.isArray(item?.source_symbols)
      ? item.source_symbols.filter((symbol) => /^\d{6}$/.test(String(symbol)))
      : [];
  }

  function readNewsCache() {
    return newsCache.read();
  }

  function writeNewsCache(payload) {
    newsCache.write({
      ...payload,
      basketKey: NEWS_BASKET_KEY,
    }, { touch: false });
  }

  function newsCacheIsFresh(cached) {
    return newsCache.isFresh(cached);
  }

  function newsKey(item) {
    return text(pick(item, ["新闻链接", "链接", "url"], ""), "")
      || `${newsTitle(item)}|${newsTimestamp(item)}`;
  }

  function mergeLeaderNews(results) {
    const merged = new Map();
    NEWS_LEADER_BASKET.forEach((leader, index) => {
      const result = results[index];
      const rows = result?.status === "fulfilled" && Array.isArray(result.value) ? result.value : [];
      rows.forEach((item) => {
        const key = newsKey(item);
        const existing = merged.get(key);
        if (existing) {
          if (!existing.source_symbols.includes(leader.symbol)) existing.source_symbols.push(leader.symbol);
          if (!existing.source_sectors.includes(leader.sector)) existing.source_sectors.push(leader.sector);
          return;
        }
        merged.set(key, {
          ...item,
          source_symbols: [leader.symbol],
          source_sectors: [leader.sector],
        });
      });
    });
    return Array.from(merged.values());
  }

  function newsCard(item, index, signal = {}) {
    const title = pick(item, ["news_title", "新闻标题", "标题", "title"], "Untitled market update");
    const body = pick(item, ["news_content", "新闻内容", "内容", "摘要", "summary"], "");
    const source = pick(item, ["文章来源", "来源", "source"], "MARKET NEWS");
    const time = pick(item, ["publish_time", "发布时间", "时间", "date"], "");
    const url = pick(item, ["新闻链接", "链接", "url"], "#");
    const hot = index === 0;
    const sentiment = text(signal.sentiment, "neutral").toLowerCase();
    const sentimentClass = sentiment === "positive" ? "bull" : sentiment === "negative" ? "bear" : "neutral";
    const sentimentLabel = sentiment === "positive" ? "BULLISH" : sentiment === "negative" ? "BEARISH" : "NEUTRAL";
    const related = newsSymbols(item).join(", ");

    return `<article class="news-card ${hot ? "news-card--flash" : ""}">
      <div class="news-card__meta">
        <div class="news-card__tags">
          <span class="tag ${hot ? "tag--breaking" : "tag--tech"}">${hot ? "LATEST" : "NEWS"}</span>
          <span class="news-card__source">${escapeHtml(text(time, "RECENT"))} · ${escapeHtml(source)}</span>
        </div>
        <a class="news-card__ext" href="${safeUrl(url)}" target="_blank" rel="noreferrer" aria-label="打开新闻">↗</a>
      </div>
      <h4 class="news-card__headline">${escapeHtml(title)}</h4>
      <p class="news-card__body">${escapeHtml(body || title)}</p>
      <div class="news-card__footer">
        <span class="sentiment-pill sentiment-pill--${sentimentClass}"><span class="sentiment-pill__dot"></span>${sentimentLabel}${booleanValue(signal.risk_event) ? " · RISK EVENT" : ""}</span>
        ${related ? `<span class="news-card__related">Related: ${escapeHtml(related)}</span>` : ""}
      </div>
    </article>`;
  }

  function newsTitle(item) {
    return text(pick(item, ["news_title", "新闻标题", "标题", "title"], ""), "");
  }

  function newsBody(item) {
    return text(pick(item, ["news_content", "新闻内容", "内容", "摘要", "summary"], ""), "");
  }

  function newsTimestamp(item) {
    const raw = text(pick(item, ["publish_time", "发布时间", "时间", "date"], ""), "").trim();
    if (!raw) return Number.NEGATIVE_INFINITY;
    const normalized = raw.replace(/^(\d{4}-\d{2}-\d{2})\s+/, "$1T");
    const timestamp = Date.parse(normalized);
    return Number.isFinite(timestamp) ? timestamp : Number.NEGATIVE_INFINITY;
  }

  function newsCategory(item, signal) {
    const content = `${newsTitle(item)} ${newsBody(item)}`.toLowerCase();
    const isRisk = booleanValue(signal?.risk_event)
      || /breaking|latest|alert|risk|regulat|policy|fed|cpi|突发|最新|风险|监管|政策|加息|降息/.test(content);
    if (isRisk) return "risk";
    if (/earnings|revenue|profit|eps|guidance|财报|业绩|利润|营收|盈利|指引/.test(content)) return "earnings";
    return "other";
  }

  function newsFilterLabel(filter) {
    if (filter === "risk") return "Risk & Policy";
    if (filter === "earnings") return "Earnings";
    if (filter === "other") return "Other";
    return "All";
  }

  function newsEntries(items, analysis) {
    const signals = Array.isArray(analysis?.item_signals) ? analysis.item_signals : [];
    const signalByTitle = new Map(signals.map((item) => [text(item.title, ""), item]));
    return items.map((item, index) => {
      const signal = signalByTitle.get(newsTitle(item)) || signals[index] || {};
      return { item, index, signal, category: newsCategory(item, signal) };
    });
  }

  function renderNewsList(feed, items, analysis, filter = "all") {
    const rows = newsEntries(items, analysis)
      .filter((entry) => filter === "all" || entry.category === filter);

    if (!rows.length) {
      feed.innerHTML = `<p class="muted">No ${escapeHtml(newsFilterLabel(filter).toLowerCase())} news matched the current live feed.</p>`;
      return 0;
    }

    feed.innerHTML = rows
      .map((entry, visibleIndex) => newsCard(entry.item, visibleIndex, entry.signal))
      .join("");
    return rows.length;
  }

  function setupNewsFilters(feed, items, analysis, sourceLabel = "Live terminal") {
    const buttons = Array.from(document.querySelectorAll("#news .pill-group .pill"));
    if (!buttons.length) return;
    const counts = { all: items.length, risk: 0, earnings: 0, other: 0 };
    newsEntries(items, analysis).forEach((entry) => {
      counts[entry.category] += 1;
    });

    const applyFilter = (button) => {
      const filter = text(button.dataset.newsFilter, "all").trim().toLowerCase();
      const label = text(button.dataset.newsFilterLabel, newsFilterLabel(filter));
      buttons.forEach((item) => item.classList.add("pill--ghost"));
      button.classList.remove("pill--ghost");
      const count = renderNewsList(feed, items, analysis, filter);
      setStatus("[data-api-status='news']", `${sourceLabel} · ${count} ${label.toLowerCase()} news · AI ${analysis ? "ready" : "unavailable"}`, !analysis);
    };

    buttons.forEach((button) => {
      const filter = text(button.dataset.newsFilter, "all").trim().toLowerCase();
      const label = text(button.dataset.newsFilterLabel, newsFilterLabel(filter));
      button.textContent = `${label} ${counts[filter] ?? 0}`;
      button.onclick = () => applyFilter(button);
    });

    const active = buttons.find((button) => !button.classList.contains("pill--ghost")) || buttons[0];
    if (active) applyFilter(active);
  }

  function fallbackNewsScore(item) {
    const content = `${newsTitle(item)} ${newsBody(item)}`.toLowerCase();
    const positive = /beat|beats|surge|rally|gain|growth|record|upgrade|bullish|strong|shatters|利好|增长|上涨|突破|强劲/.test(content);
    const negative = /miss|fall|drop|plunge|risk|warning|cut|bearish|restrictive|inflation|concern|压力|下跌|风险|警告|收紧/.test(content);
    if (positive && !negative) return 1;
    if (negative && !positive) return -1;
    if (positive && negative) return 0;
    return null;
  }

  function renderAiSummary(items, analysis) {
    const summary = document.querySelector(".panel--ai .ai-copy");
    if (!summary) return;

    if (analysis) {
      summary.textContent = analysis.summary || "No AI summary returned.";
      return;
    }

    if (!items.length) {
      summary.textContent = "No live news returned from the backend, so no signal summary is available.";
      return;
    }

    const positive = items.filter((item) => fallbackNewsScore(item) === 1).length;
    const negative = items.filter((item) => fallbackNewsScore(item) === -1).length;
    const neutral = Math.max(0, items.length - positive - negative);
    const topTitle = newsTitle(items[0]) || "latest headline";
    const tone = positive > negative ? "positive" : negative > positive ? "negative" : "mixed";
    summary.textContent = `Live news fallback summary: ${items.length} headline(s) loaded. Tone is ${tone} (${positive} positive / ${negative} negative / ${neutral} neutral). Latest: ${topTitle}`;
  }

  function renderNewsPayload(feed, payload, mode = "live") {
    const list = Array.isArray(payload?.items) ? payload.items.slice(0, 6) : [];
    const analysis = payload?.analysis || null;
    const successfulSources = Number(payload?.successfulSources) || 0;
    const sourceLabel = mode === "cached" ? "Cached terminal" : "Live terminal";

    if (list.length) {
      renderNewsList(feed, list, analysis, "all");
      setupNewsFilters(feed, list, analysis, sourceLabel);
    } else {
      feed.innerHTML = '<p class="muted">No live news returned from backend.</p>';
    }
    renderAiSummary(list, analysis);
    setStatus(
      "[data-api-status='news']",
      `${mode === "cached" ? "Cached sector leaders" : "Sector leaders"} · ${successfulSources}/${NEWS_LEADER_BASKET.length} sources · ${list.length} news · AI ${analysis ? "ready" : "unavailable"}`,
      successfulSources === 0
    );
  }

  async function refreshNewsFeed(feed, hasCachedFeed = false) {
    try {
      const results = await Promise.allSettled(
        NEWS_LEADER_BASKET.map((leader) => api.news.getStockRecentNews({ symbol: leader.symbol }))
      );
      const successfulSources = results.filter((result) => result.status === "fulfilled" && Array.isArray(result.value)).length;
      const orderedRows = mergeLeaderNews(results)
        .sort((left, right) => newsTimestamp(right) - newsTimestamp(left));
      const list = orderedRows.slice(0, 6);
      let analysis = null;
      if (list.length && api.ai?.summarizeNews) {
        try {
          analysis = await api.ai.summarizeNews({
            items: list,
            max_items: list.length,
          });
        } catch (error) {
          console.warn("News AI summary unavailable:", error.message);
        }
      }

      if (!list.length && hasCachedFeed) {
        setStatus("[data-api-status='news']", "Cached sector-leader news retained · live refresh returned no news", true);
        return;
      }

      const payload = {
        items: list,
        analysis,
        successfulSources,
        updatedAt: Date.now(),
      };
      renderNewsPayload(feed, payload, "live");
      if (list.length) writeNewsCache(payload);
    } catch (error) {
      if (hasCachedFeed) {
        setStatus("[data-api-status='news']", `Cached sector-leader news retained · refresh unavailable: ${error.message}`, true);
        return;
      }
      feed.innerHTML = '<p class="muted">News backend unavailable.</p>';
      renderAiSummary([], null);
      setStatus("[data-api-status='news']", `News backend unavailable: ${error.message}`, true);
    }
  }

  async function loadNewsFeed() {
    const feed = document.querySelector("[data-news-feed]");
    if (!feed) return;

    const cached = readNewsCache();
    if (cached) {
      renderNewsPayload(feed, cached, "cached");
      if (newsCacheIsFresh(cached)) return;
      setStatus("[data-api-status='news']", "Cached sector-leader news shown · refreshing stale data...");
      await refreshNewsFeed(feed, true);
      return;
    }

    setStatus("[data-api-status='news']", "Loading verified sector-leader news...");
    await refreshNewsFeed(feed, false);
  }

  function latestMacroRow(rows) {
    if (!Array.isArray(rows) || !rows.length) return null;
    return rows.slice().sort((a, b) => {
      const macroDateRank = (row) => {
        const raw = text(pick(row, ["date", "month", "quarter", "月份", "季度", "统计时间"], ""), "");
        const parsed = Date.parse(raw);
        if (!Number.isNaN(parsed)) return parsed;
        const parts = raw.match(/(\d{4})\D*(\d{1,2})?/);
        if (!parts) return 0;
        const year = Number(parts[1]);
        const period = Number(parts[2] || 1);
        return year * 100 + period;
      };
      return macroDateRank(b) - macroDateRank(a);
    })[0];
  }

  function macroActual(row, keys, suffix = "") {
    const value = pick(row, keys, null);
    if (value === null || value === undefined || value === "") return "--";
    const rendered = text(value);
    return suffix && !rendered.includes(suffix) ? `${rendered}${suffix}` : rendered;
  }

  function readMacroCache() {
    return macroCache.read();
  }

  function writeMacroCache(observations) {
    macroCache.write({ observations });
  }

  function macroCacheIsFresh(cached) {
    return macroCache.isFresh(cached);
  }

  function renderMacroCalendar(rows) {
    const header = document.querySelector(".cal-header__date");
    const list = document.querySelector(".cal-list");
    if (!list) return;
    if (header) header.textContent = "Latest released data";
    list.classList.remove("cal-list--loading");
    list.setAttribute("aria-busy", "false");
    list.setAttribute("aria-label", "Latest macro releases");
    const visible = rows.filter((item) => item && item.row).slice(0, 4);
    if (!visible.length) {
      list.innerHTML = '<li class="cal-row"><div class="cal-row__main"><div class="cal-row__info"><span class="cal-row__title">No macro data returned</span></div></div></li>';
      return;
    }
    list.innerHTML = visible.map((item, index) => {
      const date = pick(item.row, ["date", "month", "quarter", "月份", "季度", "统计时间"], "Latest");
      return `<li class="cal-row ${index ? "cal-row--border" : ""}">
        <div class="cal-row__main">
          <time class="cal-time">${escapeHtml(text(date).slice(0, 10))}</time>
          <div class="cal-row__info">
            <span class="cal-row__title">${escapeHtml(item.title)}</span>
            <span class="cal-row__bars ${item.importance < 3 ? "cal-row__bars--short" : ""}" aria-hidden="true">${"▮".repeat(item.importance)}</span>
          </div>
        </div>
        <div class="cal-row__nums">
          <span>Actual: ${escapeHtml(text(item.actual))}</span>
          <span>Publisher: ${escapeHtml(text(item.publisher))}</span>
        </div>
      </li>`;
    }).join("");
  }

  async function loadHomeSidebars() {
    const needsMacro = document.querySelector(".cal-list");
    if (!needsMacro) return;

    const cached = readMacroCache();
    if (cached) {
      renderMacroCalendar(cached.observations);
      if (macroCacheIsFresh(cached)) return;
    }

    const candidates = [
      { indicator: "pmi", title: "Manufacturing PMI", publisher: "NBS", keys: ["manufacturing_index", "制造业-指数", "value"], suffix: "", importance: 3 },
      { indicator: "cpi", title: "CPI (YoY)", publisher: "NBS", keys: ["national_yoy", "全国-同比增长", "value"], suffix: "%", importance: 3 },
      { indicator: "ppi", title: "PPI (YoY)", publisher: "NBS", keys: ["ppi_yoy", "当月同比增长", "当月-同比增长", "value"], suffix: "%", importance: 2 },
      { indicator: "money_supply", title: "M2 (YoY)", publisher: "PBOC", keys: ["m2_yoy", "货币和准货币(M2)-同比增长", "value"], suffix: "%", importance: 2 },
      { indicator: "lpr", title: "1Y LPR", publisher: "PBOC", keys: ["lpr_1y", "1年期", "value"], suffix: "%", importance: 2 },
      { indicator: "gdp", title: "GDP (YoY)", publisher: "NBS", keys: ["gdp_yoy", "国内生产总值-同比增长", "value"], suffix: "%", importance: 3 },
    ];
    const results = await Promise.allSettled(
      candidates.map((item) => api.macro.getData({ country: "china", indicator: item.indicator }))
    );
    const observations = candidates.map((item, index) => {
      const result = results[index];
      const row = result.status === "fulfilled" ? latestMacroRow(result.value) : null;
      return {
        title: item.title,
        row,
        actual: macroActual(row, item.keys, item.suffix),
        publisher: item.publisher,
        importance: item.importance,
      };
    });
    if (observations.some((item) => item.row)) {
      renderMacroCalendar(observations);
      writeMacroCache(observations);
    } else if (!cached) {
      renderMacroCalendar([]);
    }
  }

  function renderFundHeader(record) {
    const title = document.querySelector("[data-fund-title]");
    const ticker = document.querySelector("[data-fund-ticker]");
    const nav = document.querySelector("[data-fund-nav]");
    const change = document.querySelector("[data-fund-change]");

    const name = pick(record, ["fund_name", "基金名称", "名称"], "ETF Fund");
    const code = pick(record, ["fund_code", "基金代码", "代码"], DEFAULT_FUND_CODE);
    const price = pick(
      record,
      ["latest_price", "current_unit_net_value", "latest_unit_net_value", "unit_net_value", "最新价", "现价", "单位净值"],
      "--"
    );
    const changeValue = pick(
      record,
      ["change_pct", "growth_rate", "daily_growth_rate", "涨跌幅", "涨幅", "日增长率"],
      0
    );

    if (title) title.textContent = name;
    if (ticker) ticker.textContent = code;
    if (nav) nav.textContent = text(price);
    if (change) {
      change.textContent = formatPercent(changeValue);
      change.classList.toggle("pos", numberValue(changeValue) >= 0);
      change.classList.toggle("neg", numberValue(changeValue) < 0);
    }
  }

  function renderFundHist(rows) {
    const stats = document.querySelector("[data-fund-stats]");
    if (!stats || !rows.length) return;

    const orderedRows = rows.slice().sort((a, b) => {
      const aDate = Date.parse(pick(a, ["date", "日期"], ""));
      const bDate = Date.parse(pick(b, ["date", "日期"], ""));
      return (Number.isNaN(aDate) ? 0 : aDate) - (Number.isNaN(bDate) ? 0 : bDate);
    });
    const first = orderedRows[0];
    const last = orderedRows[orderedRows.length - 1];
    const firstClose = numberValue(pick(first, ["close", "unit_net_value", "收盘", "单位净值"], 0));
    const lastClose = numberValue(pick(last, ["close", "unit_net_value", "收盘", "单位净值"], 0));
    const change = firstClose ? ((lastClose - firstClose) / firstClose) * 100 : 0;
    const latestDate = pick(last, ["日期", "date"], "Latest");

    stats.innerHTML = `
      <div><span class="fd-stats__k">${escapeHtml(latestDate)}</span><span class="fd-stats__v">${escapeHtml(lastClose || "--")}</span></div>
      <div><span class="fd-stats__k">Period Return</span><span class="fd-stats__v ${change >= 0 ? "pos" : "neg"}">${formatPercent(change)}</span></div>
      <div><span class="fd-stats__k">Rows</span><span class="fd-stats__v">${rows.length}</span></div>
      <div><span class="fd-stats__k">Source</span><span class="fd-stats__v">Eastmoney</span></div>`;

    const chart = document.querySelector(".fd-chart");
    const chartRows = orderedRows.filter((_, index) => index % Math.max(1, Math.ceil(orderedRows.length / 80)) === 0);
    const values = chartRows.map((item) => numberValue(pick(item, ["close", "unit_net_value", "收盘", "单位净值"], 0)));
    if (chart && values.length > 1) {
      const width = 900;
      const height = 240;
      const pad = 24;
      const min = Math.min(...values);
      const max = Math.max(...values);
      const range = max - min || 1;
      const points = values.map((value, index) => {
        const x = pad + index * ((width - pad * 2) / Math.max(values.length - 1, 1));
        const y = height - pad - ((value - min) / range) * (height - pad * 2);
        return `${x},${y}`;
      }).join(" ");
      chart.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="历史净值曲线" preserveAspectRatio="none">
        <defs><linearGradient id="nav-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#81ecff" stop-opacity=".3"/><stop offset="1" stop-color="#81ecff" stop-opacity="0"/></linearGradient></defs>
        <polygon points="${pad},${height - pad} ${points} ${width - pad},${height - pad}" fill="url(#nav-fill)"/>
        <polyline points="${points}" fill="none" stroke="#81ecff" stroke-width="3" vector-effect="non-scaling-stroke"/>
      </svg>`;
    }
  }

  async function loadFundDetail() {
    const page = document.querySelector("[data-fund-page]");
    if (!page) return;

    setStatus("[data-api-status='fund']", "Connecting to fund backend...");
    const title = document.querySelector("[data-fund-title]");
    const ticker = document.querySelector("[data-fund-ticker]");
    const nav = document.querySelector("[data-fund-nav]");
    const change = document.querySelector("[data-fund-change]");
    if (title) title.textContent = "沪深300ETF华泰柏瑞";
    if (ticker) ticker.textContent = DEFAULT_FUND_CODE;
    if (nav) nav.textContent = "--";
    if (change) change.textContent = "--";

    let spotLoaded = false;
    let histLoaded = false;
    const spotTask = api.publicFund
      .getOneRealTime({ platform: "eastmoney", symbol: "ETF", code: DEFAULT_FUND_CODE })
      .then((spotRows) => {
        if (Array.isArray(spotRows) && spotRows[0]) {
          renderFundHeader(spotRows[0]);
          spotLoaded = true;
        }
      });
    const histTask = api.publicFund
      .getHist({
          platform: "eastmoney",
          symbol: "ETF",
          code: DEFAULT_FUND_CODE,
          start_date: "20240101",
          end_date: "20261231",
          period: "daily",
          adjust: "",
        })
      .then((histRows) => {
        if (Array.isArray(histRows) && histRows.length) {
          renderFundHist(histRows);
          histLoaded = true;
        }
      });

    const results = await Promise.allSettled([spotTask, histTask]);
    const errors = results.filter((item) => item.status === "rejected").map((item) => item.reason?.message).filter(Boolean);
    const loaded = Number(spotLoaded) + Number(histLoaded);
    setStatus(
      "[data-api-status='fund']",
      loaded ? `ETF data · ${loaded}/2 sources loaded` : `Fund data unavailable${errors.length ? `: ${errors[0]}` : ""}`,
      loaded === 0
    );
  }

  document.addEventListener("DOMContentLoaded", () => {
    loadMarketHub();
    loadNewsFeed();
    loadFundDetail();
    loadHomeSidebars();
  });
})(window, document);
