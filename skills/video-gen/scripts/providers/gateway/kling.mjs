// 可灵 · 网关的可灵官方格式接口（国际站，模型名不带 -cn；国内站模型名带 -cn，路径相同）。
import { klingAdapter } from '../kling-common.mjs';
import { GATEWAY_BASE } from './unified.mjs';

export default klingAdapter({
  provider: 'gateway',
  verified: 'doc',
  defaults: { baseUrl: GATEWAY_BASE, model: 'kling-4.0', resolution: '720p' },
});
