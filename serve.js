// 零依赖静态服务器：把当前目录通过 http://localhost 暴露出去。
// getUserMedia / AudioWorklet 只在“安全上下文”中可用，http://localhost 属于安全上下文，
// 而直接双击用 file:// 打开会被浏览器拦截麦克风，因此需要用这个本地服务器启动。
//
// 用法：  node serve.js            # 默认端口 5173
//         $env:PORT=8080; node serve.js   # 指定端口（PowerShell）

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const PORT = process.env.PORT || 5173;
const ROOT = __dirname;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js":   "text/javascript; charset=utf-8",
  ".mjs":  "text/javascript; charset=utf-8",
  ".css":  "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg":  "image/svg+xml",
  ".png":  "image/png",
  ".jpg":  "image/jpeg",
  ".ico":  "image/x-icon",
};

const server = http.createServer((req, res) => {
  let urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
  if (urlPath === "/") urlPath = "/index.html";

  const filePath = path.join(ROOT, urlPath);
  // 防止目录穿越
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("404 Not Found: " + urlPath);
    }
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    res.end(data);
  });
});

server.listen(PORT, () => {
  console.log(`\n  响度监测页面已启动：`);
  console.log(`  http://localhost:${PORT}/\n`);
  console.log(`  （按 Ctrl+C 停止）\n`);
});
