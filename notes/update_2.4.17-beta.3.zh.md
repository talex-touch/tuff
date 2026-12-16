# Tuff v2.4.17-beta.3 更新说明

## 摘要

- 全链路第一性原理架构与性能重构（`#2478`）：独立拆分轻量化 CoreBox 入口（`corebox.html`，首屏 ~76 KB gz）与专属精简 preload，重构主进程三层按需启动与空闲 0 Hz 零轮询调度，上线 Rust 统一搜索引擎（`UnifiedSearchArena`）与 `TUFFIDX4` 零拷贝 mmap 快照、持久多路复用 `MessagePort` + 无锁 `SharedArrayBuffer` 通信通道、插件休眠优先分层池与声明式 `TuffView` IR，以及零拷贝原生截图 / OCR / 本地语音常驻链路。
- Linux 平台补齐、Tuffer 编排与底层解耦（`#2465`）：补齐 Linux Tesseract OCR、桌面应用扫描与更新器能力，接入 `TuffHelperRuntime` 与搜索内核派发契约，落地浏览器第三阶段广告拦截与智能深色模式、TuffEx v1 L2 垂直组件包，以及核心 Provider 服务化拆分。
- 概览页、性能设置与离线更新日志打磨（`#2464`）：移除旧版 CoreBox 自定义主题管道，重设计概览 AI 额度卡片与性能设置页面，在 CoreBox 插件预览中展示功能/插件快捷键，并支持在更新历史中离线浏览随包内置的版本更新日志。

## 变更内容

- 搜索、索引、启动、AI/视觉与插件系统深度重构（`#2478`）：
  - **CoreBox 与冷启动**：新增独立 `corebox.html` 入口与轻量 `preload/corebox.ts`，主进程拆分 Tier-1 核心 / Tier-2 延迟 / Tier-3 按需动态加载三层启动架构，并将存储与维护轮询收敛为按需触发以消除空闲唤醒。
  - **全局搜索与文件索引**：在 Rust 侧实现统一多源搜索内核（`UnifiedSearchArena`）与 `TUFFIDX4` 零拷贝 mmap 快照，启用 Rust 原生文件名/拼音检索与 SQLite FTS 正文检索并行合并，退场冗余的 `file-provider` SQLite 关键词倒排，并为向量召回增加二值量化预筛与 SIMD 余弦精排。
  - **跨进程传输与插件运行时**：落地每 WebContents 单例多路复用 `MessagePort` 与 `SharedArrayBuffer` 环形缓冲通道，实现插件休眠优先加载、分层 Host 进程池与确定性持久化分区（卸载时自动彻底清理），并将 `json-formatter`、`touch-browser-open` 设置与 `clipboard-history` 速览迁移至声明式 `TuffView` IR。
  - **AI、视觉与语音**：升级 `tuff-native-ocr` 为零 Base64 二进制帧双并发常驻架构并支持单请求取消，新增截图帧缓存零重采裁剪、`sherpa-onnx` 常驻语音 Worker、AI 上下文并行读取与缓存复用，以及流式输出合并与 Prompt Cache 优化。
- v2.4.17 平台一致性、搜索辅助守护与服务化重构（`#2465`）：
  - 补齐 Linux 原生 Tesseract OCR、桌面索引、搜索诊断与更新验收闭环。
  - 接入 `TuffHelperRuntime` 并加固持久化端口代次一致性，落地浏览器广告拦截与智能深色模式、TuffEx v1 L2 组件包及 `app-provider` / `file-provider` / `plugin` / `quick-ops` 服务拆分。
- 桌面端界面与更新历史体验优化（`#2464`）：
  - 清理旧版 CoreBox 定制编辑器与主题管道，重绘概览额度卡片与性能设置页面并保持 AA 对比度，在 CoreBox 插件预览展示快捷键，仅在检测到本地 `herdr` 时显示 Herdr Space，并支持离线查阅内置更新说明。
