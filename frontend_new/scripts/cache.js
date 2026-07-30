/**
 * Shared browser cache helpers for FundMaster pages.
 *
 * Replaces per-page localStorage/sessionStorage boilerplate with one small
 * stale-while-revalidate toolkit. This is the "no framework" path: same UX as
 * before, without React Query / SWR.
 */
(function (window) {
  "use strict";

  const inflight = new Map();

  function storageArea(kind) {
    if (kind === "session") return window.sessionStorage;
    return window.localStorage;
  }

  function read(kind, key, options = {}) {
    try {
      const raw = storageArea(kind).getItem(key);
      if (!raw) return null;
      const entry = JSON.parse(raw);
      if (!entry || typeof entry !== "object") return null;
      if (options.version !== undefined && entry.version !== options.version) {
        return null;
      }
      if (typeof options.validate === "function" && !options.validate(entry)) {
        return null;
      }
      return entry;
    } catch (error) {
      try {
        storageArea(kind).removeItem(key);
      } catch (removeError) {
        // Private mode / blocked storage should never break the page.
      }
      if (options.warn) {
        console.warn(options.warn, error?.message || error);
      }
      return null;
    }
  }

  function write(kind, key, value, options = {}) {
    try {
      const payload = options.merge
        ? { ...(read(kind, key, { version: options.version }) || {}), ...value }
        : { ...value };
      if (options.version !== undefined) payload.version = options.version;
      if (options.timestampKey) {
        payload[options.timestampKey] = Date.now();
      }
      storageArea(kind).setItem(key, JSON.stringify(payload));
      return payload;
    } catch (error) {
      if (options.warn) {
        console.warn(options.warn, error?.message || error);
      }
      return null;
    }
  }

  function remove(kind, key) {
    try {
      storageArea(kind).removeItem(key);
    } catch (error) {
      // Ignore unavailable browser storage.
    }
  }

  function ageMs(entry, timestampKey = "updatedAt") {
    const savedAt = Number(entry?.[timestampKey]);
    if (!Number.isFinite(savedAt)) return Number.POSITIVE_INFINITY;
    return Date.now() - savedAt;
  }

  function isFresh(entry, ttlMs, timestampKey = "updatedAt") {
    const age = ageMs(entry, timestampKey);
    return Number.isFinite(age) && age >= 0 && age < ttlMs;
  }

  function shareInflight(key, factory) {
    if (inflight.has(key)) return inflight.get(key);
    const promise = Promise.resolve()
      .then(factory)
      .finally(() => {
        inflight.delete(key);
      });
    inflight.set(key, promise);
    return promise;
  }

  /**
   * Create a typed cache bucket for one resource.
   *
   * @param {object} config
   * @param {string} config.key
   * @param {"local"|"session"} [config.storage="local"]
   * @param {number} config.ttlMs
   * @param {number|string} [config.version]
   * @param {string} [config.timestampKey="updatedAt"]
   * @param {(entry: object) => boolean} [config.validate]
   * @param {string} [config.warnRead]
   * @param {string} [config.warnWrite]
   */
  function createBucket(config) {
    const kind = config.storage === "session" ? "session" : "local";
    const timestampKey = config.timestampKey || "updatedAt";

    return {
      key: config.key,
      ttlMs: config.ttlMs,
      timestampKey,
      read() {
        return read(kind, config.key, {
          version: config.version,
          validate: config.validate,
          warn: config.warnRead,
        });
      },
      write(value, options = {}) {
        return write(kind, config.key, value, {
          version: config.version,
          timestampKey: options.touch === false ? undefined : timestampKey,
          merge: Boolean(options.merge),
          warn: config.warnWrite,
        });
      },
      remove() {
        remove(kind, config.key);
      },
      isFresh(entry) {
        return isFresh(entry, config.ttlMs, timestampKey);
      },
      ageMs(entry) {
        return ageMs(entry, timestampKey);
      },
      shareInflight(factory) {
        return shareInflight(config.key, factory);
      },
    };
  }

  window.FundMasterCache = {
    read,
    write,
    remove,
    isFresh,
    ageMs,
    shareInflight,
    createBucket,
  };
})(window);
