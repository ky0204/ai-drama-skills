#!/usr/bin/env node
// video-gen 自测：不调真实接口、不花额度。
// 逐个检查 8 个适配器的请求体与响应解析、估价、参考图链接、版本与过期，
// 再起一个本地假服务器，把 submit → poll → 下载 → status → check → concat 整条跑一遍（每个适配器各一次）。

import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHmac } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { configMissing, credHome, endpoint, envVarName, modelCreds, tosSettings } from './core.mjs';
import { looksDoubled, writeEnv } from './init.mjs';
import { statSync } from 'node:fs';
import {
  checkVideo, estimate, fingerprint, genSeconds, loadPackage, parseEnv, promptBody, refUrls, rewriteRefTokens, sameInputs, setup, loadConfig,
} from './core.mjs';
import { adapter, allAdapters, FAMILIES, PROVIDERS } from './providers/index.mjs';
import { klingJwt } from './providers/kling-common.mjs';
import { normStatus } from './providers/shared.mjs';
import { objectKey, objectUrl, presign, tosConfig } from './tos.mjs';

const HERE = resolve(import.meta.dirname);
// 隔离：不读本机真实凭据目录与环境变量里的 key
for (const k of Object.keys(process.env)) if (/^(VIDEO_GEN_|TOS_)/.test(k)) delete process.env[k];
process.env.VIDEO_GEN_HOME = mkdtempSync(join(tmpdir(), 'vg-home-'));
const CLI = join(HERE, 'video-gen.mjs');
const EXAMPLE = resolve(HERE, '..', 'examples', '纸船-package');
let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.log(`✗ ${msg}`); } };
const redact = (x) => JSON.stringify(x)?.replace(/(sk-inf-v1-|sk-|AKLT)[A-Za-z0-9+/=_-]{8,}/g, '$1***');   // 失败输出不打印疑似 key
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg}\n    得到 ${redact(a)}\n    期望 ${redact(b)}`);

/** 生成一张纯色 PNG（自测用参考图，不进版本控制）。 */
function png(w, h, rgb) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgb).flat())]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}

const job = (over = {}) => ({ prompt: 'p', refs: [], seconds: 10, ratio: '16:9', resolution: '720p', model: 'm', params: {}, ...over });
const refs2 = [{ url: 'https://x/1.png' }, { url: 'https://x/2.png' }];

/* ---------------- 状态归一 ---------------- */
eq(['pending', 'preparing', 'submitted', 'PENDING', 'queued'].map(normStatus), Array(5).fill('queued'), '排队类状态归一成 queued');
eq(['processing', 'RUNNING', 'running'].map(normStatus), Array(3).fill('running'), '生成中类状态归一成 running');
eq(['completed', 'succeeded', 'SUCCEEDED'].map(normStatus), Array(3).fill('succeeded'), '成功类状态归一成 succeeded');
eq(['failed', 'FAILED', 'cancelled', 'CANCELED', 'UNKNOWN', 'expired'].map(normStatus), Array(6).fill('failed'), '失败、取消、过期都算终态失败');
eq(normStatus('weird'), 'running', '不认识的状态词当作还在跑');

/* ---------------- 适配器登记 ---------------- */
eq(allAdapters().length, 8, '四个家族 × 网关与官方 = 8 个适配器');
for (const a of allAdapters()) {
  for (const k of ['submit', 'taskId', 'poll', 'parse', 'probe', 'refToken']) ok(typeof a[k] === 'function', `${a.provider}/${a.family} 缺 ${k}`);
  ok(a.defaults.model && a.defaults.resolution, `${a.provider}/${a.family} 缺默认 model / resolution`);
  ok(a.provider === 'gateway' ? !a.defaults.baseUrl : !!a.defaults.baseUrl, `${a.provider}/${a.family}：网关不该有默认地址，官方该有`);
  const pr = a.probe({ model: 'm' });
  ok(pr.method === 'POST' && pr.path.startsWith('/'), `${a.provider}/${a.family} 探测请求是 POST`);
}
eq(allAdapters().filter((a) => a.provider === 'official').map((a) => a.verified), ['unverified', 'unverified', 'unverified', 'unverified'], '官方适配器全部标「未实测」');
let threw = false; try { adapter('sora', 'gateway'); } catch { threw = true; } ok(threw, '不认识的家族报错');

/* ---------------- 网关 · MiniMax H3 ---------------- */
{
  const a = adapter('minimax', 'gateway');
  const r = a.submit(job({ refs: refs2, resolution: '768p', model: 'minimax-h3', seed: 7 }));
  eq(r.path, '/v1/video/generate', 'H3 网关走 /v1/video/generate');
  eq(r.body.content, [{ type: 'text', text: 'p' }, { type: 'image_url', image_url: { url: 'https://x/1.png' }, role: 'reference_image' }, { type: 'image_url', image_url: { url: 'https://x/2.png' }, role: 'reference_image' }], 'H3 content：文本 + 按序参考图');
  eq([r.body.resolution, r.body.duration, r.body.ratio, r.body.seed], ['768P', 10, '16:9', undefined], 'H3 分辨率大写、秒数整数、seed 不发（网关忽略）');
  eq(a.taskId({ task: { id: 'mvt-1' } }), 'mvt-1', 'H3 读 task.id');
  eq(a.poll('mvt-1').path, '/v1/video/tasks/mvt-1', 'H3 查询路径');
  eq(a.parse({ task: { status: 'completed', outputs: ['https://v/1.mp4'], error: null } }), { status: 'succeeded', raw: 'completed', videoUrl: 'https://v/1.mp4', error: null }, 'H3 完成态解析');
  eq(a.parse({ task: { status: 'failed', outputs: [], error: 'video description contains sensitive content' } }).error, 'video description contains sensitive content', 'H3 失败原因');
  eq(a.refToken(2), '<Picture 2>', 'H3 提示词保留 <Picture n>');
  eq(a.probe({ model: 'minimax-h3' }).body.content[0].text, '', 'H3 探测：空提示词（文档写明 400）');
}

/* ---------------- 网关 · Seedance ---------------- */
{
  const a = adapter('seedance', 'gateway');
  const r20 = a.submit(job({ refs: refs2, model: 'doubao-seedance-2-0-260128-max', seed: 3 }));
  eq(r20.path, '/v2/video/generate', 'Seedance 网关走 /v2（网关替你上传素材）');
  eq([r20.body.generate_audio, r20.body.seed, r20.body.omni_reference_task_type], [true, 3, undefined], '2.0 带音频、传 seed、不传任务类型');
  const r25 = a.submit(job({ refs: refs2, model: 'doubao-seedance-2-5-260628-max' }));
  eq(r25.body.omni_reference_task_type, 'reference', '2.5 带参考图时锁定 reference，防止被判成视频编辑');
  eq(a.submit(job({ model: 'doubao-seedance-2-6-261215-max' })).body.omni_reference_task_type, undefined, '没有参考图不传任务类型');
  eq(a.poll('mvt-9').path, '/v2/video/tasks/mvt-9', 'Seedance 查询走 /v2');
  eq(a.parse({ task: { status: 'preparing', outputs: [] } }).status, 'queued', 'preparing（素材上传中）算排队');
  eq(a.refToken(1), '@Image1', 'Seedance 写 @Image1');
  eq(a.probe({ model: 'x' }).body.duration, 1, 'Seedance 探测：duration 1（文档写明立即 400）');
}

/* ---------------- 网关 · 万相 ---------------- */
{
  const a = adapter('wan', 'gateway');
  const r = a.submit(job({ refs: refs2, resolution: '720P', model: 'wan3.0-video-prime', seed: 5 }));
  eq([r.path, r.body.resolution, r.body.prompt_extend, r.body.generate_audio, r.body.seed], ['/v1/video/generate', '720p', false, true, 5], '万相：/v1、小写分辨率、关掉提示词改写、带音频');
  eq(a.submit(job({ params: { prompt_extend: true } })).body.prompt_extend, true, 'params 能覆盖默认');
  eq(a.refToken(3), '图3', '万相写 图3');
}

/* ---------------- 可灵（网关与官方同一格式） ---------------- */
for (const p of PROVIDERS) {
  const a = adapter('kling', p);
  const t2v = a.submit(job({ model: 'kling-4.0', resolution: '720P' }));
  eq([t2v.path, t2v.body], ['/text-to-video/kling-4.0', { prompt: 'p', settings: { resolution: '720p', duration: 10, aspect_ratio: '16:9' } }], `可灵 ${p}：没有参考图走文生视频，分辨率小写`);
  const omni = a.submit(job({ model: 'kling-4.0', refs: refs2 }));
  eq(omni.path, '/omni-video/kling-4.0', `可灵 ${p}：有参考图走全能参考`);
  eq(omni.body.contents, [{ type: 'prompt', text: 'p' }, { type: 'refer_image', url: 'https://x/1.png', id: 'image_1' }, { type: 'refer_image', url: 'https://x/2.png', id: 'image_2' }], `可灵 ${p}：参考图带 id image_n`);
  eq(a.refToken(2), '@image_2', `可灵 ${p}：提示词写 @image_n`);
  eq(a.taskId({ code: 0, data: { id: '950079555921253320', status: 'submitted' } }), '950079555921253320', `可灵 ${p}：读 data.id`);
  eq(a.poll('9').path, '/tasks?task_ids=9', `可灵 ${p}：查询路径`);
  eq(a.parse({ code: 0, data: [{ id: '9', status: 'succeeded', outputs: [{ type: 'video', url: 'https://v/k.mp4' }] }] }).videoUrl, 'https://v/k.mp4', `可灵 ${p}：读 outputs[].url`);
  eq(a.parse({ code: 0, data: [] }).status, 'failed', `可灵 ${p}：查不到任务算失败`);
  eq(a.parse({ code: 1201, message: 'bad' }).error, '1201: bad', `可灵 ${p}：业务码报错`);
}
eq(adapter('kling', 'official').defaults.baseUrl, 'https://api-beijing.klingai.com', '可灵官方默认国内站');
{
  const tok = klingJwt('ak', 'sk', 1000);
  const [h, b, s] = tok.split('.');
  eq(JSON.parse(Buffer.from(b, 'base64url')), { iss: 'ak', exp: 2800, nbf: 995 }, '可灵 AK/SK：JWT 载荷');
  eq(s, createHmac('sha256', 'sk').update(`${h}.${b}`).digest('base64url'), '可灵 AK/SK：HS256 签名');
}

/* ---------------- 官方 · MiniMax / 百炼 / 方舟 ---------------- */
{
  const a = adapter('minimax', 'official');
  const r = a.submit(job({ refs: refs2, model: 'MiniMax-H3', resolution: '768p' }));
  eq([r.path, r.body.resolution, r.body.aigc_watermark], ['/v2/video_generation', '768P', false], 'MiniMax 官方：/v2/video_generation');
  eq(a.taskId({ task_id: '456782938411463' }), '456782938411463', 'MiniMax 官方：读 task_id');
  eq(a.poll('4').path, '/v2/query/video_generation/4', 'MiniMax 官方：查询路径');
  eq(a.parse({ task: { status: 'succeeded', content: { url: 'https://v/m.mp4' } } }).videoUrl, 'https://v/m.mp4', 'MiniMax 官方：读 content.url');
  eq(a.parse({ task: { status: 'failed', error: { code: '1026', message: 'sensitive' } } }).error, '1026: sensitive', 'MiniMax 官方：失败原因');
  eq(a.probe({ model: 'x' }).body.ratio, 'adaptive', 'MiniMax 官方探测：纯文本 + adaptive（文档写明 400）');
}
{
  const a = adapter('wan', 'official');
  const r = a.submit(job({ refs: refs2, model: 'wan3.0-video', resolution: '720p', seed: 9 }));
  eq(r.path, '/services/aigc/video-generation/video-synthesis', '百炼：创建任务路径');
  eq(r.headers['X-DashScope-Async'], 'enable', '百炼：带异步头');
  eq(r.body.input, { prompt: 'p', media: [{ type: 'reference_image', url: 'https://x/1.png' }, { type: 'reference_image', url: 'https://x/2.png' }] }, '百炼：参考图进 input.media');
  eq(r.body.parameters, { resolution: '720P', ratio: '16:9', duration: 10, audio: true, seed: 9, prompt_extend: false }, '百炼：parameters 大写分辨率');
  eq(a.submit(job()).body.input.media, undefined, '百炼：没有参考图不发 media');
  eq(a.taskId({ output: { task_id: 'c1', task_status: 'PENDING' } }), 'c1', '百炼：读 output.task_id');
  eq(a.poll('c1').path, '/tasks/c1', '百炼：查询路径');
  eq(a.parse({ output: { task_status: 'FAILED', code: 'InvalidParameter', message: 'duration' } }), { status: 'failed', raw: 'FAILED', videoUrl: null, error: 'InvalidParameter: duration' }, '百炼：失败解析');
}
{
  const a = adapter('seedance', 'official');
  const r = a.submit(job({ refs: refs2, model: 'doubao-seedance-2-0-260128' }));
  eq([r.path, r.body.watermark, r.body.content.length], ['/contents/generations/tasks', false, 3], '方舟：创建任务路径与 content');
  eq(a.taskId({ id: 'cgt-1' }), 'cgt-1', '方舟：读 id');
  eq(a.parse({ status: 'succeeded', content: { video_url: 'https://v/s.mp4' } }).videoUrl, 'https://v/s.mp4', '方舟：读 content.video_url');
}

/* ---------------- 提示词与投产包 ---------------- */
eq(promptBody('# 头\n说明\n\n---\n\n正文\n'), '正文', '提示词只取分隔线以下');
eq(rewriteRefTokens('<Picture 1> 和 @图片2', adapter('seedance', 'gateway')), '@Image1 和 @Image2', '参考图写法换成 Seedance 的');
eq(rewriteRefTokens('<Picture 2>', adapter('kling', 'gateway')), '@image_2', '参考图写法换成可灵的');
eq(rewriteRefTokens('<Picture 2>', adapter('minimax', 'gateway')), '<Picture 2>', 'H3 原样保留');
eq([genSeconds(10), genSeconds(9.5), genSeconds(12.000001)], [10, 10, 13], '秒数向上取整');
{
  const pkg = loadPackage(EXAMPLE);
  eq([pkg.kind, pkg.segments.length, pkg.segments[0].id, pkg.segments[0].refs.length], ['h3', 1, 'E01-01', 2], '读样例 H3 投产包');
  ok(pkg.segments[0].prompt.startsWith('subject_definitions:'), '样例提示词去掉了头部说明');
  eq(pkg.segments[0].missing, ['E01-01/ref-1.png', 'E01-01/ref-2.png'], '样例不带参考图，缺图如实列出');
}
{
  // export --out <子目录> 导出的 manifest 路径带着目录前缀
  const d = mkdtempSync(join(tmpdir(), 'vg-pfx-'));
  const seg = join(d, 'E01-01');
  cpSync(join(EXAMPLE, 'E01-01'), seg, { recursive: true });
  writeFileSync(join(seg, 'ref-1.png'), 'x');
  writeFileSync(join(d, 'manifest.json'), JSON.stringify([{ segment: 'E01-01', mode: 'ref2va', seconds: 5, prompt: '投产包/E01-01/prompt.md',
    attachments: [{ path: '投产包/E01-01/ref-1.png', label: 'S01' }, { path: '投产包/E01-01/ref-2.png', label: 'C01' }] }]));
  const pkg = loadPackage(d);
  ok(pkg.segments[0].prompt?.startsWith('subject_definitions:'), '带目录前缀的提示词路径也能找到');
  eq([pkg.segments[0].refs[0].present, pkg.segments[0].missing], [true, ['E01-01/ref-2.png']], '带目录前缀的参考图路径也能找到，缺的照实列出');
  rmSync(d, { recursive: true, force: true });
}
eq(parseEnv('# c\nAPI_KEY="k 1"\nBASE_URL=https://h/\n'), { API_KEY: 'k 1', BASE_URL: 'https://h/' }, '读 env 文件');

/* ---------------- 估价 ---------------- */
{
  const h3 = { units: [{ metric: 'video_seconds', price: 0.08, by: { key: 'resolution', prices: { '768P': 0.08, '480P': 0.05 } } }, { metric: 'image_input_count', price: 0.04, free_units: 5 }] };
  eq(+estimate(h3, { seconds: 10, resolution: '768P', refs: 3 }).toFixed(4), 0.8, 'H3：秒单价 × 秒数，5 张以内参考图免费');
  eq(+estimate(h3, { seconds: 10, resolution: '768P', refs: 7 }).toFixed(4), 0.88, 'H3：超出 5 张的参考图按张计');
  const sd = { units: [{ metric: 'video_tokens', by: { key: 'bucket', prices: { '480p_no_ref': 1e-5, '720p_no_ref': 2e-5, '720p_with_ref': 1e-5 } } }] };
  eq(+estimate(sd, { seconds: 4, resolution: '720p' }).toFixed(4), +(2e-5 * 4 * 1280 * 720 * 24 / 1024).toFixed(4), 'Seedance：按 token 公式估，参考图走 no_ref 档');
  const kl = { units: [{ metric: 'video_seconds', by: { key: 'bucket', prices: { '720p_silent': 0.03, '720p_audio': 0.1, '1080p_audio': 0.2 } } }] };
  eq(+estimate(kl, { seconds: 5, resolution: '720p' }).toFixed(4), 0.5, '可灵：同分辨率多档时取最贵的（保守）');
  eq(estimate(h3, { seconds: 5, resolution: '2K' }), null, '价目表没有这个分辨率就估不出，不瞎猜');
  eq(estimate(null, { seconds: 5, resolution: '720p' }), null, '没有价目表估不出');
}

/* ---------------- 参考图链接 ---------------- */
const tmp = mkdtempSync(join(tmpdir(), 'video-gen-selftest-'));
try {
  const f1 = join(tmp, 'E01-01', 'ref 1.png');
  cpSync(EXAMPLE, tmp, { recursive: true });
  writeFileSync(f1, png(4, 4, [200, 30, 30]));
  eq(refUrls([{ file: f1 }], { mode: 'base-url', baseUrl: 'https://cdn.x/pkg/' }, tmp), ['https://cdn.x/pkg/E01-01/ref%201.png'], 'base-url：相对路径逐段编码');
  ok(refUrls([{ file: f1 }], { mode: 'data-url' }, tmp)[0].startsWith('data:image/png;base64,iVBOR'), 'data-url：内联 base64');
  let calls = 0;
  const run = (_sh, args) => { calls++; ok(args[1].includes(`'${f1}'`), 'command：{file} 加了引号'); return { status: 0, stdout: 'uploading…\nhttps://oss.x/abc.png\n', stderr: '' }; };
  eq(refUrls([{ file: f1 }], { mode: 'command', command: 'up {file}' }, tmp, { run }), ['https://oss.x/abc.png'], 'command：取最后一行链接');
  refUrls([{ file: f1 }], { mode: 'command', command: 'up {file}' }, tmp, { run });
  eq(calls, 1, 'command：同一张图按内容哈希只传一次');
  let e1 = ''; try { refUrls([{ file: f1 }], { mode: 'command', command: 'x' }, tmp, { run: () => ({ status: 0, stdout: 'not a url' }) }); } catch (e) { e1 = e.message; }
  ok(e1 === '', '缓存命中时不再调用命令');
  let e2 = ''; try { refUrls([{ file: f1 }], { mode: null }, tmp); } catch (e) { e2 = e.message; } ok(e2.includes('--refs-mode'), '没配参考图方式时给出明确指引');
  eq(refUrls([], { mode: null }, tmp), [], '没有参考图不要求配置');
} finally { rmSync(tmp, { recursive: true, force: true }); }

/* ---------------- TOS 签名 ---------------- */
{
  // AWS 官方文档的预签名 GET 示例（Signature V4 测试向量）
  const aws = { ak: 'AKIAIOSFODNN7EXAMPLE', sk: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', bucket: 'examplebucket', region: 'us-east-1', endpoint: 'https://s3.amazonaws.com', pathStyle: false, prefix: '' };
  const u = presign(aws, 'test.txt', { expires: 86400, now: new Date('2013-05-24T00:00:00Z') });
  ok(u.endsWith('X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404'), `预签名对上 AWS 官方测试向量：${u}`);
  ok(u.startsWith('https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request'), '预签名链接：虚拟主机式地址 + 按序参数');
  const t = tosConfig({ TOS_ACCESS_KEY: 'a', TOS_SECRET_KEY: 'b', TOS_BUCKET: 'examplebucket', TOS_REGION: 'cn-beijing' });
  eq([t.endpoint, t.prefix], ['https://tos-s3-cn-beijing.volces.com', 'video-gen-refs'], 'TOS 默认 S3 兼容端点与前缀');
  eq(objectUrl(t, 'video-gen-refs/x.png'), 'https://examplebucket.tos-s3-cn-beijing.volces.com/video-gen-refs/x.png', 'TOS 对象地址');
  eq(objectKey(t, Buffer.from('abc'), 'ref-1.PNG'), 'video-gen-refs/ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad.png', '对象名 = 内容哈希，不会同名覆盖');
  ok(presign(t, 'k.png', { expires: 999999 }).includes('X-Amz-Expires=604800'), '链接有效期封顶 7 天');
  let e = ''; try { tosConfig({ TOS_BUCKET: 'x' }); } catch (x) { e = x.message; } ok(e.includes('TOS_ACCESS_KEY'), 'TOS 凭据缺项时点名');
}

/* ---------------- 指纹与检查门 ---------------- */
{
  const st = { family: 'minimax', provider: 'gateway', model: 'minimax-h3', resolution: '768P', ratio: '16:9' };
  const seg = { prompt: 'a', refs: [], seconds: 9.5 };
  const f = fingerprint(seg, st);
  ok(sameInputs(f, fingerprint({ ...seg }, st)), '同输入指纹一致');
  ok(!sameInputs(f, fingerprint({ ...seg, prompt: 'b' }, st)), '提示词改了算过期');
  ok(sameInputs(f, fingerprint(seg, { ...st, model: 'minimax-h3-max' })), '换模型不算过期（是另一次选择，不是输入变了）');
  eq(checkVideo({ hasVideo: true, hasAudio: true, duration: 10.04, width: 1366, height: 768 }, { seconds: 10, ratio: '16:9' }), [], '合格成片过门');
  eq(checkVideo({ hasVideo: true, hasAudio: false, duration: 8, width: 768, height: 1366 }, { seconds: 10, ratio: '16:9' }).length, 3, '短了、竖了、没声音，三条都报');
}

/* ---------------- 凭据读取顺序：环境变量 > env 文件 > 默认 ---------------- */
{
  const home = process.env.VIDEO_GEN_HOME;
  const E = (o = {}) => ({ VIDEO_GEN_HOME: home, ...o });   // 传进去的变量表也带临时凭据目录，绝不落到真实 ~/.config
  eq(credHome(), home, 'VIDEO_GEN_HOME 改凭据目录');
  const cfg = loadConfig(join(home, 'none.json'));
  const st = setup(cfg, { family: 'minimax', provider: 'gateway' });
  writeEnv(join(home, 'gateway-minimax.env'), { API_KEY: 'from-file', BASE_URL: 'https://file.example' });
  eq((statSync(join(home, 'gateway-minimax.env')).mode & 0o777).toString(8), '600', 'env 文件权限 600');
  let c = modelCreds(st, E());
  eq([c.API_KEY.value, c.API_KEY.source.endsWith('gateway-minimax.env')], ['from-file', true], '没有环境变量时读默认文件 <接入方式>-<家族>.env');
  c = modelCreds(st, E({ VIDEO_GEN_GATEWAY_API_KEY: 'shared' }));
  eq([c.API_KEY.value, c.API_KEY.source], ['shared', '环境变量 VIDEO_GEN_GATEWAY_API_KEY'], '网关共用 key 的环境变量优先于文件');
  c = modelCreds(st, E({ VIDEO_GEN_GATEWAY_API_KEY: 'shared', VIDEO_GEN_MINIMAX_GATEWAY_API_KEY: 'own' }));
  eq(c.API_KEY.value, 'own', '家族专属环境变量优先于共用变量');
  eq(modelCreds(setup(cfg, { family: 'minimax', provider: 'official' }), E({ VIDEO_GEN_GATEWAY_API_KEY: 'shared' })).API_KEY.value, '', '共用网关变量不会被官方接口拿去用');
  const kst = setup(cfg, { family: 'kling', provider: 'gateway' });
  let thrown = '';
  try { endpoint(kst, E({ VIDEO_GEN_GATEWAY_API_KEY: 'k' })); } catch (e) { thrown = e.message; }
  ok(thrown.includes('没有接口地址') && thrown.includes('VIDEO_GEN_GATEWAY_BASE_URL'), `网关没配地址时报错并指出怎么配：${thrown}`);
  eq(endpoint(kst, E({ VIDEO_GEN_GATEWAY_API_KEY: 'k', VIDEO_GEN_GATEWAY_BASE_URL: 'https://gw.example/' })).base, 'https://gw.example', '网关共用地址变量 VIDEO_GEN_GATEWAY_BASE_URL');
  ok(configMissing({ ...cfg, family: 'kling' }, E({ VIDEO_GEN_GATEWAY_API_KEY: 'k' })).some((x) => x.includes('接口地址')), 'config 缺网关地址时列进「还缺」');
  eq(endpoint(setup(cfg, { family: 'kling', provider: 'official' }), E({ VIDEO_GEN_KLING_OFFICIAL_API_KEY: 'k' })).base, 'https://api-beijing.klingai.com', '官方接口仍有默认地址');
  eq(endpoint(st, E()).base, 'https://file.example', 'base URL：文件里的生效');
  eq(endpoint(st, E({ VIDEO_GEN_MINIMAX_GATEWAY_BASE_URL: 'https://env.example/' })).base, 'https://env.example', 'base URL：环境变量优先');
  eq(envVarName('kling', 'official', 'API_KEY'), 'VIDEO_GEN_KLING_OFFICIAL_API_KEY', '环境变量命名');
  writeEnv(join(home, 'gateway-minimax.env'), { API_KEY: '' });
  ok(readFileSync(join(home, 'gateway-minimax.env'), 'utf8').includes('API_KEY=from-file'), '回车（空值）保留现有 key');
  const refs = { ...cfg.refs, tos: { bucket: 'cfg-bucket', region: null } };
  writeEnv(join(home, 'tos.env'), { TOS_ACCESS_KEY: 'ak-file', TOS_SECRET_KEY: 'sk-file', TOS_BUCKET: 'file-bucket', TOS_REGION: 'cn-shanghai' });
  let t = tosSettings(refs, E()).items;
  eq([t.TOS_BUCKET.value, t.TOS_BUCKET.source, t.TOS_REGION.value], ['cfg-bucket', 'config.local.json', 'cn-shanghai'], 'TOS 桶名：config 优先于 tos.env，地域回落到 tos.env');
  t = tosSettings(refs, E({ VIDEO_GEN_TOS_BUCKET: 'env-bucket', TOS_SECRET_KEY: 'sk-env' })).items;
  eq([t.TOS_BUCKET.value, t.TOS_SECRET_KEY.value, t.TOS_SECRET_KEY.source], ['env-bucket', 'sk-env', '环境变量 TOS_SECRET_KEY'], 'TOS：环境变量最优先，也认 TOS_* 通用名');
  ok(tosSettings({ ...refs, tos: { bucket: 'b' } }, E()).items.TOS_ACCESS_KEY.secret, 'AK / SK 标为密钥，只显示有没有');
  ok(looksDoubled('abcdefgh12345678abcdefgh12345678') && !looksDoubled('abcdefgh12345678'), '识别粘贴了两遍的 key');
}

/* ---------------- 配置 ---------------- */
{
  const cfgPath = join(mkdtempSync(join(tmpdir(), 'vg-cfg-')), 'c.json');
  const cfg = loadConfig(cfgPath);
  eq([cfg.family, cfg.families.wan.provider, cfg.refs.mode], [null, 'gateway', null], '默认配置：未选家族、默认走网关');
  let e = ''; try { setup(cfg, {}); } catch (x) { e = x.message; } ok(e.includes('config --family'), '没选家族时提示怎么设');
  const st = setup(cfg, { family: 'wan', provider: 'official', model: 'wan3.0-video-prime' });
  eq([st.model, st.resolution, st.adapter.provider], ['wan3.0-video-prime', '720P', 'official'], '命令行覆盖模型，其余走适配器默认');
}

/* ---------------- 端到端：假服务器 × 8 个适配器 ---------------- */
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const work = mkdtempSync(join(tmpdir(), 'video-gen-e2e-'));
let clip = Buffer.from('not-a-real-video');
if (hasFfmpeg) {
  const f = join(work, 'clip.mp4');
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=10:r=24', '-f', 'lavfi', '-i', 'sine=d=10', '-shortest', '-c:v', 'libx264', '-c:a', 'aac', f]);
  clip = readFileSync(f);
}
const seen = [];
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://h');
    seen.push({ method: req.method, path: url.pathname + url.search, auth: req.headers.authorization, sha: req.headers['x-amz-content-sha256'], body: body && /json/.test(req.headers['content-type'] ?? '') ? JSON.parse(body) : null });
    const send = (j, s = 200) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
    const vid = `http://127.0.0.1:${server.address().port}/files/out.mp4`;
    const p = url.pathname;
    if (req.method === 'PUT' && p.startsWith('/examplebucket/')) { res.writeHead(200); return res.end(); }
    if (p === '/files/out.mp4') { res.writeHead(200); return res.end(clip); }
    if (p === '/v1/models') return send({ data: [{ id: 'minimax-h3', pricing: { units: [{ metric: 'video_seconds', by: { prices: { '768P': 0.08 } } }] } }] });
    if (req.method === 'POST' && /^\/v[12]\/video\/generate$/.test(p)) return send({ task: { id: 'mvt-1', status: 'pending', outputs: [] } });
    if (/^\/v[12]\/video\/tasks\//.test(p)) return send({ task: { id: 'mvt-1', status: 'completed', outputs: [vid] } });
    if (p === '/v2/video_generation') return send({ task_id: 'mm-1' });
    if (p.startsWith('/v2/query/video_generation/')) return send({ task: { status: 'succeeded', content: { url: vid } } });
    if (/^\/(text-to-video|omni-video)\//.test(p)) return send({ code: 0, data: { id: 'k-1', status: 'submitted' } });
    if (p === '/tasks' && url.searchParams.get('task_ids')) return send({ code: 0, data: [{ id: 'k-1', status: 'succeeded', outputs: [{ url: vid }] }] });
    if (p === '/services/aigc/video-generation/video-synthesis') return send({ output: { task_id: 'w-1', task_status: 'PENDING' } });
    if (p.startsWith('/tasks/')) return send({ output: { task_status: 'SUCCEEDED', video_url: vid } });
    if (p === '/contents/generations/tasks') return send({ id: 'cgt-1' });
    if (p.startsWith('/contents/generations/tasks/')) return send({ status: 'succeeded', content: { video_url: vid } });
    send({ error: { message: 'no route' } }, 404);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const envFile = join(work, 'k.env');
writeFileSync(envFile, 'API_KEY=sk-test-123\n');
const cli = (args, cfgPath, { input, env: extraEnv } = {}) => new Promise((done) => {
  const c = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, VIDEO_GEN_CONFIG: cfgPath, ...(extraEnv ?? {}) } });
  if (input != null) c.stdin.end(input); else c.stdin.end();
  let out = '';
  c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
  c.on('close', (code) => done({ code, out }));
});
try {
  for (const p of PROVIDERS) for (const f of FAMILIES) {
    const tag = `${p}/${f}`;
    const dir = join(work, `${p}-${f}`);
    cpSync(EXAMPLE, dir, { recursive: true });
    writeFileSync(join(dir, 'E01-01', 'ref-1.png'), png(320, 180, [90, 90, 120]));
    writeFileSync(join(dir, 'E01-01', 'ref-2.png'), png(180, 320, [240, 200, 40]));
    const cfgPath = join(work, `${p}-${f}.json`);
    let r = await cli(['config', '--family', f, '--for', f, '--provider', p, '--env-file', envFile, '--base-url', base, '--refs-mode', 'base-url', '--refs-base-url', 'https://cdn.test/pkg'], cfgPath);
    ok(r.code === 0, `${tag} config：${r.out}`);
    ok(!readFileSync(cfgPath, 'utf8').includes('sk-test-123'), `${tag} 配置文件里不出现 key`);
    r = await cli(['submit', dir], cfgPath);
    ok(r.code === 2 && r.out.includes('--yes'), `${tag} 没有 --yes 不提交：${r.out}`);
    const before = seen.length;
    r = await cli(['submit', dir, '--yes', '--seed', '42'], cfgPath);
    ok(r.code === 0 && r.out.includes('v1 已提交'), `${tag} 提交：${r.out}`);
    const post = seen.slice(before).find((s) => s.method === 'POST');
    ok(post?.auth === 'Bearer sk-test-123', `${tag} 带 Bearer key`);
    const sent = JSON.stringify(post?.body ?? {});
    ok(sent.includes('https://cdn.test/pkg/E01-01/ref-1.png') && sent.includes('ref-2.png'), `${tag} 参考图按 base-url 变成链接`);
    const tok = adapter(f, p).refToken(2);
    ok(sent.includes(JSON.stringify(tok).slice(1, -1)), `${tag} 提示词里的参考图写成 ${tok}`);
    ok(!sent.includes('# E01-01'), `${tag} 提示词不带头部说明`);
    r = await cli(['poll', dir, '--wait', '--interval', '0'], cfgPath);
    ok(r.code === 0 && r.out.includes('✓ 完成'), `${tag} poll：${r.out}`);
    ok(existsSync(join(dir, 'E01-01', 'E01-01.v1.mp4')), `${tag} 成片下载到 E01-01.v1.mp4`);
    const task = JSON.parse(readFileSync(join(dir, 'E01-01', 'E01-01.v1.task.json'), 'utf8'));
    eq([task.status, task.family, task.provider, task.seconds, task.seed, task.file], ['succeeded', f, p, 10, 42, 'E01-01/E01-01.v1.mp4'], `${tag} 任务记录`);
    ok(!JSON.stringify(task).includes('sk-test-123'), `${tag} 任务记录里不出现 key`);
    r = await cli(['submit', dir, '--yes'], cfgPath);
    ok(r.out.includes('已有同输入成片，跳过'), `${tag} 同输入不重复花钱：${r.out}`);
    r = await cli(['submit', dir, '--yes', '--force'], cfgPath);
    ok(r.out.includes('v2 已提交'), `${tag} --force 出 v2，不覆盖 v1：${r.out}`);
    await cli(['poll', dir, '--wait', '--interval', '0'], cfgPath);
    ok(existsSync(join(dir, 'E01-01', 'E01-01.v1.mp4')) && existsSync(join(dir, 'E01-01', 'E01-01.v2.mp4')), `${tag} v1 与 v2 都在`);
    const pm = join(dir, 'E01-01', 'prompt.md');
    writeFileSync(pm, readFileSync(pm, 'utf8').replace('light rain', 'heavy rain'));
    r = await cli(['status', dir], cfgPath);
    ok(r.out.includes('过期'), `${tag} 改了提示词，status 标过期：${r.out}`);
    if (hasFfmpeg && p === 'gateway' && f === 'minimax') {
      writeFileSync(pm, readFileSync(pm, 'utf8').replace('heavy rain', 'light rain'));
      r = await cli(['check', dir], cfgPath);
      ok(r.code === 0 && r.out.includes('全部通过'), `${tag} check 过门：${r.out}`);
      r = await cli(['concat', dir], cfgPath);
      ok(r.code === 0 && existsSync(join(dir, 'final.v1.mp4')), `${tag} concat 出 final.v1.mp4：${r.out}`);
      r = await cli(['plan', dir], cfgPath);
      ok(r.out.includes('$0.800'), `${tag} plan 按价目表估价：${r.out}`);
    }
  }
  if (!hasFfmpeg) console.log('（没有 ffmpeg：check / concat 端到端跳过）');
  // 参考图走 TOS：上传两次图、提交时带预签名链接；重出不重复上传
  {
    const dir = join(work, 'tos');
    cpSync(EXAMPLE, dir, { recursive: true });
    writeFileSync(join(dir, 'E01-01', 'ref-1.png'), png(320, 180, [10, 120, 90]));
    writeFileSync(join(dir, 'E01-01', 'ref-2.png'), png(180, 320, [120, 10, 90]));
    const tosEnv = join(work, 'tos.env');
    writeFileSync(tosEnv, `TOS_ACCESS_KEY=ak-test\nTOS_SECRET_KEY=sk-secret-test\nTOS_BUCKET=examplebucket\nTOS_REGION=cn-beijing\nTOS_ENDPOINT=${base}\nTOS_PATH_STYLE=1\n`);
    const cfgPath = join(work, 'tos.json');
    await cli(['config', '--family', 'minimax', '--for', 'minimax', '--env-file', envFile, '--base-url', base, '--refs-mode', 'tos', '--refs-env-file', tosEnv], cfgPath);
    ok(!readFileSync(cfgPath, 'utf8').includes('sk-secret-test'), 'TOS：配置文件只存凭据文件路径');
    const before = seen.length;
    let r = await cli(['submit', dir, '--yes'], cfgPath);
    ok(r.code === 0 && r.out.includes('v1 已提交'), `TOS：提交 ${r.out}`);
    const puts = seen.slice(before).filter((x) => x.method === 'PUT');
    eq(puts.length, 2, 'TOS：两张参考图各上传一次');
    ok(puts.every((x) => /^AWS4-HMAC-SHA256 Credential=ak-test\/\d{8}\/cn-beijing\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/.test(x.auth)), 'TOS：上传带 SigV4 签名头');
    ok(puts.every((x) => /^\/examplebucket\/video-gen-refs\/[0-9a-f]{64}\.png$/.test(x.path)), `TOS：对象名是内容哈希 ${puts.map((x) => x.path).join(' ')}`);
    const sent = JSON.stringify(seen.slice(before).find((x) => x.method === 'POST' && x.path === '/v1/video/generate')?.body ?? {});
    ok((sent.match(/X-Amz-Signature=[0-9a-f]{64}/g) ?? []).length === 2, 'TOS：提交里带两条预签名链接');
    ok(!sent.includes('sk-secret-test'), 'TOS：请求里不出现 SK');
    const mid = seen.length;
    r = await cli(['submit', dir, '--yes', '--force'], cfgPath);
    eq(seen.slice(mid).filter((x) => x.method === 'PUT').length, 0, 'TOS：同一张图不重复上传，只重签链接');
  }
  // init：管道逐行喂答案；共用网关 key、TOS 桶与密钥；粘贴两遍自动改正；show 不泄露值
  {
    const home = mkdtempSync(join(tmpdir(), 'vg-init-'));
    const cfgPath = join(home, 'cfg.json');
    const answers = ['seedance', '', 'y', 'gw-shared-key-0001', 'n', 'tos', 'team-bucket', 'cn-shanghai', 'AKLTtest0001', 'skSECRETvalue123skSECRETvalue123', ''].join('\n') + '\n';
    let r = await cli(['init'], cfgPath, { input: answers, env: { VIDEO_GEN_HOME: home } });
    ok(r.code === 0 && r.out.includes('已保存'), `init 跑通：${r.out}`);
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
    eq([cfg.family, cfg.refs.mode, cfg.refs.tos.bucket, cfg.refs.tos.region], ['seedance', 'tos', 'team-bucket', 'cn-shanghai'], 'init：家族、参考图方式、桶与地域进配置');
    ok(!JSON.stringify(cfg).includes('gw-shared-key') && !JSON.stringify(cfg).includes('skSECRET'), 'init：配置文件里没有任何 key');
    for (const f of FAMILIES) ok(readFileSync(join(home, `gateway-${f}.env`), 'utf8').includes('API_KEY=gw-shared-key-0001'), `init：共用 key 写进 gateway-${f}.env`);
    const tos = readFileSync(join(home, 'tos.env'), 'utf8');
    ok(tos.includes('TOS_SECRET_KEY=skSECRETvalue123\n'), 'init：粘贴两遍的 SK 改成前一半');
    eq((statSync(join(home, 'tos.env')).mode & 0o777).toString(8), '600', 'init：tos.env 权限 600');
    ok(!r.out.includes('gw-shared-key') && !r.out.includes('skSECRET') && !r.out.includes('AKLTtest'), 'init：输出里不出现任何 key');
    r = await cli(['config', '--show'], cfgPath, { env: { VIDEO_GEN_HOME: home, VIDEO_GEN_KLING_GATEWAY_API_KEY: 'env-key-xyz' } });
    ok(r.out.includes('环境变量 VIDEO_GEN_KLING_GATEWAY_API_KEY') && !r.out.includes('env-key-xyz'), `show：标出来自环境变量，不显示值：${r.out}`);
    ok(r.out.includes('team-bucket（config.local.json）') && r.out.includes('TOS_SECRET_KEY  有'), 'show：桶名显示值与来源，SK 只显示有');
    ok(!/gw-shared-key|skSECRET|AKLTtest/.test(r.out), 'show：不出现任何 key');
    r = await cli(['init'], cfgPath, { input: ['', '', 'n', '', '', '', '', 'n', '', '', '', '', '', ''].join('\n') + '\n', env: { VIDEO_GEN_HOME: home } });
    ok(r.code === 0 && readFileSync(join(home, 'gateway-kling.env'), 'utf8').includes('gw-shared-key-0001') && readFileSync(join(home, 'tos.env'), 'utf8').includes('AKLTtest0001'), `init 重跑全回车：现有值都保留：${r.out}`);
    rmSync(home, { recursive: true, force: true });
  }
  // 单条提交
  const single = join(work, 'single');
  const pf = join(work, 'p.md'); writeFileSync(pf, 'A paper boat drifts down a rainy gutter.');
  const cfgPath = join(work, 'gateway-minimax.json');
  let r = await cli(['submit', '--prompt-file', pf, '--seconds', '5', '--out', single, '--id', 'boat', '--yes'], cfgPath);
  ok(r.code === 0 && r.out.includes('boat v1 已提交'), `单条提交：${r.out}`);
  r = await cli(['submit', '--prompt-file', pf, '--seconds', '5', '--out', single, '--id', 'boat', '--dry-run', '--for', 'kling'], cfgPath);
  ok(r.out.includes('/text-to-video/kling-4.0'), `dry-run 只打印请求：${r.out}`);
} finally {
  server.close();
  rmSync(work, { recursive: true, force: true });
}

console.log(`\nvideo-gen 自测：${pass} 项通过，${fail} 项失败`);
process.exitCode = fail ? 1 : 0;
