import http from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { URL } from "node:url";

function loadEnvFile(file = ".env") {
  if (!existsSync(file)) return;

  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const separator = trimmed.indexOf("=");
    if (separator === -1) continue;

    const key = trimmed.slice(0, separator).trim();
    const rawValue = trimmed.slice(separator + 1).trim();
    const value = rawValue.replace(/^["']|["']$/g, "");

    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadEnvFile();

const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT || 8787);
const upstreamBase = process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com/anthropic";
const statMaxRequests = Number(process.env.STAT_MAX_REQUESTS || 200);
const statBodyPreviewBytes = Number(process.env.STAT_BODY_PREVIEW_BYTES || 64 * 1024);

const hopByHopHeaders = new Set([
  "connection",
  "content-length",
  "host",
  "keep-alive",
  "proxy-connection",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
]);

const sensitiveHeaders = new Set([
  "authorization",
  "cookie",
  "proxy-authorization",
  "set-cookie",
  "x-api-key"
]);

const requests = [];
let nextRequestId = 1;

function json(res, statusCode, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body)
  });
  res.end(body);
}

function html(res, statusCode, body) {
  res.writeHead(statusCode, {
    "content-type": "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(body)
  });
  res.end(body);
}

function redactHeaderValue(value) {
  if (!value) return value;
  const text = String(value);
  if (text.length <= 8) return "[redacted]";
  return `[redacted:${text.slice(-4)}]`;
}

function redactHeaders(input) {
  const output = {};

  for (const [name, value] of Object.entries(input)) {
    const lowerName = name.toLowerCase();
    const normalizedValue = Array.isArray(value) ? value.join(", ") : value;
    output[name] = sensitiveHeaders.has(lowerName) ? redactHeaderValue(normalizedValue) : normalizedValue;
  }

  return output;
}

function headersToObject(headers) {
  const output = {};
  headers.forEach((value, name) => {
    output[name] = sensitiveHeaders.has(name.toLowerCase()) ? redactHeaderValue(value) : value;
  });
  return output;
}

function bufferPreview(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || "");
  const preview = bytes.subarray(0, statBodyPreviewBytes);

  return {
    size: bytes.length,
    truncated: bytes.length > statBodyPreviewBytes,
    text: new TextDecoder().decode(preview)
  };
}

function startRecord(req, target) {
  const record = {
    id: nextRequestId++,
    startedAt: new Date().toISOString(),
    method: req.method || "GET",
    path: req.url || "/",
    target: target?.toString() || "",
    status: null,
    durationMs: null,
    error: null,
    requestHeaders: redactHeaders(req.headers),
    requestBody: bufferPreview(Buffer.alloc(0)),
    responseHeaders: {},
    responseBody: bufferPreview(Buffer.alloc(0))
  };

  requests.unshift(record);
  if (requests.length > statMaxRequests) {
    requests.pop();
  }

  return record;
}

async function readRequestBody(req) {
  if (["GET", "HEAD"].includes(req.method || "")) {
    return undefined;
  }

  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.from(chunk));
  }

  return Buffer.concat(chunks);
}

function buildUpstreamUrl(req) {
  const incoming = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const base = new URL(upstreamBase.endsWith("/") ? upstreamBase : `${upstreamBase}/`);
  const path = incoming.pathname.replace(/^\/+/, "");

  return new URL(path + incoming.search, base);
}

function buildUpstreamHeaders(req) {
  const headers = new Headers();

  for (const [name, value] of Object.entries(req.headers)) {
    const lowerName = name.toLowerCase();
    if (hopByHopHeaders.has(lowerName)) continue;
    if (value === undefined) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }

  const incomingApiKey = headers.get("x-api-key") || "";
  const incomingAuthorization = headers.get("authorization") || "";
  const bearerToken = incomingAuthorization.match(/^Bearer\s+(.+)$/i)?.[1] || "";
  const apiKey = incomingApiKey || bearerToken;

  if (apiKey) {
    headers.set("x-api-key", apiKey);
    headers.set("authorization", `Bearer ${apiKey}`);
  }

  return headers;
}

function writeCorsHeaders(res) {
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  res.setHeader(
    "access-control-allow-headers",
    "authorization,content-type,x-api-key,anthropic-version,anthropic-beta"
  );
}

