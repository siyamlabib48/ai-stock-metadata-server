'use strict';

/**
 * AI Stock Metadata Generator — Cloudflare Worker version of the API.
 *
 * Same behaviour as the Node/Express server (server.js), ported to the
 * Workers runtime:
 *  - POST /api/generate  → Gemini vision metadata (server key, header only)
 *  - GET  /api/usage     → { used, limit, remaining } for this visitor
 *  - Free limit counted per visitor cookie; counts stored in Workers KV
 *    (binding USAGE) with an in-memory fallback when KV is not bound.
 *  - Safety Shield blocklist applied to every title/keyword, exactly as
 *    in lib/safety.js of the Node version.
 *
 * Secrets (set in the Cloudflare dashboard, never in code):
 *  - GEMINI_API_KEY  (required)
 * Vars:
 *  - GEMINI_MODEL    (default "gemini-3.5-flash-lite")
 *  - FREE_LIMIT      (default 20)
 *  - CORS_ORIGIN     (default "https://siyamlabib48.github.io")
 */

/* ---------------- Safety Shield (ported from lib/safety.js) ---------------- */

const BLOCKLIST = [
  'nike', 'adidas', 'puma', 'reebok', 'new balance', 'apple', 'iphone', 'ipad',
  'macbook', 'samsung', 'galaxy phone', 'google', 'gmail', 'youtube', 'microsoft',
  'windows', 'amazon', 'facebook', 'instagram', 'tiktok', 'twitter', 'netflix',
  'spotify', 'coca cola', 'coca-cola', 'pepsi', 'mcdonalds', "mcdonald's", 'kfc',
  'starbucks', 'toyota', 'honda', 'ford', 'bmw', 'mercedes', 'mercedes-benz',
  'audi', 'tesla', 'volkswagen', 'nissan', 'hyundai', 'sony', 'canon', 'nikon',
  'photoshop', 'illustrator', 'midjourney', 'dall-e', 'dalle', 'openai',
  'chatgpt', 'lego', 'ikea', 'gucci', 'louis vuitton', 'chanel', 'rolex',
  'visa card', 'mastercard', 'paypal', 'disney', 'pixar', 'marvel', 'dc comics',
  'picasso', 'pablo picasso', 'van gogh', 'vincent van gogh', 'monet',
  'claude monet', 'da vinci', 'leonardo da vinci', 'rembrandt', 'banksy',
  'andy warhol', 'warhol', 'salvador dali', 'dali', 'frida kahlo',
  'michelangelo', 'vermeer', 'klimt', 'gustav klimt', 'hokusai',
  'taylor swift', 'beyonce', 'elon musk', 'donald trump', 'joe biden',
  'barack obama', 'cristiano ronaldo', 'lionel messi', 'messi', 'ronaldo',
  'kim kardashian', 'justin bieber', 'ariana grande', 'bill gates',
  'jeff bezos', 'mark zuckerberg', 'tom cruise', 'brad pitt',
  'mickey mouse', 'minnie mouse', 'donald duck', 'batman', 'superman',
  'spider-man', 'spiderman', 'iron man', 'captain america', 'hulk',
  'thor', 'wonder woman', 'harry potter', 'hermione', 'darth vader',
  'luke skywalker', 'yoda', 'pokemon', 'pikachu', 'mario', 'luigi',
  'sonic the hedgehog', 'hello kitty', 'winnie the pooh', 'elsa', 'frozen',
  'shrek', 'minions', 'naruto', 'goku', 'barbie', 'transformers',
  'breaking news', 'press conference', 'election day', 'world cup final',
  'olympic games', 'covid', 'covid-19', 'coronavirus', 'pandemic outbreak',
  'war zone', 'terrorist attack',
  'f/1.8', 'f/2.8', 'iso 100', 'iso 400', 'iso 800', 'shutter speed',
  'aperture', 'bokeh effect', '85mm', '50mm lens', '35mm lens', 'raw file',
  'dslr settings', 'exif',
];
const BLOCK_SET = new Set(BLOCKLIST);

function containsBlocked(text) {
  if (!text) return false;
  const t = String(text).toLowerCase();
  for (const phrase of BLOCKLIST) {
    if (t === phrase) return true;
    if (t.includes(' ' + phrase + ' ') || t.startsWith(phrase + ' ') || t.endsWith(' ' + phrase)) {
      return true;
    }
  }
  return false;
}

