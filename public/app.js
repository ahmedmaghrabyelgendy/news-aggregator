// Home frontend: login, category tabs, search, article list/detail,
// recommendations, trending, bookmarks. Bearer token in localStorage.
'use strict';
const $ = (id) => document.getElementById(id);
let token = localStorage.getItem('news_token') || null;
let user = null;
let categories = [];
let activeCategory = '';
let currentQuery = '';
let page = 1;

function headers() {
  return token ? { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' };
}
async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { ...headers(), ...(opts.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
  return data;
}
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function timeAgo(iso) {
  const mins = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 60) return 'منذ ' + mins + ' دقيقة';
  const h = Math.round(mins / 60);
  if (h < 24) return 'منذ ' + h + ' ساعة';
  return 'منذ ' + Math.round(h / 24) + ' يوم';
}
function catOf(slug) { return categories.find((c) => c.slug === slug) || { name: slug, color_hex: '#B91C1C' }; }

function renderUserbox() {
  $('userbox').innerHTML = user
    ? `<span>أهلاً، <b>${esc(user.name)}</b> (${user.role === 'admin' ? 'مدير' : 'قارئ'})</span><button class="ghost small" id="logoutBtn">خروج</button>`
    : `<button class="ghost small" id="showLoginBtn">دخول</button>`;
  const lo = $('logoutBtn');
  if (lo) lo.onclick = async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* token may be stale */ }
    token = null; user = null; localStorage.removeItem('news_token');
    showLogin();
  };
  const sl = $('showLoginBtn');
  if (sl) sl.onclick = showLogin;
}

function showLogin() {
  $('loginSection').classList.remove('hidden');
  $('app').classList.add('hidden');
  renderUserbox();
}
function showApp() {
  $('loginSection').classList.add('hidden');
  $('app').classList.remove('hidden');
  renderUserbox();
}

async function loadCategories() {
  const data = await api('/api/categories');
  categories = data.categories;
  const tabs = [{ slug: '', name: 'الكل', count: categories.reduce((s, c) => s + c.count, 0) }, ...categories.filter((c) => c.slug !== 'general')];
  $('tabs').innerHTML = tabs.map((t) =>
    `<button class="tab ${t.slug === activeCategory ? 'active' : ''}" data-cat="${t.slug}">${esc(t.name)} <span class="n">(${t.count})</span></button>`
  ).join('');
  document.querySelectorAll('.tab').forEach((b) => b.onclick = () => {
    activeCategory = b.dataset.cat; currentQuery = ''; $('searchInput').value = ''; page = 1;
    loadCategories(); loadArticles();
  });
}

function articleCard(a) {
  const c = catOf(a.category);
  return `<article class="article" data-id="${a.id}">
    <span class="chip" style="background:${c.color_hex}">${esc(c.name)}</span>
    ${a.score != null ? `<span class="score">الملاءمة: ${a.score}</span>` : ''}
    <h3>${esc(a.title)}</h3>
    <p class="excerpt">${esc((a.body || '').slice(0, 160))}…</p>
    <div class="meta"><span>${esc(a.source_name || 'المِجمع')}</span><span>${timeAgo(a.published_at)}</span><span>👁 ${a.read_count} قراءة</span></div>
  </article>`;
}

async function loadArticles() {
  const params = new URLSearchParams({ page, limit: 10 });
  if (activeCategory) params.set('category', activeCategory);
  if (currentQuery) params.set('q', currentQuery);
  $('listTitle').textContent = currentQuery ? `نتائج البحث عن «${currentQuery}»` : (activeCategory ? `أخبار ${catOf(activeCategory).name}` : 'أحدث الأخبار');
  const data = await api('/api/articles?' + params);
  $('articleList').innerHTML = data.articles.length
    ? data.articles.map(articleCard).join('')
    : '<div class="empty">لا توجد نتائج.</div>';
  $('pageInfo').textContent = `صفحة ${data.page} من ${Math.max(1, Math.ceil(data.total / data.limit))} — ${data.total} خبر`;
  document.querySelectorAll('#articleList .article').forEach((el) => el.onclick = () => openArticle(el.dataset.id));
}

