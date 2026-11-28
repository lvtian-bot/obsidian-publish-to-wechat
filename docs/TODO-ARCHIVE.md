# 已发布事项归档

随正式发布交付的已完成事项按版本倒序记录。

## 0.0.2

修复 BRAT 无法安装的问题。GitHub Release 提供 BRAT 所需的三个文件，插件安装后即可运行。

在 Obsidian 的 BRAT 中选择「Add beta plugin」，添加仓库 `lvtian-bot/obsidian-publish-to-wechat`，然后启用 Publish to WeChat。需要 Obsidian 1.11.5 或更新版本。

## 0.0.1

Publish to WeChat 首次发布。可在 Obsidian 中预览 Markdown 笔记，并将文章或图片消息提交到微信公众号草稿箱。命令行支持预览和提交，通过标准输入接收公众号凭据。

- 支持配置多个公众号、选择默认账号，并为每个账号单独设置 SSH 远程发布。首次启用时可先预览，再添加公众号。
- 发布面板可直接选择主题和配色。默认使用基础主题和天空蓝，可一键恢复。稿件标题按设定顺序从笔记属性、文件名或正文一级标题预填。
- 「发布到公众号」与稿件类型同行右对齐，「预览」紧跟排版选项。预览生成后直接显示稿件。
- 文章按手机宽度和微信文章页边距预览，正文先显示，图片逐张补齐。Obsidian 以 14 px 为正文字号等比显示，微信草稿沿用主题原始字号。

使用 Obsidian 1.11.5 或更新版本。下载 `publish-to-wechat-0.0.1.zip`，解压后将整个 `publish-to-wechat` 文件夹复制到笔记库的 `.obsidian/plugins/`，再在 Obsidian 中启用插件。
