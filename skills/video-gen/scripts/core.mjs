// video-gen 核心：配置与凭据、HTTP、投产包读取、参考图转链接、任务记录（版本不覆盖）、估价、成片检查。
// 凭据只从配置里指定的 env 文件读，从不打印，也不写进任务记录。

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { adapter, FAMILIES, PROVIDERS } from './providers/index.mjs';
import { klingJwt } from './providers/kling-common.mjs';
import { mimeOf, objectKey, presign, putObject, tosConfig } from './tos.mjs';

export const SKILL_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** 配置放在 skill 目录（install.sh 是软链，重装不会冲掉）；文件名带 .local，不进版本控制。环境变量只给自测用。 */
export const CONFIG_PATH = process.env.VIDEO_GEN_CONFIG || join(SKILL_DIR, 'config.local.json');

const slot = () => ({ envFile: null, baseUrl: null, model: null, resolution: null, params: {} });
export const DEFAULT_CONFIG = {
  family: null,                 // 默认使用哪个模型家族：minimax / seedance / kling / wan
  ratio: '16:9',
  families: Object.fromEntries(FAMILIES.map((f) => [f, { provider: 'gateway', gateway: slot(), official: slot() }])),
  refs: { mode: null, command: null, baseUrl: null, envFile: null, expiresSec: 86400, tos: { bucket: null, region: null, prefix: null, endpoint: null } },   // 参考图怎么变成公网链接，见 SKILL.md「参考图」
  poll: { intervalSec: 10, timeoutMin: 40 },
};

export function loadConfig(path = CONFIG_PATH) {
  const raw = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  const families = {};
  for (const f of FAMILIES) {
    const r = raw.families?.[f] ?? {};
    families[f] = {
      provider: r.provider ?? 'gateway',
      gateway: { ...slot(), ...(r.gateway ?? {}) },
      official: { ...slot(), ...(r.official ?? {}) },
    };
  }
  return {
    ...DEFAULT_CONFIG, ...raw, families,
    refs: { ...DEFAULT_CONFIG.refs, ...(raw.refs ?? {}), tos: { ...DEFAULT_CONFIG.refs.tos, ...(raw.refs?.tos ?? {}) } },
    poll: { ...DEFAULT_CONFIG.poll, ...(raw.poll ?? {}) },
  };
}
export const saveConfig = (cfg, path = CONFIG_PATH) => writeFileSync(path, JSON.stringify(cfg, null, 2) + '\n', 'utf8');

export function configMissing(cfg, env = process.env) {
  const m = [];
  if (!cfg.family) m.push('默认使用哪个模型家族（minimax / seedance / kling / wan）');
  else {
    const st = setup(cfg);
    if (!hasModelCreds(modelCreds(st, env))) m.push(`${cfg.family} 的 ${st.provider} 凭据（运行 init，或设环境变量）`);
    if (!baseUrl(st, env).value) m.push(`${cfg.family} 的 ${st.provider} 接口地址（网关没有默认值：运行 init，或设 VIDEO_GEN_GATEWAY_BASE_URL）`);
  }
  if (cfg.refs.mode === 'tos') {
    const t = tosSettings(cfg.refs, env).items;
    const lack = ['TOS_ACCESS_KEY', 'TOS_SECRET_KEY', 'TOS_BUCKET', 'TOS_REGION'].filter((k) => !t[k].value);
    if (lack.length) m.push(`TOS 的 ${lack.join(' / ')}`);
  }
  return m;
}

/* ------------------------------------------------------------------ */
/* 凭据与端点                                                            */
/* ------------------------------------------------------------------ */

export function parseEnv(text) {
  const env = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return env;
}

export const expandHome = (p) => resolve(String(p).replace(/^~(?=$|\/)/, homedir()));
const tilde = (p) => (p.startsWith(homedir()) ? '~' + p.slice(homedir().length) : p);

/** 凭据目录：默认 ~/.config/video-gen，VIDEO_GEN_HOME 可改（团队统一放别处、自测隔离都靠它）。 */
export const credHome = (env = process.env) => expandHome(env.VIDEO_GEN_HOME || '~/.config/video-gen');
export const defaultEnvFile = (provider, family, env = process.env) => join(credHome(env), `${provider}-${family}.env`);
export const defaultTosFile = (env = process.env) => join(credHome(env), 'tos.env');
const readEnvFile = (p) => (p && existsSync(p) ? parseEnv(readFileSync(p, 'utf8')) : {});
export const envVarName = (family, provider, k) => `VIDEO_GEN_${family.toUpperCase()}_${provider.toUpperCase()}_${k}`;

