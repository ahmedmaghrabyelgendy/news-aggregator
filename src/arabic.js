// Pure-JS Arabic NLP: normalization, light stemming, search scoring,
// rule-based keyword classification. No external service, no Python.
// Honest scope: LIGHT stemming + keyword classification, NOT a full
// morphological analyzer and NOT ML (see README).
'use strict';

// Arabic stopwords dropped from queries (they match everywhere and add noise).
const STOPWORDS = new Set([
  'في', 'من', 'الي', 'الى', 'على', 'عن', 'ان', 'إن', 'أن', 'ما', 'لا', 'لم', 'لن',
  'هو', 'هي', 'هم', 'كان', 'كانت', 'هذا', 'هذه', 'ذلك', 'تلك', 'مع', 'بعد', 'قبل',
  'بين', 'عند', 'لدي', 'قد', 'لقد', 'ثم', 'او', 'أو', 'و', 'ف', 'كما', 'ايضا', 'أيضا',
  'كل', 'اي', 'أي', 'تم', 'يتم', 'كون', 'غير', 'نحو', 'حيث', 'اذا', 'إذا', 'لكن',
]);

// Normalize Arabic text so «أخبَار» matches «الاخبار» and «أخبار»:
// strip tashkeel (U+064B–U+0652, U+0670), unify alef forms, ة→ه, ى→ي,
// remove tatweel, lowercase Latin, collapse whitespace/punctuation.
function normalize(text) {
  if (!text) return '';
  return String(text)
    .replace(/[ً-ٰٓ]/g, '') // tashkeel U+064B–U+0652 + superscript alef U+0670
    .replace(/ـ/g, '') // tatweel
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(text) {
  const n = normalize(text);
  return n ? n.split(' ') : [];
}

// Light rule-based stemming: strip ONE common suffix, then ONE common
// prefix. Length guards keep real words intact: «كتابات»→«كتاب» (the bare
// «ك» prefix is NOT stripped when only 3 letters would remain),
// «الكتاب»→«كتاب»، «وكتاب»→«كتاب». This is NOT full morphology:
// «المباريات» stems to «مباري», which is why search also keeps the
// normalized (unstemmed) form in play via prefix matching.
const PREFIXES_MULTI = ['وال', 'فال', 'بال', 'كال', 'لل', 'ست', 'سي']; // need ≥4 left
const PREFIXES_SINGLE = ['و', 'ف', 'ب', 'ك', 'ل', 'س']; // need ≥4 left
const SUFFIXES = ['ات', 'ون', 'ين', 'ان', 'ها', 'هم', 'هن', 'كم', 'نا', 'ة', 'ي', 'ك'];

function stem(token) {
  if (!token) return token;
  let t = normalize(token);
  // Suffix first: «كتابات» must lose «ات» before any prefix is considered.
  for (const s of SUFFIXES) {
    if (t.endsWith(s) && t.length - s.length >= 3) { t = t.slice(0, -s.length); break; }
  }
  for (const p of PREFIXES_MULTI) {
    if (t.startsWith(p) && t.length - p.length >= 4) { t = t.slice(p.length); break; }
  }
  // «ال» needs only ≥2 left («الفن»→«فن»); single letters need ≥4.
  if (t.startsWith('ال') && t.length - 2 >= 2) t = t.slice(2);
  else {
    for (const p of PREFIXES_SINGLE) {
      if (t.startsWith(p) && t.length - p.length >= 4) { t = t.slice(p.length); break; }
    }
  }
  return t;
}

// Keyword classification: for each category count keyword hits in the
// normalized title (3 points each) and body (1 point each). Highest score
// above `threshold` wins; below it the article is «عام» (general).
// RULE-BASED, not ML — a real ML classifier needs labelled training data.
function classify(article, categories, threshold = 2) {
  const title = normalize(article.title || '');
  const body = normalize(article.body || '');
  // Stemmed token sets: «الصحة» stems to «صحه», same as keyword «صحة».
  const titleTokens = new Set(title.split(' ').filter(Boolean).map(stem));
  const bodyTokens = new Set(body.split(' ').filter(Boolean).map(stem));
  const titleNorm = title.split(' ').filter(Boolean).map(stem).join(' ');
  const bodyNorm = body.split(' ').filter(Boolean).map(stem).join(' ');
  let best = null;
  let bestScore = 0;
  for (const cat of categories) {
    let keywords = [];
    try { keywords = JSON.parse(cat.keywords_json || '[]'); } catch { keywords = []; }
    let score = 0;
    for (const raw of keywords) {
      const kw = normalize(raw).split(' ').filter(Boolean).map(stem).join(' ');
      if (!kw) continue;
      // Multi-word keyword: substring on stemmed text; single word: token set.
      const inTitle = kw.includes(' ') ? titleNorm.includes(kw) : titleTokens.has(kw);
      const inBody = kw.includes(' ') ? bodyNorm.includes(kw) : bodyTokens.has(kw);
      if (inTitle) score += 3;
      if (inBody) score += 1;
    }
    if (score > bestScore) { bestScore = score; best = cat; }
  }
  if (!best || bestScore < threshold) return { category: 'general', score: 0 };
  return { category: best.slug, score: bestScore };
}

// Search: tokenize the normalized query (drop stopwords), stem each token,
// score each article by matched-token frequency in its search_text
// (stemmed tokens), plus a recency boost so newer articles win ties.
// The LAST query token also matches by prefix, so a slightly mistyped
// last word still finds results.
function searchArticles(query, articles) {
  const tokens = tokenize(query).filter((t) => !STOPWORDS.has(t));
  if (tokens.length === 0) return [];
  const stems = tokens.map(stem);
  const lastStem = stems[stems.length - 1];
  const now = Date.now();
  const scored = [];
  for (const a of articles) {
    const textTokens = tokenize(a.search_text || `${a.title || ''} ${a.body || ''}`);
    const stemmed = textTokens.map(stem);
    const freq = new Map();
    for (const s of stemmed) freq.set(s, (freq.get(s) || 0) + 1);
    let matchScore = 0;
    const matched = new Set();
    stems.forEach((s, i) => {
      if (i === stems.length - 1) {
        // Last token: prefix match (includes exact matches).
        let c = 0;
        for (const [tok, n] of freq) if (tok.startsWith(s) && s.length >= 2) c += n;
        if (c > 0) { matchScore += c; matched.add(tokens[i]); }
      } else if (freq.has(s)) {
        matchScore += freq.get(s);
        matched.add(tokens[i]);
      }
    });
    if (matchScore === 0) continue;
    const ageDays = Math.max(0, (now - new Date(a.published_at).getTime()) / 86400000);
    const recencyBoost = Math.max(0, 1 - ageDays / 30) * 0.5;
    scored.push({ ...a, score: matchScore + recencyBoost, matched_terms: [...matched] });
  }
  scored.sort((x, y) => y.score - x.score || new Date(y.published_at) - new Date(x.published_at));
  return scored;
}

module.exports = { normalize, stem, tokenize, classify, searchArticles, STOPWORDS };
