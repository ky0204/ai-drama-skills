#!/usr/bin/env node
// video-gen：把 novel-storyboard 导出的投产包（或单条提示词）提交给视频模型，取回成片、检查、拼接。
// 两套适配器：gateway（网关）与 official（各家官方），按模型家族分别选择。零依赖。

import { existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import {
  CONFIG_PATH, apiError, baseUrl, credHome, envVarName, hasModelCreds, modelCreds, tosSettings, call, checkVideo, concat, configMissing, download, endpoint, estimate, fingerprint, genSeconds,
  hasBin, latestDone, latestTask, loadConfig, loadPackage, probeVideo, readTask, resolveRefs, rewriteRefTokens, sameInputs,
  saveConfig, setup, singleSegment, versions, videoPath, writeTask,
} from './core.mjs';
import { FAMILIES, PROVIDERS } from './providers/index.mjs';
import { prompter, runInit } from './init.mjs';

/** 各家常见的整数秒范围（以接口实际校验为准，这里只做提前提醒）。 */
const SECONDS = { minimax: [4, 15], seedance: [4, 15], kling: [3, 30], wan: [2, 30] };

function parse(argv) {
  const pos = [], fl = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const k = a.slice(2);
    const boolFlags = ['show', 'yes', 'wait', 'force', 'all', 'dry-run', 'allow-missing', 'help'];
    if (boolFlags.includes(k)) { fl[k] = true; continue; }
    const v = argv[++i];
    if (k === 'ref') (fl.ref ??= []).push(v); else fl[k] = v;
  }
  return { pos, fl };
}

const over = (fl) => ({
  family: fl.for, provider: fl.provider, model: fl.model, resolution: fl.resolution, ratio: fl.ratio,
  params: fl.params ? JSON.parse(fl.params) : undefined,
});

function openPackage(pos, fl) {
  if (fl['prompt-file']) {
    if (!fl.seconds) throw new Error('单条提交要给 --seconds');
    return singleSegment({ promptFile: fl['prompt-file'], refs: fl.ref ?? [], seconds: fl.seconds, id: fl.id ?? 'clip', out: fl.out ?? '.' });
  }
  if (!pos[0]) throw new Error('给投产包目录（novel-storyboard export 的 --out），或使用 --prompt-file 单条提交');
  const pkg = loadPackage(pos[0]);
  if (fl.segments) {
    const want = new Set(fl.segments.split(','));
    pkg.segments = pkg.segments.filter((s) => want.has(s.id));
    if (!pkg.segments.length) throw new Error(`包里没有段 ${fl.segments}`);
  }
  return pkg;
}

const money = (v) => (v == null ? '—' : `$${v.toFixed(3)}`);
const pad = (s, n) => String(s) + ' '.repeat(Math.max(0, n - [...String(s)].reduce((w, c) => w + (c.charCodeAt(0) > 0x2e80 ? 2 : 1), 0)));

async function pricingFor(st) {
  if (st.provider !== 'gateway') return null;
  try {
    const res = await call(endpoint(st), { method: 'GET', path: '/v1/models' });
    return res.json?.data?.find((m) => m.id === st.model)?.pricing ?? null;
  } catch { return null; }
}

/* ------------------------------------------------------------------ */

