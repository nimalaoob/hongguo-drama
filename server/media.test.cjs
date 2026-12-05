const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createRequire } = require('node:module');
const axios = require('axios');
const { loadNative, info } = require('../src/native/hongguo-cancellation-fixture.cjs');

const task = { seriesId: '1', vid: '11', episodeIndex: 1, quality: '1080p' };
const detail = { series_id: '1', total: 1, episodes: [{ vid: '11', vid_index: 1 }] };

function loadMediaWithRealFs(native) {
  const file = path.resolve(__dirname, 'media.cjs'), req = createRequire(file), module = { exports: {} };
  new Function('require', 'module', 'exports', fs.readFileSync(file, 'utf8'))(name => {
    if (name === '../src/native/hongguo') return native;
    return req(name);
  }, module, module.exports);
  return module.exports;
}

test('Docker non-2xx source response destroys the leaked stream and rethrows the original error', async t => {
  const native = loadNative({ appFetch: () => assert.fail('no app lookup') });
  native.fetchEpisodeList = async () => detail;
  native.fetchPlayUrlSingle = async () => info('ok');
  const media = loadMediaWithRealFs(native);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-media-stream-'));
  const store = { output: () => path.join(directory, 'missing.mp4'), directory: () => directory };
  const stream = { destroyed: false, destroy() { this.destroyed = true; } };
  t.mock.method(axios, 'get', async () => { throw Object.assign(new Error('Request failed with status code 404'), { response: { data: stream } }); });
  await assert.rejects(media.download(task, store, new AbortController().signal, () => {}), /status code 404/);
  assert.equal(stream.destroyed, true);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('Docker series detail exposes the authoritative season list and current season index', async () => {
  const native = loadNative({ appFetch: () => assert.fail('no app lookup') });
  native.fetchEpisodeList = async () => ({ ...detail, series_title: '示例剧' });
  native.fetchSeriesSeasons = async () => ({ success: true, base_title: '示例剧', seasons: [
    { index: 3, series_id: '3', title: '示例剧 第3季', episode_count: 0, available: false },
    { index: 1, series_id: '1', title: '示例剧', episode_count: 80, available: true },
    { index: 2, series_id: '2', title: '示例剧 第2季', episode_count: 60, available: true },
  ] });
  const media = loadMediaWithRealFs(native);
  const result = await media.series('1');
  assert.equal(result.season, 1, '当前剧的季号来自权威列表');
  assert.deepEqual(result.seasons.map(row => row.index), [1, 2, 3], '季必须按号码升序');
  assert.deepEqual(result.seasons.map(row => row.available), [true, true, false], '没有集数的季是未上线');
  assert.equal(result.season_source, 'openhongguo');
  // 每季标题都带「第N季」，目录必须用基础剧名，否则多季会分裂成多个顶层文件夹。
  assert.equal(result.base_title, '示例剧', '基础剧名不带季号');
  assert.equal(result.series_title, '示例剧', '当前季标题仍然原样返回');
});

test('Docker series falls back to a single season when the source has no season data', async () => {
  const native = loadNative({ appFetch: () => assert.fail('no app lookup') });
  native.fetchEpisodeList = async () => ({ ...detail, series_title: '单季剧' });
  native.fetchSeriesSeasons = async () => { throw new Error('上游不支持分季'); };
  const media = loadMediaWithRealFs(native);
  const result = await media.series('1');
  assert.equal(result.season, 1, '查不到分季时按第 1 季归类');
  assert.deepEqual(result.seasons.map(row => row.series_id), ['1'], '只返回当前这一季，前端不显示切换条');
  assert.equal(result.season_source, 'none');
});
