'use strict';
// SPDX-License-Identifier: GPL-3.0-only
/**
 * 协议自检（应用内 + 命令行共用）。
 *
 * 红果改协议时，坏的可能只是其中一层。这里分层探测，直接给出「哪层坏了 / 该做什么」，
 * 不需要用户去读日志或猜。
 *
 *   层 1  签名鉴权   ← 归 openhongguo（第三方 SDK）负责，改代码没用，等 SDK 更新
 *   层 2  接口路由   ← 归本项目的片源包负责，改路由表 + 重新签名即可，无需重新打包
 *   层 3  内容加密   ← 归本仓库代码负责，需要改代码并重新打包
 *   层 4  CDN 分发   ← 归红果 CDN 负责，通常等待或换片源即可
 *
 * 返回结构固定为 { ok, layers: [{ layer, name, status, detail, fix }], summary, advice }，
 * 界面和 CLI 都只消费这个结构，避免两边判断逻辑分叉。
 */

const FIX = {
  1: '这一层由 openhongguo（第三方 SDK）负责，改本项目代码没有用。先试 npm update openhongguo，仍不行就看 github.com/beilunyang/openhongguo/issues',
  2: '这一层归本项目的片源包管：改 source-packs/policy.json 里的接口地址，再运行 node scripts/sign-source-pack.js 重签，推到仓库即可让所有已装用户自动生效（不用重新打包）',
  3: '这一层归本仓库代码管：需要改解密/播放逻辑并重新打包发版，这是唯一必须发新版的层',
  4: '这一层归红果 CDN 管，通常是链接过期或防盗链：重新解析一次片源即可，持续失败多半是 CDN 侧问题',
};

const LAYER_NAMES = {
  1: '签名鉴权',
  2: '接口路由',
  3: '内容加密',
  4: 'CDN 分发',
};

// 与 scripts/protocol-health.js 保持一致的取流头（应用内 403 重试也走这套）
const UA = 'com.phoenix.read/71532 (Linux; U; Android 9; SM-N9860; Build/PQ3A.190705.10241111;tt-ok/3.12.13.20)';
const VIDEO_REFERER = 'https://novelquickapp.com/';

/** 从播放模型里挑出第一个可用流，兼容外层包一层 playback 的两种形状 */
function pickStreamUrl(playback) {
  const inner = playback?.playback && typeof playback.playback === 'object' ? playback.playback : playback;
  const streams = Array.isArray(inner?.streams) ? inner.streams : [];
  const stream = streams.find(item => item && (item.url || item.backup_url));
  return stream ? (stream.url || stream.backup_url) : '';
}

function entry(layer, status, detail, fix) {
  return {
    layer,
    name: LAYER_NAMES[layer],
    status,               // 'ok' | 'warn' | 'fail' | 'skip'
    detail: String(detail ?? ''),
    fix: fix === false ? '' : (fix || FIX[layer] || ''),
  };
}

/**
 * @param {object} deps
 * @param {object} deps.sourcePack       src/native/source-pack 模块或服务包装
 * @param {function} deps.loadSdk        () => Promise<{createClient}>
 * @param {object} [deps.axios]          axios 实例（可注入以便测试）
 * @param {string} [deps.keyword]        测试用搜索词
 * @param {function} [deps.now]          () => number
 */