async function cmdConfig(fl) {
  const cfg = loadConfig();
  if (fl.family) cfg.family = fl.family;
  if (fl.ratio) cfg.ratio = fl.ratio;
  if (fl['refs-mode']) cfg.refs.mode = fl['refs-mode'] === 'none' ? null : fl['refs-mode'];
  if (fl['refs-command']) cfg.refs.command = fl['refs-command'];
  if (fl['refs-base-url']) cfg.refs.baseUrl = fl['refs-base-url'];
  if (fl['refs-env-file']) cfg.refs.envFile = resolve(fl['refs-env-file']);
  if (fl['refs-expires']) cfg.refs.expiresSec = Number(fl['refs-expires']);
  for (const k of ['bucket', 'region', 'prefix', 'endpoint']) {
    const v = fl[`tos-${k}`];
    if (v) cfg.refs.tos[k] = v === 'default' ? null : v;
  }
  if (fl['poll-interval']) cfg.poll.intervalSec = Number(fl['poll-interval']);
  if (fl.for) {
    if (!FAMILIES.includes(fl.for)) throw new Error(`不认识的模型家族 ${fl.for}`);
    const fam = cfg.families[fl.for];
    if (fl.provider) { if (!PROVIDERS.includes(fl.provider)) throw new Error(`不认识的接入方式 ${fl.provider}`); fam.provider = fl.provider; }
    const s = fam[fl.edit ?? fam.provider];
    if (!s) throw new Error(`--edit 只能是 ${PROVIDERS.join(' / ')}`);
    if (fl['env-file']) s.envFile = resolve(fl['env-file']);
    if (fl['base-url']) s.baseUrl = fl['base-url'] === 'default' ? null : fl['base-url'];
    if (fl.model) s.model = fl.model === 'default' ? null : fl.model;
    if (fl.resolution) s.resolution = fl.resolution === 'default' ? null : fl.resolution;
    if (fl.params) s.params = JSON.parse(fl.params);
  }
  const changed = Object.keys(fl).some((k) => k !== 'show');
  if (changed) saveConfig(cfg);
  console.log(`配置文件：${CONFIG_PATH}${changed ? '（已更新）' : ''}`);
  showConfig(cfg);
}

/** 只显示每项凭据「有 / 缺」与来源（环境变量还是哪个文件），从不显示 key 的值。 */
function showConfig(cfg) {
  console.log(`凭据目录：${credHome()}（环境变量 VIDEO_GEN_HOME 可改）`);
  console.log(`默认家族：${cfg.family ?? '（未设）'}　画幅：${cfg.ratio}\n`);
  for (const f of FAMILIES) {
    const fam = cfg.families[f];
    for (const p of PROVIDERS) {
      const st = setup(cfg, { family: f, provider: p });
      const c = modelCreds(st);
      const keySrc = c.API_KEY.source ?? (c.ACCESS_KEY.value && c.SECRET_KEY.value ? `AK/SK · ${c.ACCESS_KEY.source}` : null);
      const cred = hasModelCreds(c) ? `key 有（${keySrc}）` : `key 缺（${envVarName(f, p, 'API_KEY')} 或 ${c.file.replace(credHome(), '<凭据目录>')}）`;
      const noBase = !baseUrl(st, process.env, c).value ? '　地址缺（BASE_URL）' : '';
      const mark = fam.provider === p ? '●' : '○';
      console.log(`${mark} ${pad(f, 9)}${pad(p, 9)}${pad(st.model, 34)}${pad(st.resolution, 7)}${cred}${noBase}${st.adapter.verified === 'unverified' ? '　[按文档实现，未实测]' : ''}`);
    }
  }
  const r = cfg.refs;
  console.log(`\n参考图：${r.mode ?? '（未设，带参考图的段无法提交）'}${r.mode === 'base-url' ? ` → ${r.baseUrl ?? '（缺 --refs-base-url）'}` : ''}${r.mode === 'command' ? ` → ${r.command ?? '（缺 --refs-command）'}` : ''}`);
  if (r.mode === 'tos') {
    const t = tosSettings(r).items;
    for (const [k, v] of Object.entries(t)) {
      if (!v.value && ['TOS_PREFIX', 'TOS_ENDPOINT', 'TOS_PATH_STYLE'].includes(k)) continue;
      const shown = !v.value ? '缺' : v.secret ? '有' : v.value;
      console.log(`  ${pad(k, 16)}${shown}${v.source ? `（${v.source}）` : ''}`);
    }
    console.log(`  ${pad('链接有效期', 16)}${r.expiresSec} 秒`);
  }
  const miss = configMissing(cfg);
  console.log(miss.length ? `\n还缺：${miss.join('；')}` : '\n配置齐全。运行 probe --all 做连通测试（不扣费）。');
}

async function cmdInit() {
  const cfg = loadConfig();
  const p = prompter();
  try {
    await runInit(cfg, { ask: p.ask });
  } finally { p.close(); }
  saveConfig(cfg);
  console.log(`\n✓ 已保存。配置文件：${CONFIG_PATH}\n`);
  showConfig(cfg);
}

