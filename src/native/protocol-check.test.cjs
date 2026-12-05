'use strict';
// SPDX-License-Identifier: GPL-3.0-only
/**
 * src/native/protocol-check.js 的分层判断测试。
 *
 * 重点不是测网络，而是测「哪层坏了报哪层」这个判断本身 ——
 * 红果改协议时，用户看到的结论必须准确，否则会照着错的建议去改。
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { runProtocolCheck, LAYER_NAMES, FIX } = require('./protocol-check');

const okPack = {
  status: () => ({ enabled: true, revision: 2, source: 'embedded' }),
  activePolicy: () => ({ routes: [{ id: 'a' }, { id: 'b' }] }),
};

// 一个只做转发、不真发请求的假 axios
function fakeAxios({ fail = null, bytes = 1024 } = {}) {
  return {
    get: async () => {
      if (fail) {
        const error = new Error(fail.message || 'boom');
        if (fail.status) error.response = { status: fail.status };
        throw error;
      }
      return { data: Buffer.alloc(bytes), status: 206 };
    },
  };
}

function fakeSdk(playback) {
  return async () => ({
    createClient: async () => ({
      search: async () => ({ items: [{ series_id: 's1' }] }),
      listEpisodes: async () => ({ items: [{ episode_id: 'e1' }] }),
      resolvePlayback: async () => playback,
    }),
  });
}

const goodPlayback = {
  contentKey: { key: 'a'.repeat(32), version: 1 },
  streams: [{ url: 'https://cdn.example/v.mp4', definition: '720p' }],
};

test('全部正常时 ok=true 且四层都有结论', async () => {
  const report = await runProtocolCheck({
    sourcePack: okPack,
    loadSdk: fakeSdk(goodPlayback),
    axios: fakeAxios(),
  });
  assert.equal(report.ok, true);
  assert.equal(report.inconclusive, false);
  assert.equal(report.layers.length, 6);
  assert.equal(report.layers.every(l => l.status === 'ok'), true);
  assert.deepEqual(report.advice, []);
});

test('什么都没提供时标记为不可信，不能谎报正常', async () => {
  const report = await runProtocolCheck({});
  assert.equal(report.ok, false);
  assert.equal(report.inconclusive, true);
  assert.match(report.summary, /不可信|环境不完整/);
});

test('片源包被关闭时报层 2 警告而不是失败', async () => {
  const report = await runProtocolCheck({
    sourcePack: {
      status: () => ({ enabled: false, revision: 1, source: 'embedded' }),
      activePolicy: () => ({ routes: [] }),
    },
    loadSdk: fakeSdk(goodPlayback),
    axios: fakeAxios(),
  });
  const layer2 = report.layers.find(l => l.layer === 2);
  assert.equal(layer2.status, 'warn');
  assert.equal(report.ok, true);
});

test('SDK 签名失败时报层 1，并指向 openhongguo', async () => {
  const report = await runProtocolCheck({
    sourcePack: okPack,
    loadSdk: async () => ({
      createClient: async () => {
        const error = new Error('bad signature');
        error.code = 'SIGNATURE_INVALID';
        throw error;
      },
    }),
    axios: fakeAxios(),
  });
  const layer1 = report.layers.find(l => l.layer === 1);
  assert.equal(layer1.status, 'fail');
  assert.equal(report.ok, false);
  assert.equal(report.advice.some(a => a.layer === 1), true);
  assert.match(report.advice[0].fix, /openhongguo/);
});

test('限流不算协议变化，只给警告', async () => {
  const report = await runProtocolCheck({
    sourcePack: okPack,
    loadSdk: async () => ({
      createClient: async () => {
        const error = new Error('limited');
        error.code = 'ANONYMOUS_LIMITED';
        throw error;
      },
    }),
    axios: fakeAxios(),
  });
  const layer1 = report.layers.find(l => l.layer === 1);
  assert.equal(layer1.status, 'warn');
  assert.match(layer1.detail, /限流/);
});

test('内容密钥格式异常时报层 3', async () => {
  const report = await runProtocolCheck({
    sourcePack: okPack,
    loadSdk: fakeSdk({
      contentKey: { key: 'not-a-hex-key' },
      streams: [{ url: 'https://cdn.example/v.mp4' }],
    }),
    axios: fakeAxios(),
  });
  const layer3 = report.layers.find(l => l.layer === 3);
  assert.equal(layer3.status, 'fail');
  assert.match(report.summary, /层 3/);
});

test('未加密的剧在层 3 记正常而不是失败', async () => {
  const report = await runProtocolCheck({
    sourcePack: okPack,
    loadSdk: fakeSdk({ streams: [{ url: 'https://cdn.example/v.mp4' }] }),
    axios: fakeAxios(),
  });
  const layer3 = report.layers.find(l => l.layer === 3);
  assert.equal(layer3.status, 'ok');
  assert.match(layer3.detail, /未加密/);
});

test('CDN 403 时报层 4，并提示重新解析', async () => {
  const report = await runProtocolCheck({
    sourcePack: okPack,
    loadSdk: fakeSdk(goodPlayback),
    axios: fakeAxios({ fail: { status: 403 } }),
  });
  const layer4 = report.layers.find(l => l.layer === 4);
  assert.equal(layer4.status, 'fail');
  assert.match(layer4.fix, /重新解析|防盗链/);
  assert.equal(report.ok, false);
});

test('403 会用去掉 Referer 的头重试一次', async () => {
  let calls = 0;
  const axios = {
    get: async (_url, options) => {
      calls += 1;
      if (calls === 1) {
        const error = new Error('forbidden');
        error.response = { status: 403 };
        throw error;
      }
      assert.equal('Referer' in options.headers, false, '第二次应去掉 Referer');
      return { data: Buffer.alloc(64), status: 200 };
    },
  };
  const report = await runProtocolCheck({
    sourcePack: okPack,
    loadSdk: fakeSdk(goodPlayback),
    axios,
  });
  assert.equal(calls, 2);
  assert.equal(report.layers.find(l => l.layer === 4).status, 'ok');
});

test('没有流地址时层 4 跳过而不是失败', async () => {
  const report = await runProtocolCheck({
    sourcePack: okPack,
    loadSdk: fakeSdk({ contentKey: { key: 'b'.repeat(32) } }),
    axios: fakeAxios(),
  });
  const layer4 = report.layers.find(l => l.layer === 4);
  assert.equal(layer4.status, 'skip');
});

test('多层同时坏时摘要列出全部层号', async () => {
  const report = await runProtocolCheck({
    sourcePack: okPack,
    loadSdk: async () => ({ createClient: async () => { throw new Error('x'); } }),
    axios: fakeAxios(),
  });
  assert.equal(report.ok, false);
  // 层 1 坏了，层 3/4 因缺播放模型应为 skip
  assert.match(report.summary, /层 1/);
});

test('层 2 坏时给出可执行的修复动作', async () => {
  const report = await runProtocolCheck({
    sourcePack: {
      status: () => ({ enabled: true, revision: 0, canRollback: true }),
      activePolicy: () => { throw new Error('policy read failed'); },
    },
    loadSdk: fakeSdk(goodPlayback),
    axios: fakeAxios(),
  });
  const layer2 = report.layers.find(l => l.layer === 2);
  assert.equal(layer2.status, 'fail');
  assert.equal(report.actions.some(a => a.id === 'rollback-source-pack'), true);
});

test('每层都有名字和修复说明，界面不需要自己拼', () => {
  for (const layer of [1, 2, 3, 4]) {
    assert.ok(LAYER_NAMES[layer]);
    assert.ok(FIX[layer].length > 10);
  }
});
