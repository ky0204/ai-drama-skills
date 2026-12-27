// Seedance · 火山方舟（Ark）官方 API。国内 https://ark.cn-beijing.volces.com/api/v3，
// 海外 BytePlus https://ark.ap-southeast.bytepluses.com/api/v3。
//   POST /contents/generations/tasks → { id }
//   GET  /contents/generations/tasks/{id} → status: queued / running / succeeded / failed / cancelled / expired，成片 content.video_url
// content 数组与网关 /v2 同一写法（text + image_url role=reference_image）。
// 按方舟公开文档的写法实现，没有官方 key 实测过，标 unverified；模型名使用方舟上的原名（不带 -max）。
import { compact, contentArray, errText, normStatus } from '../shared.mjs';

export default {
  family: 'seedance',
  provider: 'official',
  verified: 'unverified',
  defaults: { baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seedance-2-0-260128', resolution: '720p' },
  refToken: (n) => `@Image${n}`,
  submit(job) {
    const body = compact({
      model: job.model,
      content: contentArray(job),
      ratio: job.ratio,
      duration: job.seconds,
      resolution: String(job.resolution).toLowerCase(),
      generate_audio: true,
      seed: job.seed,
      watermark: false,
      ...(job.params ?? {}),
    });
    return { method: 'POST', path: '/contents/generations/tasks', body };
  },
  taskId: (j) => j?.id,
  poll: (id) => ({ method: 'GET', path: `/contents/generations/tasks/${encodeURIComponent(id)}` }),
  parse(j) {
    return { status: normStatus(j?.status), raw: j?.status, videoUrl: j?.content?.video_url ?? null, error: errText(j?.error) };
  },
  probe: ({ model }) => ({ method: 'POST', path: '/contents/generations/tasks', body: { model, content: [{ type: 'text', text: 'probe' }], duration: 1, ratio: '16:9' } }),
};