async function cmdProbe(fl) {
  const cfg = loadConfig();
  const targets = fl.all
    ? FAMILIES.flatMap((f) => PROVIDERS.map((p) => ({ family: f, provider: p }))).filter((t) => hasModelCreds(modelCreds(setup(cfg, t))))
    : [{ family: fl.for, provider: fl.provider }];
  let bad = 0;
  for (const t of targets) {
    const st = setup(cfg, { ...over(fl), ...t });
    const label = `${st.family} / ${st.provider} / ${st.model}`;
    try {
      const ep = endpoint(st);
      const res = await call(ep, st.adapter.probe({ model: st.model }));
      const s = res.status;
      let verdict;
      if (s === 400 || s === 422) verdict = `✓ 通（路由与 key 有效；探测请求按预期被 ${s} 拒绝，不建任务、不扣费）`;
      else if (s === 401) verdict = '✗ key 无效（401）';
      else if (s === 403) verdict = '✗ 这个 key 没有这个模型（403）';
      else if (s === 404) verdict = '✗ 路径不存在（404）：base URL 或适配器路径不对';
      else if (s >= 200 && s < 300) verdict = `⚠️ 接口接受了探测请求（${s}），可能建了任务：${JSON.stringify(res.json).slice(0, 200)}`;
      else verdict = `✗ ${apiError(res)}`;
      if (!verdict.startsWith('✓')) bad++;
      console.log(`${label}\n  ${verdict}${verdict.startsWith('✓') ? '' : ''}\n  回包：${apiError(res).slice(0, 300)}`);
      if (st.provider === 'gateway') {
        const m = await call(ep, { method: 'GET', path: '/v1/models' });
        const ids = (m.json?.data ?? []).map((x) => x.id);
        console.log(`  /v1/models：${ids.includes(st.model) ? '✓ 有这个模型' : `✗ 没有这个模型（这个 key 能用：${ids.join(', ')}）`}`);
        if (!ids.includes(st.model)) bad++;
      }
    } catch (e) { bad++; console.log(`${label}\n  ✗ ${e.message}`); }
  }
  process.exitCode = bad ? 1 : 0;
}

async function plan(pkg, st, cfg) {
  const pricing = await pricingFor(st);
  const rows = [];
  let total = 0, priced = true;
  const [lo, hi] = SECONDS[st.family];
  for (const seg of pkg.segments) {
    const sec = genSeconds(seg.seconds);
    const cost = estimate(pricing, { seconds: sec, resolution: st.resolution, refs: seg.refs.length, ratio: st.ratio });
    if (cost == null) priced = false; else total += cost;
    const last = latestTask(pkg.root, seg.id);
    const warn = [];
    if (!seg.prompt) warn.push('缺提示词');
    if (seg.missing.length) warn.push(`缺 ${seg.missing.length} 张参考图`);
    if (sec < lo || sec > hi) warn.push(`${sec} 秒超出常见范围 ${lo}–${hi}`);
    if (seg.refs.length && !cfg.refs.mode) warn.push('参考图链接方式未配置');
    if (last && ['queued', 'running'].includes(last.status)) warn.push(`v${last.version} 还在跑`);
    else if (last?.status === 'succeeded' && sameInputs(last.fingerprint, fingerprint(seg, st))) warn.push(`v${last.version} 已有成片（同输入，--force 才重出）`);
    rows.push({ seg, sec, cost, warn });
  }
  console.log(`模型：${st.family} / ${st.provider} / ${st.model}　分辨率 ${st.resolution}　画幅 ${st.ratio}${st.adapter.verified === 'unverified' ? '　⚠️ 官方适配器按文档实现，未实测' : ''}`);
  for (const r of rows) {
    console.log(`  ${pad(r.seg.id, 10)}${pad(`${r.seg.seconds}→${r.sec} 秒`, 14)}${pad(`${r.seg.refs.length} 张参考图`, 12)}${pad(money(r.cost), 10)}${r.warn.join('；')}`);
  }
  console.log(`合计：${pkg.segments.length} 段　预估 ${priced ? money(total) : pricing ? `${money(total)}（部分段估不出）` : '估不出（官方接口或模型不在价目表里）'}　估价按账户 /v1/models 单价，失败任务不计费`);
  return rows;
}

async function cmdPlan(pos, fl) {
  const cfg = loadConfig();
  const pkg = openPackage(pos, fl);
  await plan(pkg, setup(cfg, over(fl)), cfg);
}

