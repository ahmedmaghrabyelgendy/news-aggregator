// RSS ingest: fetch every active source, parse with rss-parser, dedupe by
// URL and by normalized title within the same source, normalize + classify
// each new article, store. One failing source never breaks the others;
// with no internet every source reports an error and the seeded articles
// keep the demo working.
'use strict';
const Parser = require('rss-parser');
const { db } = require('./db');
const { normalize, classify } = require('./arabic');
const cache = require('./cache');

const parser = new Parser({ timeout: 8000 });
const FETCH_TIMEOUT_MS = 8000;

async function fetchFeedText(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'news-aggregator/1.0' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(t);
  }
}

async function ingestSource(source, categories) {
  const report = { source_id: source.id, source: source.name, fetched: 0, new: 0, skipped: 0, error: null };
  try {
    const xml = await fetchFeedText(source.rss_url);
    const feed = await parser.parseString(xml);
    const items = feed.items || [];
    report.fetched = items.length;
    // Normalized titles already stored for this source (dedupe key #2).
    const existingTitles = new Set(
      db.prepare('SELECT title FROM articles WHERE source_id = ?').all(source.id)
        .map((r) => normalize(r.title))
    );
    const existingUrls = new Set(
      db.prepare('SELECT url FROM articles WHERE source_id = ? AND url IS NOT NULL').all(source.id)
        .map((r) => r.url)
    );
    const insert = db.prepare(
      `INSERT INTO articles (source_id, title, body, url, category, classification_score,
        published_at, search_text, read_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`
    );
    for (const item of items) {
      const title = (item.title || '').trim();
      if (!title) { report.skipped++; continue; }
      const url = (item.link || '').trim() || null;
      if ((url && existingUrls.has(url)) || existingTitles.has(normalize(title))) {
        report.skipped++;
        continue;
      }
      const body = (item.contentSnippet || item.content || item.summary || '').trim().slice(0, 2000);
      const published = item.isoDate || item.pubDate
        ? new Date(item.isoDate || item.pubDate).toISOString().slice(0, 19).replace('T', ' ')
        : new Date().toISOString().slice(0, 19).replace('T', ' ');
      const cls = classify({ title, body }, categories);
      try {
        insert.run(source.id, title, body, url, cls.category, cls.score, published, normalize(`${title} ${body}`));
      } catch (e) {
        // UNIQUE(url) race: treat as skipped, not a crash.
        if (String(e.message).includes('UNIQUE')) { report.skipped++; continue; }
        throw e;
      }
      report.new++;
      if (url) existingUrls.add(url);
      existingTitles.add(normalize(title));
    }
    db.prepare('UPDATE sources SET last_fetched_at = datetime(\'now\') WHERE id = ?').run(source.id);
  } catch (err) {
    report.error = String(err.message || err).slice(0, 200);
  }
  return report;
}

// Fetch all active sources. Returns { results: [...per-source reports], total_new }.
async function ingestAll() {
  const sources = db.prepare('SELECT * FROM sources WHERE is_active = 1 ORDER BY id').all();
  const categories = db.prepare('SELECT * FROM categories').all();
  const results = [];
  let totalNew = 0;
  for (const source of sources) {
    const r = await ingestSource(source, categories);
    results.push(r);
    totalNew += r.new;
  }
  // Always invalidate list/search caches after an ingest run: even a
  // zero-new run must not serve a stale cached search afterwards.
  cache.invalidateLists();
  return { results, total_new: totalNew };
}

module.exports = { ingestAll, ingestSource };
