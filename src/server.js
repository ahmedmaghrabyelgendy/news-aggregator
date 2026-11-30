// News aggregator API — Express + node:sqlite, Arabic RTL frontend in public/.
// Auth: Bearer session token; role checks server-side on every endpoint.
'use strict';
const express = require('express');
const path = require('path');
const { db } = require('./db');
const auth = require('./auth');
const { seed } = require('./seed');
const { normalize, searchArticles } = require('./arabic');
const cache = require('./cache');
const { ingestAll } = require('./ingest');
const { getRecommendations, getTrending } = require('./recommend');

const app = express();
app.use(express.json());
// Serve public/ (styles.css, app.js, manage.js). The school-portal project
// shipped WITHOUT this and its CSS/JS 404'd — do not repeat that.
app.use(express.static(path.join(__dirname, '..', 'public')));

const PORT = process.env.PORT || 3000;

function nowStr() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

function articleView(a) {
  return {
    id: a.id, source_id: a.source_id, source_name: a.source_name || null,
    title: a.title, body: a.body, url: a.url, category: a.category,
    classification_score: a.classification_score, published_at: a.published_at,
    fetched_at: a.fetched_at, read_count: a.read_count,
  };
}

const ARTICLE_SELECT = `SELECT a.*, s.name AS source_name FROM articles a
  LEFT JOIN sources s ON s.id = a.source_id`;

// ---------- health ----------
app.get('/api/health', (req, res) => res.json({ ok: true }));

// ---------- auth ----------
app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'username and password required' });
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user || !auth.verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'invalid credentials' });
  }
  const token = auth.createSession(user.id);
  res.json({ token, user: { id: user.id, name: user.name, username: user.username, role: user.role } });
});

app.post('/api/auth/logout', auth.authMiddleware, (req, res) => {
  const token = (req.headers.authorization || '').slice(7);
  auth.deleteSession(token);
  res.json({ ok: true });
});

app.get('/api/auth/me', auth.authMiddleware, (req, res) => {
  res.json({ user: req.user });
});

// ---------- categories ----------
app.get('/api/categories', (req, res) => {
  const cats = db.prepare('SELECT * FROM categories ORDER BY id').all().map((c) => ({
    slug: c.slug, name: c.name, color_hex: c.color_hex,
    count: db.prepare('SELECT COUNT(*) AS n FROM articles WHERE category = ?').get(c.slug).n,
  }));
  res.json({ categories: cats });
});

// ---------- articles ----------
app.get('/api/articles', (req, res) => {
  const { category, source_id, q, sort = 'newest' } = req.query;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const offset = (page - 1) * limit;
  const cacheKey = `articles:${category || ''}:${source_id || ''}:${q || ''}:${sort}:${page}:${limit}`;
  const cached = cache.get(cacheKey);
  if (cached) return res.json(cached);

  let articles;
  if (q) {
    const all = db.prepare(`${ARTICLE_SELECT}`).all();
    const scored = searchArticles(q, all);
    articles = scored.map((a) => ({ ...articleView(a), score: a.score, matched_terms: a.matched_terms }));
  } else {
    const where = [];
    const params = [];
    if (category) { where.push('a.category = ?'); params.push(category); }
    if (source_id) { where.push('a.source_id = ?'); params.push(Number(source_id)); }
    const order = sort === 'popular'
      ? 'a.read_count DESC, a.published_at DESC'
      : 'a.published_at DESC';
    articles = db.prepare(
      `${ARTICLE_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY ${order} LIMIT ? OFFSET ?`
    ).all(...params, limit, offset).map(articleView);
    // Total for pagination (only meaningful without q).
    const total = db.prepare(
      `SELECT COUNT(*) AS n FROM articles a ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`
    ).get(...params).n;
    const payload = { articles, page, limit, total };
    cache.set(cacheKey, payload);
    return res.json(payload);
  }
  const total = articles.length;
  const payload = { articles: articles.slice(offset, offset + limit), page, limit, total };
  cache.set(cacheKey, payload);
  res.json(payload);
});

