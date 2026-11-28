const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const Module = require("node:module");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");
const { unzipSync } = require("fflate");
const { JSDOM } = require("jsdom");
const { id, name, version } = require("../manifest.json");

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jSHcAAAAASUVORK5CYII=", "base64");
const webp = Buffer.from("UklGRjIAAABXRUJQVlA4ICYAAABQAQCdASoIAAgAAUAmJQBOgC6gAP75Tz/ih5rewdydcXNkN4AAAA==", "base64");

function install(context) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wechat-draft-test-"));
  context.after(() => fs.rmSync(temp, { force: true, recursive: true }));
  const archive = unzipSync(fs.readFileSync(`dist/${id}-${version}.zip`));
  assert.deepEqual(Object.keys(archive).sort(), ["LICENSES.txt", "README.md", "main.js", "manifest.json", "publisher.cjs", "styles.css"].map((file) => `${id}/${file}`).sort());
  const manifest = JSON.parse(Buffer.from(archive[`${id}/manifest.json`]).toString("utf8"));
  assert.deepEqual([manifest.id, manifest.name, manifest.version], [id, name, version]);
  const notices = Buffer.from(archive[`${id}/LICENSES.txt`]).toString("utf8");
  assert.match(notices, /Copyright \(c\) 2026 Jim Liu/);
  assert.match(notices, /Copyright \(C\) 2025 Doocs/);
  assert.match(notices, /Copyright \(c\) 2014 - 2022 Knut Sveidqvist/);
  const workspace = path.join(temp, "笔记库");
  const plugins = path.join(workspace, ".obsidian", "plugins");
  const plugin = path.join(plugins, id);
  fs.mkdirSync(plugin, { recursive: true });
  for (const [name, bytes] of Object.entries(archive)) fs.writeFileSync(path.join(plugins, name), bytes);
  const config = path.join(workspace, ".baoyu-skills", "baoyu-post-to-wechat");
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(path.join(config, "EXTEND.md"), "default_publish_method: api\ndefault_author: 测试作者\n");
  const notes = path.join(workspace, "发布稿", "十一月");
  const attachments = path.join(workspace, "Attachments");
  fs.mkdirSync(notes, { recursive: true });
  fs.mkdirSync(attachments);
  fs.writeFileSync(path.join(attachments, "图片.webp"), webp);
  fs.writeFileSync(path.join(attachments, "封面.png"), png);
  const note = path.join(notes, "测试 文章.md");
  const markdown = "---\ncover: Attachments/封面.png\n---\n# 草稿联调\n\n一段测试正文。\n\n![[Attachments/图片.webp]]\n";
  fs.writeFileSync(note, markdown);
  return { temp, plugin, workspace, note, markdown, cli: path.join(plugin, "publisher.cjs") };
}

function fakeFetch(calls, mode, expectedType) {
  return async (input, init) => {
    const url = new URL(input);
    assert.equal(url.host, "api.weixin.qq.com");
    calls.push(url.pathname);
    switch (url.pathname) {
      case "/cgi-bin/token":
        assert.equal(url.searchParams.get("appid"), "fixture-app");
        assert.equal(url.searchParams.get("secret"), "fixture-secret");
        return Response.json({ access_token: "fixture-token" });
      case "/cgi-bin/media/uploadimg":
        assert.match(Buffer.from(init.body).toString("latin1"), /Content-Type: image\/(?:png|jpeg)/i);
        if (mode === "fail") return Response.json({ errcode: 40004, errmsg: "fixture failure" });
        return Response.json({ url: "https://mmbiz.qpic.cn/fixture.jpg" });
      case "/cgi-bin/material/add_material":
        assert.match(Buffer.from(init.body).toString("latin1"), /Content-Type: image\/(?:png|jpeg)/i);
        return Response.json({ media_id: "fixture-image" });
      case "/cgi-bin/draft/add": {
        const { articles } = JSON.parse(init.body);
        assert.equal(articles.length, 1);
        const [article] = articles;
        assert.equal(article.article_type, expectedType);
        assert.equal(article.title, "草稿联调");
        assert.equal(article.author, "测试作者");
        assert.match(article.content, /一段测试正文/);
        if (expectedType === "news") {
          assert.equal(article.thumb_media_id, "fixture-image");
          assert.match(article.content, /mmbiz\.qpic\.cn\/fixture\.jpg/);
          assert.doesNotMatch(article.content, /WECHATIMGPH/);
        } else {
          assert.deepEqual(article.image_info.image_list, [{ image_media_id: "fixture-image" }]);
        }
        return Response.json({ media_id: "fixture-draft" });
      }
      default: throw new Error(`Unexpected endpoint ${url.pathname}`);
    }
  };
}

