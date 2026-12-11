/**
 * Vercel Serverless Function：替代 vite.config.js 里的本地代理
 *
 * 负责：
 *  1. /api/dashscope/* 动态路由：读 X-Workspace-Id header 拼真实百炼 endpoint
 *  2. /api/dashscope/__download 签名 URL 代下载（阿里云标注结果的 transcription_url 也是跨域地址）
 *
 * Vercel rewrites 规则见 vercel.json：
 *   /api/dashscope/:path*  →  /api/proxy-dashscope?orig=/:path
 *
 * 所以本函数收到的 req.url 形如：
 *   /api/proxy-dashscope?orig=api/v1/tasks/xxx
 *   /api/proxy-dashscope?orig=__download&url=<签名URL>
 *
 * 原始 query string（如 url=xxx）由 Vercel rewrites 自动保留在 destination URL 上，
 * 所以从 URL 里直接能读到。
 */

export const config = {
  runtime: "nodejs18.x",
};

// Vercel 注入的、转发时必须去掉的头（否则会引发 hop-by-hop / Host 冲突）
const SKIP_HEADERS = new Set([
  // hop-by-hop
  "host",
  "connection",
  "content-length",
  "accept-encoding",
  "content-encoding",
  "keep-alive",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
  // Vercel / CDN 注入
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-for",
  "x-forwarded-port",
  "x-vercel",
  "x-vercel-log-id",
  "x-vercel-id",
  "x-vercel-region",
  "x-vercel-deployment-url",
  "x-middleware-prefetch",
]);

function buildHeaders(src: HeadersInit | undefined): Headers {
  const out = new Headers();
  if (!src) return out;
  for (const [k, v] of new Headers(src).entries()) {
    if (!SKIP_HEADERS.has(k.toLowerCase())) out.set(k, v);
  }
  return out;
}

export default async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url);

  // Vercel rewrites 注入的原始路径：比如 "api/v1/tasks/xxx" 或 "__download"
  // vercel.json destination 是 "/api/proxy-dashscope?orig=/:path"
  // 所以 :path 捕获的是 /api/dashscope/ 之后的部分，不带前导 /
  const rawOrig = url.searchParams.get("orig") || "";
  const origPath = "/" + rawOrig.replace(/^\/+/, ""); // 规范化前导斜杠

  // 代下载：/__download?url=<签名URL>
  if (origPath === "/__download") {
    const dlTarget = url.searchParams.get("url");
    if (!dlTarget) return new Response("missing url parameter", { status: 400 });

    // SSRF 防护：只允许 https + 阿里云域名，防止被当成任意内网/外部请求的跳板
    let dlUrl: URL;
    try {
      dlUrl = new URL(dlTarget);
    } catch {
      return new Response("invalid url parameter", { status: 400 });
    }
    const host = dlUrl.hostname.toLowerCase();
    const allowedHost =
      host === "aliyuncs.com" ||
      host.endsWith(".aliyuncs.com") ||
      host === "aliyun.com" ||
      host.endsWith(".aliyun.com");
    if (dlUrl.protocol !== "https:" || !allowedHost) {
      return new Response("url not allowed", { status: 403 });
    }

    try {
      const dlRes = await fetch(dlUrl.toString(), { redirect: "follow" });
      const outHeaders = new Headers();
      outHeaders.set("Content-Type", dlRes.headers.get("content-type") || "application/octet-stream");
      const len = dlRes.headers.get("content-length");
      if (len) outHeaders.set("Content-Length", len);
      return new Response(dlRes.body, { status: dlRes.status, headers: outHeaders });
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      return new Response("download proxy error: " + msg, { status: 502 });
    }
  }

  // 正常百炼 API 转发：根据 X-Workspace-Id 动态拼 target host
  const wsId = req.headers.get("x-workspace-id")?.trim() || "";
  const upstreamHost = wsId
    ? `${wsId}.cn-beijing.maas.aliyuncs.com`
    : "dashscope.aliyuncs.com";

  // 把原始请求的 query string（除了 orig=）保留下来拼到 target URL 上
  const upstreamUrl = new URL(`https://${upstreamHost}${origPath}`);
  for (const [k, v] of url.searchParams.entries()) {
    if (k !== "orig") upstreamUrl.searchParams.set(k, v);
  }

  // 转发 headers（保留 Authorization / X-Workspace-Id / Content-Type 等鉴权头）
  const upstreamHeaders = buildHeaders(req.headers);

  const upstreamInit: RequestInit = {
    method: req.method,
    headers: upstreamHeaders,
    redirect: "follow",
  };
  // 有 body 的方法（POST / PUT）才带 body
  if (req.method !== "GET" && req.method !== "HEAD" && req.body) {
    upstreamInit.body = req.body;
  }

  try {
    const upstream = await fetch(upstreamUrl.toString(), upstreamInit);

    const outHeaders = buildHeaders(upstream.headers);
    // 强制 CORS：Vercel Serverless Function 默认没有 CORS 头，浏览器跨域访问（哦不对！
    // 前端请求的是同源域名下的 /api/dashscope/* → 经 rewrites → 本 function → 上游百炼
    // 所以浏览器看到的始终是同源域名，不需要额外加 CORS 头。但如果用户将来想
    // 从另一个域名直接调用这个 function，下面的默认放行头可以保留。）
    outHeaders.set("Access-Control-Allow-Origin", "*");
    outHeaders.set("Access-Control-Allow-Methods", "GET,HEAD,POST,PUT,DELETE,OPTIONS");
    outHeaders.set("Access-Control-Allow-Headers", "Authorization,Content-Type,X-Workspace-Id");
    outHeaders.set("Access-Control-Expose-Headers", "Content-Length");

    return new Response(upstream.body, { status: upstream.status, headers: outHeaders });
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    return new Response("upstream proxy error: " + msg, { status: 502 });
  }
}
