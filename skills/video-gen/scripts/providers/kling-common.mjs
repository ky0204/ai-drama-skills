// 可灵新版 API 2.0 的请求格式。网关的「可灵官方格式接口」与可灵官方完全一致，只差 base URL 与 key，
// 所以网关与官方两个适配器共用这一份，只换 defaults 与鉴权。
//   有参考图 → POST /omni-video/{model}，contents: prompt + refer_image（id = image_n，提示词里写 @image_n）
//   没有参考图 → POST /text-to-video/{model}，prompt + settings
//   查询 → GET /tasks?task_ids={id}，data[0].status: submitted / processing / succeeded / failed
// 注意：全能参考里参考图的 type 写 refer_image，是照可灵 Image 4.0 的写法推断的，视频接口文档没有写明，待实测。

import { createHmac } from 'node:crypto';
import { compact, normStatus } from './shared.mjs';

export function klingAdapter({ provider, defaults, verified }) {
  return {
    family: 'kling',
    provider,
    verified,
    defaults,
    refToken: (n) => `@image_${n}`,
    submit(job) {
      const settings = compact({
        resolution: String(job.resolution).toLowerCase(),
        duration: job.seconds,
        aspect_ratio: job.ratio,
        ...(job.params ?? {}),
      });
      const model = encodeURIComponent(job.model);
      if (!job.refs.length) return { method: 'POST', path: `/text-to-video/${model}`, body: { prompt: job.prompt, settings } };
      const contents = [
        { type: 'prompt', text: job.prompt },
        ...job.refs.map((r, i) => ({ type: 'refer_image', url: r.url, id: `image_${i + 1}` })),
      ];
      return { method: 'POST', path: `/omni-video/${model}`, body: { contents, settings } };
    },
    taskId: (j) => j?.data?.id,
    poll: (id) => ({ method: 'GET', path: `/tasks?task_ids=${encodeURIComponent(id)}` }),
    parse(j) {
      if (j?.code && j.code !== 0) return { status: 'failed', raw: String(j.code), videoUrl: null, error: `${j.code}: ${j.message}` };
      const t = j?.data?.[0];
      if (!t) return { status: 'failed', raw: 'missing', videoUrl: null, error: '查不到这个任务（不存在、已过期，或不是这个 key 建的）' };
      return { status: normStatus(t.status), raw: t.status, videoUrl: t.outputs?.find((o) => o.url)?.url ?? null, error: t.message || null };
    },
    // 文档：分辨率写大写 1080P 会被可灵以 400（1201）拒绝，不建任务
    probe: ({ model }) => ({ method: 'POST', path: `/text-to-video/${encodeURIComponent(model)}`, body: { prompt: 'probe', settings: { resolution: '1080P', duration: 5 } } }),
  };
}

/** 可灵老式 AK/SK 鉴权：HS256 JWT，iss = AccessKey，有效 30 分钟，提前 5 秒生效。新版 API 直接用 Bearer API Key。 */
export function klingJwt(accessKey, secretKey, now = Math.floor(Date.now() / 1000)) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({ iss: accessKey, exp: now + 1800, nbf: now - 5 });
  const sig = createHmac('sha256', secretKey).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}