function runCli(installation, command, { mode = "success", type = "news", extra = [], fileCredentials = false } = {}) {
  const preload = path.join(installation.temp, "mock-wechat.cjs");
  fs.writeFileSync(preload, `const assert = require('node:assert/strict');\nconst calls = [];\nglobal.fetch = (${fakeFetch.toString()})(calls, ${JSON.stringify(mode)}, ${JSON.stringify(type)});\nprocess.on('exit', () => require('node:fs').writeFileSync(${JSON.stringify(path.join(installation.temp, "calls.json"))}, JSON.stringify(calls)));\n`);
  const result = spawnSync(process.execPath, ["--require", preload, installation.cli, command, installation.note, ...extra], {
    cwd: installation.temp,
    env: { ...process.env, WECHAT_APP_ID: fileCredentials ? "" : "fixture-app", WECHAT_APP_SECRET: fileCredentials ? "" : "fixture-secret" },
    encoding: "utf8",
  });
  return { ...result, calls: JSON.parse(fs.readFileSync(path.join(installation.temp, "calls.json"), "utf8")) };
}

test("从独立解压目录运行 AI 预览，保留原稿并解析根目录图片", (context) => {
  const installation = install(context);
  const output = path.join(installation.temp, "预览.html");
  const result = runCli(installation, "preview", { extra: ["--output", output, "--theme", "modern"] });
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.imageCount, 1);
  assert.equal(summary.cover, "指定封面");
  assert.equal(summary.theme, "modern");
  assert.match(fs.readFileSync(output, "utf8"), /data:image\/webp;base64,/);
  assert.equal(fs.readFileSync(installation.note, "utf8"), installation.markdown);
  assert.deepEqual(result.calls, []);
});

test("命令行读取已有 WEIXIN 凭据，保存远程设置后缺少 SSH 主机时中止", (context) => {
  const installation = install(context);
  const docs = path.join(installation.workspace, "docs");
  fs.mkdirSync(docs);
  fs.writeFileSync(path.join(docs, "env.md"), "# 公众号\n\nWEIXIN_AppID=fixture-app\nWEIXIN_APPSecret=fixture-secret\n");
  const direct = runCli(installation, "draft", { fileCredentials: true });
  assert.equal(direct.status, 0, direct.stderr);
  assert.equal(JSON.parse(direct.stdout).method, "api");
  fs.writeFileSync(path.join(installation.plugin, "data.json"), JSON.stringify({ remoteHost: "" }));
  const missingHost = runCli(installation, "draft", { fileCredentials: true });
  assert.equal(missingHost.status, 1);
  assert.match(missingHost.stderr, /远程 SSH 主机/);
  assert.deepEqual(missingHost.calls, []);
  fs.writeFileSync(path.join(installation.plugin, "data.json"), JSON.stringify({ remoteHost: "invalid host" }));
  const invalidHost = runCli(installation, "draft", { fileCredentials: true });
  assert.equal(invalidHost.status, 1);
  assert.match(invalidHost.stderr, /SSH 主机或用户格式不正确/);
  assert.deepEqual(invalidHost.calls, []);
  fs.writeFileSync(path.join(installation.plugin, "data.json"), JSON.stringify({ remoteAlias: "invalid alias", remoteHost: "invalid host", remotePort: "invalid port" }));
  const invalidAlias = runCli(installation, "draft", { fileCredentials: true });
  assert.equal(invalidAlias.status, 1);
  assert.match(invalidAlias.stderr, /SSH 配置别名格式不正确/);
  assert.deepEqual(invalidAlias.calls, []);
});

test("AI 命令行可提交文章和贴图，支持内置 WebP 解码", (context) => {
  const installation = install(context);
  for (const type of ["news", "newspic"]) {
    const result = runCli(installation, "draft", { type, extra: ["--type", type] });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).media_id, "fixture-draft");
    assert.deepEqual(result.calls, ["/cgi-bin/token", "/cgi-bin/media/uploadimg", "/cgi-bin/material/add_material", "/cgi-bin/draft/add"]);
  }
});

test("正文图片上传失败时终止，跳过草稿接口", (context) => {
  const installation = install(context);
  const result = runCli(installation, "draft", { mode: "fail" });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /正文图片上传失败/);
  assert.deepEqual(result.calls, ["/cgi-bin/token", "/cgi-bin/media/uploadimg"]);
  assert.doesNotMatch(result.stderr, /fixture-secret|fixture-token/);
});

test("缺少图片在调用微信之前报错", (context) => {
  const installation = install(context);
  fs.writeFileSync(installation.note, installation.markdown.replace("图片.webp", "找不到.webp"));
  const result = runCli(installation, "draft");
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /找不到正文图片/);
  assert.deepEqual(result.calls, []);
});

