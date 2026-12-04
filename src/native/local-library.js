// SPDX-License-Identifier: GPL-3.0-only
'use strict';

/**
 * 本地剧库：把「短剧档案 + 下载任务 + 磁盘文件」聚合成「剧 → 季 → 集」的三层视图。
 *
 * 与播放器页（seriesEpisodesData）不同，这里一次要覆盖全部剧，
 * 所以不能为每部剧做一次完整的文件身份校验（太慢），
 * 而是走「任务记录 + 目录扫描」的轻量路径，只统计文件大小和存在性。
 */

const { seasonParts } = require('./episode-filename');
const { seasonTitle } = require('./watch-history');

/**
 * 剧名里的季号后缀：第七季 / 第3季 / S2 / Season 4
 * 注意不匹配「第三季」以外的独立续作名（如「爱在风暴前 2」），那是另一部剧。
 */
const SEASON_SUFFIX = /(?:第\s*[0-9一二三四五六七八九十百零〇两]+\s*[季部]|(?:season|s)\s*\d+)\s*$/i;

/**
 * 去掉剧名尾部的季号后缀，得到「基础剧名」。
 * 「凡人百世书第七季」→ 「凡人百世书」
 *
 * 复用 watch-history.seasonTitle 的判定（它认识中文数字和 season 标记），
 * 但它会把空白全删掉、还转小写，所以基础名要从原串上裁。
 */
function baseTitleOf(title) {
  const raw = String(title || '').trim();
  if (!raw) return '';
  const parsed = seasonTitle(raw);
  if (!parsed.explicit || parsed.invalid) return raw;
  const stripped = raw
    .replace(/\s*(?:第)?[一二三四五六七八九十百零两\d]+[季部]\s*$/u, '')
    .replace(/\s*[（(]\s*(?:第)?[一二三四五六七八九十百零两\d]+[季部]?\s*[）)]\s*$/u, '')
    .replace(/\s*season\s*\d+\s*$/iu, '')
    // 裁掉季号后可能留下的分隔符：「持械入宋：第三季」→「持械入宋：」
    .replace(/[\s:：·\-—_、,，.。!！?？]+$/u, '')
    .trim();
  return stripped || raw;
}

/** 从剧名解析季号，解析不出来返回 0（表示未知/第一季） */
function seasonNumberOf(title) {
  const parsed = seasonTitle(String(title || ''));
  if (!parsed.explicit || parsed.invalid) return 0;
  const value = Number(parsed.season);
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/**
 * 剧集标题里的集号：第12集 / 12 / EP12
 * 拿不到就返回 0。
 */
function episodeNumberOf(episode) {
  const direct = Number(episode?.vid_index);
  if (Number.isSafeInteger(direct) && direct > 0) return direct;
  const text = String(episode?.title || '');
  const match = text.match(/第\s*([0-9]+)\s*集/) || text.match(/(?:^|[^a-z0-9])ep?\s*([0-9]+)/i);
  if (match) {
    const value = Number(match[1]);
    if (Number.isSafeInteger(value) && value > 0) return value;
  }
  return 0;
}

/**
 * 把一个剧集条目归一化成剧库需要的形状。
 * status: 'downloaded' | 'missing' | 'downloading' | 'pending' | 'failed'
 */
function normalizeEpisode(episode) {
  const status = String(episode?.status || 'missing');
  const downloaded = status === 'completed';
  return {
    vid: episode?.vid || '',
    vid_index: episodeNumberOf(episode),
    title: episode?.title || '',
    status: downloaded ? 'downloaded' : status,
    downloaded,
    fileSize: Number(episode?.fileSize) || 0,
    savePath: episode?.savePath || '',
    fileUrl: episode?.fileUrl || '',
    quality: episode?.actualQuality || '',
    progress: Number(episode?.progress) || 0,
    error: episode?.error || '',
    locked: episode?.locked === true,
  };
}

/**
 * 把一部剧的所有季聚成一组。
 *
 * 输入的 rows 是「每季一条」的扁平列表（每季是独立的 series_id），
 * 这里按 base_title 把同名不同季合并，返回：
 * {
 *   familyKey, title, cover, seasons: [{...row, episodes}], total, downloaded, ...
 * }
 */
function groupIntoFamilies(rows) {
  const families = new Map();
  for (const row of rows) {
    const title = String(row?.title || '').trim() || '未命名短剧';
    const base = baseTitleOf(title) || title;
    const key = base;
    let family = families.get(key);
    if (!family) {
      family = { familyKey: key, title: base, cover: row.cover || '', seasons: [], total: 0, downloaded: 0, bytes: 0, episodes: [] };
      families.set(key, family);
    }
    if (!family.cover && row.cover) family.cover = row.cover;
    const season = {
      // 权威季号（在线分季表给的）优先；从剧名解析的季号次之。
      // 都没有时才按插入顺序兜底——但那样可能与真实季号错位，
      // 所以主进程会在聚合前用在线分季表校准一次。
      index: Number(row.season) > 0
        ? Number(row.season)
        : (family.seasons.length + 1),
      series_id: row.series_id,
      title,
      cover: row.cover || family.cover || '',
      total: Number(row.total) || 0,
      downloaded: Number(row.downloaded) || 0,
      bytes: Number(row.bytes) || 0,
      available: row.available !== false,
      episodes: Array.isArray(row.episodes) ? row.episodes.map(normalizeEpisode) : [],
    };
    season.missing = Math.max(0, season.total - season.downloaded);
    family.seasons.push(season);
    family.total += season.total;
    family.downloaded += season.downloaded;
    family.bytes += season.bytes;
    family.episodes.push(...season.episodes);
  }
  for (const family of families.values()) {
    family.seasons.sort((a, b) => a.index - b.index);
    family.missing = Math.max(0, family.total - family.downloaded);
    // 一集都没下过时，「缺 488 集」是误导——那不是「差几集」，而是「还没开始」。
    family.complete = family.total > 0 && family.missing === 0;
    family.started = family.downloaded > 0;
  }
  return [...families.values()];
}

/**
 * 汇总剧库：输入扁平的季列表，输出按剧分组的卡片墙数据。
 *
 * @param {Array} rows 每季一条：{ series_id, title, cover, season, total, downloaded, bytes, available, episodes }
 */
function buildLibrary(rows) {
  const families = groupIntoFamilies(rows);
  families.sort((a, b) => {
    // 有未下载的排前面（用户通常想补全），其次按体积、剧名
    const aPending = a.missing > 0 ? 0 : 1;
    const bPending = b.missing > 0 ? 0 : 1;
    if (aPending !== bPending) return aPending - bPending;
    if (b.downloaded !== a.downloaded) return b.downloaded - a.downloaded;
    return a.title.localeCompare(b.title, 'zh-Hans-CN');
  });
  return families;
}

module.exports = {
  SEASON_SUFFIX,
  baseTitleOf,
  seasonNumberOf,
  episodeNumberOf,
  normalizeEpisode,
  groupIntoFamilies,
  buildLibrary,
};
