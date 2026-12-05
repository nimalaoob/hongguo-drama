const { searchApp } = require('../src/native/hongguo-app-search');
const { searchHongguo } = require('../src/native/hongguo-search');
const cursors = new Map();

function normalize(value) {
  return String(value || '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
}

// The App index answers success with unrelated or empty hits for titles the website index still knows.
// Compare titles rather than trusting success/result count, then fall back to the website search.
function hasTitleHit(results, keyword) {
  const wanted = normalize(keyword);
  if (!wanted) return false;
  return (results || []).some(item => {
    const title = normalize(item.series_title);
    return title.includes(wanted) || wanted.includes(title);
  });
}

async function search(keyword, options) {
  const page = options.page;
  const key = `${keyword}:${page}`, cached = cursors.get(key);
  let app = null;
  try {
    app = await searchApp(keyword, { ...options, cursor: cached?.expires > Date.now() ? cached.cursor : null });
    // Page 2+ must keep the channel the first page settled on, otherwise results shift between sources.
    if (page > 1) {
      if (app.hasMore) cursors.set(`${keyword}:${page + 1}`, { cursor: app.cursor, expires: Date.now() + 300000 });
      while (cursors.size > 100) cursors.delete(cursors.keys().next().value);
      return app;
    }
    if (hasTitleHit(app.results, keyword)) {
      if (app.hasMore) cursors.set(`${keyword}:${page + 1}`, { cursor: app.cursor, expires: Date.now() + 300000 });
      while (cursors.size > 100) cursors.delete(cursors.keys().next().value);
      return app;
    }
  } catch {
    if (page > 1) throw Object.assign(new Error('搜索通道不可用，请重新搜索'), { code: 'APP_SEARCH_FAILED' });
  }
  const fallback = await searchHongguo(keyword, options);
  if (fallback?.results?.length || !app?.results?.length) return fallback;
  return app;
}

module.exports = { search, hasTitleHit, normalize };
