// MiniMax H3 · 官方 API。国内 https://api.minimaxi.com，海外 https://api.minimax.io。
//   POST /v2/video_generation → { task_id }
//   GET  /v2/query/video_generation/{task_id} → task.status: queued / running / succeeded / failed / cancelled，成片 task.content.url
// 请求格式照网关「MiniMax 官方格式接口」页（写明与官方逐字一致）；官方 key 还没有，可先把 BASE_URL 指到网关验证。
import { compact, contentArray, errText, normStatus } from '../shared.mjs';

export default {
  family: 'minimax',
  provider: 'official',
  verified: 'unverified',
  defaults: { baseUrl: 'https://api.minimaxi.com', model: 'MiniMax-H3', resolution: '768P' },
  refToken: (n) => `<Picture ${n}>`,
  submit(job) {
    const body = compact({
      model: job.model,
      content: contentArray(job),
      resolution: String(job.resolution).toUpperCase(),
      duration: job.seconds,
      ratio: job.ratio,
      aigc_watermark: false,
      ...(job.params ?? {}),
    });
    return { method: 'POST', path: '/v2/video_generation', body };
  },
  taskId: (j) => j?.task_id,
  poll: (id) => ({ method: 'GET', path: `/v2/query/video_generation/${encodeURIComponent(id)}` }),
  parse(j) {
    const t = j?.task ?? {};
    return { status: normStatus(t.status), raw: t.status, videoUrl: t.content?.url ?? null, error: errText(t.error) };
  },
  // 文档：纯文本输入时 ratio 不能是 adaptive → 400（2013），不建任务
  probe: ({ model }) => ({ method: 'POST', path: '/v2/video_generation', body: { model, content: [{ type: 'text', text: 'probe' }], resolution: '768P', duration: 5, ratio: 'adaptive' } }),
};
