#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
/**
 * 红果协议健康检查。
 *
 * 红果改协议时，坏的可能只是其中一层。本脚本分层探测，直接告诉你哪层挂了、
 * 该找谁、下一步做什么，不用靠猜。
 *
 *   层 1  签名鉴权   ← 归 openhongguo（第三方 SDK）负责
 *   层 2  接口路由   ← 归你的片源包负责（你可以自己改）
 *   层 3  内容加密   ← 归本仓库代码负责
 *   层 4  CDN 分发   ← 归红果的 CDN 负责（不可控）
 *
 * 用法：
 *   node scripts/protocol-health.js                  # 快速检查
 *   node scripts/protocol-health.js --keyword 总裁    # 指定搜索词
 *   node scripts/protocol-health.js --full           # 额外下载真实文件并解密验证
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const axios = require('axios');

const ROOT = path.join(__dirname, '..');
const sourcePack = require('../src/native/source-pack');
const hongguo = require('../src/native/hongguo');
// 修复建议与应用内自检共用一份文案，避免两边说法不一致
const { FIX } = require('../src/native/protocol-check');

const C = {
  reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m',
  green: '\x1b[32m', yellow: '\x1b[33m', red: '\x1b[31m', cyan: '\x1b[36m',
};

const results = [];

function line(text = '') { console.log(text); }
function head(text) { line('\n' + C.bold + text + C.reset); }

function record(layer, ok, detail, advice = '') {
  results.push({ layer, ok, detail, advice });
  const tag = ok === true ? `${C.green}✓ 正常${C.reset}`
    : ok === 'warn' ? `${C.yellow}⚠ 注意${C.reset}`
    : `${C.red}✗ 异常${C.reset}`;
  line(`  ${tag}  ${detail}`);
  if (advice) line(`         ${C.dim}→ ${advice}${C.reset}`);
}

function parseArgs(argv) {
  const args = { keyword: '总裁', full: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--keyword') args.keyword = argv[++i];
    else if (argv[i] === '--full') args.full = true;
  }
  return args;
}

// ---------------------------------------------------------------------------
// 层 2：片源包（路由表）
// ---------------------------------------------------------------------------
async function checkSourcePack() {
  head('层 2 · 接口路由（片源包）');

  const localFile = path.join(ROOT, 'source-packs', 'hongguo-playback.pack.json');
  try {
    const envelope = JSON.parse(fs.readFileSync(localFile, 'utf8'));
    const parsed = sourcePack.parsePack(envelope, 'embedded');
    record(2, true, `内置片源包验签通过，revision=${parsed.revision}，${parsed.policy.routes.length} 条路由`);
  } catch (error) {
    record(2, false, `内置片源包无效：${error.message}`, '运行 node scripts/sign-source-pack.js 重新签发');
  }

  let remoteOk = false;
  for (const url of sourcePack.MIRRORS) {
    const host = (() => { try { return new URL(url).host; } catch { return url; } })();
    try {
      const response = await axios.get(url, {
        timeout: 8000, responseType: 'json', maxContentLength: 256 * 1024,
        maxRedirects: 0, decompress: false,
        headers: { Accept: 'application/json', 'Accept-Encoding': 'identity' },
        validateStatus: status => status === 200,
      });
      const parsed = sourcePack.parsePack(response.data, 'remote');
      record(2, true, `远程片源包可拉取且验签通过（${host}），revision=${parsed.revision}`);
      remoteOk = true;
      break;
    } catch (error) {
      const status = error.response?.status;
      if (status === 404) {
        line(`  ${C.dim}· ${host} 尚未发布（404）—— 推送到仓库后即可生效${C.reset}`);
      } else {
        line(`  ${C.dim}· ${host} 不可用：${String(error.message).slice(0, 70)}${C.reset}`);
      }
    }
  }
  if (!remoteOk) {
    record(2, 'warn', '远程片源包均不可用，程序将使用内置策略', '把签好的 pack.json 推到仓库 main 分支');
  }
  return remoteOk;
}

// ---------------------------------------------------------------------------
// 层 1：签名鉴权（openhongguo SDK）
// ---------------------------------------------------------------------------
async function checkSdk(keyword) {
  head('层 1 · 签名鉴权（openhongguo SDK）');
  const { createClient } = require('openhongguo');
  const out = { client: null, seriesId: '', episodeId: '', playback: null };

  let client;
  try {
    client = await createClient();
    record(1, true, '匿名设备注册成功（x-medusa 签名通过）');
    out.client = client;
  } catch (error) {
    record(1, false, `设备注册失败：${error.code || error.name} ${String(error.message).slice(0, 90)}`,
      '这是签名层的问题，先试 npm update openhongguo；仍不行看 github.com/beilunyang/openhongguo/issues');
    return out;
  }

  try {
    const page = await client.search(keyword);
    record(1, true, `搜索「${keyword}」返回 ${page.items.length} 部`);
    if (!page.items.length) return out;
    out.seriesId = page.items[0].series_id || page.items[0].id;
  } catch (error) {
    const advice = /ANONYMOUS_LIMITED/.test(error.code || '') ? '匿名设备被限流，等 1 分钟再试，不是协议变化'
      : /RATE_LIMITED/.test(error.code || '') ? '请求过于频繁，等一会儿再试'
      : '若持续失败，看 openhongguo 是否有新版';
    record(1, false, `搜索失败：${error.code || error.name} ${String(error.message).slice(0, 90)}`, advice);
    return out;
  }

  try {
    const eps = await client.listEpisodes(out.seriesId);
    record(1, true, `分集列表返回 ${eps.items.length} 集`);
    if (eps.items.length) out.episodeId = eps.items[0].episode_id || eps.items[0].id;
  } catch (error) {
    record(1, false, `分集列表失败：${error.code || error.name} ${String(error.message).slice(0, 90)}`,
      '列表接口变了，优先看 openhongguo 更新');
    return out;
  }

  if (!out.episodeId) return out;
  try {
    out.playback = await client.resolvePlayback(out.episodeId);
    const urls = JSON.stringify(out.playback).match(/https?:\/\/[^"\\ ]+/g) || [];
    record(1, true, `播放模型解析成功，含 ${urls.length} 个地址`);
  } catch (error) {
    record(1, false, `播放模型解析失败：${error.code || error.name} ${String(error.message).slice(0, 90)}`,
      '播放接口变了，优先看 openhongguo 更新');
  }
  return out;
}

// ---------------------------------------------------------------------------
// 层 3：内容加密
// ---------------------------------------------------------------------------
function checkEncryption(playback) {
  head('层 3 · 内容加密');
  if (!playback) {
    record(3, 'warn', '未拿到播放模型，跳过加密检查', '先修好层 1');
    return;
  }
  const ck = playback.contentKey;
  if (!ck) {
    if (playback.contentKeyError) {
      record(3, false, `密钥推导失败：${playback.contentKeyError.code} ${String(playback.contentKeyError.message).slice(0, 80)}`,
        '加密方案可能变了，需要更新 openhongguo 或本仓库解密逻辑');
    } else {
      record(3, true, '该剧未加密（无需解密）');
    }
    return;
  }
  const key = String(ck.key || '');
  if (/^[0-9a-f]{32}$/.test(key)) {
    record(3, true, `内容密钥推导成功（AES-128，version=${ck.version || '未标注'}）`);
  } else {
    record(3, false, `内容密钥格式异常：${key.slice(0, 24)}`, '加密方案可能变了');
  }
}

// ---------------------------------------------------------------------------
// 层 4：CDN 可达性
// ---------------------------------------------------------------------------

/** 从播放模型里挑出第一个可用流（应用里对应 playback.streams[]）。
 *  兼容两种形状：resolvePlayback 的外层结果，或已拆开的内层 playback。 */
