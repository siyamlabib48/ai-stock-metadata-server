'use strict';

/**
 * Server-side safety filter for generated metadata.
 * Removes any keyword (or title word sequence) that hits the blocklist:
 * brands / trademarks, artist names, real people / celebrities,
 * copyrighted characters, news-event terms and technical camera jargon.
 * Also dedupes keywords case-insensitively.
 */

// Lowercase phrases. Matched as whole phrases inside a keyword.
const BLOCKLIST = [
  // Brands / trademarks / companies / products
  'nike', 'adidas', 'puma', 'reebok', 'new balance', 'apple', 'iphone', 'ipad',
  'macbook', 'samsung', 'galaxy phone', 'google', 'gmail', 'youtube', 'microsoft',
  'windows', 'amazon', 'facebook', 'instagram', 'tiktok', 'twitter', 'netflix',
  'spotify', 'coca cola', 'coca-cola', 'pepsi', 'mcdonalds', "mcdonald's", 'kfc',
  'starbucks', 'toyota', 'honda', 'ford', 'bmw', 'mercedes', 'mercedes-benz',
  'audi', 'tesla', 'volkswagen', 'nissan', 'hyundai', 'sony', 'canon', 'nikon',
  'photoshop', 'illustrator', 'midjourney', 'dall-e', 'dalle', 'openai',
  'chatgpt', 'lego', 'ikea', 'gucci', 'louis vuitton', 'chanel', 'rolex',
  'visa card', 'mastercard', 'paypal', 'disney', 'pixar', 'marvel', 'dc comics',
  // Artists / designers (never "in the style of ...")
  'picasso', 'pablo picasso', 'van gogh', 'vincent van gogh', 'monet',
  'claude monet', 'da vinci', 'leonardo da vinci', 'rembrandt', 'banksy',
  'andy warhol', 'warhol', 'salvador dali', 'dali', 'frida kahlo',
  'michelangelo', 'vermeer', 'klimt', 'gustav klimt', 'hokusai',
  // Real people / celebrities (examples — generic person terms are fine)
  'taylor swift', 'beyonce', 'elon musk', 'donald trump', 'joe biden',
  'barack obama', 'cristiano ronaldo', 'lionel messi', 'messi', 'ronaldo',
  'kim kardashian', 'justin bieber', 'ariana grande', 'bill gates',
  'jeff bezos', 'mark zuckerberg', 'tom cruise', 'brad pitt',
  // Copyrighted fictional characters
  'mickey mouse', 'minnie mouse', 'donald duck', 'batman', 'superman',
  'spider-man', 'spiderman', 'iron man', 'captain america', 'hulk',
  'thor', 'wonder woman', 'harry potter', 'hermione', 'darth vader',
  'luke skywalker', 'yoda', 'pokemon', 'pikachu', 'mario', 'luigi',
  'sonic the hedgehog', 'hello kitty', 'winnie the pooh', 'elsa', 'frozen',
  'shrek', 'minions', 'naruto', 'goku', 'barbie', 'transformers',
  // News / real events
  'breaking news', 'press conference', 'election day', 'world cup final',
  'olympic games', 'covid', 'covid-19', 'coronavirus', 'pandemic outbreak',
  'war zone', 'terrorist attack',
  // Technical camera jargon
  'f/1.8', 'f/2.8', 'iso 100', 'iso 400', 'iso 800', 'shutter speed',
  'aperture', 'bokeh effect', '85mm', '50mm lens', '35mm lens', 'raw file',
  'dslr settings', 'exif',
];

const BLOCK_SET = new Set(BLOCKLIST);

/** True if the (lowercased) text contains any blocked phrase. */
function containsBlocked(text) {
  if (!text) return false;
  const t = String(text).toLowerCase();
  for (const phrase of BLOCKLIST) {
    // Word-boundary-ish match so "apple" the fruit in e.g. "pineapple" is not hit,
    // but a standalone keyword "apple" still is when it IS the whole keyword.
    if (t === phrase) return true;
    if (t.includes(' ' + phrase + ' ') || t.startsWith(phrase + ' ') || t.endsWith(' ' + phrase)) {
      return true;
    }
  }
  return false;
}

/** Remove blocked phrases from a title (returns cleaned title). */
function cleanTitle(rawTitle) {
  let title = String(rawTitle || '')
    .replace(/,/g, ' ')          // Adobe rule: no commas in titles
    .replace(/["“”'’]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  // Drop any blocked phrase occurrences.
  for (const phrase of BLOCKLIST) {
    const re = new RegExp('\\b' + phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'gi');
    title = title.replace(re, '').replace(/\s+/g, ' ').trim();
  }
  if (title.length > 70) title = title.slice(0, 70).trim();
  // Capitalise first letter for a buyer-friendly look.
  if (title) title = title.charAt(0).toUpperCase() + title.slice(1);
  return title;
}

/**
 * Filter + dedupe a keyword list.
 * Returns { keywords: string[], removed: string[] }.
 */
function cleanKeywords(rawKeywords, max = 50) {
  const seen = new Set();
  const kept = [];
  const removed = [];
  for (const raw of Array.isArray(rawKeywords) ? rawKeywords : []) {
    const kw = String(raw || '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!kw) continue;
    if (seen.has(kw)) continue;
    seen.add(kw);
    if (containsBlocked(kw) || BLOCK_SET.has(kw)) {
      removed.push(kw);
      continue;
    }
    kept.push(kw);
    if (kept.length >= max) break;
  }
  return { keywords: kept, removed };
}

/** Clamp a category to an integer 1–21; fall back to 8 (Graphic Resources). */
function cleanCategory(raw) {
  const n = parseInt(raw, 10);
  if (Number.isInteger(n) && n >= 1 && n <= 21) return n;
  return 8;
}

module.exports = { BLOCKLIST, containsBlocked, cleanTitle, cleanKeywords, cleanCategory };
