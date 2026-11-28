# 发布核心

`src/publisher.ts` 以 `prepareDraft` 作为共用入口。它管理稿件配置、路径解析和临时目录，提供预览 HTML、草稿提交方法和清理方法。命令行 `preview` 输出预览摘要，支持另存 HTML。`draft` 成功时输出一行包含 `media_id` 的 JSON。

`src/baoyu/` 包含移植后的 Markdown 渲染、图片处理、微信 API 和 SSH 转发代码。依赖锁定在 `package-lock.json`，样式和运行资源由 `build.mjs` 打入 `publisher.cjs`。更新宝玉代码时，要核对打包用的资源位置、API 接口和许可。 [第三方声明](../../THIRD-PARTY-NOTICES.md)

两种入口共享渲染和草稿提交。Obsidian 入口传入当前选中的公众号配置和本机密钥读取方法。命令行读取默认 `.obsidian` 目录下插件保存的账号和排版偏好，允许用 `--account` 选定其他公众号，并通过 `--credentials-stdin` 接收凭据。插件设置为空时，命令行可凭显式提供的凭据直连提交。主题和配色的显式命令行参数优先。开启远程发布后通过 SSH SOCKS 隧道发送微信 API 请求。稿件和图片的处理发生在本机，图片上传过程中任一步失败应中止创建草稿。

当前自动化测试核对文章和图片消息的请求结构、WebP 解码、库内图片解析、原稿保持和错误分支。真实账号的接口权限与白名单以实际联调为准。
