# Publish to WeChat

在 Obsidian 中预览笔记并存入微信公众号草稿箱。命令行可在 Obsidian 关闭时提交，同样使用内置宝玉发布代码。支持公众号文章和微信图片消息草稿。

## 安装与手动操作

1. 解压安装包，把整个 `publish-to-wechat` 文件夹放到笔记库的 `.obsidian/plugins/` 下。
2. 在 Obsidian 的第三方插件设置中启用 Publish to WeChat。
3. 打开 Markdown 笔记，点击左侧工具栏的纸飞机图标，或在命令面板选择「预览并发布到公众号」。右侧打开发布面板。点击「预览」后可以对照原文核对排版，再点击「发布到公众号」。

## AI 命令行

使用 Node.js 22 或更新版本。下列示例在插件目录执行，也可使用 `publisher.cjs` 的绝对路径。

```text
node publisher.cjs preview "文章.md" --output "预览.html"
node publisher.cjs draft "文章.md"
node publisher.cjs draft "贴图.md" --type newspic
```

`draft` 成功时输出一行 JSON，其中 `media_id` 为草稿 ID。`preview` 可只返回预览摘要，或用 `--output` 生成包含图片的 HTML 文件。用 `--help` 查看账号、封面、主题和配色等参数。工具会根据 Markdown 路径查找笔记库，也可用 `--workspace` 指定。

## 配置与运行资源

- 在「设置 → Publish to WeChat」可以填写凭据文件路径。两种入口都能读取所选文件中的微信公众号凭据，也支持现有环境变量和宝玉配置。对于单账号笔记库，缺少环境凭据时会尝试识别 `docs/env.md`。插件设置仅保存文件路径。
- Obsidian 提交使用「远程发布（SSH）」。填写「SSH 配置别名」可沿用系统 SSH 配置的主机、用户、端口和密钥。也可直接填写这些连接参数，留空项从 `.baoyu-skills/baoyu-post-to-wechat/EXTEND.md` 继承。使用默认 `.obsidian` 配置目录的笔记库，命令行也会读取已保存的插件设置。SSH 失败时会停止提交。图片消息草稿需要当前公众号拥有对应接口能力。
- 正文插图或指定封面找不到时会提示。文章也可用第一张正文图作封面。包含 Mermaid 的稿件使用系统 Chrome 无头渲染。
- 安装包内含发布代码、排版主题和图片处理资源。源码目录运行 `npm ci` 与 `npm run build` 可重建安装包。

## 第三方代码与致谢

本项目基于 Jim Liu（宝玉）的 `baoyu-post-to-wechat` 改造，复用了它的排版、图片处理、草稿提交及 SSH 转发代码，并新增了 Obsidian 界面和共用命令行入口。宝玉的原版权声明和 MIT 许可保留在源码中，随安装包的 `LICENSES.txt` 分发。该文件也收录了 `baoyu-md` 所用 Doocs 代码及其他依赖的许可。 [宝玉上游项目](https://github.com/JimLiu/baoyu-skills) · [上游许可](https://github.com/JimLiu/baoyu-skills/blob/main/LICENSE)
