// Seedance · 网关 /v2（dreamina-seedance-*-max 与 doubao-seedance-*-max 同一写法）。
// 参考图直接传 https 链接，网关替你传进素材库，任务先进入 preparing。
// 2.5 / 2.6 带参考素材时传 omni_reference_task_type: reference，防止提示词读起来像「编辑」被判成视频编辑而失败。
import { unified } from './unified.mjs';

export default unified({
  family: 'seedance',
  version: 'v2',
  defaults: { model: 'doubao-seedance-2-0-260128-max', resolution: '720p' },
  refToken: (n) => `@Image${n}`,
  body: (job) => ({
    resolution: String(job.resolution).toLowerCase(),
    seed: job.seed,
    generate_audio: true,
    omni_reference_task_type: job.refs.length && /seedance-2-[5-9]/.test(job.model) ? 'reference' : undefined,
  }),
  // 文档：没有素材的请求直接提交，duration: 1 立即返回 400 InvalidParameter
  probeBody: ({ model }) => ({ model, content: [{ type: 'text', text: 'probe' }], duration: 1, resolution: '480p', ratio: '16:9' }),
});
