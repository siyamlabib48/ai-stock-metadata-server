'use strict';

/**
 * Server-side free-usage counter.
 *
 * Counts are kept per visitor id in a JSON file on the server's disk
 * (DATA_FILE env var, or ./data/usage.json). The client can read its
 * own count via /api/usage but can never write or reset it — the only
 * code path that increments is a successful /api/generate on the server.
 */

const fs = require('fs');
const path = require('path');

function createUsageStore(dataFile) {
  const file = dataFile
    ? path.resolve(dataFile)
    : path.join(__dirname, '..', 'data', 'usage.json');

  function load() {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {}; // missing or unreadable file = empty store
    }
  }

  function save(store) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Write-then-rename keeps the file valid if the process dies mid-write.
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
    fs.renameSync(tmp, file);
  }

  return {
    file,
    getCount(visitorId) {
      const store = load();
      return Number(store[visitorId] || 0);
    },
    /** Increment and return the new count. */
    increment(visitorId) {
      const store = load();
      store[visitorId] = Number(store[visitorId] || 0) + 1;
      save(store);
      return store[visitorId];
    },
  };
}

module.exports = { createUsageStore };
