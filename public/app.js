'use strict';

/* =========================================================================
   AI Stock Metadata Generator — frontend
   Two generation paths:
   1) FREE (server): POST /api/generate — the server holds its own key and
      enforces the 10-per-visitor free limit. The browser never sees that key.
   2) OWN KEY: if the visitor saved their own Gemini key, the browser calls
      Google directly with THAT key (header, not URL). The key lives only in
      this browser's localStorage and never touches this server, and own-key
      generations do not consume the free quota.
   ========================================================================= */

const CATEGORIES = {
  1: 'Animals', 2: 'Buildings and Architecture', 3: 'Business', 4: 'Drinks',
  5: 'The Environment', 6: 'States of Mind', 7: 'Food', 8: 'Graphic Resources',
  9: 'Hobbies and Leisure', 10: 'Industry', 11: 'Landscapes', 12: 'Lifestyle',
  13: 'People', 14: 'Plants and Flowers', 15: 'Culture and Religion',
  16: 'Science', 17: 'Social Issues', 18: 'Sports', 19: 'Technology',
  20: 'Transport', 21: 'Travel',
};

// Client-side copy of the safety blocklist — used for the per-card Safety
// Audit and to clean own-key results (server results are already cleaned).
const BLOCKLIST = [
  'nike', 'adidas', 'apple', 'iphone', 'samsung', 'google', 'microsoft', 'amazon',
  'facebook', 'instagram', 'tiktok', 'netflix', 'coca cola', 'pepsi', 'mcdonalds',
  'starbucks', 'toyota', 'tesla', 'sony', 'canon', 'nikon', 'photoshop',
  'midjourney', 'dall-e', 'openai', 'chatgpt', 'disney', 'marvel', 'lego',
  'picasso', 'van gogh', 'monet', 'da vinci', 'rembrandt', 'banksy', 'warhol',
  'dali', 'frida kahlo', 'michelangelo',
  'taylor swift', 'beyonce', 'elon musk', 'donald trump', 'cristiano ronaldo',
  'lionel messi', 'messi', 'ronaldo',
  'mickey mouse', 'batman', 'superman', 'spider-man', 'spiderman', 'iron man',
  'harry potter', 'darth vader', 'pikachu', 'pokemon', 'hello kitty', 'barbie',
  'breaking news', 'covid', 'coronavirus', 'shutter speed', 'aperture', 'exif',
];

const OWN_KEY_STORAGE = 'smg_own_gemini_key';
const OWN_KEY_MODEL = 'gemini-3.5-flash-lite'; // primary model for direct own-key calls
const OWN_KEY_FALLBACK_MODEL = 'gemini-flash-latest'; // used only if the primary model is unavailable for a key

// ------------------------------------------------------------ state --------
let items = []; // {id, file, name, url, title, keywords[], category, source, generated}
let nextId = 1;
let usage = { used: 0, limit: 10, remaining: 10 };

const $ = (id) => document.getElementById(id);
const els = {
  ownKey: $('ownKeyInput'), keyStatus: $('keyStatus'),
  kwCount: $('kwCount'), kwCountOut: $('kwCountOut'),
  quotaBadge: $('quotaBadge'), quotaText: $('quotaText'),
  drop: $('drop'), queue: $('queue'), fileCount: $('fileCount'),
  progress: $('progress'), csvPreview: $('csvPreview'), toast: $('toast'),
};

// ------------------------------------------------------------ helpers ------
let toastTimer = null;
function toast(msg, isError) {
  els.toast.textContent = msg;
  els.toast.className = 'toast' + (isError ? ' error' : '');
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, 4200);
}

function containsBlocked(text) {
  const t = String(text || '').toLowerCase();
  return BLOCKLIST.some((p) => t === p || t.includes(' ' + p + ' ') || t.startsWith(p + ' ') || t.endsWith(' ' + p));
}

