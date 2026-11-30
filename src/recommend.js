// Recommendations: content-based from the user's own reading behaviour —
// NO collaborative filtering (no user-user similarity).
// score = 3 × (user's read share of the article's category)
//       + 1.5 × (popularity: read_count / max read_count)
//       + 1 × (recency: 1 within the last day, fading to 0 over 7 days).
// Articles the user already read are excluded. Anonymous users fall back
// to trending (most-read in the last 24h).
'use strict';
const { db } = require('./db');

function recencyFactor(publishedAt) {
  const ageDays = Math.max(0, (Date.now() - new Date(publishedAt).getTime()) / 86400000);
  return Math.max(0, 1 - ageDays / 7);
}

function getTrending(limit = 10) {
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ');
  let rows = db.prepare(
    `SELECT a.*, s.name AS source_name FROM articles a
     LEFT JOIN sources s ON s.id = a.source_id
     WHERE a.published_at >= ? ORDER BY a.read_count DESC, a.published_at DESC LIMIT ?`
  ).all(since, limit);
  if (rows.length === 0) {
    // Fallback: no article published in the last 24h — most-read overall.
    rows = db.prepare(
      `SELECT a.*, s.name AS source_name FROM articles a
       LEFT JOIN sources s ON s.id = a.source_id
       ORDER BY a.read_count DESC, a.published_at DESC LIMIT ?`
    ).all(limit);
  }
  return rows;
}

function getRecommendations(userId, limit = 10) {
  if (!userId) return { reason: null, articles: getTrending(limit) };
  const readIds = new Set(
    db.prepare('SELECT article_id FROM reads WHERE user_id = ?').all(userId).map((r) => r.article_id)
  );
  const byCategory = db.prepare(
    `SELECT a.category, COUNT(*) AS n FROM reads r
     JOIN articles a ON a.id = r.article_id WHERE r.user_id = ? GROUP BY a.category`
  ).all(userId);
  const totalReads = byCategory.reduce((s, r) => s + r.n, 0);
  if (totalReads === 0) return { reason: null, articles: getTrending(limit) };
  const share = {};
  for (const r of byCategory) share[r.category] = r.n / totalReads;
  const topCategory = byCategory.slice().sort((a, b) => b.n - a.n)[0].category;
  const topName = db.prepare('SELECT name FROM categories WHERE slug = ?').get(topCategory);
  const maxRead = db.prepare('SELECT MAX(read_count) AS m FROM articles').get().m || 1;
  const candidates = db.prepare(
    `SELECT a.*, s.name AS source_name FROM articles a
     LEFT JOIN sources s ON s.id = a.source_id ORDER BY a.published_at DESC LIMIT 200`
  ).all();
  const scored = candidates
    .filter((a) => !readIds.has(a.id))
    .map((a) => ({
      ...a,
      score: 3 * (share[a.category] || 0) + 1.5 * (a.read_count / maxRead) + 1 * recencyFactor(a.published_at),
    }))
    .sort((x, y) => y.score - x.score)
    .slice(0, limit);
  return { reason: `لأنك قرأت أخبار ${topName ? topName.name : topCategory}`, articles: scored };
}

module.exports = { getRecommendations, getTrending, recencyFactor };