/**
 * 模型凭据，逐项按「环境变量 > env 文件 > 默认值」找。返回每项 { value, source }，source 只写来源不写值。
 * 环境变量：VIDEO_GEN_<家族>_<接入方式>_<项>（例 VIDEO_GEN_MINIMAX_GATEWAY_API_KEY）；
 * 网关另认 VIDEO_GEN_GATEWAY_<项>，四家共用一个网关 key 时只设这一个。
 */
export function modelCreds(st, env = process.env) {
  const file = expandHome(st.slot.envFile || defaultEnvFile(st.provider, st.family, env));
  const vals = readEnvFile(file);
  const get = (k) => {
    const names = [envVarName(st.family, st.provider, k), ...(st.provider === 'gateway' ? [`VIDEO_GEN_GATEWAY_${k}`] : [])];
    for (const n of names) if (env[n]) return { value: env[n], source: `环境变量 ${n}` };
    if (vals[k]) return { value: vals[k], source: tilde(file) };
    return { value: '', source: null };
  };
  return { file, API_KEY: get('API_KEY'), BASE_URL: get('BASE_URL'), ACCESS_KEY: get('ACCESS_KEY'), SECRET_KEY: get('SECRET_KEY') };
}
export const hasModelCreds = (c) => !!c.API_KEY.value || (!!c.ACCESS_KEY.value && !!c.SECRET_KEY.value);

/**
 * TOS 设置。密钥（AK / SK）：环境变量 > tos.env；非密设置（桶、地域、前缀、端点）：环境变量 > config.local.json > tos.env > 默认。
 * 环境变量先认 VIDEO_GEN_TOS_*，再认火山 SDK 通用的 TOS_*。
 */
export function tosSettings(refsCfg = {}, env = process.env) {
  const file = expandHome(refsCfg.envFile || defaultTosFile(env));
  const vals = readEnvFile(file);
  const fromCfg = { TOS_BUCKET: refsCfg.tos?.bucket, TOS_REGION: refsCfg.tos?.region, TOS_PREFIX: refsCfg.tos?.prefix, TOS_ENDPOINT: refsCfg.tos?.endpoint };
  const secret = new Set(['TOS_ACCESS_KEY', 'TOS_SECRET_KEY']);
  const items = {};
  for (const k of ['TOS_ACCESS_KEY', 'TOS_SECRET_KEY', 'TOS_BUCKET', 'TOS_REGION', 'TOS_PREFIX', 'TOS_ENDPOINT', 'TOS_PATH_STYLE']) {
    items[k] = { value: '', source: null, secret: secret.has(k) };
    for (const n of [`VIDEO_GEN_${k}`, k]) if (env[n]) { items[k] = { ...items[k], value: env[n], source: `环境变量 ${n}` }; break; }
    if (items[k].value) continue;
    if (!secret.has(k) && fromCfg[k]) items[k] = { ...items[k], value: fromCfg[k], source: 'config.local.json' };
    else if (vals[k]) items[k] = { ...items[k], value: vals[k], source: tilde(file) };
  }
  return { file, items };
}

/** 选定 family 与 provider 后的完整设置：适配器 + 模型 + 分辨率 + 端点。命令行覆盖优先。 */
export function setup(cfg, over = {}) {
  const family = over.family || cfg.family;
  if (!family) throw new Error('没有选模型家族：先运行 config --family <minimax|seedance|kling|wan>，或加 --for');
  if (!FAMILIES.includes(family)) throw new Error(`不认识的模型家族 ${family}（可用：${FAMILIES.join(' / ')}）`);
  const fam = cfg.families[family];
  const provider = over.provider || fam.provider;
  if (!PROVIDERS.includes(provider)) throw new Error(`不认识的接入方式 ${provider}（可用：${PROVIDERS.join(' / ')}）`);
  const a = adapter(family, provider);
  const s = fam[provider];
  return {
    adapter: a, family, provider, slot: s,
    model: over.model || s.model || a.defaults.model,
    resolution: over.resolution || s.resolution || a.defaults.resolution,
    ratio: over.ratio || cfg.ratio,
    params: { ...(s.params ?? {}), ...(over.params ?? {}) },
  };
}