function cleanTitle(raw) {
  let t = String(raw || '').replace(/,/g, ' ').replace(/["“”'’]/g, '').replace(/\s+/g, ' ').trim();
  if (t.length > 70) t = t.slice(0, 70).trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
}

function cleanKeywords(list, max) {
  const seen = new Set(); const out = [];
  for (const raw of list || []) {
    const kw = String(raw || '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!kw || seen.has(kw) || containsBlocked(kw)) continue;
    seen.add(kw); out.push(kw);
    if (out.length >= (max || 50)) break;
  }
  return out;
}

function ownKey() {
  try { return localStorage.getItem(OWN_KEY_STORAGE) || ''; } catch { return ''; }
}

// ------------------------------------------------------------ usage --------
// When the frontend is hosted on GitHub Pages, the API lives on the
// Cloudflare Worker — call it cross-origin (with the visitor cookie).
const API_BASE = location.hostname.endsWith('github.io')
  ? 'https://ai-stock-metadata.siyamlabib48.workers.dev'
  : '';

async function refreshUsage() {
  try {
    const res = await fetch(API_BASE + '/api/usage', { credentials: 'include' });
    if (res.ok) usage = await res.json();
  } catch { /* server unreachable — keep last known values */ }
  els.quotaBadge.textContent = ownKey()
    ? 'Using your own key'
    : `Free: ${usage.remaining} of ${usage.limit} left`;
  els.quotaText.textContent = `${usage.remaining} of ${usage.limit} free left`;
}

// ------------------------------------------------------- image prep ------
/** Resize/compress an image file in the browser → { base64, mimeType }. */
function prepareImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const max = 1024;
        const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.naturalWidth * scale);
        canvas.height = Math.round(img.naturalHeight * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        resolve({ base64: dataUrl.split(',')[1], mimeType: 'image/jpeg' });
      } catch (e) { URL.revokeObjectURL(url); reject(e); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read image')); };
    img.src = url;
  });
}

// ------------------------------------------------- generation: own key ---
function buildPrompt(keywordCount) {
  return [
    'You are an expert Adobe Stock metadata writer. Account safety is the top priority.',
    'Look at this image and return ONLY a JSON object: {"title": "...", "keywords": ["..."], "category": 3}',
    '- title: MAX 70 characters, NO commas.',
    `- keywords: MAX 50, aim for about ${keywordCount}. Order by buyer importance — FIRST 5 = the direct main subject. Lowercase, no duplicates, only safe descriptive and conceptual terms.`,
    '- category: one number 1-21, most specific. Map: ' +
      Object.entries(CATEGORIES).map(([n, name]) => `${n}=${name}`).join(', ') + '.',
    '- NEVER use brand/trademark/company/product names, artist names or style references, real people or celebrities by name, copyrighted characters, real news events, trademarked places by name, or technical camera jargon.',
    '- Describe people generically, never guess a real identity. Return JSON only.',
  ].join('\n');
}

