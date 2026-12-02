# 多源聚合翻译 · Touch Translation

支持宿主智能引擎与 OpenAI / DeepL / Google / 自定义端点聚合翻译。所有 API 密钥均通过宿主系统钥匙串（`safeStorage`）加密隔离存储，绝不写入明文设置文件或云同步载荷。

## 偏好设置说明 / Preferences

- **默认目标语言 (`defaultTargetLang`)**：快速翻译时的默认目标语言（默认 `zh-CN`）。
- **OpenAI / DeepL / Google API 密钥**：按需配置，留空则默认使用宿主受控智能通道；密钥仅存于本机系统钥匙串。
- **高级设置 → 自定义 API 端点 (`customEndpoint`)**：用于连接私有代理或 OpenAI 兼容推理网关（需 HTTPS）。

## 快捷键与指令 / Usage

- `fy <文本>` 或 `translate <text>`：打开单源 / 聚合翻译面板
- `fy-multi <文本>`：多引擎并行对照翻译