function statPage() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>dsfakeclaude Stat</title>
  <style>
    :root { color-scheme: light dark; font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    body { margin: 0; background: #f6f7f9; color: #111827; }
    header { position: sticky; top: 0; z-index: 2; display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 14px 18px; border-bottom: 1px solid #d8dde6; background: rgba(255,255,255,.92); backdrop-filter: blur(10px); }
    h1 { margin: 0; font-size: 18px; font-weight: 700; }
    main { display: grid; grid-template-columns: minmax(320px, 42%) minmax(0, 1fr); min-height: calc(100vh - 58px); }
    button { border: 1px solid #c9d1dc; background: #fff; color: #111827; border-radius: 6px; padding: 7px 10px; cursor: pointer; }
    button:hover { background: #eef2f7; }
    .muted { color: #667085; font-size: 12px; }
    .list { border-right: 1px solid #d8dde6; overflow: auto; }
    .item { width: 100%; display: grid; grid-template-columns: 72px 1fr 72px; gap: 10px; padding: 12px 14px; border: 0; border-bottom: 1px solid #e2e6ee; border-radius: 0; background: transparent; text-align: left; }
    .item:hover, .item.active { background: #edf3fb; }
    .method { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; font-weight: 700; }
    .path { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
    .status { text-align: right; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; font-weight: 700; }
    .ok { color: #087443; }
    .warn { color: #b54708; }
    .bad { color: #b42318; }
    .detail { overflow: auto; padding: 18px; }
    .panel { margin: 0 0 14px; border: 1px solid #d8dde6; border-radius: 8px; background: #fff; }
    .panel h2 { margin: 0; padding: 10px 12px; border-bottom: 1px solid #e2e6ee; font-size: 13px; }
    pre { margin: 0; padding: 12px; overflow: auto; font-size: 12px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; }
    .grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-bottom: 14px; }
    .metric { border: 1px solid #d8dde6; border-radius: 8px; background: #fff; padding: 10px; }
    .metric b { display: block; margin-top: 4px; font-size: 16px; }
    @media (max-width: 860px) { main { grid-template-columns: 1fr; } .list { border-right: 0; max-height: 42vh; } .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (prefers-color-scheme: dark) {
      body { background: #0f141b; color: #e6eaf0; }
      header, .panel, .metric { background: #151b23; border-color: #303946; }
      header, .panel h2, .item { border-color: #303946; }
      button { background: #151b23; color: #e6eaf0; border-color: #3a4656; }
      button:hover, .item:hover, .item.active { background: #202a36; }
      .muted { color: #98a2b3; }
    }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>dsfakeclaude /stat</h1>
      <div class="muted" id="summary">loading</div>
    </div>
    <button type="button" id="refresh">刷新</button>
  </header>
  <main>
    <section class="list" id="list"></section>
    <section class="detail" id="detail">
      <div class="muted">暂无请求，向本地代理发起一次 /v1/messages 后这里会显示详情。</div>
    </section>
  </main>
  <script>
    let selectedId = null;
    let latest = [];
    const list = document.getElementById("list");
    const detail = document.getElementById("detail");
    const summary = document.getElementById("summary");

    function statusClass(status) {
      if (!status) return "warn";
      if (status >= 500) return "bad";
      if (status >= 400) return "warn";
      return "ok";
    }

    function fmtJson(value) {
      return JSON.stringify(value, null, 2);
    }

    function escapeHtml(value) {
      return String(value).replace(/[&<>"']/g, (char) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;"
      }[char]));
    }

    function renderDetail(record) {
      if (!record) {
        detail.innerHTML = '<div class="muted">选择左侧请求查看详情。</div>';
        return;
      }

      const responseTitle = record.responseBody.truncated
        ? "响应 Body 预览（已截断）"
        : "响应 Body";
      const requestTitle = record.requestBody.truncated
        ? "请求 Body 预览（已截断）"
        : "请求 Body";

      detail.innerHTML = \`
        <div class="grid">
          <div class="metric"><span class="muted">状态</span><b class="\${statusClass(record.status)}">\${record.status || "pending"}</b></div>
          <div class="metric"><span class="muted">耗时</span><b>\${record.durationMs ?? "-"} ms</b></div>
          <div class="metric"><span class="muted">请求大小</span><b>\${record.requestBody.size} B</b></div>
          <div class="metric"><span class="muted">响应大小</span><b>\${record.responseBody.size} B</b></div>
        </div>
        <div class="panel"><h2>请求</h2><pre>\${escapeHtml(record.method + " " + record.path + "\\n" + record.target)}</pre></div>
        <div class="panel"><h2>请求 Headers</h2><pre>\${escapeHtml(fmtJson(record.requestHeaders))}</pre></div>
        <div class="panel"><h2>\${requestTitle}</h2><pre>\${escapeHtml(record.requestBody.text || "(empty)")}</pre></div>
        <div class="panel"><h2>响应 Headers</h2><pre>\${escapeHtml(fmtJson(record.responseHeaders))}</pre></div>
        <div class="panel"><h2>\${responseTitle}</h2><pre>\${escapeHtml(record.responseBody.text || "(empty)")}</pre></div>
        \${record.error ? '<div class="panel"><h2>错误</h2><pre>' + escapeHtml(record.error) + '</pre></div>' : ""}
      \`;
    }

    function render(data) {
      latest = data.requests;
      if (!selectedId && latest[0]) selectedId = latest[0].id;
      const selected = latest.find((item) => item.id === selectedId) || latest[0];
      selectedId = selected?.id || null;
      summary.dataset.upstream = data.upstream;
      summary.textContent = \`共 \${latest.length} 条，最多保留 \${data.maxRequests} 条；上游 \${data.upstream}\`;
      list.innerHTML = latest.map((record) => \`
        <button type="button" class="item \${record.id === selectedId ? "active" : ""}" data-id="\${record.id}">
          <span class="method">\${escapeHtml(record.method)}</span>
          <span>
            <span class="path">\${escapeHtml(record.path)}</span><br>
            <span class="muted">\${escapeHtml(record.startedAt)} · \${record.durationMs ?? "-"} ms</span>
          </span>
          <span class="status \${statusClass(record.status)}">\${record.status || "..."}</span>
        </button>
      \`).join("") || '<div class="muted" style="padding:14px;">暂无请求</div>';
      renderDetail(selected);
    }

    async function load() {
      const response = await fetch("/stat.json", { cache: "no-store" });
      render(await response.json());
    }

    list.addEventListener("click", (event) => {
      const button = event.target.closest("[data-id]");
      if (!button) return;
      selectedId = Number(button.dataset.id);
      render({ requests: latest, maxRequests: latest.length, upstream: summary.dataset.upstream || "" });
    });
    document.getElementById("refresh").addEventListener("click", load);
    load();
    setInterval(load, 2000);
  </script>
</body>
</html>`;
}

async function proxy(req, res) {
  writeCorsHeaders(res);

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.url === "/favicon.ico") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.url === "/stat") {
    html(res, 200, statPage());
    return;
  }

  if (req.url === "/stat.json") {
    json(res, 200, {
      upstream: upstreamBase,
      maxRequests: statMaxRequests,
      bodyPreviewBytes: statBodyPreviewBytes,
      requests
    });
    return;
  }

  if (req.url === "/" || req.url === "/healthz") {
    json(res, 200, {
      ok: true,
      upstream: upstreamBase,
      auth: "client"
    });
    return;
  }

  const target = buildUpstreamUrl(req);
  const record = startRecord(req, target);
  const started = performance.now();

  try {
    const requestBody = await readRequestBody(req);
    record.requestBody = bufferPreview(requestBody);

    const upstreamResponse = await fetch(target, {
      method: req.method,
      headers: buildUpstreamHeaders(req),
      body: requestBody,
      duplex: "half",
      redirect: "manual"
    });

    res.statusCode = upstreamResponse.status;
    res.statusMessage = upstreamResponse.statusText;
    record.status = upstreamResponse.status;
    record.responseHeaders = headersToObject(upstreamResponse.headers);
    writeCorsHeaders(res);

    upstreamResponse.headers.forEach((value, name) => {
      if (!hopByHopHeaders.has(name.toLowerCase())) {
        res.setHeader(name, value);
      }
    });

    if (!upstreamResponse.body) {
      record.durationMs = Math.round(performance.now() - started);
      console.log(`${record.method} ${record.path} -> ${record.status} ${record.durationMs}ms`);
      res.end();
      return;
    }

    const responseChunks = [];
    let responseSize = 0;
    let capturedSize = 0;
    for await (const chunk of upstreamResponse.body) {
      const buffer = Buffer.from(chunk);
      responseSize += buffer.length;
      if (capturedSize < statBodyPreviewBytes) {
        const piece = buffer.subarray(0, statBodyPreviewBytes - capturedSize);
        responseChunks.push(piece);
        capturedSize += piece.length;
      }
      res.write(chunk);
    }
    const responsePreview = Buffer.concat(responseChunks);
    record.responseBody = {
      size: responseSize,
      truncated: responseSize > statBodyPreviewBytes,
      text: new TextDecoder().decode(responsePreview)
    };
    record.durationMs = Math.round(performance.now() - started);
    console.log(`${record.method} ${record.path} -> ${record.status} ${record.durationMs}ms`);
    res.end();
  } catch (error) {
    record.status = 502;
    record.durationMs = Math.round(performance.now() - started);
    record.error = error instanceof Error ? error.message : String(error);
    console.log(`${record.method} ${record.path} -> 502 ${record.durationMs}ms ${record.error}`);
    json(res, 502, {
      type: "proxy_error",
      message: record.error,
      upstream: target.toString()
    });
  }
}

const server = http.createServer((req, res) => {
  proxy(req, res);
});

server.on("clientError", (error, socket) => {
  socket.end(`HTTP/1.1 400 Bad Request\r\n\r\n${error.message}`);
});

server.listen(port, host, () => {
  console.log(`dsfakeclaude listening on http://${host}:${port}`);
  console.log(`proxying to ${upstreamBase}`);
});