async function openArticle(id) {
  const { article } = await api('/api/articles/' + id);
  const c = catOf(article.category);
  $('detailSection').classList.remove('hidden');
  $('detail').innerHTML = `
    <span class="chip" style="background:${c.color_hex}">${esc(c.name)}</span>
    <h2>${esc(article.title)}</h2>
    <div class="meta"><span>${esc(article.source_name || 'المِجمع')}</span><span>${timeAgo(article.published_at)}</span><span>👁 ${article.read_count} قراءة</span></div>
    <div class="body" style="margin-top:12px">${esc(article.body).split(/\n+/).map((p) => `<p>${p}</p>`).join('')}</div>
    ${article.url ? `<p><a href="${esc(article.url)}" target="_blank" rel="noopener">المصدر الأصلي ↗</a></p>` : ''}
    <div class="actions">
      <button id="bmBtn">${article.bookmarked ? 'إزالة من المحفوظات' : 'حفظ في محفوظاتي'}</button>
      <button class="ghost" id="closeDetailBtn">إغلاق</button>
    </div>`;
  $('closeDetailBtn').onclick = () => $('detailSection').classList.add('hidden');
  $('bmBtn').onclick = async () => {
    if (!user) { showLogin(); return; }
    if (article.bookmarked) await api('/api/bookmarks/' + id, { method: 'DELETE' });
    else await api('/api/bookmarks/' + id, { method: 'POST' });
    openArticle(id); loadBookmarks();
  };
  $('detailSection').scrollIntoView({ behavior: 'smooth' });
  loadArticles(); // refresh read counts
}

async function loadRecommendations() {
  const data = await api('/api/recommendations');
  $('recoReason').textContent = data.reason ? `— ${data.reason}` : '— الأكثر قراءة الآن';
  $('recoList').innerHTML = data.articles.length
    ? data.articles.map(articleCard).join('')
    : '<div class="empty">لا توجد اقتراحات بعد.</div>';
  document.querySelectorAll('#recoList .article').forEach((el) => el.onclick = () => openArticle(el.dataset.id));
}

async function loadTrending() {
  const data = await api('/api/trending');
  $('trendingList').innerHTML = data.articles.map((a) =>
    `<li><a href="#" data-id="${a.id}">${esc(a.title)}</a><span class="rc">${a.read_count} قراءة — ${esc(a.source_name || '')}</span></li>`
  ).join('');
  document.querySelectorAll('#trendingList a').forEach((el) => el.onclick = (e) => { e.preventDefault(); openArticle(el.dataset.id); });
}

async function loadBreaking() {
  const data = await api('/api/articles?limit=1');
  const a = data.articles[0];
  $('breaking').innerHTML = a
    ? `<b>عاجل</b><a href="#" id="breakingLink">${esc(a.title)}</a>`
    : '<b>عاجل</b><span>لا أخبار بعد.</span>';
  const link = $('breakingLink');
  if (link) link.onclick = (e) => { e.preventDefault(); openArticle(a.id); };
}

async function loadBookmarks() {
  if (!user) return;
  const data = await api('/api/bookmarks');
  $('bookmarkList').innerHTML = data.articles.length
    ? data.articles.map(articleCard).join('')
    : '<div class="empty">لا محفوظات بعد — افتح خبراً واضغط «حفظ».</div>';
  document.querySelectorAll('#bookmarkList .article').forEach((el) => el.onclick = () => openArticle(el.dataset.id));
}

async function init() {
  // Anonymous browsing works; login unlocks recommendations + bookmarks.
  if (token) {
    try { const me = await api('/api/auth/me'); user = me.user; } catch { token = null; localStorage.removeItem('news_token'); }
  }
  if (user) showApp(); else { $('loginSection').classList.remove('hidden'); $('app').classList.remove('hidden'); renderUserbox(); }
  await loadCategories();
  await Promise.all([loadArticles(), loadRecommendations(), loadTrending(), loadBreaking(), loadBookmarks()]);
}

$('loginBtn').onclick = async () => {
  $('loginError').textContent = '';
  try {
    const data = await api('/api/auth/login', {
      method: 'POST', body: JSON.stringify({ username: $('username').value.trim(), password: $('password').value }),
    });
    token = data.token; user = data.user;
    localStorage.setItem('news_token', token);
    showApp(); init();
  } catch (e) {
    $('loginError').textContent = 'بيانات الدخول غير صحيحة — جرّب reader / 1111';
  }
};
$('searchBtn').onclick = () => { currentQuery = $('searchInput').value.trim(); page = 1; loadArticles(); };
$('searchInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('searchBtn').click(); });
$('clearSearchBtn').onclick = () => { currentQuery = ''; $('searchInput').value = ''; activeCategory = ''; page = 1; loadCategories(); loadArticles(); };
$('prevPage').onclick = () => { if (page > 1) { page--; loadArticles(); } };
$('nextPage').onclick = () => { page++; loadArticles(); };
$('showBookmarksBtn').onclick = () => {
  if (!user) { showLogin(); return; }
  $('bookmarksSection').classList.remove('hidden');
  loadBookmarks();
  $('bookmarksSection').scrollIntoView({ behavior: 'smooth' });
};

init();
