const { defineConfig } = require("vite");

/**
 * 本地开发代理：绕过浏览器直连阿里云的 CORS 限制。
 *
 * 前端所有百炼请求改为同源相对路径：
 *   /api/dashscope/api/v1/services/audio/asr/transcription   →  提交异步任务
 *   /api/dashscope/api/v1/tasks/{task_id}                    →  轮询任务
 *   /api/dashscope/__download?url=<签名URL>                  →  代下载标注结果（transcription_url 也是跨域地址）
 *
 * 另外为 PushPlus 微信推送加一条代理：
 *   /api/pushplus/send  →  http://www.pushplus.plus/send
 * 前端会先尝试直连 pushplus，命中 CORS 失败时回退到这条同源代理。
 *
 * 真实目标域名是 https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com，
 * 其中 WorkspaceId 是运行时由用户在面板输入的，所以 target 不能写死——
 * 由前端在请求头 X-Workspace-Id 中带入，proxy.router 动态读出并拼出 target。
 */
function dashscopeDownloadProxy() {
  return {
    name: "dashscope-download-proxy",
    configureServer(server) {
      // 注意：configureServer 里直接 use 的中间件运行在 Vite 内部中间件（含 proxy）之前，
      // 因此 /api/dashscope/__download 会先在这里被拦截，不会落到下面的 proxy 规则。
      server.middlewares.use("/api/dashscope/__download", async (req, res) => {
        try {
          const url = new URL(req.url, "http://localhost");
          const target = url.searchParams.get("url");
          if (!target) {
            res.statusCode = 400;
            res.end("missing url");
            return;
          }
          const r = await fetch(target);
          const buf = Buffer.from(await r.arrayBuffer());
          res.statusCode = r.status;
          res.setHeader("Content-Type", r.headers.get("content-type") || "application/octet-stream");
          res.setHeader("Content-Length", buf.length);
          res.end(buf);
        } catch (e) {
          res.statusCode = 502;
          res.end("download proxy error: " + (e && e.message ? e.message : String(e)));
        }
      });
    },
  };
}

module.exports = defineConfig({
  // 部署到 GitHub Pages 用户仓库 polik → 站点路径为 https://<用户名>.github.io/polik/
  // 所有构建产物静态资源都以 /polik/ 为前缀，避免线上 404。
  base: "/polik/",
  resolve: {
    alias: {
      // index.html 通过 importmap 从 CDN 加载 loudness-worklet（裸模块）。
      // 让 Vite 直接把该裸模块重写为 CDN 地址，避免预构建时解析失败；浏览器再跨域加载（jsdelivr 带 CORS 头）。
      "loudness-worklet": "https://cdn.jsdelivr.net/npm/loudness-worklet/+esm",
    },
  },
  optimizeDeps: {
    exclude: ["loudness-worklet"],
  },
  server: {
    port: 5173,
    proxy: {
      "/api/dashscope": {
        target: "https://dashscope.aliyuncs.com", // 占位，实际 target 由 router 按 X-Workspace-Id 动态决定
        changeOrigin: true,
        router(req) {
          const wsId = String(req.headers["x-workspace-id"] || "").trim();
          if (wsId) return `https://${wsId}.cn-beijing.maas.aliyuncs.com`;
          return "https://dashscope.aliyuncs.com";
        },
        // 去掉 /api/dashscope 前缀，上游收到的是 /api/v1/...
        rewrite: (path) => path.replace(/^\/api\/dashscope/, ""),
      },
      // PushPlus 微信推送：前端直连可能被 CORS 拦，提供同源代理回退
      "/api/pushplus": {
        target: "http://www.pushplus.plus",
        changeOrigin: true,
        // 去掉 /api/pushplus 前缀，上游收到的是 /send
        rewrite: (path) => path.replace(/^\/api\/pushplus/, ""),
      },
    },
  },
  plugins: [dashscopeDownloadProxy()],
});
