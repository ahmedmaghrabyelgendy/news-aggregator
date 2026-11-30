// Admin frontend: sources table, add/toggle source, ingest + report, stats.
'use strict';
const $ = (id) => document.getElementById(id);
let token = localStorage.getItem('news_token') || null;
let user = null;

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

async function loadStats() {
  const s = await api('/api/admin/stats');
  $('stats').innerHTML = `
    <div class="stat"><b>${s.articles}</b><span>خبر</span></div>
    <div class="stat"><b>${s.sources}</b><span>مصدر (${s.active_sources} نشط)</span></div>
    <div class="stat"><b>${s.users}</b><span>مستخدم</span></div>
    <div class="stat"><b>${s.reads_today}</b><span>قراءة اليوم</span></div>
    <div class="stat"><b>${s.bookmarks}</b><span>محفوظات</span></div>
    <div class="stat"><b>${s.cache.hits} / ${s.cache.misses}</b><span>كاش: إصابات / إخفاقات (${s.cache.size} عنصر)</span></div>`;
  const top = s.top_searches.map((t) => `${esc(t.query)} (${t.n})`).join('، ');
  $('stats').innerHTML += `<div class="stat" style="grid-column:1/-1"><b style="font-size:16px">${top || '—'}</b><span>أكثر عمليات البحث</span></div>`;
}

async function loadSources() {
  const { sources } = await api('/api/sources');
  $('sourcesBody').innerHTML = sources.map((s) => `<tr>
    <td><b>${esc(s.name)}</b></td>
    <td style="direction:ltr;text-align:left;font-size:12px">${esc(s.rss_url)}</td>
    <td>${s.articles}</td>
    <td>${s.last_fetched_at ? esc(s.last_fetched_at) : '—'}</td>
    <td>${s.is_active ? 'نشط' : 'متوقف'}</td>
    <td><button class="ghost small" data-toggle="${s.id}">${s.is_active ? 'إيقاف' : 'تفعيل'}</button></td>
  </tr>`).join('');
  document.querySelectorAll('[data-toggle]').forEach((b) => b.onclick = async () => {
    await api('/api/sources/' + b.dataset.toggle + '/toggle', { method: 'POST' });
    loadSources(); loadStats();
  });
}

function renderReport(report) {
  $('ingestReport').innerHTML = `<table>
    <thead><tr><th>المصدر</th><th>تم جلبه</th><th>جديد</th><th>مكرر</th><th>النتيجة</th></tr></thead>
    <tbody>${report.results.map((r) => `<tr>
      <td>${esc(r.source)}</td><td>${r.fetched}</td><td>${r.new}</td><td>${r.skipped}</td>
      <td>${r.error ? `<span style="color:var(--red)">${esc(r.error)}</span>` : 'تم'}</td>
    </tr>`).join('')}</tbody></table>
    <p class="ok">إجمالي الجديد: ${report.total_new} خبراً.</p>`;
}

async function init() {
  if (token) {
    try {
      const me = await api('/api/auth/me');
      if (me.user.role !== 'admin') { $('loginError').textContent = 'هذا الحساب ليس مديراً — سجّل دخول admin / 1234'; $('adminLogin').classList.remove('hidden'); return; }
      user = me.user;
    } catch { token = null; localStorage.removeItem('news_token'); }
  }
  if (!user) { $('adminLogin').classList.remove('hidden'); return; }
  $('adminApp').classList.remove('hidden');
  $('adminUser').textContent = 'أهلاً، ' + user.name;
  await Promise.all([loadStats(), loadSources()]);
}

$('loginBtn').onclick = async () => {
  $('loginError').textContent = '';
  try {
    const data = await api('/api/auth/login', {
      method: 'POST', body: JSON.stringify({ username: $('username').value.trim(), password: $('password').value }),
    });
    if (data.user.role !== 'admin') throw new Error('not admin');
    token = data.token; user = data.user;
    localStorage.setItem('news_token', token);
    $('adminLogin').classList.add('hidden');
    $('adminApp').classList.remove('hidden');
    $('adminUser').textContent = 'أهلاً، ' + user.name;
    await Promise.all([loadStats(), loadSources()]);
  } catch {
    $('loginError').textContent = 'بيانات غير صحيحة أو الحساب ليس مديراً — جرّب admin / 1234';
  }
};
$('ingestBtn').onclick = async () => {
  $('ingestStatus').textContent = 'جارٍ الجلب…';
  try {
    const report = await api('/api/ingest', { method: 'POST' });
    renderReport(report);
    $('ingestStatus').textContent = '';
    await Promise.all([loadStats(), loadSources()]);
  } catch (e) {
    $('ingestStatus').textContent = 'فشل الجلب: ' + e.message;
  }
};
$('addSourceBtn').onclick = async () => {
  $('sourceError').textContent = '';
  try {
    await api('/api/sources', {
      method: 'POST',
      body: JSON.stringify({ name: $('srcName').value.trim(), rss_url: $('srcUrl').value.trim() }),
    });
    $('srcName').value = ''; $('srcUrl').value = '';
    loadSources(); loadStats();
  } catch (e) {
    $('sourceError').textContent = e.message;
  }
};

init();
