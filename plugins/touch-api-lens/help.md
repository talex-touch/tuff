# API 透镜 · API Lens

零配置快捷 HTTP 与 cURL 调试台，内置右侧完整 JSON 响应详情面板、脱敏代码导出与原生掩码表单预设管理。

## 偏好设置说明 / Preferences

- **默认请求超时 (`defaultTimeoutMs`)**：默认 `10000` ms（支持 `1000–120000` ms）。
- **默认 Base URL (`defaultBaseUrl`)**：可选，例如 `https://api.example.com`；设置后可直接输入相对路径请求。
- **默认 API Key (`defaultApiKey`)**：可选加密凭证，存于宿主系统钥匙串（`safeStorage`），绝不写入明文配置或日志。

## 常用用法 / Usage

- `GET https://api.github.com/zen`：直接预览并发送请求，右侧详情面板展示完整格式化 JSON 与脱敏响应头
- `curl -X POST https://httpbin.org/post -H "Authorization: Bearer <token>" -d '{"ok":true}'`：自动解析并脱敏所有敏感字段
- `save`：打开原生安全表单，以掩码密码框录入 Bearer Token 并保存为接口预设
