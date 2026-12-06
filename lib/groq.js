'use strict';

/**
 * Server-side Groq call (OpenAI-compatible API).
 * Groq's free tier is dramatically faster than Gemini's free tier
 * (dedicated LPU hardware, usually 2–5 seconds per image).
 * The key is read from the GROQ_API_KEY environment variable and sent
 * ONLY in the Authorization header — never in the URL, never to the
 * browser, never logged.
 */

const { cleanTitle, cleanKeywords, cleanCategory } = require('./safety');
const { buildPrompt } = require('./gemini');

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const DEFAULT_MODEL = 'meta-llama/llama-4-scout-17b-16e-instruct';

async function callGroq({ apiKey, model, prompt, imageBase64, mimeType, useJsonMode }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    const body = {
      model,
      temperature: 0.4,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            {
              type: 'image_url',
              image_url: { url: `data:${mimeType};base64,${imageBase64}` },
            },
          ],
        },
      ],
    };
    if (useJsonMode) body.response_format = { type: 'json_object' };
    const res = await fetch(GROQ_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Call Groq vision with the server key.
 * Returns cleaned { title, keywords, category, releases: '' }.
 * Throws an Error with a user-safe message on failure.
 */
async function generateMetadataGroq({ imageBase64, mimeType, keywordCount, apiKey, model }) {
  const prompt = buildPrompt(keywordCount);
  const chosenModel = model || DEFAULT_MODEL;

  let res;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      res = await callGroq({
        apiKey, model: chosenModel, prompt, imageBase64, mimeType,
        useJsonMode: attempt === 1, // if JSON mode is rejected, retry without it
      });
    } catch {
      throw new Error('Could not reach the AI service. Please try again.');
    }
    if (res.status === 400 && attempt === 1) continue; // retry without JSON mode
    if ((res.status === 429 || res.status === 503) && attempt === 1) {
      await new Promise((r) => setTimeout(r, 3000));
      continue;
    }
    break;
  }

  if (!res.ok) {
    throw new Error(`AI service returned an error (HTTP ${res.status}). Please try again.`);
  }

  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content || '';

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

module.exports = { generateMetadataGroq, DEFAULT_MODEL };
