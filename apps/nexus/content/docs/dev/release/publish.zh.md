# 发布流程

## 准备
1. 更新 `manifest.json` 的 `version` 并写好 `CHANGELOG`。
2. 执行 `tuff validate --strict`，确认 `sdkapi`、`category`、权限与权限用途完整。
3. 对插件改动执行最近路径测试、文件级 ESLint 和 `git diff --check`。
4. 检查截图、图标、关键词、平台声明与权限请求是否和实际能力一致。

## 构建
:::TuffCodeBlock{lang="bash"}
---
code: |
  tuff build
---
:::
- 产物位于 `dist/build/`，包含 `manifest.json`、`index.js`、资源文件与完整性元数据。
- `.tpex` 插件包会输出到 `dist/` 或 `dist/build/`，`tuff publish` 会自动扫描。
- 仓库内官方插件可按最近路径运行 CoreApp focused smoke；桌面端完整加载验证不应替代 manifest 校验。

## 发布预检
:::TuffCodeBlock{lang="bash"}
---
code: |
  tuff login
  tuff publish --dry-run
---
:::
- `--dry-run` 只预览本地包与发布参数，不上传。
- 浏览器登录会保存 CLI 会话；如果 Nexus 拒绝当前 Token，重新执行 `tuff login`。
- 使用 API Key 时至少需要 `plugin:publish` scope；发布预检会校验 publisher 权限，并覆盖上传前读取插件信息所需的能力。

## 提交市场
1. 使用 CLI 发布或在开发者后台上传 `.tpex`。
   :::TuffCodeBlock{lang="bash"}
   ---
   code: |
     tuff publish --tag 1.2.0 --channel BETA
   ---
   :::
2. 填写版本描述、更新亮点、兼容 Workspace 列表。
3. 等待自动化测试（权限校验、性能、崩溃扫描）完成。

## 审核通过后
- 插件会自动推送到已关注的用户。
- 可选择“强制更新”或“可选更新”。

## 私有分发
- 企业可上传签名后的内部包，指定允许的组织 ID。
- 内部包仍享受版本管理与回滚能力。

## 内容包发布边界
- `.tpex` 是插件代码包，用于发布 Manifest、先导脚本、Surface 与资产。
- CloudShare 内容包是插件可安装数据，例如 `touch-snippets` 的 `tuff.snippet-pack+json`，不替代插件包发布。
- CloudSync 是用户私有加密同步，业务数据必须使用 `payload_enc` 或 `payload_ref`，不要把明文业务 JSON 当同步或分享载荷。

## 技术实现
### GitHub Actions -> Nexus
- 使用 GitHub OIDC，`aud` 固定为 `tuff.tagzxia.com`。
- Nexus 校验 `iss/aud/sub/repo/ref/workflow` 后允许发布接口调用。

### Release 同步
- 创建/更新 release：`POST /api/releases`。
- 关联 GitHub 资源：`POST /api/releases/:tag/link-github`。
- assets 必传：`platform / arch / filename / downloadUrl / size / sha256 / contentType`。
- notes 统一 `{ zh, en }`，可选 `notesHtml`，CMS 支持修订历史快照。

### 官方构建校验
- CI 使用 RSA 私钥签名 `signature.json`。
- App 与 Nexus 使用公钥验签，标记官方构建。

## 故障排查
- 审核失败日志会显示在后台，附有链接到 `logs/review/<id>.txt`。
- 通过 `tuff validate --strict` 和 `tuff publish --dry-run` 可以提前发现缺失字段、权限声明和发布认证问题。