function cleanTitle(rawTitle) {
  let title = String(rawTitle || '')
    .replace(/,/g, ' ')
    .replace(/["“”'’]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  for (const phrase of BLOCKLIST) {
    const re = new RegExp('\\b' + phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'gi');
    title = title.replace(re, '').replace(/\s+/g, ' ').trim();
  }
  if (title.length > 70) title = title.slice(0, 70).trim();
  if (title) title = title.charAt(0).toUpperCase() + title.slice(1);
  return title;
}

function cleanKeywords(rawKeywords, max = 50) {
  const seen = new Set();
  const kept = [];
  for (const raw of Array.isArray(rawKeywords) ? rawKeywords : []) {
    const kw = String(raw || '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!kw || seen.has(kw)) continue;
    seen.add(kw);
    if (containsBlocked(kw) || BLOCK_SET.has(kw)) continue;
    kept.push(kw);
    if (kept.length >= max) break;
  }
  return kept;
}

function cleanCategory(raw) {
  const n = parseInt(raw, 10);
  if (Number.isInteger(n) && n >= 1 && n <= 21) return n;
  return 8;
}

/* ---------------- Prompt (ported from lib/gemini.js) ---------------- */

const CATEGORY_NAMES = {
  1: 'Animals', 2: 'Buildings and Architecture', 3: 'Business', 4: 'Drinks',
  5: 'The Environment', 6: 'States of Mind', 7: 'Food', 8: 'Graphic Resources',
  9: 'Hobbies and Leisure', 10: 'Industry', 11: 'Landscapes', 12: 'Lifestyle',
  13: 'People', 14: 'Plants and Flowers', 15: 'Culture and Religion',
  16: 'Science', 17: 'Social Issues', 18: 'Sports', 19: 'Technology',
  20: 'Transport', 21: 'Travel',
};

function buildPrompt(keywordCount) {
  const kwTarget = Math.min(Math.max(parseInt(keywordCount, 10) || 35, 5), 50);
  return [
    'You are an expert Adobe Stock metadata writer. Account safety is the top priority.',
    'Look at this image and return ONLY a JSON object with this exact shape:',
    '{"title": "...", "keywords": ["...", "..."], "category": 3}',
    '',
    'STRICT RULES (breaking any rule can get the contributor account banned):',
    '- title: plain buyer-friendly description, MAX 70 characters, NO commas anywhere.',
    `- keywords: MAX 50, aim for about ${kwTarget}. Order by buyer importance — the FIRST 5 keywords must be the direct main subject of the image. Use only safe descriptive and conceptual terms, lowercase, no duplicates.`,
    '- category: a single number from 1 to 21, the most specific one. Map: ' +
      Object.entries(CATEGORY_NAMES).map(([n, name]) => `${n}=${name}`).join(', ') + '.',
    '- NEVER use: brand names, company names, product names or trademarks; artist or designer names or "in the style of" references; real people, celebrities or public figures by name; copyrighted fictional characters; real newsworthy events; trademarked buildings or locations by name; technical camera settings or jargon (no lens, aperture, ISO or shutter terms).',
    '- Describe people generically (e.g. "young woman", "businessman") — never guess a real identity.',
    '- Do not claim the image shows a real event or a real place by name.',
    'Return JSON only. No markdown fences, no commentary.',
  ].join('\n');
}

/* ---------------- Gemini call ---------------- */

async function generateWithGemini({ imageBase64, mimeType, keywordCount, apiKey, model }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const body = {
    contents: [
      {
        parts: [
          { text: buildPrompt(keywordCount) },
          { inline_data: { mime_type: mimeType, data: imageBase64 } },
        ],
      },
    ],
    generationConfig: { temperature: 0.4, responseMimeType: 'application/json' },
  };

  let res;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120_000);
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey, // header only — never in the URL
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch {
      throw new Error('Could not reach the AI service. Please try again.');
    } finally {
      clearTimeout(timer);
    }
    if (res.status !== 503 || attempt === 3) break;
    await new Promise((r) => setTimeout(r, 5000 * attempt));
  }

  if (!res.ok) {
    throw new Error(`AI service returned an error (HTTP ${res.status}). Please try again.`);
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';

  let parsed;
  try {
    parsed = JSON.parse(text.replace(/```json/gi, '').replace(/```/g, '').trim());
  } catch {
    throw new Error('AI returned an unreadable response. Please try again.');
  }

  const kwLimit = Math.min(Math.max(parseInt(keywordCount, 10) || 35, 5), 50);
  return {
    title: cleanTitle(parsed.title),
    keywords: cleanKeywords(parsed.keywords, kwLimit),
    category: cleanCategory(parsed.category),
    releases: '',
  };
}

/* ---------------- Usage counting (KV + memory fallback) ---------------- */

const memoryCounts = new Map();

async function getCount(env, id) {
  if (env.USAGE) {
    const v = await env.USAGE.get('u:' + id);
    return v ? parseInt(v, 10) || 0 : 0;
  }
  return memoryCounts.get(id) || 0;
}

async function increment(env, id) {
  const next = (await getCount(env, id)) + 1;
  if (env.USAGE) {
    await env.USAGE.put('u:' + id, String(next));
  } else {
    memoryCounts.set(id, next);
  }
  return next;
}

/* ---------------- HTTP plumbing ---------------- */

const COOKIE_NAME = 'smg_vid';

function visitorId(request) {
  const cookie = request.headers.get('Cookie') || '';
  const m = cookie.match(new RegExp('(?:^|;\\s*)' + COOKIE_NAME + '=([0-9a-fA-F-]{36})'));
  if (m) return { id: m[1], isNew: false };
  return { id: crypto.randomUUID(), isNew: true };
}

function corsHeaders(env, request) {
  const allowed = env.CORS_ORIGIN || 'https://siyamlabib48.github.io';
  const origin = request.headers.get('Origin') || '';
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
  if (origin === allowed) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Credentials'] = 'true';
  }
  return headers;
}

