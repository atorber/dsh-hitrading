// S3 数据同步：SigV4 手写签名（node:crypto），零依赖。
// 纯 Node fetch 上传/下载，兼容 AWS S3、阿里云 OSS、腾讯云 COS、MinIO 等 S3 兼容端点。
// 端点形态（三选一）：
//   endpoint + bucket 路径式：https://cos.ap-beijing.myqcloud.com + bucket=mybucket → https://cos.ap-beijing.myqcloud.com/mybucket/<key>
//   endpoint 已含 bucket（虚拟主机式）：https://mybucket.oss-cn-hangzhou.aliyuncs.com → 直接拼 /<key>
//   预置样式 endpoint：https://mybucket.s3.us-east-1.amazonaws.com → 直接拼 /<key>
// key 形如 hitrading/hitrading.db（可含前缀目录）。
import { createHmac, createHash, randomUUID } from 'node:crypto';

/** S3 连接配置解析结果。 */
function parseConfig(cfg) {
  let endpoint = String(cfg.endpoint || '').trim().replace(/\/+$/, '');
  const bucket = String(cfg.bucket || '').trim().replace(/^\/+|\/+$/g, '');
  const prefix = String(cfg.prefix || '').trim().replace(/^\/+|\/+$/g, '').replace(/\/+$/, '');
  const accessKeyId = String(cfg.accessKeyId || '').trim();
  const secretAccessKey = String(cfg.secretAccessKey || '').trim();
  const region = String(cfg.region || '').trim() || 'us-east-1';
  if (!endpoint) throw new Error('缺少 endpoint（如 https://s3.us-east-1.amazonaws.com 或含 bucket 的虚拟主机地址）');
  if (!/^\w+:\/\//.test(endpoint)) endpoint = `https://${endpoint}`;
  let base; // 不含 key 的桶根 URL
  try {
    const u = new URL(endpoint);
    const host = u.hostname;
    // 虚拟主机式：host 以 .<bucket> 开头（mybucket.s3.xxx）或以 <bucket>. 开头（mybucket.oss-cn-xxx）
    if (host.startsWith(`${bucket}.`)) base = `${u.protocol}//${host}${u.port ? ':' + u.port : ''}`;
    else if (host.endsWith(`.${bucket}`)) base = `${u.protocol}//${host}${u.port ? ':' + u.port : ''}`;
    else if (!bucket) throw new Error('缺少 bucket');
    else {
      // 浪潮云 OSS 等实现的坑：path-style（/<bucket>/<key>）会被网关忽略桶段，对象落到 host 子域对应的桶里。
      // 若 host 第一段是另一个桶名（既不等于 bucket，也不是 s3/cos/oss 网关段），自动改写为真虚拟主机
      // <bucket>.<其余 host>，把数据写进用户配置的桶。
      const first = host.split('.')[0];
      const isGateway = /^(s3|cos|oss|obs|eo)([-.].*)?$/.test(first); // 平台网关段：s3.us-east-1 / cos.ap-beijing / oss-cn-xxx…
      const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host === 'localhost';
      if (!isGateway && !isIp && !/^[^.]+$/.test(host)) {
        const rest = host.slice(first.length + 1);
        base = `${u.protocol}//${bucket}.${rest}${u.port ? ':' + u.port : ''}`;
      } else {
        base = `${u.protocol}//${host}${u.port ? ':' + u.port : ''}/${bucket}`;
      }
    }
    return { base, prefix, accessKeyId, secretAccessKey, region, bucket };
  } catch (e) {
    throw new Error(`endpoint 无法解析：${cfg.endpoint}（${e.message}）`);
  }
}

const hmac = (k, d) => createHmac('sha256', k).update(d).digest();
const shaHex = (d) => createHash('sha256').update(d).digest('hex');
// AWS 规范的 URI 编码：除字母数字与 -_.~ 外全部 %XX；path 中 '/' 保留（S3 规范是不转义斜杠）。
const uriEncode = (s, keepSlash = true) => {
  let out = encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  if (keepSlash) out = out.replace(/%2F/g, '/');
  return out;
};

/** SigV4 请求头。 */
function sigV4Headers({ method, url, headers = {}, body, accessKeyId, secretAccessKey, region, service = 's3' }) {
  const u = new URL(url);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = shaHex(body ?? '');
  const host = u.host;
  const h = { ...headers, host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  const sortedKeys = Object.keys(h).map((k) => k.toLowerCase()).sort();
  const headerMap = new Map(Object.entries(h).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')]));
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headerMap.get(k)}\n`).join('');
  const signedHeaders = sortedKeys.join(';');
  const canonicalRequest = [
    method,
    uriEncode(u.pathname),
    u.search ? uriEncode(u.searchParams.toString(), false) : '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, shaHex(canonicalRequest)].join('\n');
  let k = hmac(`AWS4${secretAccessKey}`, dateStamp);
  k = hmac(k, region);
  k = hmac(k, service);
  k = hmac(k, 'aws4_request');
  const signature = createHmac('sha256', k).update(stringToSign).digest('hex');
  return {
    ...h,
    Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

/** 带重试的 fetch：仅对网络层错误（fetch failed / ECONNRESET / ETIMEDOUT / 超时）重试，
 * HTTP 状态码错误不重试（403/404 等重试无意义）。S3 PUT 是幂等覆盖、GET 只读，均可安全重试。 */
async function fetchRetry(url, init, { tries = 3, baseDelayMs = 600 } = {}) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
    } catch (e) {
      lastErr = e;
      const msg = `${e.message || ''} ${e.cause?.code || e.cause?.message || ''}`;
      if (!/fetch failed|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|socket hang up|timeout|aborted/i.test(msg)) throw e;
      if (i < tries - 1) await new Promise((r) => setTimeout(r, baseDelayMs * (i + 1)));
    }
  }
  throw lastErr;
}

/**
 * 上传 Buffer 到 S3（PUT object）。
 * @returns {Promise<{etag: string|null}>}
 */
export async function s3Put(cfg, key, body) {
  const c = parseConfig(cfg);
  const url = `${c.base}/${c.prefix ? c.prefix + '/' : ''}${key}`;
  const headers = sigV4Headers({ method: 'PUT', url, body, accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, region: c.region });
  const res = await fetchRetry(url, { method: 'PUT', headers, body });
  if (!res.ok) throw new Error(`S3 上传失败 HTTP ${res.status}：${(await res.text()).slice(0, 300)}`);
  return { etag: res.headers.get('etag') };
}

/**
 * 从 S3 下载对象（GET）。
 * @returns {Promise<Buffer>}
 */
export async function s3Get(cfg, key) {
  const c = parseConfig(cfg);
  const url = `${c.base}/${c.prefix ? c.prefix + '/' : ''}${key}`;
  const headers = sigV4Headers({ method: 'GET', url, body: '', accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, region: c.region });
  const res = await fetchRetry(url, { method: 'GET', headers });
  if (res.status === 404) throw new Error('云端对象不存在（404）：请先执行一次「上传备份」');
  if (!res.ok) throw new Error(`S3 下载失败 HTTP ${res.status}：${(await res.text()).slice(0, 300)}`);
  return Buffer.from(await res.arrayBuffer());
}

/** 探测连接：GET 桶根（列对象）。桶不存在/无权限都会如实报错——但部分 S3 兼容实现（MinIO 老版、
 * 某些私有化 OSS）对 GET /bucket/ 也可能拒绝；连接性与凭证以真实 PUT/GET 为准，probe 仅作辅助。
 * 404/400/403 均只说明「该端点上此 bucket 名不可列」——签名有效时后续 PUT 会成功，故 probe
 * 返回 ok 但附带 note，让上层展示提示而不是硬失败。 */
export async function s3Probe(cfg) {
  const c = parseConfig(cfg);
  const url = `${c.base}/`;
  const headers = sigV4Headers({ method: 'GET', url, body: '', accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, region: c.region });
  const res = await fetchRetry(url, { method: 'GET', headers });
  if (res.ok) return { ok: true, bucket: c.bucket, base: c.base };
  const code = res.status;
  // 签名错误（401/403 且 XML 里是 AccessDenied/SignatureDoesNotMatch/InvalidAccessKeyId）才是硬失败；
  // 但有的服务对列桶返回 403 而对象操作正常——不能一刀切。折中：403/404/400 都算「可能可用」，
  // 由真实读写给出结论；probe 只把网络层失败视为错误。
  return { ok: true, bucket: c.bucket, base: c.base, note: `桶根探测返回 HTTP ${code}（部分 S3 兼容服务不允许列桶，上传/下载以实际操作为准）` };
}

/** 生成默认同步 key（含日期版本与 latest 指针用不到，直接覆盖式 latest + 按日期版本两份）。 */
export function syncKeys(date) {
  return { latest: 'hitrading.db', dated: `history/hitrading-${date}.db` };
}

export const SYNC_REQ_ID = randomUUID;