// Article detail: always increments read_count; records a read row when logged in.
app.get('/api/articles/:id', auth.optionalAuth, (req, res) => {
  const article = db.prepare(`${ARTICLE_SELECT} WHERE a.id = ?`).get(req.params.id);
  if (!article) return res.status(404).json({ error: 'article not found' });
  db.prepare('UPDATE articles SET read_count = read_count + 1 WHERE id = ?').run(article.id);
  if (req.user) {
    db.prepare(
      `INSERT INTO reads (user_id, article_id) VALUES (?, ?)
       ON CONFLICT(user_id, article_id) DO UPDATE SET read_at = ?`
    ).run(req.user.id, article.id, nowStr());
  }
  const fresh = db.prepare(`${ARTICLE_SELECT} WHERE a.id = ?`).get(article.id);
  const bookmarked = req.user
    ? !!db.prepare('SELECT 1 FROM bookmarks WHERE user_id = ? AND article_id = ?').get(req.user.id, article.id)
    : false;
  res.json({ article: { ...articleView(fresh), bookmarked } });
});

// ---------- search ----------
app.get('/api/search', auth.optionalAuth, (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) return res.status(400).json({ error: 'q is required' });
  const cacheKey = `search:${normalize(q)}`;
  const cached = cache.get(cacheKey);
  let results;
  if (cached) {
    results = cached;
  } else {
    const all = db.prepare(`${ARTICLE_SELECT}`).all();
    results = searchArticles(q, all).map((a) => ({
      ...articleView(a), score: Math.round(a.score * 100) / 100, matched_terms: a.matched_terms,
    }));
    cache.set(cacheKey, results);
  }
  // Log the query (user nullable for anonymous searches).
  db.prepare(
    'INSERT INTO search_queries (user_id, query_text, normalized_query, results_count) VALUES (?, ?, ?, ?)'
  ).run(req.user ? req.user.id : null, q, normalize(q), results.length);
  res.json({ query: q, normalized_query: normalize(q), total: results.length, results });
});

// ---------- recommendations & trending ----------
app.get('/api/recommendations', auth.optionalAuth, (req, res) => {
  const { reason, articles } = getRecommendations(req.user ? req.user.id : null, 10);
  res.json({ reason, articles: articles.map(articleView) });
});

app.get('/api/trending', (req, res) => {
  res.json({ articles: getTrending(10).map(articleView) });
});

// ---------- bookmarks ----------
app.get('/api/bookmarks', auth.authMiddleware, (req, res) => {
  const rows = db.prepare(
    `${ARTICLE_SELECT} JOIN bookmarks b ON b.article_id = a.id
     WHERE b.user_id = ? ORDER BY b.created_at DESC`
  ).all(req.user.id);
  res.json({ articles: rows.map(articleView) });
});

app.post('/api/bookmarks/:articleId', auth.authMiddleware, (req, res) => {
  const article = db.prepare('SELECT id FROM articles WHERE id = ?').get(req.params.articleId);
  if (!article) return res.status(404).json({ error: 'article not found' });
  db.prepare('INSERT OR IGNORE INTO bookmarks (user_id, article_id) VALUES (?, ?)')
    .run(req.user.id, article.id);
  res.json({ ok: true, bookmarked: true });
});

app.delete('/api/bookmarks/:articleId', auth.authMiddleware, (req, res) => {
  db.prepare('DELETE FROM bookmarks WHERE user_id = ? AND article_id = ?')
    .run(req.user.id, req.params.articleId);
  res.json({ ok: true, bookmarked: false });
});

