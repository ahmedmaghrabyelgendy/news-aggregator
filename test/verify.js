// Verify suite for the news aggregator: spawns the server on a throwaway
// DB (auto-ingest disabled for determinism) and checks health, static
// files, seed, auth, Arabic NLP units, search, ranking, classification,
// cache, recommendations, trending, bookmarks, roles, ingest + dedupe,
// stats, and logout. Target 50+ checks, all must pass.
// Run: npm run verify
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { normalize, stem, classify, searchArticles } = require('../src/arabic');

const PORT = 3101;
const BASE = `http://127.0.0.1:${PORT}`;
const DB_PATH = `/tmp/news-verify-${process.pid}.db`;

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; failures.push(name); console.log(`  ✗ ${name} ${detail}`); }
}

async function req(p, { method = 'GET', token = null, body = null } = {}) {
  const res = await fetch(BASE + p, {
    method,
    headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON (static pages) */ }
  return { status: res.status, json, text };
}

async function waitForHealth(server) {
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function main() {
  // Clean any stale verify DB.
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(DB_PATH + suffix); } catch { /* absent */ }
  }
  const server = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), NEWS_DB_PATH: DB_PATH, NEWS_NO_AUTO_INGEST: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });

  try {
    console.log('== server ==');
    check('server starts and /api/health is ok', await waitForHealth(server));
    check('seed line printed', /News aggregator running at http:\/\/localhost:3101/.test(serverLog), serverLog.slice(0, 200));

    console.log('== static files ==');
    let r = await req('/');
    check('GET / returns 200 with المِجمع', r.status === 200 && r.text.includes('المِجمع'));
    r = await req('/styles.css');
    check('GET /styles.css returns 200', r.status === 200 && r.text.includes('--paper'));
    r = await req('/app.js');
    check('GET /app.js returns 200', r.status === 200 && r.text.includes('loadArticles'));
    r = await req('/manage');
    check('GET /manage returns 200', r.status === 200 && r.text.includes('لوحة الإدارة'));
    r = await req('/manage.js');
    check('GET /manage.js returns 200', r.status === 200 && r.text.includes('loadSources'));

    console.log('== seed ==');
    r = await req('/api/categories');
    check('7 categories incl. general', r.json.categories.length === 7, `got ${r.json?.categories?.length}`);
    check('6 main categories have articles', r.json.categories.filter((c) => c.slug !== 'general' && c.count > 0).length === 6);
    r = await req('/api/articles?limit=50');
    check('40 seeded articles', r.json.total === 40, `got ${r.json?.total}`);
    const allArticles = r.json.articles;
    check('sports articles exist (8)', allArticles.filter((a) => a.category === 'sports').length === 8);
    const diacriticArticle = allArticles.find((a) => a.title.includes('أخبَار'));
    check('diacritic-seeded article exists', !!diacriticArticle);

    console.log('== auth ==');
    r = await req('/api/auth/login', { method: 'POST', body: { username: 'reader', password: '1111' } });
    check('reader login works', r.status === 200 && r.json.user.role === 'reader');
    const readerToken = r.json.token;
    r = await req('/api/auth/login', { method: 'POST', body: { username: 'admin', password: '1234' } });
    check('admin login works', r.status === 200 && r.json.user.role === 'admin');
    const adminToken = r.json.token;
    r = await req('/api/auth/login', { method: 'POST', body: { username: 'reader', password: 'wrong' } });
    check('wrong password → 401', r.status === 401);
    r = await req('/api/auth/me', { token: readerToken });
    check('GET /api/auth/me with token', r.status === 200 && r.json.user.username === 'reader');
    r = await req('/api/auth/me');
    check('GET /api/auth/me without token → 401', r.status === 401);

    console.log('== Arabic NLP units ==');
    check('normalize: أخبَار → اخبار', normalize('أخبَار') === 'اخبار', normalize('أخبَار'));
    check('normalize: الإقتصاد == الاقتصاد', normalize('الإقتصاد') === normalize('الاقتصاد'));
    check('normalize: ة == ه (مدرسة/مدرسه)', normalize('مدرسة') === normalize('مدرسه'));
    check('normalize: ى == ي (موسى/موسي)', normalize('موسى') === normalize('موسي'));
    check('normalize: tatweel removed', normalize('مـرحـبا') === 'مرحبا', normalize('مـرحـبا'));
    check('stem: الكتاب → كتاب', stem('الكتاب') === 'كتاب', stem('الكتاب'));
    check('stem: وكتاب → كتاب', stem('وكتاب') === 'كتاب', stem('وكتاب'));
    check('stem: كتابات → كتاب', stem('كتابات') === 'كتاب', stem('كتابات'));
    check('stem: الاقتصاد → اقتصاد', stem('الاقتصاد') === 'اقتصاد', stem('الاقتصاد'));
    const fixtureCats = [
      { slug: 'sports', keywords_json: JSON.stringify(['مباراة', 'فريق', 'هدف', 'الدوري', 'لاعب']) },
      { slug: 'tech', keywords_json: JSON.stringify(['ذكاء', 'اصطناعي', 'هاتف', 'تطبيق', 'برمجيات']) },
      { slug: 'economy', keywords_json: JSON.stringify(['اقتصاد', 'سوق', 'أسهم', 'بنك']) },
    ];
    check('classify: sports text → sports',
      classify({ title: 'فوز كبير لفريق العاصمة في مباراة الدوري', body: 'سجل المهاجم هدف الفوز في مباراة قوية' }, fixtureCats).category === 'sports');
    check('classify: tech text → tech',
      classify({ title: 'هاتف جديد يعتمد على الذكاء الاصطناعي', body: 'تطبيق ذكي جديد وبرمجيات حديثة' }, fixtureCats).category === 'tech');
    check('classify: unknown topic → general',
      classify({ title: 'وصفة الباستا بالصلصة', body: 'اسلق المعكرونة ثم أضف الصلصة والجبن وقدمها ساخنة' }, fixtureCats).category === 'general');
    check('classify: title hits beat body hits (sports in title wins)',
      classify({ title: 'مباراة قوية في الدوري', body: 'سوق الأسهم ارتفع والبنك أعلن أرباحا' }, fixtureCats).category === 'sports');

    console.log('== search API ==');
    r = await req('/api/search?q=' + encodeURIComponent('أخبَار'));
    check('search finds article by diacritic-laden query', r.status === 200 && r.json.results.some((a) => a.title.includes('أخبَار')));
    const rEcon1 = await req('/api/search?q=' + encodeURIComponent('الإقتصاد'));
    const rEcon2 = await req('/api/search?q=' + encodeURIComponent('الاقتصاد'));
    check('alef-variant queries return identical results',
      JSON.stringify(rEcon1.json.results.map((a) => a.id)) === JSON.stringify(rEcon2.json.results.map((a) => a.id)));
    r = await req('/api/search?q=' + encodeURIComponent('الذكاء الاصطناعي'));
    check('search ranking: most-matching article first',
      r.json.results[0] && r.json.results[0].title === 'الذكاء الاصطناعي يدخل غرف العمليات',
      r.json.results[0]?.title);
    check('search results carry score + matched terms',
      r.json.results[0] && typeof r.json.results[0].score === 'number' && r.json.results[0].matched_terms.length > 0);
    r = await req('/api/search?q=' + encodeURIComponent('المخطوطات'));
    check('recency breaks ties: newer مخطوطات article first',
      r.json.total === 2 && new Date(r.json.results[0].published_at) > new Date(r.json.results[1].published_at),
      `total=${r.json?.total}`);
    r = await req('/api/search?q=' + encodeURIComponent('الذكاء الاصطناع'));
    check('prefix match: mistyped last word still finds results',
      r.json.results.some((a) => a.title.includes('الذكاء الاصطناعي')));
    r = await req('/api/search');
    check('search without q → 400', r.status === 400);
    // Pure-function ranking check (no HTTP): more matches outranks fewer.
    const ranked = searchArticles('الذكاء الاصطناعي', allArticles.map((a) => ({ ...a, search_text: normalize(a.title + ' ' + a.body) })));
    check('searchArticles unit: most-matching first', ranked[0].title === 'الذكاء الاصطناعي يدخل غرف العمليات');

    console.log('== articles list/detail ==');
    r = await req('/api/articles?category=sports&limit=50');
    check('category filter: all sports', r.json.articles.every((a) => a.category === 'sports') && r.json.total === 8);
    r = await req('/api/articles?sort=popular&limit=5');
    check('sort=popular is read_count desc',
      r.json.articles.every((a, i, arr) => i === 0 || a.read_count <= arr[i - 1].read_count));
    const p1 = await req('/api/articles?limit=5&page=1');
    const p2 = await req('/api/articles?limit=5&page=2');
    check('pagination: pages differ, 5 each',
      p1.json.articles.length === 5 && p2.json.articles.length === 5 &&
      p1.json.articles[0].id !== p2.json.articles[0].id);
    // Detail increments read_count (use the oldest article so trending is untouched).
    const oldest = allArticles[allArticles.length - 1];
    const d1 = await req('/api/articles/' + oldest.id, { token: readerToken });
    const d2 = await req('/api/articles/' + oldest.id, { token: readerToken });
    check('article detail increments read_count',
      d1.status === 200 && d2.json.article.read_count === d1.json.article.read_count + 1,
      `${d1.json?.article?.read_count} → ${d2.json?.article?.read_count}`);
    r = await req('/api/articles/999999');
    check('unknown article → 404', r.status === 404);

    console.log('== cache ==');
    let stats = await req('/api/admin/stats', { token: adminToken });
    const hitsBefore = stats.json.cache.hits;
    const missesBefore = stats.json.cache.misses;
    await req('/api/search?q=' + encodeURIComponent('البورصة'));
    await req('/api/search?q=' + encodeURIComponent('البورصة'));
    stats = await req('/api/admin/stats', { token: adminToken });
    check('second identical search is a cache hit',
      stats.json.cache.hits > hitsBefore, `hits ${hitsBefore} → ${stats.json.cache.hits}`);
    check('first search was a cache miss', stats.json.cache.misses > missesBefore);

    console.log('== recommendations & trending ==');
    r = await req('/api/recommendations', { token: readerToken });
    check('reader recommendations: top is sports',
      r.json.articles[0] && r.json.articles[0].category === 'sports', r.json.articles[0]?.category);
    check('recommendations carry a لأنك قرأت reason',
      typeof r.json.reason === 'string' && r.json.reason.includes('رياضة'), r.json.reason);
    check('recommendations never include already-read articles',
      !r.json.articles.some((a) => a.id === oldest.id), 'oldest article was read above');
    const recAnon = await req('/api/recommendations');
    const trending = await req('/api/trending');
    check('anonymous recommendations fall back to trending',
      JSON.stringify(recAnon.json.articles.map((a) => a.id)) === JSON.stringify(trending.json.articles.map((a) => a.id)));
    check('trending is read_count desc',
      trending.json.articles.every((a, i, arr) => i === 0 || a.read_count <= arr[i - 1].read_count));
    check('trending first is the most-read recent article (42 reads)',
      trending.json.articles[0].read_count === 42, `got ${trending.json.articles[0]?.read_count}`);
    check('trending only covers the last 24h',
      trending.json.articles.every((a) => Date.now() - new Date(a.published_at).getTime() < 24 * 3600 * 1000));

    console.log('== bookmarks ==');
    r = await req('/api/bookmarks', { token: readerToken });
    check('reader has 3 seeded bookmarks', r.json.articles.length === 3, `got ${r.json?.articles?.length}`);
    const bmTarget = allArticles.find((a) => a.category === 'health');
    await req('/api/bookmarks/' + bmTarget.id, { method: 'POST', token: readerToken });
    r = await req('/api/bookmarks', { token: readerToken });
    check('POST bookmark adds one', r.json.articles.length === 4 && r.json.articles.some((a) => a.id === bmTarget.id));
    await req('/api/bookmarks/' + bmTarget.id, { method: 'DELETE', token: readerToken });
    r = await req('/api/bookmarks', { token: readerToken });
    check('DELETE bookmark removes it', r.json.articles.length === 3 && !r.json.articles.some((a) => a.id === bmTarget.id));
    r = await req('/api/bookmarks/999999', { method: 'POST', token: readerToken });
    check('bookmark unknown article → 404', r.status === 404);
    // Scoping: admin bookmarks something; reader must not see it.
    await req('/api/bookmarks/' + bmTarget.id, { method: 'POST', token: adminToken });
    const adminBm = await req('/api/bookmarks', { token: adminToken });
    const readerBm = await req('/api/bookmarks', { token: readerToken });
    check('bookmarks are scoped per user',
      adminBm.json.articles.length === 1 && adminBm.json.articles[0].id === bmTarget.id &&
      readerBm.json.articles.length === 3 && !readerBm.json.articles.some((a) => a.id === bmTarget.id));
    await req('/api/bookmarks/' + bmTarget.id, { method: 'DELETE', token: adminToken });
    r = await req('/api/bookmarks');
    check('bookmarks require login → 401', r.status === 401);

    console.log('== admin-only endpoints ==');
    r = await req('/api/sources', { token: readerToken });
    check('reader GET /api/sources → 403', r.status === 403);
    r = await req('/api/ingest', { method: 'POST', token: readerToken });
    check('reader POST /api/ingest → 403', r.status === 403);
    r = await req('/api/admin/stats', { token: readerToken });
    check('reader GET /api/admin/stats → 403', r.status === 403);
    r = await req('/api/admin/stats', { token: adminToken });
    check('admin stats: counts correct',
      r.status === 200 && r.json.articles === 40 && r.json.sources === 5 && r.json.users === 2 &&
      r.json.reads_today >= 1 && r.json.cache && typeof r.json.cache.hits === 'number',
      JSON.stringify(r.json));
    check('admin stats: top searches include الذكاء الاصطناعي',
      r.json.top_searches.some((t) => t.query === 'الذكاء الاصطناعي'));

    console.log('== ingest (offline-safe) ==');
    r = await req('/api/sources', { method: 'POST', token: adminToken, body: { name: 'مصدر معطل', rss_url: 'http://127.0.0.1:9/rss.xml' } });
    check('admin can add a custom source', r.status === 201 && r.json.source.id);
    const badSourceId = r.json.source.id;
    r = await req('/api/sources', { method: 'POST', token: adminToken, body: { name: 'مكرر', rss_url: 'http://127.0.0.1:9/rss.xml' } });
    check('duplicate rss_url → 409', r.status === 409);
    const beforeIngest = (await req('/api/articles?limit=1')).json.total;
    const ing1 = await req('/api/ingest', { method: 'POST', token: adminToken });
    check('ingest returns per-source report',
      ing1.status === 200 && Array.isArray(ing1.json.results) && ing1.json.results.length >= 6,
      `results=${ing1.json?.results?.length}`);
    const badReport = ing1.json.results.find((x) => x.source_id === badSourceId);
    check('unreachable source reports an error, not a crash',
      badReport && typeof badReport.error === 'string' && badReport.error.length > 0, JSON.stringify(badReport));
    check('server still alive after ingest', (await req('/api/health')).status === 200);
    const afterIngest1 = (await req('/api/articles?limit=1')).json.total;
    check('ingest added >= 0 articles without crashing', afterIngest1 >= beforeIngest, `${beforeIngest} → ${afterIngest1}`);
    const ing2 = await req('/api/ingest', { method: 'POST', token: adminToken });
    const afterIngest2 = (await req('/api/articles?limit=1')).json.total;
    check('dedupe: second ingest adds 0 articles',
      ing2.json.total_new === 0 && afterIngest2 === afterIngest1, `new=${ing2.json?.total_new} ${afterIngest1} → ${afterIngest2}`);
    // Cache invalidation: the cached 'البورصة' search must miss after ingest.
    stats = await req('/api/admin/stats', { token: adminToken });
    const missesAfterIngest = stats.json.cache.misses;
    await req('/api/search?q=' + encodeURIComponent('البورصة'));
    stats = await req('/api/admin/stats', { token: adminToken });
    check('ingest invalidates search cache', stats.json.cache.misses > missesAfterIngest,
      `misses ${missesAfterIngest} → ${stats.json.cache.misses}`);
    r = await req(`/api/sources/${badSourceId}/toggle`, { method: 'POST', token: adminToken });
    check('toggle source deactivates it', r.status === 200 && r.json.source.is_active === 0);
    r = await req(`/api/sources/${badSourceId}/toggle`, { method: 'POST', token: adminToken });
    check('toggle source re-activates it', r.status === 200 && r.json.source.is_active === 1);
    r = await req('/api/sources', { token: adminToken });
    check('admin sources list includes the new source', r.json.sources.some((s) => s.id === badSourceId));

    console.log('== logout ==');
    r = await req('/api/auth/logout', { method: 'POST', token: readerToken });
    check('logout succeeds', r.status === 200 && r.json.ok === true);
    r = await req('/api/auth/me', { token: readerToken });
    check('logout invalidates the token', r.status === 401);
  } finally {
    server.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 500));
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.unlinkSync(DB_PATH + suffix); } catch { /* absent */ }
    }
  }

  console.log(`\n${passed} passed, ${failed} failed out of ${passed + failed} checks.`);
  if (failed > 0) {
    console.log('Failures:', failures.join(' | '));
    process.exit(1);
  }
}

main().catch((e) => {
  console.error('verify crashed:', e);
  process.exit(1);
});