async function cmdSubmit(pos, fl) {
  const cfg = loadConfig();
  const pkg = openPackage(pos, fl);
  const st = setup(cfg, over(fl));
  const rows = await plan(pkg, st, cfg);
  if (!fl.yes && !fl['dry-run']) {
    console.log('\n这会真实提交并计费。确认后加 --yes 重跑（只预览请求体加 --dry-run）。');
    process.exitCode = 2;
    return;
  }
  const ep = fl['dry-run'] ? null : endpoint(st);
  const seed = fl.seed != null ? Number(fl.seed) : undefined;
  const force = fl.force || fl['dry-run'];   // 预览不受「还在跑 / 已有成片」限制
  for (const { seg } of rows) {
    const fp = fingerprint(seg, st);
    const last = latestTask(pkg.root, seg.id);
    if (!seg.prompt) { console.log(`✗ ${seg.id} 缺提示词 ${seg.promptFile}，跳过`); continue; }
    if (seg.missing.length && !fl['allow-missing']) { console.log(`✗ ${seg.id} 缺参考图 ${seg.missing.join(', ')}，跳过（补齐，或加 --allow-missing 不带缺的图提交）`); continue; }
    if (last && ['queued', 'running'].includes(last.status) && !force) { console.log(`… ${seg.id} v${last.version} 还在跑，跳过`); continue; }
    if (last?.status === 'succeeded' && sameInputs(last.fingerprint, fp) && !force) { console.log(`= ${seg.id} v${last.version} 已有同输入成片，跳过（--force 重出）`); continue; }
    const refs = seg.refs.filter((r) => r.present);
    const job = {
      prompt: rewriteRefTokens(seg.prompt, st.adapter), refs: (await resolveRefs(refs, cfg.refs, pkg.root)).map((url) => ({ url })),
      seconds: genSeconds(seg.seconds), ratio: st.ratio, resolution: st.resolution, seed, model: st.model, params: st.params,
    };
    const req = st.adapter.submit(job);
    if (fl['dry-run']) {
      const shown = JSON.stringify(req.body, (k, v) => (typeof v === 'string' && v.startsWith('data:') ? `${v.slice(0, 40)}…（${v.length} 字符）` : v), 2);
      console.log(`\n── ${seg.id} · ${req.method} <base>${req.path}\n${shown}`);
      continue;
    }
    const res = await call(ep, req);
    const id = res.status < 300 ? st.adapter.taskId(res.json) : null;
    if (!id) { console.log(`✗ ${seg.id} 提交失败：${apiError(res)}`); process.exitCode = 1; continue; }
    const version = (versions(pkg.root, seg.id).at(-1) ?? 0) + 1;
    const now = new Date().toISOString();
    writeTask(pkg.root, {
      segment: seg.id, version, family: st.family, provider: st.provider, model: st.model, resolution: st.resolution, ratio: st.ratio,
      seconds: job.seconds, seed: seed ?? null, refs: refs.length, taskId: String(id), status: 'queued', raw: null, videoUrl: null, file: null, error: null,
      prompt: relative(pkg.root, seg.promptFile), fingerprint: fp, createdAt: now, updatedAt: now,
    });
    console.log(`→ ${seg.id} v${version} 已提交，任务 ${id}`);
  }
  if (!fl['dry-run']) console.log(`\n取回：node ${relative(process.cwd(), resolve(import.meta.dirname, 'video-gen.mjs'))} poll ${pos[0] ?? fl.out ?? '.'} --wait`);
}

