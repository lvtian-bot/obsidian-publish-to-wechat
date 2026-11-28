# 第三方代码与许可

## 宝玉的 baoyu-skills

Publish to WeChat 是基于 Jim Liu（宝玉）的 `baoyu-skills` 改造和开发的独立项目。`src/baoyu/` 中的 Markdown 排版、草稿接口、图片处理及 SSH/SOCKS 转发代码源自 `baoyu-post-to-wechat` 1.118.2。安装包也包含上游的 `baoyu-md` 和 `baoyu-chrome-cdp` 0.1.1。打包时停用 `baoyu-md` 对外部排版配置的查找。原版权为 Copyright (c) 2026 Jim Liu，依照 MIT 许可保留版权声明和许可全文。 [上游项目](https://github.com/JimLiu/baoyu-skills) · [技能源码](https://github.com/JimLiu/baoyu-skills/tree/main/skills/baoyu-post-to-wechat) · [MIT 许可](https://github.com/JimLiu/baoyu-skills/blob/main/LICENSE)

本项目新增了 Obsidian 桌面界面和共用命令行入口，对上游代码做了程序接口、稿件标题识别、笔记库图片解析、文章预览与上传共用图片排版样式、预览正文与图片分步显示、按主题字号缩放预览、默认配色、上传失败处理以及资源打包适配。

正文一级标题使用 `marked` 15.0.12 解析，安装包收录其 MIT 许可。

## 上游沿用的代码和依赖

`baoyu-md` 的部分代码来自 Doocs 的 `doocs/md`，沿用 WTFPL 2.0。发布包的 `LICENSES.txt` 保留该声明，并汇总打包所用运行时依赖提供的许可文本。 [Doocs/md](https://github.com/doocs/md)

`baoyu-chrome-cdp` 内置的 Mermaid 资源来自 Mermaid 10.9.1，采用 MIT 许可。安装包保留原版权声明和许可全文。 [Mermaid 10.9.1 许可](https://github.com/mermaid-js/mermaid/blob/v10.9.1/LICENSE)
