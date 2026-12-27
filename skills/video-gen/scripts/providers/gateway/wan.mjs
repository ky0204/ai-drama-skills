// 万相 · 网关统一格式（/v1/video/generate）。wan3.0-video、wan3.0-video-prime 等同一写法。
// 提示词里用「图1」「图2」引用参考图。prompt_extend 默认开，会改写提示词；分镜要逐字执行，默认关掉。
import { unified } from './unified.mjs';

export default unified({
  family: 'wan',
  version: 'v1',
  defaults: { model: 'wan3.0-video', resolution: '720p' },
  refToken: (n) => `图${n}`,
  body: (job) => ({ resolution: String(job.resolution).toLowerCase(), seed: job.seed, generate_audio: true, prompt_extend: false }),
  probeBody: ({ model }) => ({ model, content: [{ type: 'text', text: '' }], resolution: '480p', duration: 5, ratio: '16:9' }),
});
