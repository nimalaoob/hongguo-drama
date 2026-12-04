// SPDX-License-Identifier: GPL-3.0-only
'use strict';

/**
 * 下载文件名生成。
 *
 * 默认模板「剧名S季E集数」产出 `持械入宋S01E010.mp4`；
 * 老模板「剧名 集数」仍然支持，产出 `持械入宋 010.mp4`。
 * 独立成模块是为了能脱离 electron 单测（scripts/check-episode-filename.cjs）。
 */

const { seasonTitle } = require('./watch-history');

/**
 * 把「凡人百世书第七季」拆成 { base: '凡人百世书', season: 7 }。
 * 季号判定复用 watch-history.seasonTitle，但基础剧名从原串上裁——
 * 那个函数会转小写做去重比较，拿来当文件名会把英文剧名改坏。
 */
function seasonParts(title) {
  const raw = String(title || '').trim();
  const parsed = seasonTitle(raw);
  if (!parsed.explicit || parsed.invalid) return { base: raw, season: parsed.season || 1 };
  const stripped = raw
    .replace(/\s*(?:第)?[一二三四五六七八九十百零两\d]+[季部]\s*$/u, '')
    .replace(/\s*[（(]\s*(?:第)?[一二三四五六七八九十百零两\d]+[季部]?\s*[）)]\s*$/u, '')
    .replace(/\s*season\s*\d+\s*$/iu, '')
    .trim();
  return { base: stripped || raw, season: parsed.season };
}

// 按命名模板渲染文件名，返回 名称(不含扩展名) 或 null
// 可用变量：剧名/季/集数/标题（或 series_title/season/vid_index/ep_title）
function renderName(format, seriesTitle, vidIndex, epTitle, season) {
  const fmt = String(format || '').trim();
  if (!fmt) return null;
  const seasonNumber = Number(season) > 0 ? Number(season) : 1;
  const vars = {
    'series_title': String(seriesTitle || '').trim(),
    'season': String(seasonNumber).padStart(2, '0'),
    'vid_index': String(vidIndex).padStart(3, '0'),
    'ep_title': String(epTitle || '').trim(),
  };
  const zhMap = {
    '剧名': 'series_title',
    '季': 'season',
    '集数': 'vid_index',
    '标题': 'ep_title',
  };
  // 单次替换：中文变量与英文标识符一起扫。分两趟做的话，第一趟塞进去的剧名
  // 会被第二趟当成模板再替换一次（剧名里含「剧名」「季」就会串味）。
  let name = fmt.replace(/剧名|季|集数|标题|([A-Za-z]+(?:_[A-Za-z]+)*)/g, (token, ascii) => {
    const key = ascii ? (vars[ascii] !== undefined ? ascii : null) : zhMap[token];
    return key && vars[key] !== undefined ? (vars[key] || '') : token;
  });
  name = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim();
  return name || null;
}

// 模板里带季时用剥掉季号的剧名，避免出现「凡人百世书第七季S07E010」
//
// 季号优先级：episode.season（调用方明确指定的那一季，来自分季切换）
//           > 剧名里解析出的季号（老数据、搜索兜底）
//           > 1
// 分季切换会把选中季的集列表灌进 episode.season，这里必须以它为准，
// 否则点 S3 下下来的文件还是会被写成 S01。
function uniqueEpisodeFilename(settings, title, episode) {
  const index = String(episode.vid_index).padStart(3, '0');
  const format = settings?.name_format || '';
  const { base, season } = seasonParts(title);
  const explicitSeason = Number(episode.season);
  const resolvedSeason = explicitSeason > 0 ? explicitSeason : season;
  const usesSeason = /季|season/i.test(format);
  const displayTitle = usesSeason ? base : title;
  const rendered = renderName(format, displayTitle, episode.vid_index, episode.title, resolvedSeason) || displayTitle;
  const hasEpisodeToken = /集数|vid_index|季|season/i.test(format);
  return `${rendered}${hasEpisodeToken ? '' : `_第${index}集`}.mp4`;
}

module.exports = { seasonParts, renderName, uniqueEpisodeFilename };
