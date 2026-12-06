'use strict';

/**
 * Minimal .env loader so local runs work without extra dependencies.
 * Real environment variables always win; .env only fills in gaps.
 * On Render (and most hosts) env vars are set in the dashboard and
 * there is no .env file at all — this is then a no-op.
 */

const fs = require('fs');
const path = require('path');

module.exports = function loadEnv() {
  const file = path.join(__dirname, '..', '.env');
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return; // no .env file — fine
  }
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const value = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
};