async function pollOnce(pkg, cfg) {
  let pending = 0;
  for (const seg of pkg.segments) {
    for (const v of versions(pkg.root, seg.id)) {
      const t = readTask(pkg.root, seg.id, v);
      if (t.status === 'failed' || (t.status === 'succeeded' && t.file)) continue;
      const st = setup(cfg, { family: t.family, provider: t.provider, model: t.model });
      try {
        if (t.status !== 'succeeded') {
          const res = await call(endpoint(st), st.adapter.poll(t.taskId));
          if (res.status >= 300) throw new Error(apiError(res));
          const p = st.adapter.parse(res.json);
          Object.assign(t, { status: p.status, raw: p.raw ?? null, videoUrl: p.videoUrl ?? t.videoUrl, error: p.error ?? null });
          if (p.status === 'succeeded' && !p.videoUrl) Object.assign(t, { status: 'failed', error: '任务成功但没有返回成片链接' });
        }
        if (t.status === 'succeeded' && !t.file) {
          await download(t.videoUrl, videoPath(pkg.root, seg.id, v));
          t.file = relative(pkg.root, videoPath(pkg.root, seg.id, v));
        }
      } catch (e) { t.error = e.message; }
      t.updatedAt = new Date().toISOString();
      writeTask(pkg.root, t);
      const tag = { queued: '排队', running: '生成中', succeeded: '✓ 完成', failed: '✗ 失败' }[t.status];
      console.log(`${pad(seg.id, 10)}v${v}　${tag}${t.raw ? `（${t.raw}）` : ''}${t.file ? `　${t.file}` : ''}${t.error ? `　${t.error}` : ''}`);
      if (!['succeeded', 'failed'].includes(t.status) || (t.status === 'succeeded' && !t.file)) pending++;
    }
  }
  return pending;
}

async function cmdPoll(pos, fl) {
  const cfg = loadConfig();
  const pkg = openPackage(pos, fl);
  const deadline = Date.now() + Number(fl.timeout ?? cfg.poll.timeoutMin) * 60_000;
  const interval = Number(fl.interval ?? cfg.poll.intervalSec) * 1000;
  for (;;) {
    const pending = await pollOnce(pkg, cfg);
    if (!fl.wait || !pending) { if (pending) console.log(`还有 ${pending} 个任务没完成，稍后再 poll（或加 --wait）`); break; }
    if (Date.now() > deadline) { console.log(`等待超时，还有 ${pending} 个没完成；任务记录保留，之后再 poll 即可`); process.exitCode = 1; break; }
    console.log(`…… ${pending} 个未完成，${interval / 1000} 秒后再查`);
    await new Promise((r) => setTimeout(r, interval));
  }
}

async function cmdStatus(pos, fl) {
  const cfg = loadConfig();
  const pkg = openPackage(pos, fl);
  for (const seg of pkg.segments) {
    const t = latestTask(pkg.root, seg.id);
    if (!t) { console.log(`${pad(seg.id, 10)}未提交`); continue; }
    const st = setup(cfg, { family: t.family, provider: t.provider, model: t.model });
    const stale = !sameInputs(t.fingerprint, fingerprint(seg, st)) ? '　⚠️ 过期：提示词或参考图改过' : '';
    const done = latestDone(pkg.root, seg.id);
    console.log(`${pad(seg.id, 10)}v${t.version} ${pad(t.status, 10)}${t.family}/${t.provider}/${t.model}${done ? `　成片 ${done.file}` : ''}${stale}${t.error ? `　${t.error}` : ''}`);
  }
}

async function cmdCheck(pos, fl) {
  const pkg = openPackage(pos, fl);
  if (!hasBin('ffprobe')) { console.log('没有找到 ffprobe，检查门跳过（brew install ffmpeg 后重跑）'); process.exitCode = 1; return; }
  let bad = 0;
  for (const seg of pkg.segments) {
    const t = latestDone(pkg.root, seg.id);
    if (!t) { console.log(`✗ ${seg.id} 没有成片`); bad++; continue; }
    const info = probeVideo(join(pkg.root, t.file));
    const problems = checkVideo(info, { seconds: Number(seg.seconds), ratio: t.ratio });
    const cur = fingerprint(seg, { ...t });
    if (!sameInputs(t.fingerprint, cur)) problems.push('过期：成片之后提示词或参考图改过');
    if (problems.length) bad++;
    console.log(`${problems.length ? '✗' : '✓'} ${pad(seg.id, 10)}${t.file}　${info.duration?.toFixed?.(2) ?? '?'} 秒 ${info.width}×${info.height}${info.hasAudio ? ' 有声' : ''}${problems.length ? '　' + problems.join('；') : ''}`);
  }
  console.log(bad ? `\n${bad} 段没过；门只查时长、画幅、音轨与过期，长相、动作、口型要看片` : '\n全部通过；门只查时长、画幅、音轨与过期，长相、动作、口型要看片');
  process.exitCode = bad ? 1 : 0;
}

