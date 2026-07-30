(function (window, document) {
  "use strict";

  const directory = window.FundMasterFundDirectory;
  if (!directory) {
    console.error("FundMasterFundDirectory is required before search.js");
    return;
  }

  function escapeHtml(value) {
    return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function buildResultUrl(item) {
    const params = new URLSearchParams();
    if (item.code) params.set("code", item.code);
    if (item.name) params.set("name", item.name);
    if (item.type) params.set("type", item.type);
    return `fund-deep-dive.html?${params.toString()}`;
  }

  function renderResults(container, items, query) {
    if (!query) {
      container.hidden = true;
      container.innerHTML = "";
      return;
    }
    if (!items.length) {
      container.hidden = false;
      container.innerHTML = `<div class="search-results__empty">No fund matched "${escapeHtml(query)}"</div>`;
      return;
    }
    container.hidden = false;
    container.innerHTML = items
      .slice(0, 8)
      .map(
        (item) => `
          <a class="search-result" href="${buildResultUrl(item)}">
            <span class="search-result__code">${escapeHtml(item.code || "FUND")}</span>
            <span class="search-result__main">
              <strong>${escapeHtml(item.name || item.code)}</strong>
              <small>${escapeHtml(item.type || "Fund")} · Open in Analytics</small>
            </span>
          </a>
        `
      )
      .join("");
  }

  function renderMessage(container, message) {
    container.hidden = false;
    container.innerHTML = `<div class="search-results__empty">${escapeHtml(message)}</div>`;
  }

  function attachSearch(input) {
    const field = input.closest(".search-field") || input.parentElement;
    if (!field || field.dataset.searchReady === "true") return;
    field.dataset.searchReady = "true";
    field.classList.add("search-field--active");

    // 创建下拉框
    const results = document.createElement("div");
    results.className = "search-results";
    results.hidden = true;
    field.appendChild(results);

    let activeQuery = "";
    let searchTimer = null;

    input.addEventListener("input", () => {
      const query = input.value.trim();
      activeQuery = query;
      window.clearTimeout(searchTimer);
      if (!query) {
        renderResults(results, [], "");
        return;
      }
      if (!directory.hasMemory()) {
        renderMessage(results, "Loading fund directory…");
      }
      searchTimer = window.setTimeout(async () => {
        try {
          const universe = await directory.getUniverse();
          if (activeQuery !== query) return;
          const matches = directory.findMatches(universe, query);
          renderResults(results, matches, query);
        } catch (error) {
          if (activeQuery !== query) return;
          console.error("Fund search unavailable:", error);
          renderMessage(results, "Fund search is temporarily unavailable. Please try again later.");
        }
      }, 250);
    });

    function openSearchResult() {
      const firstResult = results.querySelector(".search-result");
      if (firstResult && !results.hidden) {
        window.location.href = firstResult.getAttribute("href");
      } else if (input.value.trim()) {
        renderMessage(results, "Select a real fund from the search results.");
      }
    }

    // 💡 升级：监听键盘回车
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      openSearchResult();
    });

    // 💡 升级：监听旁边的放大镜图标/按钮点击
    const searchIcon = field.querySelector(".search-field__icon-img, .search-icon, svg, i");
    if (searchIcon) {
      searchIcon.style.cursor = "pointer";
      searchIcon.setAttribute("role", "button");
      searchIcon.setAttribute("tabindex", "0");
      searchIcon.setAttribute("aria-label", "Search funds");
      searchIcon.addEventListener("click", openSearchResult);
      searchIcon.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        openSearchResult();
      });
    }

    document.addEventListener("click", (event) => {
      if (!field.contains(event.target)) {
        results.hidden = true;
      }
    });

    input.addEventListener("focus", () => {
      if (input.value.trim() && results.innerHTML) {
        results.hidden = false;
      }
    });
  }

  function hydrateAnalyticsPage() {
    if (!document.body || !/fund-deep-dive\.html$/.test(window.location.pathname)) return;
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    const name = params.get("name");
    if (!code && !name) return;

    const title = document.querySelector(".page-head__title");
    const ticker = document.querySelector(".kpi-row .kpi-card:first-child .kpi-card__value") || document.querySelector(".ticker-value");
    const breadcrumbCurrent = document.querySelector(".breadcrumb span:last-child");

    if (title && name) title.textContent = name;
    if (ticker && code) ticker.textContent = code;
    if (breadcrumbCurrent && name) breadcrumbCurrent.textContent = name;
  }

  // 💡 全局初始化（多重选择器支持）
  function init() {
    // 兼容可能存在的不同 class
    const inputs = document.querySelectorAll(".search-field__input, .search-box input, header input[type='text']");
    inputs.forEach(attachSearch);
    hydrateAnalyticsPage();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})(window, document);
