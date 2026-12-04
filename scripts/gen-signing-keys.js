#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
/**
 * 生成片源包的签名密钥对（主密钥 + 备用密钥）。
 *
 * 为什么需要这个：
 *   片源包（source-packs/hongguo-playback.pack.json）是「红果接口路由表」，
 *   程序每 6 小时拉一次，验签通过就热更新——不用重新打包。
 *   但验签用的公钥硬编码在 src/native/source-pack.js 里，私钥原本只在上游手里。
 *   本脚本让你拥有一对属于自己的密钥，从此片源包由你自己签发。
 *
 * 用法：
 *   node scripts/gen-signing-keys.js            # 生成到 ../fork-signing-keys
 *   node scripts/gen-signing-keys.js --dir D:\keys
 *
 * ！安全提醒！
 *   私钥一旦泄露，任何人都能签一个恶意片源包推送给你的用户。
 *   私钥绝对不能提交到 git、不能发给别人、不能放进发布包。
 *   反过来，私钥丢失 = 你再也无法给已安装的用户推送片源更新
 *   （因为公钥已经烧进程序里），所以务必离线备份。
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const KEY_IDS = { primary: 'primary-2026-11', standby: 'standby-2026-11' };

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dir') args.dir = argv[++i];
    else if (argv[i] === '--force') args.force = true;
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const outDir = path.resolve(args.dir || path.join(__dirname, '..', '..', 'fork-signing-keys'));

  fs.mkdirSync(outDir, { recursive: true });

  const existing = ['primary', 'standby']
    .map(role => path.join(outDir, `${role}-private.pem`))
    .filter(file => fs.existsSync(file));

  if (existing.length && !args.force) {
    console.log('检测到已存在的密钥，未做任何改动：');
    existing.forEach(file => console.log('  ' + file));
    console.log('\n覆盖已有密钥会让【所有已安装的程序】永久失去接收片源更新的能力。');
    console.log('如果确实要重新生成，请加 --force，并且必须重新打包分发程序。');
    return;
  }

  const summary = [];

  for (const role of ['primary', 'standby']) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const privatePem = privateKey.export({ format: 'pem', type: 'pkcs8' });
    const publicDer = publicKey.export({ format: 'der', type: 'spki' });
    const publicB64 = publicDer.toString('base64');

    fs.writeFileSync(path.join(outDir, `${role}-private.pem`), privatePem, { mode: 0o600 });
    fs.writeFileSync(path.join(outDir, `${role}-public.b64`), publicB64 + '\n');
    summary.push({ role, keyId: KEY_IDS[role], publicB64 });
  }

  fs.writeFileSync(
    path.join(outDir, 'README.txt'),
    [
      '片源包签名密钥',
      '='.repeat(50),
      '',
      'primary-private.pem / standby-private.pem   ← 私钥，绝对不要外泄',
      'primary-public.b64  / standby-public.b64    ← 公钥，已写进程序代码',
      '',
      '用途：给 source-packs/hongguo-playback.pack.json 签名。',
      '签名后推到 GitHub，用户的程序 6 小时内自动更新接口路由，无需重新打包。',
      '',
      '必须做的事：',
      '  1. 把本文件夹离线备份（U 盘 / 密码管理器），丢失后无法恢复',
      '  2. 永远不要提交到 git（仓库 .gitignore 已排除）',
      '  3. 不要放进任何发布包',
      '',
      `生成时间：${new Date().toISOString()}`,
    ].join('\n'),
    'utf8'
  );

  console.log('已生成密钥到：' + outDir + '\n');
  for (const item of summary) {
    console.log(`[${item.role}] keyId = ${item.keyId}`);
    console.log(`  公钥(写入代码): ${item.publicB64}`);
  }
  console.log('\n下一步：把上面的公钥替换到 src/native/source-pack.js 的 SOURCE_PACK_KEYS 里。');
}

main();