/** key 与 base URL。base URL：环境变量 > config 里的 --base-url > env 文件 > 适配器默认。官方可灵只给 AK + SK 时签 JWT。 */
export function baseUrl(st, env = process.env, c = modelCreds(st, env)) {
  const baseFromEnv = c.BASE_URL.source?.startsWith('环境变量') ? c.BASE_URL : null;
  const pick = baseFromEnv ?? (st.slot.baseUrl ? { value: st.slot.baseUrl, source: 'config.local.json' } : null)
    ?? (c.BASE_URL.value ? c.BASE_URL : null)
    ?? (st.adapter.defaults.baseUrl ? { value: st.adapter.defaults.baseUrl, source: '适配器默认' } : { value: '', source: null });
  return { value: pick.value.replace(/\/+$/, ''), source: pick.source };
}

export function endpoint(st, env = process.env) {
  const c = modelCreds(st, env);
  const base = baseUrl(st, env, c).value;
  if (!base) throw new Error(`${st.family} / ${st.provider} 没有接口地址（网关没有默认值）：运行 init，或设环境变量 VIDEO_GEN_GATEWAY_BASE_URL / ${envVarName(st.family, st.provider, 'BASE_URL')}，或在 ${tilde(c.file)} 里写 BASE_URL=…`);
  let auth = c.API_KEY.value ? `Bearer ${c.API_KEY.value}` : '';
  if (!auth && st.family === 'kling' && c.ACCESS_KEY.value && c.SECRET_KEY.value) auth = `Bearer ${klingJwt(c.ACCESS_KEY.value, c.SECRET_KEY.value)}`;
  if (!auth) throw new Error(`${st.family} / ${st.provider} 没有凭据：运行 init，或设环境变量 ${envVarName(st.family, st.provider, 'API_KEY')}，或在 ${tilde(c.file)} 里写 API_KEY=…`);
  return { base, auth };
}