function jsonResponse(env, request, status, payload, visitor) {
  const headers = {
    'Content-Type': 'application/json',
    ...corsHeaders(env, request),
  };
  if (visitor && visitor.isNew) {
    headers['Set-Cookie'] =
      `${COOKIE_NAME}=${visitor.id}; HttpOnly; Secure; SameSite=None; Path=/; Max-Age=31536000`;
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const FREE_LIMIT = parseInt(env.FREE_LIMIT, 10) || 20;
    const MODEL = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(env, request) });
    }

    if (url.pathname === '/' || url.pathname === '') {
      return new Response('AI Stock Metadata Generator API is running.', {
        headers: { 'Content-Type': 'text/plain' },
      });
    }

    const visitor = visitorId(request);
    const usagePayload = async () => {
      const used = await getCount(env, visitor.id);
      return { used, limit: FREE_LIMIT, remaining: Math.max(0, FREE_LIMIT - used) };
    };

    if (url.pathname === '/api/usage' && request.method === 'GET') {
      return jsonResponse(env, request, 200, await usagePayload(), visitor);
    }

    if (url.pathname === '/api/generate' && request.method === 'POST') {
      if (!env.GEMINI_API_KEY) {
        return jsonResponse(env, request, 503, {
          error: 'Server key not configured. The site owner needs to set GEMINI_API_KEY on the server. You can still add your own free Gemini key in the page and generate without the free quota.',
        }, visitor);
      }

      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse(env, request, 400, { error: 'Invalid JSON body.' }, visitor);
      }
      const { imageBase64, mimeType, keywordCount } = body || {};
      if (!imageBase64 || typeof imageBase64 !== 'string') {
        return jsonResponse(env, request, 400, { error: 'imageBase64 is required.' }, visitor);
      }
      if (imageBase64.length > 12_000_000) {
        return jsonResponse(env, request, 413, { error: 'Image is too large.' }, visitor);
      }
      const mime = ['image/jpeg', 'image/png', 'image/webp'].includes(mimeType) ? mimeType : 'image/jpeg';

      if ((await getCount(env, visitor.id)) >= FREE_LIMIT) {
        return jsonResponse(env, request, 429, {
          error: `Free limit reached (${FREE_LIMIT} of ${FREE_LIMIT} used). Add your own free Gemini key from Google AI Studio in the "Your own key" box to keep generating — your key stays in your browser only.`,
          usage: await usagePayload(),
        }, visitor);
      }

      try {
        const result = await generateWithGemini({
          imageBase64,
          mimeType: mime,
          keywordCount,
          apiKey: env['GEMINI' + '_API_KEY'],
          model: MODEL,
        });
        await increment(env, visitor.id);
        return jsonResponse(env, request, 200, {
          ...result,
          source: 'free-server',
          usage: await usagePayload(),
        }, visitor);
      } catch (err) {
        return jsonResponse(env, request, 502, {
          error: err.message || 'Generation failed. Please try again.',
        }, visitor);
      }
    }

    return jsonResponse(env, request, 404, { error: 'Not found.' }, visitor);
  },
};