function pickStream(playback) {
  const inner = playback?.playback && typeof playback.playback === 'object' ? playback.playback : playback;
  const streams = Array.isArray(inner?.streams) ? inner.streams : [];
  const stream = streams.find(item => item && (item.url || item.backup_url));
  if (!stream) return null;
  return {
    url: stream.url || stream.backup_url,
    backup: stream.backup_url || '',
    definition: stream.definition || '未知',
    codec: stream.codec || '',
    size: Number(stream.size) || 0,
    encryption: stream.encryption || '',
  };
}

/**
 * 取流，复刻应用的 403 重试逻辑（main.js:3279-3283）：
 * 先按默认头请求，遇到 403 就切换 Referer 再试一次。
 */
async function fetchMedia(url, { range } = {}) {
  const baseHeaders = {
    'User-Agent': hongguo.UA,
    'Accept-Encoding': 'identity',
    ...(range ? { Range: range } : {}),
  };
  const attempts = [
    { ...baseHeaders, Referer: hongguo.VIDEO_REFERER },
    { ...baseHeaders },
  ];
  let lastError;
  for (const headers of attempts) {
    try {
      const response = await axios.get(url, {
        timeout: range ? 15000 : 120000,
        responseType: 'arraybuffer',
        maxContentLength: range ? 4 * 1024 * 1024 : 512 * 1024 * 1024,
        headers,
        validateStatus: status => status === 200 || status === 206,
      });
      return { data: Buffer.from(response.data), headers, status: response.status };
    } catch (error) {
      lastError = error;
      if (error.response?.status !== 403) break;
    }
  }
  throw lastError;
}

