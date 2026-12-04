#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
/**
 * 给片源包签名。
 *
 * 片源包 = 红果接口路由表（哪个 URL、版本号、参数、优先级）。
 * 红果改接口时，你只需要改 source-packs/policy.json，跑一次本脚本，
 * 把产物推到 GitHub，用户的程序 6 小时内自动生效 —— 不用重新打包。
 *
 * 用法：
 *   node scripts/sign-source-pack.js                  # 用主密钥签，revision 自动 +1
 *   node scripts/sign-source-pack.js --revision 5
 *   node scripts/sign-source-pack.js --key standby    # 密钥轮换时用备用密钥
 *   node scripts/sign-source-pack.js --keys-dir D:\keys
 *
 * 流程：读 policy.json → 规范化 JSON → Ed25519 签名 → 写 pack.json → 用程序自身的
 *       parsePack 校验一遍（校验失败会直接报错，不会产出坏包）。
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const sourcePack = require('../src/native/source-pack');

const ROOT = path.join(__dirname, '..');
const POLICY_FILE = path.join(ROOT, 'source-packs', 'policy.json');
const PACK_FILE = path.join(ROOT, 'source-packs', 'hongguo-playback.pack.json');
const PLAIN_FILE = path.join(ROOT, 'source-packs', 'hongguo-playback.payload.json');
const KEY_IDS = { primary: 'primary-2026-11', standby: 'standby-2026-11' };

function parseArgs(argv) {
  const args = { key: 'primary' };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--revision') args.revision = Number(argv[++i]);
    else if (flag === '--key') args.key = argv[++i];
    else if (flag === '--keys-dir') args.keysDir = argv[++i];
    else if (flag === '--policy') args.policy = argv[++i];
    else if (flag === '--out') args.out = argv[++i];
    else if (flag === '--dry-run') args.dryRun = true;
  }
  return args;
}

function readExistingRevision() {
  try {
    const pack = JSON.parse(fs.readFileSync(PACK_FILE, 'utf8'));
    const payload = JSON.parse(Buffer.from(pack.payload, 'base64').toString('utf8'));
    return Number(payload.revision) || 0;
  } catch {
    return 0;
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const keysDir = path.resolve(args.keysDir || path.join(ROOT, '..', 'fork-signing-keys'));
  const policyFile = args.policy ? path.resolve(args.policy) : POLICY_FILE;
  const outFile = args.out ? path.resolve(args.out) : PACK_FILE;
  // 自定义输出路径时明文载荷跟着走，否则留在默认位置
  const plainFile = args.out ? path.resolve(args.out).replace(/\.pack\.json$/, '.payload.json') : PLAIN_FILE;
  const keyId = KEY_IDS[args.key];

  if (!keyId) {
    console.error(`未知密钥角色：${args.key}（只能是 primary 或 standby）`);
    process.exit(1);
  }

  const privatePath = path.join(keysDir, `${args.key}-private.pem`);
  if (!fs.existsSync(privatePath)) {
    console.error(`找不到私钥：${privatePath}`);
    console.error('先运行 node scripts/gen-signing-keys.js 生成密钥。');
    process.exit(1);
  }

  const policy = JSON.parse(fs.readFileSync(policyFile, 'utf8'));
  const routes = Array.isArray(policy.routes) ? policy.routes : policy;
  if (!Array.isArray(routes) || !routes.length) {
    console.error('policy.json 里没有 routes 数组。');
    process.exit(1);
  }

  const previousRevision = readExistingRevision();
  const revision = Number.isSafeInteger(args.revision) && args.revision > 0
    ? args.revision
    : previousRevision + 1;

  const payload = {
    format: sourcePack.PACK_FORMAT,
    id: 'hongguo-playback',
    keyId,
    revision,
    issuedAt: new Date().toISOString(),
    policy: { routes },
  };

  // 必须是规范化 JSON：程序会校验 canonicalize(payload) === 原始字节
  const canonical = sourcePack.canonicalize(payload);
  const raw = Buffer.from(canonical, 'utf8');
  const privateKey = crypto.createPrivateKey(fs.readFileSync(privatePath));
  const signature = crypto.sign(null, raw, privateKey);

  const envelope = {
    format: sourcePack.PACK_FORMAT,
    keyId,
    payload: raw.toString('base64'),
    signature: signature.toString('base64'),
  };

  // 用程序自己的校验逻辑验一遍，确保用户端一定能接受
  let parsed;
  try {
    parsed = sourcePack.parsePack(envelope, 'local');
  } catch (error) {
    console.error('签名产物未通过程序自身校验，已中止：' + error.message);
    process.exit(1);
  }

  if (args.dryRun) {
    console.log('（dry-run，未写文件）');
    console.log(`  revision : ${parsed.revision}`);
    console.log(`  路由条数 : ${parsed.policy.routes.length}`);
    console.log(`  签名密钥 : ${parsed.keyId}`);
    return;
  }

  fs.writeFileSync(outFile, JSON.stringify(envelope, null, 2) + '\n', 'utf8');
  // 明文载荷同步落盘：scripts/source-pack-check.cjs 会比对它和签名内的载荷，
  // 两者不一致说明有人在手改 pack.json，必须让这个检查响。
  fs.writeFileSync(plainFile, JSON.stringify(payload, null, 2) + '\n', 'utf8');

  console.log('片源包已签名 ✓');
  console.log(`  输出      : ${path.relative(ROOT, outFile)}`);
  console.log(`  明文载荷  : ${path.relative(ROOT, plainFile)}`);
  console.log(`  revision  : ${previousRevision} → ${parsed.revision}`);
  console.log(`  路由条数  : ${parsed.policy.routes.length}`);
  console.log(`  签名密钥  : ${parsed.keyId}`);
  console.log(`  签发时间  : ${parsed.issuedAt}`);
  console.log('\n下一步：提交并推送到你的仓库，用户端 6 小时内自动更新。');
}

main();
