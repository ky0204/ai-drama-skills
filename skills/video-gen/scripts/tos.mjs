// 参考图托管 · 火山引擎 TOS（走 S3 兼容接口，AWS Signature V4，零依赖）。
// 桶保持私有：图按内容哈希上传一次，每次提交现签一条限时下载链接给视频模型。
//
// 设置从哪里读见 core.mjs 的 tosSettings（环境变量 / config.local.json / tos.env）。这里只收合并好的值：
//   TOS_ACCESS_KEY / TOS_SECRET_KEY / TOS_BUCKET / TOS_REGION
//   可选 TOS_ENDPOINT（默认 https://tos-s3-<region>.volces.com）、TOS_PREFIX（默认 video-gen-refs）
//   TOS_PATH_STYLE=1 只给自测的本地假服务器用

import { createHash, createHmac } from 'node:crypto';
import { extname } from 'node:path';

const hex = (b) => createHash('sha256').update(b).digest('hex');
const hmac = (k, s) => createHmac('sha256', k).update(s).digest();
/** RFC 3986 编码：encodeURIComponent 不编 !'()*，SigV4 要求编。 */
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const encPath = (key) => key.split('/').map(enc).join('/');
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

export function tosConfig(env) {
  const need = ['TOS_ACCESS_KEY', 'TOS_SECRET_KEY', 'TOS_BUCKET', 'TOS_REGION'].filter((k) => !env[k]);
  if (need.length) throw new Error(`TOS 缺 ${need.join(' / ')}：运行 init，或 config --tos-bucket / --tos-region，密钥写进 tos.env 或设环境变量 VIDEO_GEN_TOS_ACCESS_KEY / VIDEO_GEN_TOS_SECRET_KEY`);
  const endpoint = (env.TOS_ENDPOINT || `https://tos-s3-${env.TOS_REGION}.volces.com`).replace(/\/+$/, '');
  return {
    ak: env.TOS_ACCESS_KEY, sk: env.TOS_SECRET_KEY, bucket: env.TOS_BUCKET, region: env.TOS_REGION,
    endpoint, pathStyle: env.TOS_PATH_STYLE === '1', prefix: (env.TOS_PREFIX ?? 'video-gen-refs').replace(/^\/+|\/+$/g, ''),
  };
}

/** 对象地址：默认虚拟主机式 https://<桶>.tos-s3-<地域>.volces.com/<key>。 */
export function objectUrl(t, key) {
  const u = new URL(t.endpoint);
  if (t.pathStyle) return `${u.protocol}//${u.host}/${enc(t.bucket)}/${encPath(key)}`;
  return `${u.protocol}//${t.bucket}.${u.host}/${encPath(key)}`;
}

function signingKey(t, date) {
  return hmac(hmac(hmac(hmac('AWS4' + t.sk, date), t.region), 's3'), 'aws4_request');
}

function sign(t, { method, url, query, headers, payloadHash, amzDate }) {
  const u = new URL(url);
  const date = amzDate.slice(0, 8);
  const scope = `${date}/${t.region}/s3/aws4_request`;
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const canonHeaders = names.map((h) => `${h}:${String(headers[Object.keys(headers).find((k) => k.toLowerCase() === h)]).trim()}\n`).join('');
  const canonQuery = Object.keys(query).sort().map((k) => `${enc(k)}=${enc(query[k])}`).join('&');
  const canonical = [method, u.pathname, canonQuery, canonHeaders, names.join(';'), payloadHash].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, hex(canonical)].join('\n');
  return { signature: createHmac('sha256', signingKey(t, date)).update(toSign).digest('hex'), scope, signed: names.join(';') };
}

const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/** 限时下载链接（预签名 GET），expires 秒，最长 7 天。 */
export function presign(t, key, { expires = 86400, now = new Date() } = {}) {
  const url = objectUrl(t, key);
  const amzDate = stamp(now);
  const query = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${t.ak}/${amzDate.slice(0, 8)}/${t.region}/s3/aws4_request`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(Math.min(expires, 604800)),
    'X-Amz-SignedHeaders': 'host',
  };
  const { signature } = sign(t, { method: 'GET', url, query, headers: { host: new URL(url).host }, payloadHash: 'UNSIGNED-PAYLOAD', amzDate });
  const qs = Object.keys(query).sort().map((k) => `${enc(k)}=${enc(query[k])}`).join('&');
  return `${url}?${qs}&X-Amz-Signature=${signature}`;
}

/** 上传一个对象（PUT，签名头）。 */
export async function putObject(t, key, body, { contentType = 'application/octet-stream', fetchImpl = fetch } = {}) {
  const url = objectUrl(t, key);
  const amzDate = stamp();
  const payloadHash = hex(body);
  const headers = { host: new URL(url).host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  const { signature, scope, signed } = sign(t, { method: 'PUT', url, query: {}, headers, payloadHash, amzDate });
  const r = await fetchImpl(url, {
    method: 'PUT',
    headers: {
      'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate, 'Content-Type': contentType,
      Authorization: `AWS4-HMAC-SHA256 Credential=${t.ak}/${scope}, SignedHeaders=${signed}, Signature=${signature}`,
    },
    body,
    signal: AbortSignal.timeout(5 * 60_000),
  });
  if (!r.ok) {
    const text = await r.text();
    const code = text.match(/<Code>(.*?)<\/Code>/)?.[1] ?? '';
    const msg = text.match(/<Message>(.*?)<\/Message>/)?.[1] ?? text.slice(0, 200);
    throw new Error(`TOS 上传失败 HTTP ${r.status}${code ? ` ${code}` : ''}：${msg}`);
  }
}

/** 对象名：前缀 / 内容哈希 + 扩展名。同一张图只有一个对象，不会同名覆盖。 */
export const objectKey = (t, buf, file) => `${t.prefix ? t.prefix + '/' : ''}${hex(buf)}${extname(file).toLowerCase() || '.png'}`;
export const mimeOf = (file) => MIME[extname(file).toLowerCase()] ?? 'application/octet-stream';