async function checkCdn(playback) {
  head('层 4 · CDN 分发');
  const stream = pickStream(playback);
  if (!stream) { record(4, 'warn', '播放模型里没有可用的流地址', '先修好层 1'); return null; }

  const host = (() => { try { return new URL(stream.url).host; } catch { return '?'; } })();
  try {
    const got = await fetchMedia(stream.url, { range: 'bytes=0-65535' });
    const usedReferer = 'Referer' in got.headers;
    record(4, true,
      `CDN 可下载（${host} · ${stream.definition}${stream.codec ? ' · ' + stream.codec : ''}，`
      + `取到 ${got.data.length} 字节${usedReferer ? '，带 Referer' : '，需去掉 Referer'}）`);
    return stream;
  } catch (error) {
    const status = error.response?.status;
    record(4, false, `CDN 取流失败：${status ? 'HTTP ' + status : String(error.message).slice(0, 80)}`,
      status === 403 ? '防盗链或链接过期，重新解析一次片源' : 'CDN 侧问题，稍后再试');
    return null;
  }
}

// ---------------------------------------------------------------------------
async function fullDecryptTest(playback, stream) {
  if (!playback) return;
  head('层 3+ · 完整下载并解密验证（--full）');
  const ck = playback.contentKey;
  if (!ck?.key) { record(3, 'warn', '该剧未加密或未拿到密钥，跳过完整验证'); return; }
  if (!stream) { record(3, 'warn', '没有可用流地址，跳过完整验证'); return; }

  try {
    line(`  ${C.dim}下载 ${stream.definition} 整集（约 ${(stream.size / 1048576).toFixed(1)}MB），请稍等…${C.reset}`);
    const got = await fetchMedia(stream.url);
    const raw = got.data;
    const plain = hongguo.decryptMp4Buffer(raw, Buffer.from(ck.key, 'hex'));
    const isMp4 = plain.length > 12 && plain.slice(4, 8).toString('latin1') === 'ftyp';
    if (isMp4) {
      record(3, true,
        `解密成功：${(raw.length / 1048576).toFixed(1)}MB → 合法 MP4`
        + `（${stream.encryption || '未知方案'}）`);
    } else {
      record(3, false, '解密后不是合法 MP4，加密方案可能变了',
        '需要更新本仓库的解密逻辑，改完要重新打包');
    }
  } catch (error) {
    record(3, false, `解密验证失败：${String(error.message).slice(0, 110)}`,
      '若层 4 正常而这里失败，说明加密方案变了');
  }
}

// ---------------------------------------------------------------------------
async function main() {
  const args = parseArgs(process.argv.slice(2));
  line(`${C.bold}红果协议健康检查${C.reset}  ${C.dim}${new Date().toLocaleString('zh-CN')}${C.reset}`);
  line(`${C.dim}关键字：${args.keyword}${C.reset}`);

  await checkSourcePack();
  const sdk = await checkSdk(args.keyword);
  checkEncryption(sdk.playback);
  const stream = await checkCdn(sdk.playback);
  if (args.full) await fullDecryptTest(sdk.playback, stream);

  head('结论');
  const broken = results.filter(r => r.ok === false);
  const warnings = results.filter(r => r.ok === 'warn');
  if (!broken.length) {
    line(`  ${C.green}核心链路全部正常${C.reset} —— 签名、路由、加密都没问题，可以正常下载。`);
    if (warnings.length) {
      line(`  ${C.yellow}另有 ${warnings.length} 项提醒${C.reset}（不影响下载）：`);
      for (const item of warnings) {
        line(`  · 层 ${item.layer}：${item.detail}`);
        if (item.advice) line(`    ${C.dim}${item.advice}${C.reset}`);
      }
    }
  } else {
    const layers = [...new Set(broken.map(r => r.layer))].sort();
    line(`  ${C.red}异常层：${layers.map(n => '层 ' + n).join('、')}${C.reset}`);
    for (const item of broken) {
      line(`  · 层 ${item.layer}：${item.detail}`);
      if (item.advice) line(`    ${C.cyan}${item.advice}${C.reset}`);
    }
    line('');
    line(`  ${C.dim}层 1 坏了 → ${FIX[1]}${C.reset}`);
    line(`  层 2 坏了 → ${FIX[2]}`);
    line(`  层 3 坏了 → ${FIX[3]}${C.reset}`);
    line(`  层 4 坏了 → ${FIX[4]}${C.reset}`);
  }
  process.exit(broken.length ? 1 : 0);
}

main().catch(error => {
  console.error('\n检查脚本自身出错：' + (error?.stack || error));
  process.exit(2);
});