/** 发一个请求，返回 { status, json }。错误信息只带接口返回的 message，不带请求头。 */
export async function call(ep, req, { fetchImpl = fetch, timeoutMs = 120_000 } = {}) {
  const r = await fetchImpl(ep.base + req.path, {
    method: req.method,
    headers: { Authorization: ep.auth, ...(req.body ? { 'Content-Type': 'application/json' } : {}), ...(req.headers ?? {}) },
    body: req.body ? JSON.stringify(req.body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = { _text: text.slice(0, 500) }; }
  return { status: r.status, json };
}

export function apiError(res) {
  const j = res.json ?? {};
  const msg = j.error?.message ?? j.message ?? j.base_resp?.status_msg ?? j.error ?? j._text ?? '';
  const rid = j.request_id ?? j.requestId ?? '';
  return `HTTP ${res.status}${typeof msg === 'string' && msg ? `：${msg.slice(0, 600)}` : ''}${rid ? `（request_id ${rid}）` : ''}`;
}

/* ------------------------------------------------------------------ */
/* 投产包                                                                */
/* ------------------------------------------------------------------ */

/** 提示词正文 = 第一条 --- 分隔线以下（novel-storyboard export 的头部是给人看的附件说明）。 */
export function promptBody(md) {
  const i = md.indexOf('\n---\n');
  return (i >= 0 ? md.slice(i + 5) : md).trim();
}

/**
 * 读 novel-storyboard export 的投产包：manifest.json（H3）或 seedance-manifest.json（Seedance）。
 * 返回每段的提示词、按序的参考图、缺图。路径相对包目录解析；
 * export --out <子目录> 导出的 manifest 路径带着导出时的目录前缀（例 投产包/E01-01/ref-1.png），
 * 原路径找不到时依次去掉开头的目录层级再找。
 */
export function locateInPackage(root, p) {
  const parts = String(p).split(/[\\/]+/).filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const f = join(root, ...parts.slice(i));
    if (existsSync(f)) return f;
  }
  for (let i = 0; i < parts.length; i++) {
    const f = join(root, ...parts.slice(i));
    if (existsSync(dirname(f))) return f;   // 文件缺了：落在父目录存在的那一层，缺图清单照实列出
  }
  return join(root, p);
}

export function loadPackage(dir) {
  const root = resolve(dir);
  const h3 = join(root, 'manifest.json'), sd = join(root, 'seedance-manifest.json');
  const kind = existsSync(h3) ? 'h3' : existsSync(sd) ? 'seedance' : null;
  if (!kind) throw new Error(`${root} 里没有 manifest.json 或 seedance-manifest.json——先用 novel-storyboard export 导出投产包，或改用 --prompt-file 单条提交`);
  const list = JSON.parse(readFileSync(kind === 'h3' ? h3 : sd, 'utf8'));
  const segments = list.map((m) => {
    const promptFile = locateInPackage(root, m.prompt);
    const refs = m.attachments
      ? m.attachments.map((a) => { const f = locateInPackage(root, a.path); return { file: f, label: a.label ?? '', present: existsSync(f) }; })
      : (m.pictures ?? []).map((p) => { const f = locateInPackage(root, p); return { file: f, label: 'frame', present: existsSync(f) }; });
    return {
      id: m.segment,
      seconds: m.seconds,
      mode: m.mode ?? kind,
      promptFile,
      prompt: existsSync(promptFile) ? promptBody(readFileSync(promptFile, 'utf8')) : null,
      refs,
      missing: refs.filter((r) => !r.present).map((r) => relative(root, r.file)),
    };
  });
  return { root, kind, segments };
}

/** 单条提交：一份提示词文件 + 若干参考图，当作只有一段的包。 */
export function singleSegment({ promptFile, refs = [], seconds, id = 'clip', out = '.' }) {
  const root = resolve(out);
  const files = refs.map((f) => resolve(f));
  return {
    root, kind: 'single',
    segments: [{
      id, seconds: Number(seconds), mode: 'single', promptFile: resolve(promptFile),
      prompt: promptBody(readFileSync(promptFile, 'utf8')),
      refs: files.map((f) => ({ file: f, label: '', present: existsSync(f) })),
      missing: files.filter((f) => !existsSync(f)),
    }],
  };
}

/** 提示词里的参考图写法换成目标家族的：H3 包写 <Picture n>，Seedance 包写 @图片n。 */
export function rewriteRefTokens(prompt, a) {
  return prompt
    .replace(/<Picture (\d+)>/g, (_, n) => a.refToken(Number(n)))
    .replace(/@图片(\d+)/g, (_, n) => a.refToken(Number(n)));
}

/** 段的生成秒数：接口只收整数秒，向上取整（宁长勿短，剪辑时再修）。 */
export const genSeconds = (s) => Math.max(1, Math.ceil(Number(s) - 1e-9));

/* ------------------------------------------------------------------ */
/* 参考图 → 公网链接                                                      */
/* ------------------------------------------------------------------ */

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

/**
 * 四家接口都只收公网可下载的链接。三种做法：
 *   base-url  你把包目录同步到一个静态地址（OSS / COS / CDN），链接 = baseUrl + 相对包目录的路径
 *   command   你给一条上传命令，{file} 换成本地路径，命令最后一行输出链接；同一张图（按内容哈希）只传一次
 *   data-url  直接内联 base64（只有部分官方接口认，网关 Seedance 明确不认）
 *   tos       火山引擎 TOS 私有桶：按内容哈希上传一次，每次提交现签限时下载链接（异步，见 resolveRefs）
 */
export function refUrls(refs, refsCfg, root, { run = spawnSync } = {}) {
  if (!refs.length) return [];
  const mode = refsCfg.mode;
  if (!mode) throw new Error('这一段带参考图，但还没配置参考图怎么变成公网链接：运行 config --refs-mode base-url|command|data-url（见 SKILL.md「参考图」）');
  const cacheFile = join(root, '.video-gen', 'refs.json');
  const cache = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : {};
  const out = refs.map((r) => {
    const buf = readFileSync(r.file);
    if (mode === 'data-url') return `data:${MIME[extname(r.file).toLowerCase()] ?? 'image/png'};base64,${buf.toString('base64')}`;
    if (mode === 'base-url') {
      if (!refsCfg.baseUrl) throw new Error('refs.mode = base-url 但没给 --refs-base-url');
      const rel = relative(root, r.file).split(sep).map(encodeURIComponent).join('/');
      return refsCfg.baseUrl.replace(/\/+$/, '') + '/' + rel;
    }
    if (mode === 'command') {
      if (!refsCfg.command) throw new Error('refs.mode = command 但没给 --refs-command');
      const key = sha256(buf);
      if (cache[key]) return cache[key];
      const q = `'${r.file.replace(/'/g, `'\\''`)}'`;
      const res = run('sh', ['-c', refsCfg.command.replaceAll('{file}', q)], { encoding: 'utf8', timeout: 5 * 60_000 });
      const url = String(res.stdout ?? '').trim().split('\n').pop()?.trim();
      if (res.status !== 0 || !/^https?:\/\//.test(url ?? '')) throw new Error(`参考图上传命令失败（退出码 ${res.status}）：${String(res.stderr ?? '').trim().slice(0, 300) || '最后一行不是 http(s) 链接'}`);
      cache[key] = url;
      return url;
    }
    throw new Error(`不认识的 refs.mode ${mode}（可用：tos / base-url / command / data-url）`);
  });
  if (mode === 'command') { mkdirSync(dirname(cacheFile), { recursive: true }); writeFileSync(cacheFile, JSON.stringify(cache, null, 2) + '\n'); }
  return out;
}

/** 提交时使用的入口：tos 需要网络上传，其余三种同步处理。 */
export async function resolveRefs(refs, refsCfg, root, { fetchImpl = fetch, now } = {}) {
  if (refsCfg.mode !== 'tos' || !refs.length) return refUrls(refs, refsCfg, root);
  const s = tosSettings(refsCfg);
  const t = tosConfig(Object.fromEntries(Object.entries(s.items).filter(([, v]) => v.value).map(([k, v]) => [k, v.value])));   // 没设的项不传，走默认（空前缀会把图传到桶根目录）
  const cacheFile = join(root, '.video-gen', 'refs.json');
  const cache = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : {};
  const urls = [];
  for (const r of refs) {
    const buf = readFileSync(r.file);
    const key = objectKey(t, buf, r.file);
    const ck = `tos:${t.bucket}/${key}`;
    if (!cache[ck]) { await putObject(t, key, buf, { contentType: mimeOf(r.file), fetchImpl }); cache[ck] = new Date().toISOString(); }
    urls.push(presign(t, key, { expires: refsCfg.expiresSec ?? 86400, now }));
  }
  mkdirSync(dirname(cacheFile), { recursive: true });
  writeFileSync(cacheFile, JSON.stringify(cache, null, 2) + '\n');
  return urls;
}

/* ------------------------------------------------------------------ */
/* 任务记录：<段>/<段>.v<N>.task.json + <段>.v<N>.mp4，重出不覆盖            */
/* ------------------------------------------------------------------ */

export const segDir = (root, id) => join(root, id);

export function versions(root, id) {
  const d = segDir(root, id);
  if (!existsSync(d)) return [];
  const re = new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.v(\\d+)\\.task\\.json$`);
  return readdirSync(d).map((f) => f.match(re)).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => a - b);
}

export const taskPath = (root, id, v) => join(segDir(root, id), `${id}.v${v}.task.json`);
export const videoPath = (root, id, v) => join(segDir(root, id), `${id}.v${v}.mp4`);
export const readTask = (root, id, v) => JSON.parse(readFileSync(taskPath(root, id, v), 'utf8'));
export function writeTask(root, t) {
  mkdirSync(segDir(root, t.segment), { recursive: true });
  writeFileSync(taskPath(root, t.segment, t.version), JSON.stringify(t, null, 2) + '\n');
}
export function latestTask(root, id) {
  const vs = versions(root, id);
  return vs.length ? readTask(root, id, vs.at(-1)) : null;
}
/** 最新一版成功的成片（重出失败时，上一版成片仍然可用）。 */
export function latestDone(root, id) {
  for (const v of versions(root, id).reverse()) {
    const t = readTask(root, id, v);
    if (t.status === 'succeeded' && t.file && existsSync(join(root, t.file))) return t;
  }
  return null;
}

/** 指纹：提示词与参考图任何一样变了，已有成片标「过期」。 */
export function fingerprint(seg, st) {
  return {
    prompt: sha256(seg.prompt ?? ''),
    refs: seg.refs.map((r) => (existsSync(r.file) ? sha256(readFileSync(r.file)) : 'missing')),
    seconds: genSeconds(seg.seconds),
    family: st.family, provider: st.provider, model: st.model, resolution: st.resolution, ratio: st.ratio,
  };
}
export const sameInputs = (a, b) => !!a && !!b && a.prompt === b.prompt && JSON.stringify(a.refs) === JSON.stringify(b.refs) && a.seconds === b.seconds;

/* ------------------------------------------------------------------ */
/* 估价：网关 GET /v1/models 带账户实际单价                                 */
/* ------------------------------------------------------------------ */

const DIMS = { '480': [864, 496], '720': [1280, 720], '768': [1366, 768], '1080': [1920, 1080], '2k': [2560, 1440], '4k': [3840, 2160] };
const resKey = (r) => String(r).toLowerCase().replace(/p$/, '');

/** 按 pricing.units 估一段的费用（美元）。找不到对应档位返回 null，不瞎猜。 */
export function estimate(pricing, { seconds, resolution, refs = 0, ratio = '16:9' }) {
  if (!pricing?.units?.length) return null;
  let total = 0, known = false;
  const rk = resKey(resolution);
  for (const u of pricing.units) {
    const prices = u.by?.prices ?? {};
    const matching = Object.entries(prices).filter(([k]) => resKey(k.split('_')[0]) === rk);
    if (u.metric === 'video_seconds') {
      const p = matching.length ? Math.max(...matching.map(([, v]) => v)) : (Object.keys(prices).length ? null : u.price);
      if (p == null) return null;
      total += p * seconds; known = true;
    } else if (u.metric === 'video_tokens') {
      const hit = matching.find(([k]) => k.endsWith('no_ref')) ?? matching[0];
      if (!hit) return null;
      let [w, h] = DIMS[rk] ?? [];
      if (!w) return null;
      if (ratio === '9:16') [w, h] = [h, w];
      total += hit[1] * (seconds * w * h * 24 / 1024); known = true;
    } else if (u.metric === 'image_input_count') {
      total += Math.max(0, refs - (u.free_units ?? 0)) * u.price;
    }
  }
  return known ? total : null;
}

/* ------------------------------------------------------------------ */
/* 成片：下载、检查、拼接                                                  */
/* ------------------------------------------------------------------ */

export async function download(url, dest, { fetchImpl = fetch } = {}) {
  const r = await fetchImpl(url, { signal: AbortSignal.timeout(10 * 60_000) });
  if (!r.ok) throw new Error(`下载成片失败 HTTP ${r.status}（链接一般 24 小时有效）`);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
}

export function hasBin(bin) {
  return spawnSync(bin, ['-version'], { encoding: 'utf8' }).status === 0;
}

export function probeVideo(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', file], { encoding: 'utf8' });
  if (r.status !== 0) return { error: (r.stderr || 'ffprobe 失败').trim().slice(0, 300) };
  const j = JSON.parse(r.stdout);
  const v = j.streams?.find((s) => s.codec_type === 'video');
  return { duration: Number(j.format?.duration ?? 0), width: v?.width ?? 0, height: v?.height ?? 0, hasVideo: !!v, hasAudio: !!j.streams?.find((s) => s.codec_type === 'audio') };
}

/** 成片检查门：有画面、时长不短于要求的 0.5 秒以上、画幅方向与比例一致、有音轨。 */
export function checkVideo(info, { seconds, ratio }) {
  const problems = [];
  if (info.error) return [`读不出：${info.error}`];
  if (!info.hasVideo) problems.push('没有画面流');
  if (info.duration + 0.5 < seconds) problems.push(`时长 ${info.duration.toFixed(2)} 秒，短于要求的 ${seconds} 秒`);
  const [rw, rh] = String(ratio).split(':').map(Number);
  if (rw && rh && info.width && info.height && Math.abs(info.width / info.height - rw / rh) > 0.06) problems.push(`画幅 ${info.width}×${info.height}，不是 ${ratio}`);
  if (!info.hasAudio) problems.push('没有音轨（台词和声景会丢）');
  return problems;
}

/** 按段序拼接；先试直接拷流，规格不一致时重编码。 */
export function concat(files, out) {
  const list = join(dirname(out), `.concat-${process.pid}.txt`);
  writeFileSync(list, files.map((f) => `file '${f.replace(/'/g, `'\\''`)}'`).join('\n') + '\n');
  let r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', out], { encoding: 'utf8' });
  let mode = 'copy';
  if (r.status !== 0) {
    mode = 'reencode';
    const inputs = files.flatMap((f) => ['-i', f]);
    const first = probeVideo(files[0]);
    const scale = files.map((_, i) => `[${i}:v]scale=${first.width}:${first.height}:force_original_aspect_ratio=decrease,pad=${first.width}:${first.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24[v${i}]`).join(';');
    const pairs = files.map((_, i) => `[v${i}][${i}:a]`).join('');
    r = spawnSync('ffmpeg', ['-y', '-v', 'error', ...inputs, '-filter_complex', `${scale};${pairs}concat=n=${files.length}:v=1:a=1[v][a]`, '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-crf', '18', '-c:a', 'aac', out], { encoding: 'utf8' });
  }
  spawnSync('rm', ['-f', list]);
  if (r.status !== 0) throw new Error(`ffmpeg 拼接失败：${(r.stderr || '').trim().slice(0, 400)}`);
  return mode;
}
