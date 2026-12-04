// SPDX-License-Identifier: GPL-3.0-only
'use strict';

/**
 * 分季（S1/S2/S3…）聚合。
 *
 * 红果把每一季做成独立的 series，父子关系只存在于 album.seasons。
 * 所以优先用来源给的权威列表；来源拿不到时退回「本机档案 + 剧名正则」，
 * 至少能保证已经打开过的季可以互相跳转。
 */

const { seasonTitle, sourceOf, familyKey } = require('./watch-history');

const MAX_SEASONS = 99;

function normalizeIndex(value, fallback) {
  const index = Number(value);
  return Number.isSafeInteger(index) && index > 0 && index <= MAX_SEASONS ? index : fallback;
}

function cleanRow(row, fallbackIndex) {
  const seriesId = String(row?.series_id ?? '');
  if (!/^\d{1,30}$/.test(seriesId)) return null;
  const index = normalizeIndex(row?.index, fallbackIndex);
  const episodeCount = Number(row?.episode_count) > 0 ? Number(row.episode_count) : 0;
  return {
    index,
    series_id: seriesId,
    title: String(row?.title || '').trim(),
    episode_count: episodeCount,
    // 没有集数就是还没上线（界面上显示 SOON）。
    available: row?.available === true || episodeCount > 0,
    cover: String(row?.cover || row?.cover_url || ''),
  };
}

/** 同一 family（同来源 + 同基础剧名）的本机档案，按季号排序。 */
function registrySeasons(seriesId, registry = []) {
  const current = registry.find(item => String(item?.series_id) === String(seriesId));
  if (!current) return [];
  const family = familyKey(current);
  if (!family) return [];
  const rows = [];
  for (const item of registry) {
    if (!item || item.forgotten || familyKey(item) !== family) continue;
    const parsed = seasonTitle(item.series_title);
    const row = cleanRow({
      index: parsed.season,
      series_id: String(item.series_id),
      title: String(item.series_title || ''),
      episode_count: Array.isArray(item.episodes) ? item.episodes.length : Number(item.total) || 0,
      // 能进档案说明它被成功解析过，本机兜底时不因缺集数而误判成未上线。
      available: true,
    }, rows.length + 1);
    if (row) rows.push(row);
  }
  return rows;
}

/** 合并多份来源，同季号以先出现的为准。 */
function mergeSeasons(...groups) {
  const byIndex = new Map();
  for (const group of groups) {
    for (const row of group || []) {
      if (!row || byIndex.has(row.index)) continue;
      byIndex.set(row.index, row);
    }
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index);
}

function currentSeasonOf(seriesId, seasons, fallbackTitle) {
  const hit = seasons.find(item => item.series_id === String(seriesId));
  if (hit) return hit.index;
  const parsed = seasonTitle(fallbackTitle);
  return parsed.invalid ? 0 : parsed.season;
}

/**
 * @param {string} seriesId
 * @param {object} options
 * @param {Array}  options.registry        本机短剧档案（用于兜底与补齐）
 * @param {Function} options.fetchFromSource (seriesId) => Promise<权威分季结果>
 * @param {string} options.title           当前剧名（拿不到档案时用）
 */
async function seriesSeasons(seriesId, { registry = [], fetchFromSource = null, title = '' } = {}) {
  const sid = String(seriesId || '');
  if (!sid) return { success: false, error: '缺少 series_id', seasons: [] };

  const entry = registry.find(item => String(item?.series_id) === sid);
  const seriesTitle = String(entry?.series_title || title || '');
  const local = registrySeasons(sid, registry);

  let remote = null;
  let remoteBase = '';
  let remoteError = '';
  if (typeof fetchFromSource === 'function' && /^\d{6,30}$/.test(sid)) {
    try {
      const result = await fetchFromSource(sid);
      const rows = Array.isArray(result?.seasons) ? result.seasons : [];
      remote = rows.map((row, offset) => cleanRow(row, offset + 1)).filter(Boolean);
      if (remote.length) remoteBase = String(result?.base_title || '').trim();
      else remote = null;
    } catch (error) {
      remoteError = error?.message || '分季信息获取失败';
      remote = null;
    }
  }

  const seasons = mergeSeasons(remote, local);
  if (!seasons.length) {
    // 连本机档案都没有：至少把当前这一季显示出来，界面不至于空白。
    const parsed = seasonTitle(seriesTitle);
    const only = cleanRow({
      index: parsed.invalid ? 1 : parsed.season,
      series_id: sid,
      title: seriesTitle,
      episode_count: Array.isArray(entry?.episodes) ? entry.episodes.length : Number(entry?.total) || 0,
    }, 1);
    return {
      success: true,
      series_id: sid,
      base_title: seriesTitle,
      current_season: only ? only.index : 1,
      seasons: only ? [only] : [],
      source: 'none',
      ...(remoteError ? { warning: remoteError } : {}),
    };
  }

  const base = remoteBase
    || seasonTitle(seriesTitle).base
    || seriesTitle;
  return {
    success: true,
    series_id: sid,
    base_title: base,
    current_season: currentSeasonOf(sid, seasons, seriesTitle),
    seasons,
    source: remote ? 'openhongguo' : 'registry',
    ...(remoteError ? { warning: remoteError } : {}),
    ...(sourceOf(sid) ? { origin: sourceOf(sid) } : {}),
  };
}

module.exports = { seriesSeasons, registrySeasons, mergeSeasons, cleanRow, currentSeasonOf };
