// 可灵 · 官方新版 API 2.0。国内站 https://api-beijing.klingai.com，国际站 https://api-singapore.klingai.com。
// 鉴权：env 文件给 API_KEY 就用 Bearer；只给 ACCESS_KEY + SECRET_KEY 就按老式 AK/SK 签 JWT（core.mjs 处理）。
// 官方 key 还没有，请求格式与网关原生格式逐字一致，可以先把 BASE_URL 指到网关验证。
import { klingAdapter } from '../kling-common.mjs';

export default klingAdapter({
  provider: 'official',
  verified: 'unverified',
  defaults: { baseUrl: 'https://api-beijing.klingai.com', model: 'kling-4.0', resolution: '720p' },
});
