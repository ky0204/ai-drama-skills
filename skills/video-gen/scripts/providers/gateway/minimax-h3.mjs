// MiniMax H3 · 网关统一格式（/v1/video/generate）。
// 文生视频 ratio 必须是具体比例；带参考图时 ratio 可选（minimax-h3-lite 仍要具体比例），所以一律传具体比例。
// resolution 必填：minimax-h3 为 768P / 2K，其余 480P / 768P。seed 会被网关忽略，不发。
import { unified } from './unified.mjs';

export default unified({
  family: 'minimax',
  version: 'v1',
  defaults: { model: 'minimax-h3', resolution: '768P' },
  refToken: (n) => `<Picture ${n}>`,
  body: (job) => ({ seed: undefined, resolution: String(job.resolution).toUpperCase() }),
  // 文档：content 里没有非空 text → 400，不建任务
  probeBody: ({ model }) => ({ model, content: [{ type: 'text', text: '' }], resolution: '768P', duration: 5, ratio: '16:9' }),
});