// ---------- admin: sources ----------
app.get('/api/sources', auth.authMiddleware, auth.requireRole('admin'), (req, res) => {
  const sources = db.prepare('SELECT * FROM sources ORDER BY id').all().map((s) => ({
    ...s,
    articles: db.prepare('SELECT COUNT(*) AS n FROM articles WHERE source_id = ?').get(s.id).n,
  }));
  res.json({ sources });
});

app.post('/api/sources', auth.authMiddleware, auth.requireRole('admin'), (req, res) => {
  const { name, rss_url } = req.body || {};
  if (!name || !rss_url) return res.status(400).json({ error: 'name and rss_url required' });
  try {
    new URL(rss_url);
  } catch {
    return res.status(400).json({ error: 'rss_url is not a valid URL' });
  }
  try {
    const r = db.prepare('INSERT INTO sources (name, rss_url) VALUES (?, ?)').run(name, rss_url);
    res.status(201).json({ source: db.prepare('SELECT * FROM sources WHERE id = ?').get(r.lastInsertRowid) });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'source already exists' });
    throw e;
  }
});

app.post('/api/sources/:id/toggle', auth.authMiddleware, auth.requireRole('admin'), (req, res) => {
  const source = db.prepare('SELECT * FROM sources WHERE id = ?').get(req.params.id);
  if (!source) return res.status(404).json({ error: 'source not found' });
  db.prepare('UPDATE sources SET is_active = 1 - is_active WHERE id = ?').run(source.id);
  res.json({ source: db.prepare('SELECT * FROM sources WHERE id = ?').get(source.id) });
});

// ---------- admin: ingest ----------
app.post('/api/ingest', auth.authMiddleware, auth.requireRole('admin'), async (req, res) => {
  const report = await ingestAll();
  res.json({ ok: true, ...report });
});

// ---------- admin: stats ----------
app.get('/api/admin/stats', auth.authMiddleware, auth.requireRole('admin'), (req, res) => {
  const topSearches = db.prepare(
    `SELECT normalized_query AS query, COUNT(*) AS n FROM search_queries
     GROUP BY normalized_query ORDER BY n DESC, MAX(created_at) DESC LIMIT 5`
  ).all();
  res.json({
    articles: db.prepare('SELECT COUNT(*) AS n FROM articles').get().n,
    sources: db.prepare('SELECT COUNT(*) AS n FROM sources').get().n,
    active_sources: db.prepare('SELECT COUNT(*) AS n FROM sources WHERE is_active = 1').get().n,
    users: db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
    reads_today: db.prepare("SELECT COUNT(*) AS n FROM reads WHERE date(read_at) = date('now')").get().n,
    bookmarks: db.prepare('SELECT COUNT(*) AS n FROM bookmarks').get().n,
    top_searches: topSearches,
    cache: cache.stats(),
  });
});

// ---------- pages ----------
app.get('/manage', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'manage.html')));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'internal error' });
});

// ---------- start ----------
const seedResult = seed();
const counts = {
  articles: db.prepare('SELECT COUNT(*) AS n FROM articles').get().n,
  sources: db.prepare('SELECT COUNT(*) AS n FROM sources').get().n,
};
const server = app.listen(PORT, () => {
  console.log(
    `News aggregator running at http://localhost:${PORT} — ${counts.articles} articles, ` +
    `${counts.sources} sources, 6 categories, demo logins reader/1111 and admin/1234`
  );
  if (seedResult.seeded) console.log(`Seeded ${seedResult.articles} articles from ${seedResult.sources} sources.`);
  // Auto-ingest on start, non-blocking: errors are logged, never crash the server.
  // NEWS_NO_AUTO_INGEST=1 disables it (used by the verify suite for determinism).
  if (process.env.NEWS_NO_AUTO_INGEST !== '1') {
    setTimeout(() => {
      ingestAll()
        .then((r) => console.log(`[ingest] auto-ingest finished: ${r.total_new} new articles`))
        .catch((e) => console.error('[ingest] auto-ingest failed:', e.message));
    }, 1000);
  }
});

module.exports = { app, server };