async function cmdConcat(pos, fl) {
  const pkg = openPackage(pos, fl);
  if (!hasBin('ffmpeg')) throw new Error('没有找到 ffmpeg（brew install ffmpeg）');
  const files = [], missing = [];
  for (const seg of pkg.segments) {
    const t = latestDone(pkg.root, seg.id);
    if (t) files.push(join(pkg.root, t.file)); else missing.push(seg.id);
  }
  if (missing.length) throw new Error(`这些段还没有成片：${missing.join(', ')}`);
  let out = fl.out ? resolve(fl.out) : null;
  if (!out) { let n = 1; while (existsSync(join(pkg.root, `final.v${n}.mp4`))) n++; out = join(pkg.root, `final.v${n}.mp4`); }
  if (existsSync(out) && !fl.force) throw new Error(`${out} 已存在（--force 覆盖，或不给 --out 自动取下一个版本号）`);
  const mode = concat(files, out);
  console.log(`✓ ${files.length} 段拼成 ${out}（${mode === 'copy' ? '直接拷流' : '规格不一致，已重编码'}）`);
}

const HELP = `video-gen：投产包 → 视频模型 → 成片

  init                                 交互式初次设置：逐项输入 key（不回显）、TOS 桶与地域，写好凭据文件与配置
  config [--show]                      查看 / 修改配置（存在 skill 目录的 config.local.json）；凭据只显示有没有与来源
    --family <f>                       默认模型家族：${FAMILIES.join(' / ')}
    --for <f> [--provider gateway|official]   切换这一家使用网关还是官方
    --for <f> [--edit <p>] --env-file <路径> [--model m] [--resolution r] [--base-url u|default] [--params JSON]
    --refs-mode tos|base-url|command|data-url|none  [--refs-env-file tos.env] [--refs-expires 秒]
    --tos-bucket <桶> --tos-region <地域> [--tos-prefix p] [--tos-endpoint u]   TOS 非密设置，写 default 恢复默认
                                       [--refs-base-url u] [--refs-command "上传命令 {file}"]
    --ratio 16:9|9:16
  probe [--for f] [--provider p] | --all     连通测试：发一条文档写明会被直接拒绝的请求，不建任务、不扣费
  plan <包目录> [--segments E01-01,…]       预览每段的模型、秒数、参考图与预估费用，不提交
  submit <包目录> --yes [--segments …] [--force] [--seed n] [--allow-missing] [--dry-run]
  submit --prompt-file <f> [--ref img]… --seconds n --out <目录> [--id clip] --yes
  poll <包目录> [--wait] [--interval 秒] [--timeout 分钟]   查任务，成功的自动下载成片
  status <包目录>                           每段最新版本、状态、过期标记
  check <包目录>                            成片检查门（ffprobe）：时长、画幅、音轨、过期
  concat <包目录> [--out f.mp4]              按段序拼接每段最新成片（ffmpeg）

  以上命令都可以加 --for / --provider / --model / --resolution 临时覆盖配置。

  凭据读取顺序：环境变量 > env 文件（默认 ~/.config/video-gen/<接入方式>-<家族>.env、tos.env）> 默认值
    VIDEO_GEN_<家族>_<接入方式>_API_KEY / _BASE_URL（例 VIDEO_GEN_MINIMAX_GATEWAY_API_KEY）
    VIDEO_GEN_GATEWAY_API_KEY（四家共用一个网关 key）
    VIDEO_GEN_TOS_ACCESS_KEY / _SECRET_KEY / _BUCKET / _REGION（也认 TOS_*）
    VIDEO_GEN_HOME（凭据目录）　字段说明见 env.example`;

const [cmd, ...rest] = process.argv.slice(2);
const { pos, fl } = parse(rest);
const table = { init: () => cmdInit(), config: () => cmdConfig(fl), probe: () => cmdProbe(fl), plan: () => cmdPlan(pos, fl), submit: () => cmdSubmit(pos, fl),
  poll: () => cmdPoll(pos, fl), status: () => cmdStatus(pos, fl), check: () => cmdCheck(pos, fl), concat: () => cmdConcat(pos, fl) };
if (!cmd || fl.help || !table[cmd]) { console.log(HELP); process.exitCode = cmd && !table[cmd] && !fl.help ? 1 : 0; }
else {
  try { await table[cmd](); } catch (e) { console.error(`✗ ${e.message}`); process.exitCode = 1; }
}
