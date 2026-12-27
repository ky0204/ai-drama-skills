// 网关统一格式：POST {版本}/video/generate，GET {版本}/video/tasks/{id}。
// MiniMax H3、万相走 /v1；Seedance 全能参考走 /v2（网关替你把参考图传进素材库）。
// 来源：网关文档的 minimax、wan、doubao-seedance-max 三页（2026-12 读）。网关地址没有默认值，必须自己配置。

import { compact, contentArray, errText, normStatus } from '../shared.mjs';

export const GATEWAY_BASE = null;   // 没有默认网关：BASE_URL 必须由使用者配置

export function unified({ family, version, defaults, refToken, body: extraBody = () => ({}), probeBody }) {
  return {
    family,
    provider: 'gateway',
    verified: 'doc',
    defaults: { baseUrl: GATEWAY_BASE, ...defaults },
    refToken,
    submit(job) {
      const body = compact({
        model: job.model,
        content: contentArray(job),
        resolution: job.resolution,
        duration: job.seconds,
        ratio: job.ratio,
        ...extraBody(job),
        ...(job.params ?? {}),
      });
      return { method: 'POST', path: `/${version}/video/generate`, body };
    },
    taskId: (j) => j?.task?.id,
    poll: (id) => ({ method: 'GET', path: `/${version}/video/tasks/${encodeURIComponent(id)}` }),
    parse(j) {
      const t = j?.task ?? {};
      return { status: normStatus(t.status), raw: t.status, videoUrl: t.outputs?.[0] ?? null, error: errText(t.error) };
    },
    probe: (opt) => ({ method: 'POST', path: `/${version}/video/generate`, body: probeBody(opt) }),
  };
}
