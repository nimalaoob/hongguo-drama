// Focused offline checks: season-aware download filenames and the season switcher payload.
const assert = require('node:assert/strict');
const path = require('node:path');
const { seasonParts, renderName, uniqueEpisodeFilename } = require('../src/native/episode-filename');
const { seriesSeasons, mergeSeasons, cleanRow } = require('../src/native/series-seasons');

let failures = 0;
async function check(name, fn) {
  if (process.argv[2] && !new RegExp(process.argv[2]).test(name)) return;
  try { await fn(); console.log('PASS ' + name); }
  catch (error) { failures++; console.error('FAIL ' + name + ': ' + error.message); }
}

const name = (format, title, index, epTitle, season) =>
  uniqueEpisodeFilename({ name_format: format }, title, { vid_index: index, title: epTitle, season });
const DEFAULT = '剧名_S季E集数';

(async () => {
  await check('default template renders 剧名_S01E010', () => {
    assert.equal(name(DEFAULT, '持械入宋', 10), '持械入宋_S01E010.mp4');
    assert.equal(name(DEFAULT, '持械入宋', 1), '持械入宋_S01E001.mp4');
    assert.equal(name(DEFAULT, '持械入宋', 108), '持械入宋_S01E108.mp4');
  });

  await check('season suffix is stripped from the title, never duplicated', () => {
    assert.deepEqual(seasonParts('凡人百世书第七季'), { base: '凡人百世书', season: 7 });
    assert.deepEqual(seasonParts('凡人百世书第11季'), { base: '凡人百世书', season: 11 });
    assert.deepEqual(seasonParts('持械入宋'), { base: '持械入宋', season: 1 });
    assert.equal(name(DEFAULT, '凡人百世书第七季', 10), '凡人百世书_S07E010.mp4');
    assert.equal(name(DEFAULT, '凡人百世书第十一季', 3), '凡人百世书_S11E003.mp4');
  });

  await check('bracketed and English season markers are handled', () => {
    assert.deepEqual(seasonParts('长风渡（第二季）'), { base: '长风渡', season: 2 });
    assert.deepEqual(seasonParts('The Wire Season 3'), { base: 'The Wire', season: 3 });
    assert.equal(name(DEFAULT, 'The Wire Season 3', 5), 'The Wire_S03E005.mp4');
  });

  await check('explicit episode season wins over the title-derived one', () => {
    // 分季切换会把选中季的号灌进 episode.season，必须以它为准：
    // 否则点 S3 下下来的文件还是 S01。
    assert.equal(name(DEFAULT, '持械入宋', 10, '', 3), '持械入宋_S03E010.mp4');
    assert.equal(name(DEFAULT, '凡人百世书第七季', 12, '', 7), '凡人百世书_S07E012.mp4');
    assert.equal(name(DEFAULT, '持械入宋', 1, '', 11), '持械入宋_S11E001.mp4');
    // 缺省/非法季号回落到剧名解析，再回落到第 1 季
    assert.equal(name(DEFAULT, '持械入宋', 10), '持械入宋_S01E010.mp4');
    assert.equal(name(DEFAULT, '持械入宋', 10, '', 0), '持械入宋_S01E010.mp4');
    assert.equal(name(DEFAULT, '持械入宋', 10, '', NaN), '持械入宋_S01E010.mp4');
    assert.equal(name(DEFAULT, '凡人百世书第七季', 10, '', 0), '凡人百世书_S07E010.mp4');
  });

  await check('legacy templates keep their old output', () => {
    assert.equal(name('剧名 集数', '持械入宋', 10), '持械入宋 010.mp4');
    assert.equal(name('剧名 集数 标题', '持械入宋', 10, '入城'), '持械入宋 010 入城.mp4');
    assert.equal(name('剧名', '持械入宋', 10), '持械入宋_第010集.mp4');
    assert.equal(name('', '持械入宋', 10), '持械入宋_第010集.mp4');
  });

  await check('season token is optional and English aliases still work', () => {
    assert.equal(name('剧名_S季E集数 标题', '持械入宋', 10, '入城'), '持械入宋_S01E010 入城.mp4');
    assert.equal(name('series_title Sseason Eepisode', '持械入宋', 10), '持械入宋 Sseason Eepisode.mp4');
    assert.equal(renderName('series_title-vid_index', '持械入宋', 10), '持械入宋-010');
  });

  await check('titles containing template words are not re-substituted', () => {
    assert.equal(name(DEFAULT, '我的剧名很长', 7), '我的剧名很长_S01E007.mp4');
    assert.equal(name('剧名 集数', '第四季度的秘密', 7), '第四季度的秘密 007.mp4');
  });

  await check('illegal path characters are neutralised', () => {
    assert.equal(name(DEFAULT, 'A/B:C*D?', 2), 'A_B_C_D__S01E002.mp4');
  });

  await check('authoritative season list drives the switcher payload', async () => {
    const album = {
      base_title: '凡人百世书',
      seasons: [
        { index: 1, series_id: '7641246517595999257', title: '凡人百世书', episode_count: 81 },
        { index: 2, series_id: '7648190446828538904', title: '凡人百世书第二季', episode_count: 94 },
        { index: 11, series_id: '7706900402037345305', title: '凡人百世书第十一季' },
      ],
    };
    const result = await seriesSeasons('7648190446828538904', { fetchFromSource: async () => album });
    assert.equal(result.success, true);
    assert.equal(result.base_title, '凡人百世书');
    assert.equal(result.current_season, 2);
    assert.equal(result.source, 'openhongguo');
    assert.deepEqual(result.seasons.map(row => row.index), [1, 2, 11]);
    assert.equal(result.seasons[0].available, true);
    assert.equal(result.seasons[2].available, false, 'season without episodes is SOON');
  });

  await check('source failure falls back to the local registry', async () => {
    const registry = [
      { series_id: '7641246517595999257', series_title: '凡人百世书', episodes: [{ vid: 'a' }, { vid: 'b' }] },
      { series_id: '7648190446828538904', series_title: '凡人百世书第二季', episodes: [{ vid: 'c' }] },
      { series_id: '999', series_title: '另一部剧', episodes: [{ vid: 'd' }] },
    ];
    const result = await seriesSeasons('7648190446828538904', {
      registry, fetchFromSource: async () => { throw new Error('匿名设备暂时受限'); },
    });
    assert.equal(result.success, true);
    assert.equal(result.source, 'registry');
    assert.deepEqual(result.seasons.map(row => row.index), [1, 2]);
    assert.equal(result.current_season, 2);
    assert.match(result.warning, /匿名设备/);
  });

  await check('no data at all still shows the current season', async () => {
    const result = await seriesSeasons('7648190446828538904', { title: '持械入宋' });
    assert.equal(result.success, true);
    assert.equal(result.seasons.length, 1);
    assert.equal(result.seasons[0].index, 1);
    assert.equal(result.current_season, 1);
  });

  await check('non-numeric ids never hit the hongguo season API', async () => {
    let called = false;
    const result = await seriesSeasons('xifan:abc:def', {
      fetchFromSource: async () => { called = true; return { seasons: [] }; },
    });
    assert.equal(called, false);
    assert.equal(result.success, true);
  });

  await check('merge prefers the authoritative row and drops bad rows', () => {
    const merged = mergeSeasons(
      [cleanRow({ index: 2, series_id: '222', episode_count: 5 }, 2)],
      [cleanRow({ index: 2, series_id: '999', episode_count: 1 }, 2), cleanRow({ index: 1, series_id: 'x' }, 1)],
    );
    assert.deepEqual(merged.map(row => row.series_id), ['222']);
    assert.equal(cleanRow({ index: 1, series_id: '1234567' }, 1).available, false);
    assert.equal(cleanRow({ index: 1, series_id: '1234567', episode_count: 3 }, 1).available, true);
  });

  if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
  console.log('\nAll episode-filename and season checks passed');
})();
