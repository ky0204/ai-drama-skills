// init：交互式初次设置。key 输入不回显，写进凭据目录（默认 ~/.config/video-gen，权限 600）；
// 非密设置（默认家族、每家使用网关还是官方、参考图方式、TOS 桶与地域）写进 config.local.json。
// 回车 = 保留现有值 / 跳过。标准输入是管道时也能逐行喂答案（自测靠这个）。

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname } from 'node:path';
import { baseUrl, credHome, defaultEnvFile, defaultTosFile, expandHome, modelCreds, hasModelCreds, parseEnv, setup, tosSettings } from './core.mjs';
import { FAMILIES } from './providers/index.mjs';


/** 逐行问答。终端里 secret 不回显；管道输入时按行顺序取答案，不丢行。 */
export function prompter(input = process.stdin, output = process.stdout) {
  const tty = !!input.isTTY;
  const rl = createInterface({ input, output, terminal: tty });
  let muted = false;
  rl._writeToOutput = (s) => { if (!muted) output.write(s); };
  const queue = [], waiters = [];
  let closed = false;
  rl.on('line', (l) => { const w = waiters.shift(); if (w) w(l); else queue.push(l); });
  rl.on('close', () => { closed = true; while (waiters.length) waiters.shift()(''); });
  const ask = (q, { secret = false, def = '' } = {}) => new Promise((res) => {
    output.write(q);
    muted = secret && tty;
    const done = (l) => {
      if (muted) output.write('\n');
      muted = false;
      if (!tty) output.write('\n');
      res(String(l).trim() || def);
    };
    if (queue.length) return done(queue.shift());
    if (closed) return done('');
    waiters.push(done);
  });
  return { ask, close: () => rl.close() };
}

/** 合并写 env 文件：只改给了值的项，其余原样保留；目录 700、文件 600。 */
export function writeEnv(file, updates) {
  const p = expandHome(file);
  const cur = existsSync(p) ? parseEnv(readFileSync(p, 'utf8')) : {};
  const next = { ...cur };
  for (const [k, v] of Object.entries(updates)) if (v) next[k] = v;
  if (!Object.keys(next).length) return false;
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
  writeFileSync(p, Object.entries(next).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o600 });
  chmodSync(p, 0o600);
  return true;
}

/** 粘贴两遍是最常见的手误（整串重复）：前后两半相同就提醒。 */
export const looksDoubled = (s) => s.length >= 16 && s.length % 2 === 0 && s.slice(0, s.length / 2) === s.slice(s.length / 2);

async function secretInput(ask, label) {
  let v = await ask(`${label}（输入不显示，回车保留现有）: `, { secret: true });
  if (v && looksDoubled(v)) {
    const fix = await ask('  ⚠️ 这串值前后两半完全相同，像是粘贴了两遍。改成前一半吗？(Y/n): ');
    if (!/^n/i.test(fix)) v = v.slice(0, v.length / 2);
  }
  return v;
}

const have = (c) => (c ? '已有' : '没有');

