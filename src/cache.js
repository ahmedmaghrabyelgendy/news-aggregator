// In-process LRU cache (a Map, max ~200 entries, 60s TTL) for article-list
// and search responses. NOT Redis — Redis would be a second server process
// on the user's Windows machine. Ingest invalidates list/search entries.
'use strict';

const MAX_ENTRIES = 200;
const TTL_MS = 60 * 1000;

const store = new Map(); // key -> { value, expiresAt }
let hits = 0;
let misses = 0;

function get(key) {
  const entry = store.get(key);
  if (!entry) { misses++; return null; }
  if (Date.now() > entry.expiresAt) { store.delete(key); misses++; return null; }
  // LRU touch: re-insert to mark most-recently used.
  store.delete(key);
  store.set(key, entry);
  hits++;
  return entry.value;
}

function set(key, value) {
  if (store.has(key)) store.delete(key);
  else if (store.size >= MAX_ENTRIES) store.delete(store.keys().next().value); // evict oldest
  store.set(key, { value, expiresAt: Date.now() + TTL_MS });
}

// Drop every cached list/search response (called after ingest adds articles).
function invalidateLists() {
  for (const key of [...store.keys()]) {
    if (key.startsWith('articles:') || key.startsWith('search:')) store.delete(key);
  }
}

function stats() {
  return { hits, misses, size: store.size, max_entries: MAX_ENTRIES, ttl_seconds: 60 };
}

module.exports = { get, set, invalidateLists, stats };
