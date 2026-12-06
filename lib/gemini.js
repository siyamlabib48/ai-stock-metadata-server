'use strict';

/**
 * Server-side Gemini call.
 * The server's API key is read from the GEMINI_API_KEY environment variable
 * and sent ONLY in the x-goog-api-key request header — never in the URL,
 * never to the browser, never logged.
 */

const { cleanTitle, cleanKeywords, cleanCategory } = require('./safety');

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

/**
 * Call Gemini vision with the server key.
 * Returns cleaned { title, keywords, category, releases: '' }.
 * Throws an Error with a user-safe message on failure.
 */
async function generateMetadata({ imageBase64, mimeType, keywordCount, apiKey, model }) {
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

  // Google's free tier can be slow and returns transient 503s under load,
  // so: 120s timeout per attempt + up to 3 attempts with backoff on 503.
  let res;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120_000);
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey, // header only — never ?key= in the URL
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
    // Do not leak upstream details (or anything key-related) to the client.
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
  const { keywords } = cleanKeywords(parsed.keywords, kwLimit);
  return {
    title: cleanTitle(parsed.title),
    keywords,
    category: cleanCategory(parsed.category),
    releases: '',
  };
}

module.exports = { generateMetadata, buildPrompt, CATEGORY_NAMES };
