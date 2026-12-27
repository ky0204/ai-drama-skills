// 适配器共用的小工具。每个适配器只描述「请求长什么样、响应怎么读」，不碰网络：
// 网络、鉴权、重试都在 core.mjs，这样自测能逐字检查请求体，不必起服务。
//
// 适配器形状：
//   family / provider / defaults{ baseUrl, model, resolution } / verified（'doc' | 'unverified'）
//   refToken(n)               提示词里第 n 张参考图的写法（<Picture n> → 这个）
//   submit(job, opt)          → { method, path, body, headers? }
//   taskId(json)              → 提交响应里的任务 id
//   poll(id, opt)             → { method, path }
//   parse(json)               → { status: queued|running|succeeded|failed, videoUrl, error }
//   probe(opt)                → 一条文档写明会在提交时直接 400 的请求：查路由与 key，不建任务、不扣费
//
// job = { prompt, refs: [{ url }], seconds, ratio, resolution, seed, model, params }

const MAP = {
  pending: 'queued', preparing: 'queued', queued: 'queued', submitted: 'queued',
  processing: 'running', running: 'running',
  completed: 'succeeded', succeeded: 'succeeded', success: 'succeeded',
  failed: 'failed', fail: 'failed', cancelled: 'failed', canceled: 'failed', expired: 'failed', unknown: 'failed',
};

/** 各家的状态词归一成四种；不认识的词当作还在跑，原词留给调用方记录。 */
export function normStatus(s) {
  return MAP[String(s ?? '').toLowerCase()] ?? 'running';
}

export function errText(e) {
  if (!e) return null;
  if (typeof e === 'string') return e;
  return [e.code, e.message ?? e.msg].filter(Boolean).join(': ') || JSON.stringify(e);
}

/** 网关统一格式与 Seedance（方舟）共用的 content 数组：一条文本 + 若干参考图。 */
export function contentArray(job) {
  return [
    { type: 'text', text: job.prompt },
    ...job.refs.map((r) => ({ type: 'image_url', image_url: { url: r.url }, role: 'reference_image' })),
  ];
}

/** 只放有值的字段：没给的 seed 不发，交给接口默认。 */
export function compact(o) {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ''));
}
