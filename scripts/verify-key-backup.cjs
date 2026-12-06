#!/usr/bin/env node
// 片源包签名密钥备份自检
// 从「备份单里的 seed」重建密钥，确认公钥与烧进程序的一致，并用程序自身 parsePack 签名验证。
// 用法: node hongguo-src/scripts/verify-key-backup.cjs [备份单路径]
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const ROOT = path.join(__dirname, '..');
const sourcePack = require(path.join(ROOT, 'src/native/source-pack'));
const BACKUP = process.argv[2] || path.join(ROOT, '..', 'hongguo-signing-keys-backup.txt');

const PROG = path.join(ROOT, 'source-packs', 'policy.json');

function readSheet(file) {
  const text = fs.readFileSync(file, 'utf8');
  const grab = (name) => {
    const m = new RegExp(`${name}[^\\n]*\\n\\s*seed\\(hex\\)\\s*:\\s*([0-9a-fA-F]{64})`).exec(text);
    if (!m) throw new Error(`备份单里找不到 ${name} 的 seed`);
    return m[1].toLowerCase();
  };
  return { primary: grab('primary-2026-11'), standby: grab('standby-2026-11') };
}

function pemFromSeed(seedHex) {
  const der = Buffer.concat([
    Buffer.from('302e020100300506032b657004220420', 'hex'),
    Buffer.from(seedHex, 'hex'),
  ]);
  const b64 = der.toString('base64').match(/.{1,64}/g).join('\n');
  return `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----\n`;
}

function pubB64(pem) {
  const key = crypto.createPrivateKey(pem);
  const der = crypto.createPublicKey(key).export({ type: 'spki', format: 'der' });
  return der.toString('base64');
}

let failed = 0;
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  ' + detail : ''}`);
  if (!ok) failed++;
}

const seeds = readSheet(BACKUP);
const expected = sourcePack.SOURCE_PACK_KEYS;
const ids = { primary: 'primary-2026-11', standby: 'standby-2026-11' };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-keyverify-'));
const policy = JSON.parse(fs.readFileSync(PROG, 'utf8'));

for (const [name, seed] of Object.entries(seeds)) {
  const pem = pemFromSeed(seed);
  const derived = pubB64(pem);
  const baked = expected[ids[name]].export({ type: 'spki', format: 'der' }).toString('base64');
  check(`${name} seed → 公钥与程序内置一致`, derived === baked);

  // 用这份重建出来的私钥真签一次，交给程序自身的 parsePack 验签
  const pemPath = path.join(tmp, `${name}-private.pem`);
  fs.writeFileSync(pemPath, pem, { mode: 0o600 });
  const routes = Array.isArray(policy.routes) ? policy.routes : policy;
  const payload = sourcePack.canonicalize({
    format: sourcePack.PACK_FORMAT,
    id: 'hongguo-playback',
    keyId: ids[name],
    revision: 999999,
    issuedAt: new Date().toISOString(),
    policy: { routes },
  });
  const raw = Buffer.from(payload, 'utf8');
  const sig = crypto.sign(null, raw, crypto.createPrivateKey(fs.readFileSync(pemPath)));
  const envelope = {
    format: sourcePack.PACK_FORMAT,
    keyId: ids[name],
    payload: raw.toString('base64'),
    signature: sig.toString('base64'),
  };
  let ok = false, err = '';
  try { const p = sourcePack.parsePack(envelope, 'verify-key-backup'); ok = p.revision === 999999; }
  catch (e) { err = e.message; }
  check(`${name} 重建密钥能签出程序接受的包`, ok, err);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} 项失败` : '\n密钥备份可用 ✓');
process.exitCode = failed ? 1 : 0;