export async function runInit(cfg, { ask, log = console.log, env = process.env }) {
  log(`video-gen 初始化。凭据写进 ${credHome(env)}（权限 600），其余写进 config.local.json。回车 = 保留现有值 / 跳过。\n`);

  const fam = await ask(`默认模型家族（${FAMILIES.join(' / ')}）[${cfg.family ?? 'minimax'}]: `, { def: cfg.family ?? 'minimax' });
  if (!FAMILIES.includes(fam)) throw new Error(`不认识的模型家族 ${fam}`);
  cfg.family = fam;

  // 网关
  log('\n— 网关（统一接口）—');
  const curBase = baseUrl(setup(cfg, { family: fam, provider: 'gateway' }), env).value;
  const base = await ask(`网关地址（必填，例 https://your-gateway.example）[${curBase || '未设'}]: `);
  if (!base && !curBase) log('  ⚠️ 没填网关地址：网关接口用不了，之后可以重跑 init，或设环境变量 VIDEO_GEN_GATEWAY_BASE_URL');
  const shared = /^y/i.test(await ask('四家共用同一个网关 key 吗？(y/N): '));
  const gwFile = (f) => cfg.families[f].gateway.envFile || defaultEnvFile('gateway', f, env);
  if (shared) {
    const key = await secretInput(ask, '网关 key');
    for (const f of FAMILIES) writeEnv(gwFile(f), { API_KEY: key, BASE_URL: base });
  } else {
    for (const f of FAMILIES) {
      const cur = hasModelCreds(modelCreds(setup(cfg, { family: f, provider: 'gateway' }), env));
      const key = await secretInput(ask, `  ${f} 网关 key（${have(cur)}）`);
      writeEnv(gwFile(f), { API_KEY: key, BASE_URL: base });
    }
  }

  // 官方
  log('\n— 官方接口 —');
  if (/^y/i.test(await ask('要配置官方接口的 key 吗？(y/N): '))) {
    for (const f of FAMILIES) {
      const cur = hasModelCreds(modelCreds(setup(cfg, { family: f, provider: 'official' }), env));
      const key = await secretInput(ask, `  ${f} 官方 key（${have(cur)}）`);
      writeEnv(cfg.families[f].official.envFile || defaultEnvFile('official', f, env), { API_KEY: key });
    }
  }
  for (const f of FAMILIES) {
    const off = hasModelCreds(modelCreds(setup(cfg, { family: f, provider: 'official' }), env));
    if (!off) continue;
    const p = await ask(`  ${f} 使用 gateway 还是 official [${cfg.families[f].provider}]: `, { def: cfg.families[f].provider });
    if (!['gateway', 'official'].includes(p)) throw new Error(`只能是 gateway 或 official：${p}`);
    cfg.families[f].provider = p;
  }

  // 参考图
  log('\n— 参考图（视频模型只收公网链接）—');
  const mode = await ask(`参考图上传方式（tos / base-url / command / none）[${cfg.refs.mode ?? 'none'}]: `, { def: cfg.refs.mode ?? 'none' });
  if (!['tos', 'base-url', 'command', 'none'].includes(mode)) throw new Error(`不认识的上传方式 ${mode}`);
  cfg.refs.mode = mode === 'none' ? null : mode;
  if (mode === 'tos') {
    const t = tosSettings(cfg.refs, env).items;
    const bucket = await ask(`  TOS 桶名 [${t.TOS_BUCKET.value || '（未设）'}]: `, { def: t.TOS_BUCKET.value });
    const region = await ask(`  TOS 地域 [${t.TOS_REGION.value || 'cn-beijing'}]: `, { def: t.TOS_REGION.value || 'cn-beijing' });
    if (!bucket) throw new Error('TOS 桶名不能为空');
    cfg.refs.tos.bucket = bucket;
    cfg.refs.tos.region = region;
    const ak = await secretInput(ask, `  TOS AccessKey（${have(t.TOS_ACCESS_KEY.value)}）`);
    const sk = await secretInput(ask, `  TOS SecretKey（${have(t.TOS_SECRET_KEY.value)}）`);
    writeEnv(cfg.refs.envFile || defaultTosFile(env), { TOS_ACCESS_KEY: ak, TOS_SECRET_KEY: sk });
  } else if (mode === 'base-url') {
    cfg.refs.baseUrl = await ask(`  公网地址前缀 [${cfg.refs.baseUrl ?? ''}]: `, { def: cfg.refs.baseUrl ?? '' }) || null;
  } else if (mode === 'command') {
    cfg.refs.command = await ask(`  上传命令（{file} 换成本地路径，最后一行输出链接）[${cfg.refs.command ?? ''}]: `, { def: cfg.refs.command ?? '' }) || null;
  }
  return cfg;
}
