// Focused offline checks for the local library aggregation (剧 → 季 → 集).
const assert = require('node:assert/strict');
const {
  baseTitleOf,
  seasonNumberOf,
  episodeNumberOf,
  normalizeEpisode,
  groupIntoFamilies,
  buildLibrary,
} = require('../src/native/local-library');

let failures = 0;
async function check(name, fn) {
  if (process.argv[2] && !new RegExp(process.argv[2]).test(name)) return;
  try { await fn(); console.log('PASS ' + name); }
  catch (error) { failures++; console.error('FAIL ' + name + ': ' + error.message); }
}

const ep = (index, overrides = {}) => ({
  vid: 'v' + index, vid_index: index, title: `第${index}集`,
  status: 'missing', fileSize: 0, ...overrides,
});

const row = (overrides = {}) => ({
  series_id: '7707245628560002110',
  title: '凡人百世书第七季',
  cover: 'https://example.com/cover.jpg',
  season: 7,
  total: 100,
  downloaded: 0,
  bytes: 0,
  available: true,
  episodes: [],
  ...overrides,
});

(async () => {
  await check('base title strips the season suffix', () => {
    assert.equal(baseTitleOf('凡人百世书第七季'), '凡人百世书');
    assert.equal(baseTitleOf('持械入宋：第三季'), '持械入宋');
    assert.equal(baseTitleOf('持械入宋'), '持械入宋');
    assert.equal(baseTitleOf('爱在风暴前 Season 2'), '爱在风暴前');
    assert.equal(baseTitleOf(''), '');
  });

  await check('season number is parsed from the title', () => {
    assert.equal(seasonNumberOf('凡人百世书第七季'), 7);
    assert.equal(seasonNumberOf('凡人百世书第11季'), 11);
    assert.equal(seasonNumberOf('持械入宋'), 0);
  });

  await check('episode number falls back to the title', () => {
    assert.equal(episodeNumberOf({ vid_index: 12 }), 12);
    assert.equal(episodeNumberOf({ vid_index: 0, title: '第08集' }), 8);
    assert.equal(episodeNumberOf({ title: 'EP03' }), 3);
    assert.equal(episodeNumberOf({}), 0);
  });

  await check('completed episodes normalize to downloaded', () => {
    const normalized = normalizeEpisode(ep(3, { status: 'completed', fileSize: 1024 }));
    assert.equal(normalized.downloaded, true);
    assert.equal(normalized.status, 'downloaded');
    assert.equal(normalized.fileSize, 1024);
    assert.equal(normalized.vid_index, 3);
  });

  await check('missing and in-flight episodes keep their status', () => {
    assert.equal(normalizeEpisode(ep(1)).status, 'missing');
    assert.equal(normalizeEpisode(ep(2, { status: 'downloading', progress: 40 })).status, 'downloading');
    assert.equal(normalizeEpisode(ep(2, { status: 'downloading', progress: 40 })).progress, 40);
    assert.equal(normalizeEpisode(ep(4, { status: 'failed', error: 'boom' })).status, 'failed');
  });

  await check('same drama across seasons merges into one family', () => {
    const families = groupIntoFamilies([
      row({ series_id: '1', title: '凡人百世书', season: 1, total: 50, downloaded: 50, bytes: 500 }),
      row({ series_id: '2', title: '凡人百世书第三季', season: 3, total: 80, downloaded: 20, bytes: 200 }),
    ]);
    assert.equal(families.length, 1);
    assert.equal(families[0].title, '凡人百世书');
    assert.equal(families[0].seasons.length, 2);
    assert.equal(families[0].total, 130);
    assert.equal(families[0].downloaded, 70);
    assert.equal(families[0].missing, 60);
    assert.deepEqual(families[0].seasons.map(s => s.index), [1, 3]);
    assert.equal(families[0].seasons[1].missing, 60);
  });

  await check('different dramas stay separate', () => {
    const families = groupIntoFamilies([
      row({ series_id: '1', title: '持械入宋' }),
      row({ series_id: '2', title: '空间国度' }),
    ]);
    assert.equal(families.length, 2);
  });

  await check('incomplete dramas sort before complete ones', () => {
    const families = buildLibrary([
      row({ series_id: '1', title: '已下完的剧', total: 10, downloaded: 10 }),
      row({ series_id: '2', title: '没下完的剧', total: 10, downloaded: 3 }),
    ]);
    assert.equal(families[0].title, '没下完的剧');
    assert.equal(families[1].title, '已下完的剧');
  });

  await check('a drama with no episodes still shows up', () => {
    const families = buildLibrary([row({ series_id: '1', title: '空剧', total: 0, downloaded: 0 })]);
    assert.equal(families.length, 1);
    assert.equal(families[0].total, 0);
    assert.equal(families[0].complete, false);
  });

  await check('cover falls back from the season row to the family', () => {
    const families = groupIntoFamilies([
      row({ series_id: '1', title: '凡人百世书', season: 1, cover: 'https://a/1.jpg' }),
      row({ series_id: '2', title: '凡人百世书第二季', season: 2, cover: '' }),
    ]);
    assert.equal(families[0].cover, 'https://a/1.jpg');
    assert.equal(families[0].seasons[1].cover, 'https://a/1.jpg');
  });

  await check('a drama with nothing downloaded is not "complete" and not started', () => {
    const families = buildLibrary([row({ series_id: '1', title: '空剧', total: 488, downloaded: 0 })]);
    assert.equal(families[0].complete, false);
    assert.equal(families[0].started, false);
    assert.equal(families[0].missing, 488);
  });

  await check('a partially downloaded drama is started', () => {
    const families = buildLibrary([row({ series_id: '1', title: '半成品', total: 10, downloaded: 4 })]);
    assert.equal(families[0].started, true);
    assert.equal(families[0].complete, false);
    assert.equal(families[0].missing, 6);
  });

  await check('episodes are carried through for the detail view', () => {
    const families = buildLibrary([
      row({ series_id: '1', title: '凡人百世书', season: 1, total: 2, downloaded: 1,
            episodes: [ep(1, { status: 'completed', fileSize: 100 }), ep(2)] }),
    ]);
    assert.equal(families[0].episodes.length, 2);
    assert.equal(families[0].episodes.filter(e => e.downloaded).length, 1);
    assert.equal(families[0].seasons[0].episodes.length, 2);
  });

  await check('an explicit season index wins over insertion order', () => {
    // 真实场景：第一季剧名没有「第一季」后缀，解析出 0；
    // 主进程用在线分季表校准后，第 1 季的 index 是 1，第 2 季是 2。
    const families = groupIntoFamilies([
      row({ series_id: 'A', title: '凡人百世书', season: 1, total: 81 }),
      row({ series_id: 'B', title: '凡人百世书第二季', season: 2, total: 94 }),
      row({ series_id: 'C', title: '凡人百世书第三季', season: 3, total: 103 }),
    ]);
    assert.deepEqual(families[0].seasons.map(s => s.index), [1, 2, 3]);
    assert.deepEqual(families[0].seasons.map(s => s.series_id), ['A', 'B', 'C']);
    assert.equal(families[0].total, 278);
  });

  await check('seasons without an index fall back to insertion order', () => {
    const families = groupIntoFamilies([
      row({ series_id: 'A', title: '凡人百世书', season: 0, total: 81 }),
      row({ series_id: 'B', title: '凡人百世书第二季', season: 2, total: 94 }),
    ]);
    // A 没有可用季号 → 兜底为 1；B 有权威季号 2
    assert.equal(families[0].seasons[0].index, 1);
    assert.equal(families[0].seasons[1].index, 2);
  });

  console.log(failures ? `\n${failures} check(s) failed` : '\nAll local-library checks passed');
  process.exit(failures ? 1 : 0);
})();
