# Publish to WeChat

在 Obsidian 中预览笔记并存入微信公众号草稿箱。命令行可在 Obsidian 关闭时提交，两个入口共用同一套排版和发布逻辑。支持公众号文章和微信图片消息草稿。

## 安装与使用

1. 使用 Obsidian 1.11.5 或更新版本。在 BRAT 中选择「Add beta plugin」，添加仓库 `lvtian-bot/obsidian-publish-to-wechat`。
2. 在 Obsidian 的第三方插件设置中启用 Publish to WeChat。
3. 在「设置 → Publish to WeChat」添加公众号。首次启用时账号列表为空，可先预览笔记。
4. 打开 Markdown 笔记，点击左侧工具栏的纸飞机图标，或在命令面板选择「预览并发布到公众号」。右侧打开发布面板。点击「预览」后可以对照原文核对排版，再点击「发布到公众号」。

## AI 命令行

使用 Node.js 22 或更新版本。从 GitHub Release 下载并解压 `publish-to-wechat-X.Y.Z.zip`，在解压后的 `publish-to-wechat` 文件夹内运行下列命令，也可使用 `publisher.cjs` 的绝对路径。执行 `draft` 时，调用方需按下文通过标准输入提供凭据。 [下载命令行工具](https://github.com/lvtian-bot/obsidian-publish-to-wechat/releases)

```text
node publisher.cjs preview "文章.md" --output "预览.html"
node publisher.cjs draft "文章.md" --credentials-stdin
node publisher.cjs draft "贴图.md" --type newspic --credentials-stdin
```

`draft` 成功时输出一行 JSON，其中 `media_id` 为草稿 ID。`preview` 可只返回预览摘要，或用 `--output` 生成包含图片的 HTML 文件。用 `--help` 查看账号、封面、主题和配色等参数。工具会根据 Markdown 路径查找笔记库，也可用 `--workspace` 指定。

## 配置与运行资源

- 在「设置 → Publish to WeChat」添加公众号，填写名称、AppID 和 AppSecret。可以配置多个公众号并指定默认账号。发布面板仅在多个账号时显示账号选择。AppSecret 保存在本机的 Obsidian 密钥存储中。
- 「排版」提供「默认主题」和「默认配色」，选择后自动保存为打开发布面板时的初始选项。每篇稿件仍可调整排版。
- 「远程发布（SSH）」按公众号保存，默认从本机提交。开启后可填写服务器地址、登录用户、端口和可选的私钥路径。端口预填 22。点击「从 SSH 配置读取」后会读取本机 `~/.ssh/config`，按所选连接回填四项，再点击「保存 SSH 设置」生效。可读取常规 `Host` 和 `Include`，包含条件 `Match` 的配置可手动填写。SSH 失败会停止提交。
- 命令行提交时，由调用方通过标准输入传入一个含 `appId` 和 `appSecret` 的 JSON 对象。应从调用方的密钥存储向进程传递凭据。命令行可读取默认 `.obsidian` 目录下保存的账号、SSH 设置和排版偏好，默认选择设置里的默认公众号，也可用 `--account` 传入账号名称或 ID。选定账号时，标准输入提供的 AppID 须与账号设置一致。单独使用命令行时也可直接提供凭据从本机提交。图片消息草稿需要所用公众号拥有对应接口能力。
- 正文插图或指定封面找不到时会提示。文章也可用第一张正文图作封面。包含 Mermaid 的稿件使用系统 Chrome 无头渲染。
- 安装包内含发布代码、排版主题和图片处理资源。源码目录运行 `npm ci` 与 `npm run build` 可重建安装包。

## 第三方代码与致谢

本项目基于 Jim Liu（宝玉）的 `baoyu-post-to-wechat` 改造，复用了它的排版、图片处理、草稿提交及 SSH 转发代码，并新增了 Obsidian 界面和共用命令行入口。宝玉、Doocs 及其他依赖的版权声明和许可收录在插件入口 `main.js` 和 ZIP 内的 `LICENSES.txt` 中。 [宝玉上游项目](https://github.com/JimLiu/baoyu-skills) · [上游许可](https://github.com/JimLiu/baoyu-skills/blob/main/LICENSE)
