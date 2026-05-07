# dsfakeclaude

本地 Anthropic API 兼容代理，原样中转到 DeepSeek 的 Anthropic 兼容接口：

```text
https://api.deepseek.com/anthropic
```

它不改请求体、不映射模型名、不解析流式数据；只负责把本地收到的请求转发给 DeepSeek，并把上游响应原样写回。

## 启动

```bash
cd dsfakeclaude
npm start
```

默认监听：

```text
http://127.0.0.1:8787
```

请求观察页：

```text
http://127.0.0.1:8787/stat
```

## Claude/Anthropic 客户端配置

key 由上一层请求传入，代理不会保存固定 key。客户端照常传 Anthropic/Claude 的 key 即可：

```bash
export ANTHROPIC_BASE_URL=http://127.0.0.1:8787
export ANTHROPIC_API_KEY=你的_DeepSeek_API_Key
```

如果客户端使用 `ANTHROPIC_AUTH_TOKEN`：

```bash
export ANTHROPIC_BASE_URL=http://127.0.0.1:8787
export ANTHROPIC_AUTH_TOKEN=你的_DeepSeek_API_Key
```

代理会转发入站的 `x-api-key`；如果上一层只传了 `Authorization: Bearer ...`，代理也会自动补成 DeepSeek 可用的 `x-api-key`。

可以复制 `.env.example` 为 `.env` 调整监听地址、端口或上游地址；不要在代理里写 key。

## 测试

健康检查：

```bash
curl --noproxy 127.0.0.1 http://127.0.0.1:8787/healthz
```

如果你的 shell 设置了 `http_proxy`，建议同时设置：

```bash
export NO_PROXY=127.0.0.1,localhost
```

请求会按路径转发，例如本地：

```text
POST http://127.0.0.1:8787/v1/messages
```

会转到：

```text
POST https://api.deepseek.com/anthropic/v1/messages
```

访问 `/stat` 可以查看最近请求的路径、状态码、耗时、脱敏后的 headers、请求 body 预览和响应 body 预览。`x-api-key`、`Authorization`、Cookie 等敏感 header 会被脱敏。

## 环境变量

| 名称 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 本地监听地址 |
| `PORT` | `8787` | 本地监听端口 |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com/anthropic` | 上游 DeepSeek Anthropic base URL |
| `STAT_MAX_REQUESTS` | `200` | `/stat` 内存里最多保留的请求数 |
| `STAT_BODY_PREVIEW_BYTES` | `65536` | 每条请求/响应 body 最多展示的字节数 |