async function runProtocolCheck(deps) {
  const {
    sourcePack, loadSdk, axios, keyword = '总裁', now = Date.now,
  } = deps || {};
  const layers = [];
  const startedAt = now();

  // ── 层 2：片源包（先查，因为它是唯一用户自己能改的层）
  let pack = null;
  try {
    const hasStatus = sourcePack && typeof sourcePack.status === 'function';
    const hasPolicy = sourcePack && typeof sourcePack.activePolicy === 'function';
    if (!hasStatus && !hasPolicy) {
      layers.push(entry(2, 'skip', '片源包服务未加载', false));
    } else {
      const status = hasStatus ? sourcePack.status() : null;
      pack = status;
      const policy = hasPolicy ? sourcePack.activePolicy() : null;
      const routes = policy?.routes?.length ?? 0;
      const enabled = status?.enabled !== false;
      const source = status?.source === 'remote' ? '在线更新包' : '内置稳定包';
      if (!enabled) {
        layers.push(entry(2, 'warn', `片源包已被关闭，当前使用内置默认路由${routes ? `（${routes} 条）` : ''}`));
      } else {
        layers.push(entry(2, 'ok', `${source} revision=${status?.revision ?? 0}，${routes} 条路由`));
      }
    }
  } catch (error) {
    layers.push(entry(2, 'fail', `片源包读取失败：${String(error?.message || error).slice(0, 90)}`));
  }

  // ── 层 1：签名鉴权 + 拿到播放模型
  let client = null;
  let playback = null;
  let probeSeries = '';
  try {
    if (typeof loadSdk !== 'function') {
      layers.push(entry(1, 'skip', 'SDK 加载器未提供', false));
    } else {
      const sdk = await loadSdk();
      client = await sdk.createClient();
      layers.push(entry(1, 'ok', '匿名设备注册成功（签名通过）'));

      const page = await client.search(keyword);
      const count = page?.items?.length ?? 0;
      if (!count) {
        layers.push(entry(1, 'warn', `搜索「${keyword}」没有结果，换一个搜索词再试`));
      } else {
        probeSeries = page.items[0].series_id || page.items[0].id;
        const episodes = await client.listEpisodes(probeSeries);
        const episodeId = episodes?.items?.[0]?.episode_id || episodes?.items?.[0]?.id;
        layers.push(entry(1, 'ok', `搜索「${keyword}」${count} 部，首部返回 ${episodes?.items?.length ?? 0} 集`));
        if (episodeId) {
          playback = await client.resolvePlayback(String(episodeId));
          const urls = String(JSON.stringify(playback) || '').match(/https?:\/\/[^"\\ ]+/g) || [];
          layers.push(entry(1, 'ok', `播放模型解析成功，含 ${urls.length} 个地址`));
        } else {
          layers.push(entry(1, 'warn', '没有拿到分集 ID，跳过播放模型解析'));
        }
      }
    }
  } catch (error) {
    const code = error?.code || error?.name || '';
    const message = String(error?.message || error).slice(0, 90);
    const rateLimited = /ANONYMOUS_LIMITED|RATE_LIMITED|LIMITED/.test(code + message);
    layers.push(entry(1, rateLimited ? 'warn' : 'fail',
      rateLimited ? `匿名设备被限流（${code || 'LIMITED'}），等一分钟再试，不是协议变化`
        : `签名/鉴权失败：${code} ${message}`));
  }

  // ── 层 3：内容加密（只验证密钥格式，不下载整集）
  if (!playback) {
    layers.push(entry(3, 'skip', '没有播放模型，无法验证解密', false));
  } else {
    const ck = playback?.contentKey ?? playback?.playback?.contentKey;
    const key = String(ck?.key || '');
    const keyError = playback?.contentKeyError || playback?.playback?.contentKeyError;
    if (ck && /^[0-9a-f]{32}$/i.test(key)) {
      layers.push(entry(3, 'ok', `内容密钥推导成功（AES-128，version=${ck.version || '未标注'}）`, false));
    } else if (ck) {
      layers.push(entry(3, 'fail', `内容密钥格式异常：${key.slice(0, 32) || '(空)'}`));
    } else if (keyError) {
      layers.push(entry(3, 'fail', `密钥推导失败：${keyError.code || ''} ${String(keyError.message || '').slice(0, 80)}`));
    } else {
      layers.push(entry(3, 'ok', '该剧未加密（无需解密）', false));
    }
  }

  // ── 层 4：CDN 分发（只取前 64KB 验证可达，不下载整集）
  const firstUrl = pickStreamUrl(playback);
  if (!firstUrl) {
    layers.push(entry(4, 'skip', '播放模型里没有可用的流地址', false));
  } else if (!axios) {
    layers.push(entry(4, 'skip', 'HTTP 客户端未提供', false));
  } else {
    const host = (() => { try { return new URL(firstUrl).host; } catch { return '未知主机'; } })();
    const baseHeaders = { 'User-Agent': UA, 'Accept-Encoding': 'identity', Range: 'bytes=0-65535' };
    const attempts = [
      { ...baseHeaders, Referer: VIDEO_REFERER },
      { ...baseHeaders },
    ];
    let result = null;
    let lastError = null;
    for (const headers of attempts) {
      try {
        const response = await axios.get(firstUrl, {
          timeout: 15000, responseType: 'arraybuffer', maxContentLength: 4 * 1024 * 1024,
          headers, validateStatus: status => status === 200 || status === 206,
        });
        result = { bytes: response.data?.byteLength ?? response.data?.length ?? 0, referer: 'Referer' in headers };
        break;
      } catch (error) {
        lastError = error;
        if (error?.response?.status !== 403) break;
      }
    }
    if (result) {
      layers.push(entry(4, 'ok', `CDN 可下载（${host}），取到 ${result.bytes} 字节${result.referer ? '，带 Referer' : '，需去掉 Referer'}`));
    } else {
      const status = lastError?.response?.status;
      layers.push(entry(4, 'fail', `CDN 取流失败：${status ? 'HTTP ' + status : String(lastError?.message || lastError).slice(0, 70)}`));
    }
  }

  const failed = layers.filter(item => item.status === 'fail');
  const warned = layers.filter(item => item.status === 'warn');
  const passed = layers.filter(item => item.status === 'ok');
  const brokenLayers = [...new Set(failed.map(item => item.layer))].sort();

  let summary;
  let summaryKey;
  let summaryParams = {};
  if (!failed.length && !passed.length) {
    summaryKey = 'inconclusive';
    summary = '没有执行有效检查（环境不完整），结果不可信';
  } else if (!failed.length) {
    if (warned.length) {
      summaryKey = 'okWithWarnings';
      summaryParams = { '0': warned.length };
      summary = `核心链路正常，另有 ${warned.length} 项提醒（不影响下载）`;
    } else {
      summaryKey = 'allOk';
      summary = '核心链路全部正常，可以正常下载和在线播放';
    }
  } else if (brokenLayers.length === 1) {
    summaryKey = 'singleLayerFailed';
    summaryParams = { '0': brokenLayers[0], '1': LAYER_NAMES[brokenLayers[0]] };
    summary = `层 ${brokenLayers[0]}（${LAYER_NAMES[brokenLayers[0]]}）有问题`;
  } else {
    summaryKey = 'multiLayerFailed';
    summaryParams = { '0': brokenLayers.join('、') };
    summary = `${brokenLayers.map(n => '层 ' + n).join('、')} 有问题`;
  }

  // 只有「用户自己能修」的层才给一键动作提示
  const actions = [];
  if (brokenLayers.includes(2)) actions.push({ id: 'check-source-pack', label: '重新拉取片源包' });
  if (brokenLayers.includes(2) && pack?.canRollback) actions.push({ id: 'rollback-source-pack', label: '回滚上一版片源包' });
  if (brokenLayers.includes(1)) actions.push({ id: 'copy-sdk-advice', label: '查看 SDK 更新方法' });

  return {
    ok: failed.length === 0 && passed.length > 0,
    inconclusive: failed.length === 0 && passed.length === 0,
    layers,
    summary,
    summaryKey,
    summaryParams,
    advice: failed.map(item => ({ layer: item.layer, name: item.name, fix: item.fix })),
    actions,
    keyword,
    probeSeries,
    durationMs: now() - startedAt,
    checkedAt: new Date(startedAt).toISOString(),
  };
}

module.exports = { runProtocolCheck, LAYER_NAMES, FIX };
