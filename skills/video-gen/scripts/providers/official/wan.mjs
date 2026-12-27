// 万相 · 阿里云百炼（DashScope）官方 API。北京 https://dashscope.aliyuncs.com/api/v1，新加坡 https://dashscope-intl.aliyuncs.com/api/v1。
//   POST /services/aigc/video-generation/video-synthesis（头 X-DashScope-Async: enable）→ output.task_id
//   GET  /tasks/{task_id} → output.task_status: PENDING / RUNNING / SUCCEEDED / FAILED / CANCELED / UNKNOWN，成片 output.video_url
// 请求格式照网关「百炼官方格式接口」页（写明与官方逐字一致）。网关上验证时 BASE_URL 写 <网关地址>/api/v1。
// job.params 合进 parameters（例如 { "prompt_extend": true }）。
import { compact, normStatus } from '../shared.mjs';

export default {
  family: 'wan',
  provider: 'official',
  verified: 'unverified',
  defaults: { baseUrl: 'https://dashscope.aliyuncs.com/api/v1', model: 'wan3.0-video', resolution: '720P' },
  refToken: (n) => `图${n}`,
  submit(job) {
    const input = compact({ prompt: job.prompt, media: job.refs.length ? job.refs.map((r) => ({ type: 'reference_image', url: r.url })) : undefined });
    const parameters = compact({
      resolution: String(job.resolution).toUpperCase(),
      ratio: job.ratio,
      duration: job.seconds,
      audio: true,
      seed: job.seed,
      prompt_extend: false,
      ...(job.params ?? {}),
    });
    return { method: 'POST', path: '/services/aigc/video-generation/video-synthesis', headers: { 'X-DashScope-Async': 'enable' }, body: { model: job.model, input, parameters } };
  },
  taskId: (j) => j?.output?.task_id,
  poll: (id) => ({ method: 'GET', path: `/tasks/${encodeURIComponent(id)}` }),
  parse(j) {
    const o = j?.output ?? {};
    const error = o.code ? `${o.code}: ${o.message ?? ''}` : null;
    return { status: normStatus(o.task_status), raw: o.task_status, videoUrl: o.video_url ?? null, error };
  },
  // 文档：input.prompt 为空 → 400 InvalidParameter，不建任务
  probe: ({ model }) => ({ method: 'POST', path: '/services/aigc/video-generation/video-synthesis', headers: { 'X-DashScope-Async': 'enable' }, body: { model, input: { prompt: '' }, parameters: { resolution: '480P', duration: 5 } } }),
};