test("Obsidian 打开右侧面板，显示远程设置并阻止未配置时直连", async (context) => {
  const installation = install(context);
  const dom = new JSDOM("<body></body>");
  const { document } = dom.window;
  dom.window.HTMLElement.prototype.addClass = function (name) { this.classList.add(name); };
  const previousDocument = global.document;
  const previousFetch = global.fetch;
  const calls = [];
  global.document = document;
  global.fetch = fakeFetch(calls, "success", "news");
  const previousLoad = Module._load;
  const prevId = process.env.WECHAT_APP_ID;
  const prevSecret = process.env.WECHAT_APP_SECRET;
  process.env.WECHAT_APP_ID = "unused-env-app";
  process.env.WECHAT_APP_SECRET = "unused-env-secret";
  context.after(() => {
    Module._load = previousLoad;
    global.document = previousDocument;
    global.fetch = previousFetch;
    if (prevId === undefined) delete process.env.WECHAT_APP_ID; else process.env.WECHAT_APP_ID = prevId;
    if (prevSecret === undefined) delete process.env.WECHAT_APP_SECRET; else process.env.WECHAT_APP_SECRET = prevSecret;
    dom.window.close();
  });
  class Setting {
    constructor(root) { this.root = root; this.controlEl = root; }
    setName(name) { this.root.append(name); return this; }
    setDesc() { return this; }
    setHeading() { return this; }
    addDropdown(configure) {
      const select = document.createElement("select");
      const api = {
        addOption(value, text) { const option = document.createElement("option"); Object.assign(option, { value, text }); select.append(option); return api; },
        setValue(value) { select.value = value; return api; },
        onChange() { return api; },
      };
      this.root.append(select);
      configure(api);
      return this;
    }
    addText(configure) {
      const input = document.createElement("input");
      const api = {
        setPlaceholder(value) { input.placeholder = value; return api; },
        setValue(value) { input.value = value; return api; },
        onChange() { return api; },
      };
      this.root.append(input);
      configure(api);
      return this;
    }
    addButton(configure) {
      const element = document.createElement("button");
      const api = {
        buttonEl: element,
        setButtonText(text) { element.textContent = text; return api; },
        setCta() { return api; },
        onClick(callback) { element.run = callback; return api; },
      };
      this.root.append(element);
      configure(api);
      return this;
    }
  }
  class FileSystemAdapter { getBasePath() { return installation.workspace; } }
  class ItemView {
    constructor(leaf) { this.app = leaf.app; this.contentEl = document.body; }
    registerEvent() {}
  }
  const notices = [];
  class Notice { constructor(message) { notices.push(message); } }
  class PluginSettingTab { constructor(app) { this.app = app; this.containerEl = document.createElement("div"); } }
  class Plugin {
    async loadData() { return null; }
    addCommand(command) { this.command = command; }
    addSettingTab(tab) { this.tab = tab; }
    addRibbonIcon(icon, label, callback) { this.ribbon = { icon, label, callback }; return document.createElement("button"); }
    registerView(type, factory) { this.viewFactory = factory; this.type = type; }
  }
  Module._load = function (name, ...args) {
    if (name === "obsidian") return { FileSystemAdapter, ItemView, Plugin, PluginSettingTab, Setting, Notice, MarkdownView: class {} };
    return previousLoad.call(this, name, ...args);
  };
  const plugin = new (require(path.join(installation.plugin, "main.js")).default)();
  plugin.manifest = { dir: `.obsidian/plugins/${id}` };
  let activeFile = null;
  let fileOpened;
  let revealCount = 0;
  let rightLeaf;
  plugin.app = {
    vault: { adapter: new FileSystemAdapter() },
    workspace: {
      getActiveFile: () => activeFile,
      getActiveViewOfType: () => null,
      getLeavesOfType: (type) => type === plugin.type && rightLeaf ? [rightLeaf] : [],
      on: (event, callback) => { assert.equal(event, "file-open"); fileOpened = callback; },
      getRightLeaf: (split) => {
        assert.equal(split, false);
        rightLeaf = {
          app: plugin.app,
          async setViewState(state) {
            assert.deepEqual(state, { type: plugin.type, active: false });
            this.view = plugin.viewFactory(this);
            await this.view.onOpen();
          },
        };
        return rightLeaf;
      },
      async revealLeaf(leaf) { assert.equal(leaf, rightLeaf); revealCount++; },
    },
    metadataCache: { getFirstLinkpathDest: () => null },
  };
  dom.window.HTMLElement.prototype.empty = function () { this.replaceChildren(); };
  dom.window.HTMLElement.prototype.createDiv = function () { return this.appendChild(document.createElement("div")); };
  await plugin.onload();
  assert.equal(plugin.command.name, "预览并发布到公众号");
  await plugin.command.callback();
  assert.match(document.body.textContent, /请先打开/);
  plugin.tab.display();
  assert.match(plugin.tab.containerEl.textContent, /公众号凭据文件.*SSH 配置别名.*SSH 主机.*SSH 用户.*SSH 端口.*SSH 私钥路径/);
  activeFile = { extension: "md", path: path.relative(installation.workspace, installation.note) };
  fileOpened(activeFile);
  const view = rightLeaf.view;
  await plugin.ribbon.callback();
  assert.equal(revealCount, 2);
  assert.equal(rightLeaf.view, view);
  assert.equal(view.getViewType(), plugin.type);
  const [preview, save] = document.querySelectorAll("button");
  assert.equal(save.textContent, "发布到公众号");
  assert.equal(save.disabled, true);
  await preview.run();
  assert.equal(save.disabled, false, document.body.textContent);
  assert.match(document.querySelector("iframe").srcdoc, /data:image\/webp/);
  assert.deepEqual(calls, []);
  await save.run();
  assert.equal(save.disabled, true);
  assert.match(document.querySelector('[role="status"]').textContent, /远程 SSH 主机/);
  assert.deepEqual(calls, []);
});
