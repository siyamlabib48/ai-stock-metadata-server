'use strict';

/**
 * AI Stock Metadata Generator — server version.
 *
 * One Node + Express server:
 *  - serves the frontend from /public
 *  - POST /api/generate  → server-side Gemini proxy (server key, free limit)
 *  - GET  /api/usage     → { used, limit, remaining } for the current visitor
 *
 * The server's Gemini key lives ONLY in the GEMINI_API_KEY env var.
 * It is never sent to the browser and never logged.
 */

require('./lib/loadEnv')(); // tiny .env loader (no dependency needed)

const path = require('path');
const crypto = require('crypto');
const express = require('express');

const { createUsageStore } = require('./lib/usage');
const { generateMetadata } = require('./lib/gemini');
const { generateMetadataGroq, DEFAULT_MODEL: GROQ_DEFAULT_MODEL } = require('./lib/groq');

const PORT = parseInt(process.env.PORT, 10) || 3000;
const FREE_LIMIT = parseInt(process.env.FREE_LIMIT, 10) || 10;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-flash-latest';
const GROQ_API_KEY = process.env.GROQ_API_KEY || '';
const GROQ_MODEL = process.env.GROQ_MODEL || GROQ_DEFAULT_MODEL;
// Provider choice: Groq (fast, free tier) wins when its key is set;
// otherwise fall back to Gemini.
const USE_GROQ = !!GROQ_API_KEY;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';

const usage = createUsageStore(process.env.DATA_FILE);

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '20mb' })); // images arrive as base64 JSON

// CORS: the frontend may also be hosted on GitHub Pages, calling this
// API cross-origin with the visitor cookie. Only that origin is allowed.
const ALLOWED_ORIGINS = (process.env.CORS_ORIGIN || 'https://siyamlabib48.github.io')
  .split(',').map((s) => s.trim()).filter(Boolean);
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Vary', 'Origin');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
  }
  next();
});
app.use(express.static(path.join(__dirname, 'public')));

/** Parse a cookie header into a plain object. */
function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > -1) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

/**
 * Visitor identity: a random UUID in an httpOnly cookie.
 * The client can never set the usage count — it only ever holds this id,
 * and the count itself lives in the server-side data file.
 */
function visitorId(req, res) {
  const cookies = parseCookies(req);
  let id = cookies.smg_vid;
  if (!id || !/^[a-f0-9-]{36}$/i.test(id)) {
    id = crypto.randomUUID();
    const isHttps = req.headers['x-forwarded-proto'] === 'https' || req.secure;
    res.cookie('smg_vid', id, {
      httpOnly: true,
      // Cross-site (GitHub Pages → this API) needs SameSite=None + Secure;
      // plain local HTTP keeps Lax so local testing still works.
      sameSite: isHttps ? 'none' : 'lax',
      maxAge: 1000 * 60 * 60 * 24 * 365, // 1 year
      secure: isHttps,
    });
  }
  return id;
}

function usagePayload(id) {
  const used = usage.getCount(id);
  return { used, limit: FREE_LIMIT, remaining: Math.max(FREE_LIMIT - used, 0) };
}

// ---------------------------------------------------------------- usage ----
app.get('/api/usage', (req, res) => {
  const id = visitorId(req, res);
  res.json(usagePayload(id));
});

// ------------------------------------------------------------- generate ----
app.post('/api/generate', async (req, res) => {
  const id = visitorId(req, res);

  if (!GEMINI_API_KEY && !GROQ_API_KEY) {
    return res.status(503).json({
      error: 'Server key not configured. The site owner needs to set GEMINI_API_KEY or GROQ_API_KEY on the server. You can still add your own free Gemini key in the page and generate without the free quota.',
    });
  }

  const { imageBase64, mimeType, keywordCount } = req.body || {};
  if (!imageBase64 || typeof imageBase64 !== 'string') {
    return res.status(400).json({ error: 'Missing image data.' });
  }
  if (!mimeType || !/^image\/(jpeg|png|webp|gif)$/i.test(mimeType)) {
    return res.status(400).json({ error: 'Unsupported image type. Use JPG, PNG, WEBP or GIF.' });
  }
  // Rough size guard: ~14 MB of base64 ≈ 10 MB image.
  if (imageBase64.length > 14_000_000) {
    return res.status(413).json({ error: 'Image is too large. Please use a file under 10 MB.' });
  }

  // Free-limit check happens BEFORE the AI call so failed/blocked
  // requests never burn the visitor's quota or the owner's key.
  if (usage.getCount(id) >= FREE_LIMIT) {
    return res.status(429).json({
      error: `Free limit reached (${FREE_LIMIT} of ${FREE_LIMIT} used). Add your own free Gemini key from Google AI Studio in the "Your own key" box to keep generating — your key stays in your browser only.`,
      usage: usagePayload(id),
    });
  }

  try {
    let result;
    if (USE_GROQ) {
      try {
        result = await generateMetadataGroq({
          imageBase64,
          mimeType,
          keywordCount,
          apiKey: GROQ_API_KEY,
          model: GROQ_MODEL,
        });
      } catch (groqErr) {
        // Groq failed (e.g. its vision models are unavailable for this
        // key) — fall back to Gemini so generation keeps working.
        if (!GEMINI_API_KEY) throw groqErr;
        console.warn(`Groq failed (${groqErr.message}); falling back to Gemini.`);
        result = await generateMetadata({
          imageBase64,
          mimeType,
          keywordCount,
          apiKey: GEMINI_API_KEY,
          model: GEMINI_MODEL,
        });
      }
    } else {
      result = await generateMetadata({
        imageBase64,
        mimeType,
        keywordCount,
        apiKey: GEMINI_API_KEY,
        model: GEMINI_MODEL,
      });
    }
    // Count ONLY successful free generations.
    usage.increment(id);
    return res.json({ ...result, source: 'free-server', usage: usagePayload(id) });
  } catch (err) {
    return res.status(502).json({ error: err.message || 'Generation failed. Please try again.' });
  }
});

// SPA fallback: any non-API route serves the single page.
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`AI Stock Metadata Generator running on port ${PORT}`);
  console.log(USE_GROQ
    ? `Free limit: ${FREE_LIMIT} per visitor | Provider: Groq | Model: ${GROQ_MODEL}`
    : `Free limit: ${FREE_LIMIT} per visitor | Provider: Gemini | Model: ${GEMINI_MODEL}`);
  console.log(GROQ_API_KEY ? 'Server Groq key: configured' : 'Server Groq key: not set');
  console.log(GEMINI_API_KEY
    ? 'Server Gemini key: configured'
    : 'Server Gemini key: NOT configured (free generation disabled, own-key mode still works)');
});
