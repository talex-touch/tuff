# Touch Music · 音乐插件配置说明

## 为什么需要填写 API 地址？ / Why is an API Base URL required?

出于版权合规、隐私保护与服务稳定性要求，Touch Music **不内置任何第三方公共音乐代理接口**。请在下方 `apiBaseUrl` 配置项中填入你自己部署的 NetEase 兼容 HTTP API 服务地址。

Touch Music does not bundle public third-party music proxies for legal, privacy, and reliability reasons. Please provide your own self-hosted NetEase-compatible HTTP API endpoint.

## 支持的地址格式 / Supported Formats

- **远程 HTTPS 服务**：`https://your-music-api.example.com`
- **本机开发/自托管服务**：`http://127.0.0.1:3000` 或 `http://localhost:3000`

> 为防止明文流量劫持，非本机的 `http://` 地址会被插件安全策略拒绝。

## 安全与权限 / Security & Permissions

- 所有音乐搜索、播放地址与歌词请求均通过宿主受控 `network.internet` 通道发出。
- 配置保存后立即生效，无需重启应用。
