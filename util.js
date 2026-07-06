// Pure helpers — kept DOM-free so node test.mjs can check them.

export const uid = () => crypto.randomUUID();

export function titleFromFilename(name) {
  return name.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').trim() || 'Untitled';
}

export function matchesQuery(book, q) {
  q = q.trim().toLowerCase();
  if (!q) return true;
  return book.title.toLowerCase().includes(q) ||
    (book.tags || []).some(t => t.toLowerCase().includes(q));
}

export function fmtSize(bytes) {
  if (bytes >= 1e9) return (bytes / 1e9).toFixed(1) + ' GB';
  if (bytes >= 1e6) return (bytes / 1e6).toFixed(1) + ' MB';
  return Math.max(1, Math.round(bytes / 1e3)) + ' KB';
}

export function parseTags(s) {
  return [...new Set(s.split(',').map(t => t.trim()).filter(Boolean))];
}

// ponytail: per-text-run match only; phrases spanning two runs are missed.
export function findMatches(strs, q, limit = 100) {
  q = q.trim().toLowerCase();
  const out = [];
  if (!q) return out;
  for (let i = 0; i < strs.length && out.length < limit; i++) {
    if (!strs[i].toLowerCase().includes(q)) continue;
    const snippet = ((strs[i - 1] || '').slice(-24) + ' ' + strs[i] + ' ' + (strs[i + 1] || '').slice(0, 24))
      .replace(/\s+/g, ' ').trim().slice(0, 120);
    out.push({ i, snippet });
  }
  return out;
}

export const nearStroke = (points, x, y, r) =>
  points.some(([px, py]) => (px - x) ** 2 + (py - y) ** 2 <= r * r);

export function esc(s) {
  return String(s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
