// SPDX-License-Identifier: GPL-3.0-only
import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { t, useLanguage } from '../i18n';
import { Play, Download, Check, ChevronRight, RefreshCw, Search, X, Folder } from './icons';
import './LocalLibrary.css';

/**
 * 本地剧库：把已下载到本机的短剧做成海报卡片墙。
 *
 * - 卡片墙：封面、剧名、已下载/总集数、占用体积
 * - 详情页：季标签（S1/S2/S3…）、分集网格、缺失集单独下载、内嵌播放
 *
 * 数据来自主进程的 get-local-library（剧→季→集聚合），
 * 详情用 get-local-library-detail（含可播放的 fileUrl）。
 */

const QUALITY_OPTIONS = [
  { value: 'auto', label: '自动' },
  { value: '1080p', label: '1080P' },
  { value: '720p', label: '720P' },
];

const FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'incomplete', label: '未下完' },
  { id: 'complete', label: '已下完' },
  { id: 'untouched', label: '未下载' },
];

const SORTS = [
  { id: 'recent', label: '默认排序' },
  { id: 'name', label: '按剧名' },
  { id: 'size', label: '按体积' },
];

/** 体积格式化：字节 → 人类可读 */
function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit++; }
  return `${size >= 100 || unit === 0 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
}

/** 集数状态 → 展示文案 */
function statusLabel(episode) {
  if (episode.downloaded) return '已下载';
  if (episode.status === 'downloading') return `下载中 ${episode.progress || 0}%`;
  if (episode.status === 'pending') return '排队中';
  if (episode.status === 'failed') return '下载失败';
  if (episode.locked) return '锁定';
  return '未下载';
}

/** 封面占位：没有封面或加载失败时显示首字 */
function Poster({ src, alt, children }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return <div className="local-library-poster-fallback" aria-hidden="true">{children}</div>;
  }
  return <img src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} />;
}

/**
 * 播放器标题：只显示一次集号。
 * 在线分集标题本身就是「第 1 集」，直接拼接会变成「第 1 集 · 第 1 集」。
 */
function playingLabel(episode) {
  const label = t('第 {0} 集', [String(episode?.vid_index || 0)]);
  const title = String(episode?.title || '').trim();
  if (!title) return label;
  // 标题已含集号（或就是纯数字）时不再重复
  if (/第\s*\d+\s*集/.test(title) || /^\d+$/.test(title)) return label;
  return `${label} · ${title}`;
}

// ───────────────────────── 卡片墙 ─────────────────────────

function LibraryGrid({ families, onOpen }) {
  if (!families.length) {
    return (
      <div className="local-library-empty">
        <Folder size={38} />
        <p>{t('还没有下载任何短剧')}</p>
        <span>{t('到「搜索与下载」下载几集，这里就会有你的剧库。')}</span>
      </div>
    );
  }
  return (
    <div className="local-library-grid">
      {families.map(family => {
        const percent = family.total > 0 ? Math.round((family.downloaded / family.total) * 100) : 0;
        const seasonCount = family.seasons.length;
        return (
          <button
            key={family.familyKey}
            type="button"
            className="local-library-card"
            onClick={() => onOpen(family)}
          >
            <div className="local-library-cover">
              <Poster src={family.cover} alt={family.title}>{family.title.slice(0, 1)}</Poster>
              {family.downloaded === 0 && family.total > 0 && (
                <span className="local-library-badge local-library-badge-untouched">{t('未下载')}</span>
              )}
              {family.started && family.missing > 0 && (
                <span className="local-library-badge local-library-badge-pending">{t('缺 {0} 集', [String(family.missing)])}</span>
              )}
              {family.complete && (
                <span className="local-library-badge local-library-badge-done">{t('已下完')}</span>
              )}
              <span className="local-library-hover">
                <span className="local-library-hover-play"><Play size={13} />{t('查看剧集')}</span>
              </span>
            </div>
            <div className="local-library-card-title">{family.title}</div>
            <div className="local-library-card-meta">
              <span>{family.downloaded}/{family.total} {t('集')}</span>
              {formatBytes(family.bytes) && <span>{formatBytes(family.bytes)}</span>}
              {seasonCount > 1 && <span className="local-library-card-seasons">{t('{0} 季', [String(seasonCount)])}</span>}
            </div>
            <div className="local-library-progress" title={`${family.downloaded}/${family.total}`}>
              <span style={{ width: `${percent}%` }} />
            </div>
          </button>
        );
      })}
    </div>
  );
}

// ───────────────────────── 详情页 ─────────────────────────

function EpisodeGrid({ episodes, selected, onToggle, onPlay }) {
  return (
    <div className="local-library-episodes">
      {episodes.map(episode => {
        const isSelected = selected.has(episode.vid_index);
        const playable = episode.downloaded && episode.fileUrl;
        const classes = [
          'local-library-ep',
          episode.downloaded ? 'is-downloaded' : 'is-missing',
          episode.status === 'downloading' ? 'is-downloading' : '',
          episode.status === 'failed' ? 'is-failed' : '',
          isSelected ? 'is-selected' : '',
        ].filter(Boolean).join(' ');
        return (
          <button
            key={`${episode.series_id || ''}-${episode.vid_index}-${episode.vid}`}
            type="button"
            className={classes}
            title={`${t('第 {0} 集', [String(episode.vid_index)])} · ${statusLabel(episode)}${episode.fileSize ? ` · ${formatBytes(episode.fileSize)}` : ''}`}
            onClick={() => (playable ? onPlay(episode) : onToggle(episode))}
          >
            <span className="local-library-ep-num">{episode.vid_index}</span>
            {episode.downloaded && <Check size={12} className="local-library-ep-check" />}
            {episode.status === 'downloading' && (
              <span className="local-library-ep-progress" style={{ height: `${Math.max(6, episode.progress || 0)}%` }} />
            )}
          </button>
        );
      })}
    </div>
  );
}

function LocalLibraryDetail({ family, onBack, onNotice }) {
  const [seasons, setSeasons] = useState(family.seasons || []);
  const [activeSeason, setActiveSeason] = useState(String(family.seasons?.[0]?.series_id || ''));
  const [episodes, setEpisodes] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(new Set());
  const [quality, setQuality] = useState('auto');
  const [downloading, setDownloading] = useState(false);
  const [playing, setPlaying] = useState(null);
  const request = useRef(0);

  const season = seasons.find(item => String(item.series_id) === String(activeSeason)) || seasons[0];

  const loadDetail = useCallback(async (seriesId, seasonIndex) => {
    if (!seriesId) return;
    const version = ++request.current;
    setLoading(true);
    setError('');
    try {
      const result = await window.electronAPI.getLocalLibraryDetail(seriesId, { season: seasonIndex || 0 });
      if (version !== request.current) return;
      if (!result?.success) throw new Error(result?.error || '读取剧集失败');
      setEpisodes(result.data?.episodes || []);
      setSelected(new Set());
      setPlaying(null);
    } catch (err) {
      if (version === request.current) setError(err.message || '读取剧集失败');
    } finally {
      if (version === request.current) setLoading(false);
    }
  }, []);

  useEffect(() => { loadDetail(activeSeason, season?.index); }, [activeSeason, season?.index, loadDetail]);

  // 在线季列表（可能有未上线的季，显示 SOON）
  // 在线返回的 index→series_id 映射是权威的：本地档案的季号是从剧名解析的，
  // 遇到「第二季」缺失或改名时会错位，必须以在线列表为准重建。
  useEffect(() => {
    let cancelled = false;
    const first = family.seasons?.[0]?.series_id;
    if (!first) return undefined;
    (async () => {
      try {
        const result = await window.electronAPI.seriesSeasons(first);
        if (cancelled || !result?.success || !Array.isArray(result.seasons)) return;
        const online = result.seasons
          .filter(row => row && row.series_id)
          .map(row => ({
            index: Number(row.index) || 0,
            series_id: String(row.series_id),
            title: row.title || '',
            available: row.available !== false,
            episode_count: Number(row.episode_count) || 0,
          }));
        if (!online.length) return;
        // 本地已下载的集数/体积挂在它自己的 series_id 上，用 series_id 对齐即可
        const localById = new Map(family.seasons.map(item => [String(item.series_id), item]));
        setSeasons(online.map(row => {
          const local = localById.get(row.series_id);
          return {
            ...row,
            downloaded: local?.downloaded || 0,
            bytes: local?.bytes || 0,
            total: local?.total || row.episode_count || 0,
            hasLocal: !!local,
          };
        }));
        // 当前选中的季若已下线，回退到第一个可用季
        setActiveSeason(current => {
          const stillThere = online.some(row => String(row.series_id) === String(current));
          return stillThere ? current : String(online[0].series_id);
        });
      } catch (_) { /* 季信息不可用时退回本机档案 */ }
    })();
    return () => { cancelled = true; };
  }, [family]);

  const toggleEpisode = episode => {
    setSelected(current => {
      const next = new Set(current);
      if (next.has(episode.vid_index)) next.delete(episode.vid_index);
      else next.add(episode.vid_index);
      return next;
    });
  };

  const downloadSelected = async () => {
    const targets = episodes.filter(ep => selected.has(ep.vid_index) && !ep.downloaded);
    if (!targets.length || !season) return;
    setDownloading(true);
    try {
      let ok = 0;
      const failures = [];
      for (const episode of targets) {
        try {
          const result = await window.electronAPI.downloadSingleEpisode(
            season.series_id, episode.vid_index, quality);
          if (result?.success) ok++;
          else failures.push(result?.error || `第${episode.vid_index}集`);
        } catch (err) {
          failures.push(`第${episode.vid_index}集`);
        }
      }
      setSelected(new Set());
      if (ok) onNotice?.(t('已加入下载队列 {0} 集', [String(ok)]), 'success');
      if (failures.length) onNotice?.(failures.join('、'), 'error');
      await loadDetail(season.series_id, season.index);
    } catch (err) {
      onNotice?.(err.message || '下载失败', 'error');
    } finally {
      setDownloading(false);
    }
  };

  const downloadAllMissing = async () => {
    const targets = episodes.filter(ep => !ep.downloaded);
    if (!targets.length || !season) return;
    setDownloading(true);
    try {
      let ok = 0;
      for (const episode of targets) {
        try {
          const result = await window.electronAPI.downloadSingleEpisode(
            season.series_id, episode.vid_index, quality);
          if (result?.success) ok++;
        } catch (_) { /* 单集失败不中断整批 */ }
      }
      if (ok) onNotice?.(t('已加入下载队列 {0} 集', [String(ok)]), 'success');
      await loadDetail(season.series_id, season.index);
    } catch (err) {
      onNotice?.(err.message || '下载失败', 'error');
    } finally {
      setDownloading(false);
    }
  };

  const downloadedCount = episodes.filter(ep => ep.downloaded).length;
  const missingCount = episodes.length - downloadedCount;

  return (
    <div className="local-library-detail">
      <div className="local-library-detail-head">
        <button type="button" className="btn btn-outline btn-sm" onClick={onBack}>
          <ChevronRight size={14} className="local-library-back-icon" />{t('返回剧库')}
        </button>
        <div className="local-library-detail-title">
          <h2>{family.title}</h2>
          <span className="local-library-detail-meta">
            {downloadedCount}/{episodes.length} {t('集')}
            {missingCount > 0 && ` · ${t('缺 {0} 集', [String(missingCount)])}`}
            {formatBytes(family.bytes) && ` · ${formatBytes(family.bytes)}`}
          </span>
        </div>
      </div>

      {seasons.length > 1 && (
        <div className="local-library-season-switch" role="tablist" aria-label={t('分季切换')}>
          {seasons.map(row => {
            const current = String(row.series_id) === String(activeSeason);
            const available = row.available !== false;
            return (
              <button
                key={row.series_id}
                type="button"
                role="tab"
                aria-selected={current}
                className={`local-library-season-tab ${current ? 'active' : ''} ${available ? '' : 'soon'}`}
                disabled={current || !available}
                title={available
                  ? (row.title || `S${row.index}`)
                  : `${row.title || `S${row.index}`} · ${t('即将上线')}`}
                onClick={() => setActiveSeason(String(row.series_id))}
              >
                <span>S{row.index}</span>
                {!available && <span className="local-library-season-note">SOON</span>}
              </button>
            );
          })}
        </div>
      )}

      {error && <p className="local-library-error">{error}</p>}

      <div className="local-library-toolbar">
        <label className="local-library-quality">
          <span>{t('分辨率')}</span>
          <select value={quality} onChange={event => setQuality(event.target.value)} disabled={downloading}>
            {QUALITY_OPTIONS.map(option => (
              <option key={option.value} value={option.value}>{t(option.label)}</option>
            ))}
          </select>
        </label>
        <div className="local-library-toolbar-actions">
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={!missingCount || downloading}
            onClick={downloadAllMissing}
          >
            {downloading ? <RefreshCw size={13} className="spin" /> : <Download size={13} />}
            {t('下载缺失的 {0} 集', [String(missingCount)])}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={!selected.size || downloading}
            onClick={downloadSelected}
          >
            <Download size={13} />
            {t('下载选中的 {0} 集', [String(selected.size)])}
          </button>
        </div>
      </div>

      {loading && <p className="local-library-loading">{t('正在读取剧集…')}</p>}

      {playing && (
        <div className="local-library-player">
          <video
            src={playing.fileUrl}
            controls
            autoPlay
            poster={family.cover || undefined}
            onError={() => onNotice?.(t('播放失败，文件可能已损坏'), 'error')}
          />
          <div className="local-library-player-bar">
            <span>{playingLabel(playing)}</span>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setPlaying(null)}>
              <X size={13} />{t('关闭')}
            </button>
          </div>
        </div>
      )}

      {episodes.length > 0 && (
        <>
          <p className="local-library-hint">
            {t('点击已下载的集数直接播放，点击未下载的集数选中后可批量下载。')}
          </p>
          <EpisodeGrid
            episodes={episodes}
            selected={selected}
            onToggle={toggleEpisode}
            onPlay={setPlaying}
          />
        </>
      )}
    </div>
  );
}

// ───────────────────────── 页面 ─────────────────────────

export default function LocalLibrary({ active = true, onNavigate }) {
  useLanguage();
  const [families, setFamilies] = useState([]);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('recent');
  const [openFamily, setOpenFamily] = useState(null);
  const [notice, setNotice] = useState(null);
  const request = useRef(0);

  const load = useCallback(async () => {
    const version = ++request.current;
    setLoading(true);
    setError('');
    try {
      const result = await window.electronAPI.getLocalLibrary();
      if (version !== request.current) return;
      if (!result?.success) throw new Error(result?.error || '读取剧库失败');
      setFamilies(result.families || []);
      setStats(result.stats || null);
    } catch (err) {
      if (version !== request.current) return;
      setError(err.message || '读取剧库失败');
    } finally {
      if (version === request.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!active) return undefined;
    load();
    return () => { request.current++; };
  }, [active, load]);

  // 下载完成后剧库状态会变，收到队列事件就刷新
  useEffect(() => {
    if (!active) return undefined;
    const off = window.electronAPI.onDownloadQueueChanged?.(() => { if (active) load(); });
    return () => { if (typeof off === 'function') off(); };
  }, [active, load]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  const visible = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    let list = families.filter(family => {
      if (filter === 'incomplete' && !(family.started && family.missing > 0)) return false;
      if (filter === 'complete' && !family.complete) return false;
      if (filter === 'untouched' && family.downloaded > 0) return false;
      if (!keyword) return true;
      return family.title.toLowerCase().includes(keyword)
        || family.seasons.some(season => String(season.title || '').toLowerCase().includes(keyword));
    });
    list = [...list];
    if (sort === 'name') list.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN'));
    else if (sort === 'size') list.sort((a, b) => b.bytes - a.bytes);
    else list.sort((a, b) => {
      // 「下了一部分还没下完」的排最前，其次是已下完的，最后是完全没动的
      const rank = family => (family.started && family.missing > 0 ? 0 : family.complete ? 1 : 2);
      const diff = rank(a) - rank(b);
      if (diff) return diff;
      if (b.downloaded !== a.downloaded) return b.downloaded - a.downloaded;
      return a.title.localeCompare(b.title, 'zh-Hans-CN');
    });
    return list;
  }, [families, query, filter, sort]);

  if (openFamily) {
    return (
      <div className="local-library-container">
        {notice && <div className={`local-library-notice ${notice.kind}`}>{notice.text}</div>}
        <LocalLibraryDetail
          family={openFamily}
          onBack={() => { setOpenFamily(null); load(); }}
          onNotice={(text, kind) => setNotice({ text, kind })}
        />
      </div>
    );
  }

  return (
    <div className="local-library-container">
      <header className="local-library-header">
        <div className="local-library-heading">
          <h1>{t('本地剧库')}</h1>
          {stats && (
            <span className="local-library-stat">
              {stats.dramas} {t('部剧')} · {stats.downloadedEpisodes}/{stats.totalEpisodes} {t('集')}
              {formatBytes(stats.totalBytes) && ` · ${formatBytes(stats.totalBytes)}`}
            </span>
          )}
        </div>
        <div className="local-library-tools">
          <div className="local-library-search">
            <Search size={14} />
            <input
              type="search"
              value={query}
              placeholder={t('搜索剧名')}
              onChange={event => setQuery(event.target.value)}
            />
          </div>
          <select value={filter} onChange={event => setFilter(event.target.value)} aria-label={t('筛选')}>
            {FILTERS.map(item => <option key={item.id} value={item.id}>{t(item.label)}</option>)}
          </select>
          <select value={sort} onChange={event => setSort(event.target.value)} aria-label={t('排序')}>
            {SORTS.map(item => <option key={item.id} value={item.id}>{t(item.label)}</option>)}
          </select>
          <button type="button" className="btn btn-outline btn-sm" onClick={load} disabled={loading}>
            <RefreshCw size={13} className={loading ? 'spin' : ''} />
            {t('刷新')}
          </button>
        </div>
      </header>

      {notice && <div className={`local-library-notice ${notice.kind}`}>{notice.text}</div>}
      {error && <p className="local-library-error">{error}</p>}

      {loading && !families.length && <p className="local-library-loading">{t('正在读取剧库…')}</p>}

      {!loading && !families.length && !error && (
        <div className="local-library-empty">
          <Folder size={38} />
          <p>{t('还没有下载任何短剧')}</p>
          <span>{t('到「搜索与下载」下载几集，这里就会有你的剧库。')}</span>
        </div>
      )}

      {families.length > 0 && <LibraryGrid families={visible} onOpen={setOpenFamily} />}

      {families.length > 0 && !visible.length && (
        <p className="local-library-empty-text">{t('没有符合条件的剧')}</p>
      )}
    </div>
  );
}