async function generateWithOwnKey(item, key) {
  const { base64, mimeType } = await prepareImage(item.file);
  const body = JSON.stringify({
    contents: [{ parts: [{ text: buildPrompt(els.kwCount.value) }, { inline_data: { mime_type: mimeType, data: base64 } }] }],
    generationConfig: { temperature: 0.4, responseMimeType: 'application/json' },
  });
  // Try the fast primary model first; if this key cannot use it (HTTP 404),
  // fall back to the alias model. HTTP 503 means Google's free tier is
  // overloaded (NOT a key problem) — retry a few times before giving up.
  const models = [OWN_KEY_MODEL, OWN_KEY_FALLBACK_MODEL];
  let res = null;
  for (let m = 0; m < models.length; m++) {
    for (let attempt = 0; attempt < 3; attempt++) {
      res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${models[m]}:generateContent`,
        { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body }
      );
      if (res.ok) break;
      if (res.status === 404 && m < models.length - 1) break; // try fallback model
      if (res.status === 503 && attempt < 2) { await new Promise((r) => setTimeout(r, 4000 * (attempt + 1))); continue; }
      break;
    }
    if (res.ok) break;
    if (res.status !== 404) break; // only a 404 moves on to the fallback model
  }
  if (!res.ok) {
    if (res.status === 503) throw new Error('Google\'s free servers are overloaded right now (HTTP 503) — this is not a problem with your key. Wait a minute and try again.');
    if (res.status === 429) throw new Error('Your key has hit Google\'s free rate limit (HTTP 429). Wait a minute and try again.');
    if (res.status === 400 || res.status === 403) throw new Error(`Your key was rejected by Google (HTTP ${res.status}). Check the key and try again.`);
    throw new Error(`Google returned an error (HTTP ${res.status}). Please try again.`);
  }
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  const parsed = JSON.parse(text.replace(/```json/gi, '').replace(/```/g, '').trim());
  return {
    title: cleanTitle(parsed.title),
    keywords: cleanKeywords(parsed.keywords, parseInt(els.kwCount.value, 10) || 35),
    category: Math.min(21, Math.max(1, parseInt(parsed.category, 10) || 8)),
    source: 'own-key',
  };
}

// ------------------------------------------------ generation: free -------
async function generateWithFreeServer(item) {
  const { base64, mimeType } = await prepareImage(item.file);
  const res = await fetch(API_BASE + '/api/generate', {
    credentials: 'include',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      imageBase64: base64, mimeType, filename: item.name,
      keywordCount: parseInt(els.kwCount.value, 10) || 35,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (data.usage) { usage = data.usage; }
  if (!res.ok) throw new Error(data.error || `Generation failed (HTTP ${res.status}).`);
  return { title: data.title, keywords: data.keywords, category: data.category, source: 'free-server' };
}

async function generateItem(item) {
  const key = ownKey();
  const result = key ? await generateWithOwnKey(item, key) : await generateWithFreeServer(item);
  item.title = result.title;
  item.keywords = result.keywords;
  item.category = result.category;
  item.source = result.source;
  item.generated = true;
  refreshUsage();
}

// ------------------------------------------------------------- audit -----
function auditFor(item) {
  const checks = [];
  const allText = (item.title + ' ' + item.keywords.join(' ')).toLowerCase();
  const blockedHit = BLOCKLIST.find((p) => allText.includes(p));
  checks.push({ ok: !blockedHit, label: blockedHit ? `Blocklist: found "${blockedHit}" — remove it` : 'Blocklist scan: clean (no brands, artists, characters, news or jargon)' });
  checks.push({ ok: item.title.length > 0 && item.title.length <= 70 && !item.title.includes(','), label: `Title: ${item.title.length}/70 characters, no commas` });
  checks.push({ ok: item.keywords.length >= 1 && item.keywords.length <= 50, label: `Keywords: ${item.keywords.length}/50, first 5 = main subject` });
  const dupes = item.keywords.length !== new Set(item.keywords.map((k) => k.toLowerCase())).size;
  checks.push({ ok: !dupes, label: dupes ? 'Keywords: duplicates found — remove them' : 'Keywords: no duplicates' });
  checks.push({ ok: item.category >= 1 && item.category <= 21, label: `Category: ${item.category} — ${CATEGORIES[item.category] || 'invalid'}` });
  checks.push({ ok: true, label: 'Releases: empty (correct for AI images with no real person/property)' });
  return checks;
}

// --------------------------------------------------------------- CSV -----
function csvRow(item) {
  const filename = item.name.replace(/["\n]/g, '');
  const title = (item.title || '').replace(/,/g, ' ').replace(/"/g, '');
  const keywords = '"' + item.keywords.join(', ').replace(/"/g, '') + '"';
  return `${filename},${title},${keywords},${item.category},`;
}
function buildCsvFor(list) {
  const rows = list.filter((i) => i.generated);
  return ['Filename,Title,Keywords,Category,Releases', ...rows.map(csvRow)].join('\n') + '\n';
}
function downloadText(filename, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function renderCsv() { els.csvPreview.textContent = buildCsvFor(items).trimEnd(); }

// ------------------------------------------------------------ render -----
function renderQueue() {
  els.fileCount.textContent = items.length ? `(${items.length})` : '';
  if (!items.length) {
    els.queue.innerHTML = '<p class="empty">No files yet. Upload an image to start.</p>';
    renderCsv();
    return;
  }
  els.queue.innerHTML = items.map((item) => {
    const badge = !item.generated ? '' :
      item.source === 'own-key'
        ? '<span class="badge badge-own">YOUR KEY</span>'
        : '<span class="badge badge-free">FREE</span>';
    const audit = item.generated
      ? `<div class="audit"><h4>Safety Audit — ${auditFor(item).every((c) => c.ok) ? '<span class="pass">PASSED</span>' : '<span class="fail">CHECK ISSUES</span>'}</h4><ul>${
          auditFor(item).map((c) => `<li class="${c.ok ? 'pass' : 'fail'}">${c.ok ? '✓' : '✗'} ${c.label}</li>`).join('')
        }</ul></div>`
      : '';
    const options = Object.entries(CATEGORIES)
      .map(([n, name]) => `<option value="${n}" ${Number(n) === item.category ? 'selected' : ''}>${n} — ${name}</option>`).join('');
    return `
    <div class="card" data-id="${item.id}">
      <img src="${item.url}" alt="">
      <div>
        <div class="fname">${item.name}${badge}</div>
        <label class="field-label">Title (max 70, no commas)</label>
        <input type="text" data-field="title" value="${(item.title || '').replace(/"/g, '&quot;')}" placeholder="Generate or type a title">
        <div class="grid2">
          <div>
            <label class="field-label">Keywords (comma separated, max 50)</label>
            <textarea data-field="keywords" placeholder="keyword one, keyword two, ...">${item.keywords.join(', ')}</textarea>
          </div>
          <div>
            <label class="field-label">Category</label>
            <select data-field="category">${options}</select>
          </div>
        </div>
        <div class="row" style="margin-top:10px">
          <button class="btn btn-accent" type="button" data-act="gen">Generate</button>
          <button class="btn" type="button" data-act="dl">Download this file's CSV</button>
          <button class="btn btn-ghost" type="button" data-act="rm">Remove</button>
        </div>
        ${audit}
      </div>
    </div>`;
  }).join('');
  renderCsv();
}

// ------------------------------------------------------------ events -----
function addFiles(fileList) {
  for (const file of fileList) {
    if (!file.type.startsWith('image/')) continue;
    items.push({
      id: nextId++, file, name: file.name, url: URL.createObjectURL(file),
      title: '', keywords: [], category: 8, source: '', generated: false,
    });
  }
  renderQueue();
}

$('singleBtn').addEventListener('click', () => $('fileSingle').click());
$('batchBtn').addEventListener('click', () => $('fileBatch').click());
// Clicking anywhere on the upload box opens the file picker
// (the batch picker — it also accepts a single file). Buttons keep
// their own behaviour.
els.drop.addEventListener('click', (e) => {
  if (e.target.closest('button')) return;
  $('fileBatch').click();
});
$('fileSingle').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
$('fileBatch').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });

['dragover', 'dragenter'].forEach((ev) => els.drop.addEventListener(ev, (e) => { e.preventDefault(); els.drop.classList.add('dragging'); }));
['dragleave', 'drop'].forEach((ev) => els.drop.addEventListener(ev, (e) => { e.preventDefault(); els.drop.classList.remove('dragging'); }));
els.drop.addEventListener('drop', (e) => addFiles(e.dataTransfer.files));

els.kwCount.addEventListener('input', () => { els.kwCountOut.textContent = els.kwCount.value; });

// Card actions + live editing (event delegation, survives re-renders)
els.queue.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const card = e.target.closest('[data-id]');
  const item = items.find((i) => i.id === Number(card.dataset.id));
  if (!item) return;

  if (btn.dataset.act === 'rm') {
    URL.revokeObjectURL(item.url);
    items = items.filter((i) => i !== item);
    renderQueue();
  } else if (btn.dataset.act === 'dl') {
    if (!item.generated) { toast('Generate this file first, then download its CSV.', true); return; }
    const base = item.name.replace(/\.[^.]+$/, '');
    downloadText(`${base}-metadata.csv`, buildCsvFor([item]));
    toast(`Downloaded ${base}-metadata.csv`);
  } else if (btn.dataset.act === 'gen') {
    btn.disabled = true; btn.textContent = 'Generating…';
    try { await generateItem(item); toast(`Done: ${item.name}`); }
    catch (err) { toast(err.message, true); }
    renderQueue();
  }
});
els.queue.addEventListener('input', (e) => {
  const field = e.target.dataset.field;
  if (!field) return;
  const card = e.target.closest('[data-id]');
  const item = items.find((i) => i.id === Number(card.dataset.id));
  if (!item) return;
  if (field === 'title') item.title = e.target.value;
  if (field === 'keywords') item.keywords = e.target.value.split(',').map((s) => s.trim()).filter(Boolean);
  if (field === 'category') item.category = parseInt(e.target.value, 10) || 8;
  if (item.title || item.keywords.length) item.generated = true;
  renderCsv();
});

$('generateAllBtn').addEventListener('click', async (e) => {
  if (!items.length) { toast('Upload at least one image first.', true); return; }
  const btn = e.target; btn.disabled = true;
  let done = 0;
  for (const item of items) {
    els.progress.textContent = `Generating ${done + 1} of ${items.length}: ${item.name}…`;
    try { await generateItem(item); } catch (err) { toast(`${item.name}: ${err.message}`, true); break; }
    done++;
    renderQueue();
  }
  els.progress.textContent = done ? `Generated ${done} file(s).` : '';
  btn.disabled = false;
  renderQueue();
});

$('clearBtn').addEventListener('click', () => {
  items.forEach((i) => URL.revokeObjectURL(i.url));
  items = [];
  els.progress.textContent = '';
  renderQueue();
});

$('copyCsvBtn').addEventListener('click', async () => {
  if (!items.some((i) => i.generated)) { toast('Nothing to copy yet — generate at least one file.', true); return; }
  await navigator.clipboard.writeText(buildCsvFor(items));
  toast('CSV copied to clipboard.');
});
$('batchCsvBtn').addEventListener('click', () => {
  if (!items.some((i) => i.generated)) { toast('Nothing to download yet — generate at least one file.', true); return; }
  downloadText('adobe-stock-metadata.csv', buildCsvFor(items));
  toast('Batch CSV downloaded.');
});

// Demo batch: three small canvas-drawn sample images, no server needed.
$('demoBtn').addEventListener('click', async () => {
  const scenes = [
    ['Business Team Meeting', '#1d4ed8', '#0f766e'],
    ['Mountain Lake Sunrise', '#f59e0b', '#0ea5e9'],
    ['Fresh Food Bowl', '#16a34a', '#f97316'],
  ];
  for (const [label, c1, c2] of scenes) {
    const canvas = document.createElement('canvas');
    canvas.width = 800; canvas.height = 600;
    const ctx = canvas.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 800, 600);
    grad.addColorStop(0, c1); grad.addColorStop(1, c2);
    ctx.fillStyle = grad; ctx.fillRect(0, 0, 800, 600);
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = 'bold 44px Arial'; ctx.textAlign = 'center';
    ctx.fillText(label, 400, 310);
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
    const file = new File([blob], label.toLowerCase().replace(/[^a-z]+/g, '-') + '.jpg', { type: 'image/jpeg' });
    addFiles([file]);
  }
  toast('Demo batch loaded — press Generate on a card.');
});

// ---------------------------------------------------------- own key ------
function syncKeyUI() {
  const key = ownKey();
  els.ownKey.value = key;
  els.keyStatus.textContent = key
    ? 'Your key is saved in this browser. Generations will use your key and will NOT use the free quota.'
    : 'No own key saved — generations use the free server quota.';
  refreshUsage();
}
$('toggleKeyBtn').addEventListener('click', (e) => {
  const show = els.ownKey.type === 'password';
  els.ownKey.type = show ? 'text' : 'password';
  e.target.textContent = show ? 'Hide' : 'Show';
});
$('saveKeyBtn').addEventListener('click', () => {
  const value = els.ownKey.value.trim();
  if (!value) { toast('Paste a key first.', true); return; }
  try { localStorage.setItem(OWN_KEY_STORAGE, value); } catch { toast('Browser storage is unavailable.', true); return; }
  toast('Key saved in this browser only.');
  syncKeyUI();
});
$('removeKeyBtn').addEventListener('click', () => {
  try { localStorage.removeItem(OWN_KEY_STORAGE); } catch { /* ignore */ }
  els.ownKey.value = '';
  toast('Key removed from this browser.');
  syncKeyUI();
});

// -------------------------------------------------------------- tour -----
const TOUR_STEPS = [
  { title: 'Welcome!', body: 'This tool writes safe Adobe Stock metadata (title, keywords, category) for your images and exports the exact CSV Adobe expects. This tour takes 30 seconds.' },
  { title: '1 — Free generations', body: 'You get 10 free generations per visitor, paid by the site server key. The badge at the top always shows how many are left. The limit is counted on the server, so it cannot be reset from the browser.' },
  { title: '2 — Your own key (when free runs out)', body: 'Add your own free Gemini key from Google AI Studio in the left panel. It is saved only in your browser, calls Google directly, and never uses the free quota.' },
  { title: '3 — Upload single or batch', body: 'Drag & drop images, or use Upload Single File / Upload Batch. Each image gets its own card with a preview.' },
  { title: '4 — Generate', body: 'Press Generate on a card, or Generate All for the whole batch. Titles, keywords and category are filled in automatically under strict safety rules — no brands, artist names, real people or characters.' },
  { title: '5 — Check the Safety Audit', body: 'Every generated card shows a Safety Audit: blocklist scan, title length, keyword count, category and releases. Fix anything flagged before downloading.' },
  { title: '6 — Download', body: 'Download one file\'s CSV from its card, or the full Batch CSV from the export panel. In the Adobe portal, remember to tick "Created using generative AI tools".' },
];
let tourIdx = 0;
function showTourStep() {
  const step = TOUR_STEPS[tourIdx];
  $('tourStep').textContent = `STEP ${tourIdx + 1} OF ${TOUR_STEPS.length}`;
  $('tourTitle').textContent = step.title;
  $('tourBody').textContent = step.body;
  $('tourBack').disabled = tourIdx === 0;
  $('tourNext').textContent = tourIdx === TOUR_STEPS.length - 1 ? 'Finish' : 'Next';
}
function openTour() { tourIdx = 0; showTourStep(); $('tourOverlay').hidden = false; }
function closeTour() {
  $('tourOverlay').hidden = true;
  try { localStorage.setItem('smg_tour_seen', '1'); } catch { /* ignore */ }
}
$('tourBtn').addEventListener('click', openTour);
$('tourSkip').addEventListener('click', closeTour);
$('tourBack').addEventListener('click', () => { if (tourIdx > 0) { tourIdx--; showTourStep(); } });
$('tourNext').addEventListener('click', () => {
  if (tourIdx === TOUR_STEPS.length - 1) closeTour();
  else { tourIdx++; showTourStep(); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('tourOverlay').hidden) closeTour(); });

// -------------------------------------------------------------- init -----
syncKeyUI();
refreshUsage();
renderQueue();
let tourSeen = false;
try { tourSeen = !!localStorage.getItem('smg_tour_seen'); } catch { /* ignore */ }
if (!tourSeen) openTour(); // first-visit walkthrough
