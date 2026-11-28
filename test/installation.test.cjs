const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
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

function install(context, { brat = false } = {}) {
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
  if (brat) {
    for (const file of ["main.js", "manifest.json", "styles.css"]) {
      fs.copyFileSync(path.join("dist", id, file), path.join(plugin, file));
    }
    const bundledLicenses = fs.readFileSync(path.join(plugin, "main.js"), "utf8").split("*/", 1)[0];
    assert.match(bundledLicenses, /Copyright \(c\) 2026 Jim Liu/);
    assert.match(bundledLicenses, /Copyright \(C\) 2025 Doocs/);
    assert.match(bundledLicenses, /Copyright \(c\) 2014 - 2022 Knut Sveidqvist/);
  } else {
    for (const [name, bytes] of Object.entries(archive)) fs.writeFileSync(path.join(plugins, name), bytes);
  }
  const notes = path.join(workspace, "发布稿", "十一月");
  const attachments = path.join(workspace, "Attachments");
  fs.mkdirSync(notes, { recursive: true });
  fs.mkdirSync(attachments);
  fs.writeFileSync(path.join(attachments, "图片.webp"), webp);
  fs.writeFileSync(path.join(attachments, "封面.png"), png);
  const note = path.join(notes, "测试 文章.md");
  const markdown = "---\ncover: Attachments/封面.png\ntitle: 草稿联调\nauthor: 测试作者\n---\n# 草稿联调\n\n一段测试正文。\n\n![[Attachments/图片.webp]]\n";
  fs.writeFileSync(note, markdown);
  return { temp, plugin, workspace, note, markdown, cli: path.join(plugin, "publisher.cjs") };
}

function writeLegacyConfig(installation) {
  const rendererConfig = path.join(installation.temp, "legacy-user-config", "baoyu-skills", "baoyu-markdown-to-html");
  fs.mkdirSync(rendererConfig, { recursive: true });
  fs.writeFileSync(path.join(rendererConfig, "EXTEND.md"), "---\ndefault_font_size: 99px\n---\n");
  const config = path.join(installation.workspace, ".baoyu-skills", "baoyu-post-to-wechat");
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(path.join(config, "EXTEND.md"),
    "default_theme: modern\ndefault_color: green\ndefault_author: 旧作者\nneed_open_comment: false\nonly_fans_can_comment: true\naccounts:\n  - alias: old\n    name: 旧公众号\n    default: true\n");
  const docs = path.join(installation.workspace, "docs");
  fs.mkdirSync(docs);
  fs.writeFileSync(path.join(docs, "env.md"), "WEIXIN_AppID=fixture-app\nWEIXIN_APPSecret=fixture-secret\n");
  fs.writeFileSync(path.join(installation.plugin, "data.json"), JSON.stringify({ account: "old", remoteHost: "old.example.com" }));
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
        assert.equal(article.need_open_comment, 1);
        assert.equal(article.only_fans_can_comment, 0);
        assert.match(article.content, /一段测试正文/);
        if (expectedType === "news") {
          assert.equal(article.thumb_media_id, "fixture-image");
          assert.match(article.content, /mmbiz\.qpic\.cn\/fixture\.jpg/);
          assert.doesNotMatch(article.content, /WECHATIMGPH/);
          assert.doesNotMatch(article.content, /<body\b|max-width:375px|zoom:/);
        } else {
          assert.deepEqual(article.image_info.image_list, [{ image_media_id: "fixture-image" }]);
        }
        return Response.json({ media_id: "fixture-draft" });
      }
      default: throw new Error(`Unexpected endpoint ${url.pathname}`);
    }
  };
}

function runCli(installation, command, {
  mode = "success", type = "news", extra = [],
  credentials = command === "draft" ? { appId: "fixture-app", appSecret: "fixture-secret" } : null,
  stdin = credentials === null ? undefined : JSON.stringify(credentials),
} = {}) {
  const preload = path.join(installation.temp, "mock-wechat.cjs");
  fs.writeFileSync(preload, `const assert = require('node:assert/strict');\nconst calls = [];\nglobal.fetch = (${fakeFetch.toString()})(calls, ${JSON.stringify(mode)}, ${JSON.stringify(type)});\nprocess.on('exit', () => require('node:fs').writeFileSync(${JSON.stringify(path.join(installation.temp, "calls.json"))}, JSON.stringify(calls)));\n`);
  const credentialOption = stdin === undefined ? [] : ["--credentials-stdin"];
  const result = spawnSync(process.execPath, ["--require", preload, installation.cli, command, installation.note, ...extra, ...credentialOption], {
    cwd: installation.temp,
    env: { ...process.env, XDG_CONFIG_HOME: path.join(installation.temp, "legacy-user-config"),
      WECHAT_APP_ID: "fixture-app", WECHAT_APP_SECRET: "fixture-secret" },
    input: stdin,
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
  const html = fs.readFileSync(output, "utf8");
  assert.match(html, /data:image\/webp;base64,/);
  assert.doesNotMatch(html, /body\{zoom:/);
  assert.equal(fs.readFileSync(installation.note, "utf8"), installation.markdown);
  assert.deepEqual(result.calls, []);
});

test("稿件标题按设置顺序取值，手动标题优先，一级标题忽略代码块和二级标题", (context) => {
  const installation = install(context);
  const draft = installation.markdown.replace("# 草稿联调", "## **一、决定**");
  const bodyWithHeading = draft.replace("一段测试正文。", [
    "> # 引用里的标题", "", "```md", "# 代码里的标题", "```", "",
    "# **实际标题**", "", "# 后续一级标题", "", "一段测试正文。",
  ].join("\n"));
  const property = "title: 笔记属性\n";
  const headingFirst = ["heading", "property", "filename"];
  const cases = [
    { name: "文件名", property: "", expected: "测试 文章" },
    { name: "笔记属性", property, expected: "笔记属性" },
    { name: "文件名优先", property, order: ["filename", "property", "heading"], expected: "测试 文章" },
    { name: "一级标题优先", property, order: headingFirst, markdown: bodyWithHeading, expected: "实际标题" },
    { name: "找不到一级标题", property, order: headingFirst, expected: "笔记属性" },
    { name: "显式标题", property, order: headingFirst, markdown: bodyWithHeading, args: ["--title", "稿件标题"], expected: "稿件标题" },
  ];
  for (const { name, property, order, markdown = draft, args = [], expected } of cases) {
    fs.writeFileSync(path.join(installation.plugin, "data.json"), JSON.stringify({ titleSources: order }));
    fs.writeFileSync(installation.note, markdown.replace("title: 草稿联调\n", property));
    const output = path.join(installation.temp, name + ".html");
    const result = runCli(installation, "preview", { extra: [...args, "--output", output] });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).title, expected);
    const html = fs.readFileSync(output, "utf8");
    assert.equal(new JSDOM(html).window.document.title, expected);
    assert.match(html, /<h2[^>]*>.*一、决定/);
  }
});

test("命令行忽略旧配置，提交必须显式提供凭据", (context) => {
  const installation = install(context);
  writeLegacyConfig(installation);
  fs.writeFileSync(installation.note, installation.markdown.replace("author: 测试作者\n", ""));
  const output = path.join(installation.temp, "旧配置隔离.html");
  const preview = runCli(installation, "preview", { extra: ["--output", output] });
  assert.equal(preview.status, 0, preview.stderr);
  assert.doesNotMatch(fs.readFileSync(output, "utf8"), /font-size:\s*99px/);
  const { account, author, theme, color } = JSON.parse(preview.stdout);
  assert.deepEqual({ account, author, theme, color }, { account: "未配置公众号", author: "", theme: "default", color: "sky" });
  assert.deepEqual(preview.calls, []);

  const missing = runCli(installation, "draft", { credentials: null });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /--credentials-stdin/);
  assert.deepEqual(missing.calls, []);

  const invalid = runCli(installation, "draft", { stdin: "not-json" });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /无法读取公众号凭据/);
  assert.doesNotMatch(invalid.stderr, /not-json/);
  assert.deepEqual(invalid.calls, []);
});

test("命令行从插件设置选择公众号，并按所选账号检查凭据和连接方式", (context) => {
  const installation = install(context);
  fs.writeFileSync(path.join(installation.plugin, "data.json"), JSON.stringify({
    defaultAccount: "remote",
    accounts: [
      { id: "direct", name: "测试直连", appId: "fixture-app", secretId: "direct" },
      { id: "remote", name: "测试远程", appId: "fixture-other", secretId: "remote",
        remote: { enabled: true, host: "invalid host", user: "publisher", port: "22" } },
    ],
  }));
  const preview = runCli(installation, "preview");
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).account, "测试远程");

  const direct = runCli(installation, "draft", { extra: ["--account", "测试直连"] });
  assert.equal(direct.status, 0, direct.stderr);
  assert.equal(JSON.parse(direct.stdout).account, "测试直连");
  assert.equal(JSON.parse(direct.stdout).method, "api");

  const mismatch = runCli(installation, "draft");
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /AppID 与所选公众号不一致/);
  assert.deepEqual(mismatch.calls, []);

  const invalidHost = runCli(installation, "draft", { credentials: { appId: "fixture-other", appSecret: "fixture-secret" } });
  assert.equal(invalidHost.status, 1);
  assert.match(invalidHost.stderr, /SSH 主机或用户格式不正确/);
  assert.deepEqual(invalidHost.calls, []);

  const unknown = runCli(installation, "preview", { extra: ["--account", "未保存的公众号"] });
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /找不到 --account 指定的公众号/);
  assert.deepEqual(unknown.calls, []);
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

test("命令行读取笔记库默认排版，显式参数优先", (context) => {
  const installation = install(context);
  fs.writeFileSync(path.join(installation.plugin, "data.json"), JSON.stringify({ theme: "modern", color: "" }));
  const legacy = runCli(installation, "preview");
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.equal(JSON.parse(legacy.stdout).color, "orange");

  fs.writeFileSync(path.join(installation.plugin, "data.json"), JSON.stringify({ theme: "modern", color: "green" }));
  const configured = runCli(installation, "preview");
  assert.equal(configured.status, 0, configured.stderr);
  assert.deepEqual([JSON.parse(configured.stdout).theme, JSON.parse(configured.stdout).color], ["modern", "green"]);
  const overrides = runCli(installation, "preview", { extra: ["--theme", "simple", "--color", "blue"] });
  assert.equal(overrides.status, 0, overrides.stderr);
  assert.deepEqual([JSON.parse(overrides.stdout).theme, JSON.parse(overrides.stdout).color], ["simple", "blue"]);
  const direct = runCli(installation, "draft");
  assert.equal(direct.status, 0, direct.stderr);
  assert.equal(JSON.parse(direct.stdout).method, "api");
});

test("按 Host 读取 SSH 配置和 Include，不执行条件命令", async (context) => {
  const installation = install(context);
  const directory = path.join(installation.temp, ".ssh");
  fs.mkdirSync(path.join(directory, "config.d"), { recursive: true });
  fs.writeFileSync(path.join(directory, "config"), "Include config.d/*.conf\nHost * !deploy\n  Port 22\n");
  fs.writeFileSync(path.join(directory, "config.d", "a.conf"),
    'Host deploy\n  HostName publish.example.com\n  User publisher\n  Port 2222\n  IdentityFile "~/.ssh/publish key"\nHost staging\n  HostName stage.example.com\n  User tester\n');
  const { readSshConnections } = require(installation.cli);
  assert.deepEqual(await readSshConnections(directory), [
    { enabled: true, host: "publish.example.com", user: "publisher", port: "2222", identity: "~/.ssh/publish key" },
    { enabled: true, host: "stage.example.com", user: "tester", port: "22", identity: "" },
  ]);
  fs.appendFileSync(path.join(directory, "config"), 'Match exec "unexpected-command"\n  Port 2200\n');
  await assert.rejects(readSshConnections(directory), /条件匹配/);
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

test("Obsidian 用 BRAT 的三个文件完成预览和提交，并用插件设置管理账号、SSH 和排版", async (context) => {
  const installation = install(context, { brat: true });
  assert.equal(fs.existsSync(installation.cli), false);
  writeLegacyConfig(installation);
  fs.writeFileSync(installation.note, installation.markdown.replace("# 草稿联调", "## 正文小节\n\n# **一级标题**"));
  const dom = new JSDOM("<body></body>");
  const { document } = dom.window;
  dom.window.HTMLElement.prototype.addClass = function (name) { this.classList.add(name); };
  const previousDocument = global.document;
  const previousFetch = global.fetch;
  const calls = [];
  global.document = document;
  const fetchDraft = fakeFetch(calls, "success", "news");
  global.fetch = (input, init) => {
    if (new URL(input).pathname === "/cgi-bin/draft/add") {
      const [{ content }] = JSON.parse(init.body).articles;
      const draft = new JSDOM(content);
      try {
        assert.equal([...draft.window.document.querySelectorAll("p")]
          .find((element) => element.textContent === "一段测试正文。").style.fontSize, "15px");
      } finally {
        draft.window.close();
      }
    }
    return fetchDraft(input, init);
  };
  const previousLoad = Module._load;
  const previousConfigHome = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = path.join(installation.temp, "legacy-user-config");
  const prevId = process.env.WECHAT_APP_ID;
  const prevSecret = process.env.WECHAT_APP_SECRET;
  process.env.WECHAT_APP_ID = "unused-env-app";
  process.env.WECHAT_APP_SECRET = "unused-env-secret";
  context.after(() => {
    Module._load = previousLoad;
    global.document = previousDocument;
    global.fetch = previousFetch;
    if (previousConfigHome === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = previousConfigHome;
    if (prevId === undefined) delete process.env.WECHAT_APP_ID; else process.env.WECHAT_APP_ID = prevId;
    if (prevSecret === undefined) delete process.env.WECHAT_APP_SECRET; else process.env.WECHAT_APP_SECRET = prevSecret;
    dom.window.close();
  });
  class Setting {
    constructor(root) {
      this.settingEl = root.appendChild(document.createElement("div"));
      this.name = this.settingEl.appendChild(document.createElement("span"));
      this.description = this.settingEl.appendChild(document.createElement("span"));
      this.controlEl = this.settingEl.appendChild(document.createElement("div"));
    }
    setName(name) { this.settingEl.dataset.settingName = name; this.name.textContent = name; return this; }
    setDesc(description) { this.description.textContent = description; return this; }
    setHeading() { return this; }
    addDropdown(configure) {
      const select = document.createElement("select");
      const api = {
        selectEl: select,
        addOption(value, text) { const option = document.createElement("option"); Object.assign(option, { value, text }); select.append(option); return api; },
        setValue(value) { select.value = value; return api; },
        setDisabled(disabled) { select.disabled = disabled; return api; },
        onChange(callback) { select.run = async (value) => { select.value = value; await callback(value); }; return api; },
      };
      this.controlEl.append(select);
      configure(api);
      return this;
    }
    addText(configure) {
      const input = document.createElement("input");
      const api = {
        inputEl: input,
        getValue() { return input.value; },
        setPlaceholder(value) { input.placeholder = value; return api; },
        setValue(value) { input.value = value; return api; },
        onChange(callback) { input.run = (value) => { input.value = value; callback(value); }; return api; },
      };
      this.controlEl.append(input);
      configure(api);
      return this;
    }
    addToggle(configure) {
      const input = document.createElement("input");
      input.type = "checkbox";
      const api = {
        setValue(value) { input.checked = value; return api; },
        setDisabled(disabled) { input.disabled = disabled; return api; },
        onChange(callback) { input.run = (value) => { input.checked = value; callback(value); }; return api; },
      };
      this.controlEl.append(input);
      configure(api);
      return this;
    }
    addButton(configure) {
      const element = document.createElement("button");
      const api = {
        buttonEl: element,
        setButtonText(text) { element.textContent = text; return api; },
        setCta() { return api; },
        setDisabled(disabled) { element.disabled = disabled; return api; },
        onClick(callback) { element.run = callback; return api; },
      };
      this.controlEl.append(element);
      configure(api);
      return this;
    }
  }
  class SettingGroup {
    constructor(root) {
      this.heading = root.appendChild(document.createElement("h2"));
      this.listEl = root.appendChild(document.createElement("div"));
    }
    setHeading(text) { this.heading.textContent = text; return this; }
    addSetting(configure) { configure(new Setting(this.listEl)); return this; }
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
    async loadData() { return JSON.parse(fs.readFileSync(path.join(installation.plugin, "data.json"), "utf8")); }
    async saveData(data) { this.saved = JSON.parse(JSON.stringify(data)); }
    addCommand(command) { this.command = command; }
    addSettingTab(tab) { this.tab = tab; }
    addRibbonIcon(icon, label, callback) { this.ribbon = { icon, label, callback }; return document.createElement("button"); }
    registerView(type, factory) { this.viewFactory = factory; this.type = type; }
  }
  Module._load = function (name, ...args) {
    if (name === "obsidian") return { FileSystemAdapter, ItemView, Plugin, PluginSettingTab, Setting, SettingGroup, Notice, MarkdownView: class {} };
    return previousLoad.call(this, name, ...args);
  };
  const plugin = new (require(path.join(installation.plugin, "main.js")).default)();
  plugin.manifest = { dir: `.obsidian/plugins/${id}` };
  let activeFile = null;
  let fileOpened;
  let revealCount = 0;
  let rightLeaf;
  const secrets = new Map();
  plugin.app = {
    secretStorage: { getSecret: (key) => secrets.get(key) ?? null, setSecret: (key, value) => secrets.set(key, value) },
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
    metadataCache: { getFirstLinkpathDest: () => null, getFileCache: () => ({ frontmatter: { title: "草稿联调" } }) },
  };
  dom.window.HTMLElement.prototype.empty = function () { this.replaceChildren(); };
  dom.window.HTMLElement.prototype.createDiv = function () { return this.appendChild(document.createElement("div")); };
  await plugin.onload();
  assert.deepEqual(plugin.settings.accounts, []);
  assert.equal(plugin.settings.defaultAccount, "");
  assert.equal(plugin.command.name, "预览并发布到公众号");
  await plugin.command.callback();
  assert.match(document.body.textContent, /请先打开/);
  plugin.tab.display();
  assert.match(plugin.tab.containerEl.textContent, /公众号账号.*默认标题来源.*默认主题.*默认配色.*远程发布/);
  assert.doesNotMatch(plugin.tab.containerEl.textContent, /公众号凭据文件|SSH 配置别名|旧公众号/);
  assert.equal(plugin.tab.containerEl.querySelector('[data-setting-name="默认主题"] select').value, "default");
  activeFile = { extension: "md", basename: path.basename(installation.note, ".md"),
    path: path.relative(installation.workspace, installation.note) };
  fileOpened(activeFile);
  const view = rightLeaf.view;
  await plugin.ribbon.callback();
  assert.equal(revealCount, 2);
  assert.equal(rightLeaf.view, view);
  assert.equal(view.getViewType(), plugin.type);
  assert.equal(document.querySelector('[data-setting-name="标题"] input').value, "草稿联调");
  const initialTheme = document.querySelector('select[aria-label="主题"]');
  const initialColor = document.querySelector('select[aria-label="配色"]');
  assert.equal(initialTheme.selectedOptions[0].text, "基础");
  assert.equal(initialColor.selectedOptions[0].text, "天空蓝");
  assert.ok([...initialColor.options].every((option) => option.value !== ""));
  assert.equal(document.querySelector('[data-setting-name="排版"] input'), null);
  const draftButtons = () => ({
    preview: document.querySelector('[data-setting-name="排版"] button'),
    save: document.querySelector('[data-setting-name="稿件类型"] button'),
  });
  const { preview, save } = draftButtons();
  assert.equal(preview.textContent, "预览");
  assert.equal(preview.previousElementSibling, initialColor);
  assert.ok(preview.classList.contains("wechat-draft-preview-button"));
  assert.equal(save.textContent, "发布到公众号");
  assert.ok(save.classList.contains("wechat-draft-save"));
  assert.equal(save.disabled, true);
  await preview.run();
  assert.equal(save.disabled, false, document.body.textContent);
  assert.equal(document.querySelector('[role="status"]').textContent, "");
  const previewFrame = document.querySelector("iframe");
  assert.ok(previewFrame.classList.contains("wechat-draft-preview-phone"));
  assert.equal(previewFrame.style.getPropertyValue("--wechat-article-preview-width"), "375px");
  assert.match(previewFrame.getAttribute("sandbox"), /^allow-same-origin$/);
  const phonePreview = new JSDOM(previewFrame.srcdoc);
  assert.equal(phonePreview.window.document.body.style.paddingLeft, "20px");
  assert.equal(phonePreview.window.document.body.style.paddingRight, "20px");
  assert.equal(phonePreview.window.document.body.style.maxWidth, "375px");
  assert.equal(previewFrame.style.getPropertyValue("--wechat-preview-zoom"), "0.875");
  assert.doesNotMatch(previewFrame.srcdoc, /body\{zoom:/);
  const previewImage = phonePreview.window.document.querySelector("img");
  assert.match(previewImage.dataset.wechatPreviewImage, /^WECHATIMGPH_/);
  Object.defineProperty(previewFrame, "contentDocument", { value: phonePreview.window.document });
  previewFrame.dispatchEvent(new dom.window.Event("load"));
  assert.match(previewImage.src, /^data:image\/webp/);
  assert.equal(previewImage.style.width, "100%");
  phonePreview.window.close();
  assert.doesNotMatch(previewFrame.srcdoc, /font-size:\s*99px/);
  assert.deepEqual(calls, []);
  await save.run();
  assert.equal(save.disabled, true);
  assert.match(document.querySelector('[role="status"]').textContent, /请先在设置中添加公众号/);
  assert.deepEqual(calls, []);

  const field = (name, selector = "input") => plugin.tab.containerEl.querySelector(`[data-setting-name="${name}"] ${selector}`);
  const button = (name) => [...plugin.tab.containerEl.querySelectorAll("button")].find((element) => element.textContent === name);
  const addAccount = async (name, appId, secret) => {
    field("公众号名称").run(name);
    field("AppID").run(appId);
    field("AppSecret").run(secret);
    await button("保存公众号设置").run();
  };
  const titleField = document.querySelector('[data-setting-name="标题"] input');
  const moveTitleSource = (name, label) => [...plugin.tab.containerEl
    .querySelectorAll("[data-setting-name]")].find((row) => row.dataset.settingName === name)
    .querySelectorAll("button")[label === "上移" ? 0 : 1];
  assert.equal(moveTitleSource("笔记的 title 属性", "上移").disabled, true);
  await moveTitleSource("正文第一个一级标题", "上移").run();
  await moveTitleSource("正文第一个一级标题", "上移").run();
  assert.deepEqual(plugin.saved.titleSources, ["heading", "property", "filename"]);
  assert.equal(titleField.value, "一级标题");
  titleField.run("手动填写");
  await moveTitleSource("笔记的 title 属性", "上移").run();
  assert.equal(titleField.value, "手动填写");
  assert.deepEqual(plugin.saved.titleSources, ["property", "heading", "filename"]);
  titleField.run("");
  await preview.run();
  assert.equal(titleField.value, "草稿联调");
  await addAccount("测试直连", "fixture-app", "fixture-secret");
  const directId = plugin.saved.defaultAccount;
  assert.equal(plugin.saved.accounts[0].remote.enabled, false);
  assert.doesNotMatch(JSON.stringify(plugin.saved), /fixture-secret/);
  assert.deepEqual([...secrets.values()], ["fixture-secret"]);
  assert.equal(document.querySelector('[data-setting-name="公众号"]'), null);

  await button("添加公众号").run();
  await addAccount("测试远程", "fixture-app-two", "fixture-secret-two");
  const remoteId = plugin.saved.accounts[1].id;
  field("使用 SSH 远程发布").run(true);
  assert.equal(field("SSH 端口").value, "22");
  await button("保存 SSH 设置").run();
  assert.match(notices.at(-1), /服务器地址和登录用户/);
  field("服务器地址").run("publish.example.com");
  field("登录用户").run("publisher");
  await button("保存 SSH 设置").run();
  assert.equal(plugin.saved.accounts[1].remote.host, "publish.example.com");
  assert.equal(plugin.saved.accounts[0].remote.enabled, false);
  await button("设为默认").run();
  assert.equal(plugin.saved.defaultAccount, remoteId);
  assert.equal(button("恢复默认排版").disabled, true);
  await field("默认主题", "select").run("modern");
  assert.equal(plugin.saved.color, "sky");
  await field("默认配色", "select").run("green");
  assert.equal(plugin.saved.theme, "modern");
  assert.equal(plugin.saved.color, "green");
  assert.equal(button("恢复默认排版").disabled, false);

  activeFile = { ...activeFile };
  fileOpened(activeFile);
  const accountPicker = document.querySelector('[data-setting-name="公众号"] select');
  assert.equal(accountPicker.value, remoteId);
  const panelTheme = document.querySelector('select[aria-label="主题"]');
  const panelColor = document.querySelector('select[aria-label="配色"]');
  assert.equal(panelTheme.selectedOptions[0].text, "现代");
  assert.equal(panelColor.selectedOptions[0].text, "绿色");
  assert.deepEqual([...panelColor.options].map((option) => option.text),
    [...field("默认配色", "select").options].map((option) => option.text));
  await panelTheme.run("simple");
  await panelColor.run("blue");
  assert.deepEqual([plugin.saved.theme, plugin.saved.color], ["modern", "green"]);
  await panelTheme.run("modern");
  await panelColor.run("green");
  await accountPicker.run(directId);
  const { preview: nativePreview, save: nativeSave } = draftButtons();
  await nativePreview.run();
  assert.equal(document.querySelector('[role="status"]').textContent, "");
  assert.match(document.querySelector("iframe").srcdoc, /#009874/i);
  assert.equal(document.querySelector("iframe").style.getPropertyValue("--wechat-preview-zoom"), "0.9333333333333333");
  await nativeSave.run();
  assert.match(document.querySelector('[role="status"]').textContent, /fixture-draft/);
  assert.deepEqual(calls, ["/cgi-bin/token", "/cgi-bin/media/uploadimg", "/cgi-bin/material/add_material", "/cgi-bin/draft/add"]);

  const savedAccounts = plugin.saved.accounts;
  const savedTitleSources = plugin.saved.titleSources;
  await button("恢复默认排版").run();
  assert.deepEqual([plugin.saved.theme, plugin.saved.color], ["default", "sky"]);
  assert.equal(field("默认主题", "select").selectedOptions[0].text, "基础");
  assert.equal(field("默认配色", "select").selectedOptions[0].text, "天空蓝");
  assert.equal(button("恢复默认排版").disabled, true);
  assert.deepEqual(plugin.saved.accounts, savedAccounts);
  assert.deepEqual(plugin.saved.titleSources, savedTitleSources);

  const { promise: imageRequested, resolve: holdResponse } = Promise.withResolvers();
  const server = http.createServer((request, response) => {
    if (request.url === "/slow.png") holdResponse(response);
    else response.writeHead(200, { "Content-Type": "image/png" }).end(png);
  });
  context.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  fs.writeFileSync(installation.note, [
    installation.markdown, `![慢图](${base}/slow.png)`, `![下一张](${base}/next.png)`,
  ].join("\n\n"));
  fileOpened({ ...activeFile });
  const { preview: progressivePreview, save: progressiveSave } = draftButtons();
  const completion = progressivePreview.run();
  const blockedImage = await imageRequested;
  try {
    const frame = document.querySelector("iframe");
    assert.equal(frame.hidden, false);
    assert.match(frame.srcdoc, /一段测试正文/);
    assert.equal(progressiveSave.disabled, true);
    const previewDoc = new JSDOM(frame.srcdoc);
    try {
      Object.defineProperty(frame, "contentDocument", { value: previewDoc.window.document });
      frame.dispatchEvent(new dom.window.Event("load"));
      const nodes = [...previewDoc.window.document.querySelectorAll("img")];
      assert.match(nodes[0].src, /^data:image\/webp/);
      assert.equal(nodes[1].hasAttribute("src"), false);
      blockedImage.writeHead(503).end();
      await completion;
      assert.equal(frame.hidden, false);
      assert.equal(progressiveSave.disabled, true);
      assert.equal(nodes[1].hasAttribute("src"), false);
      assert.match(nodes[2].src, /^data:image\/png/);
      assert.match(document.querySelector('[role="status"]').textContent, /503/);
    } finally {
      previewDoc.window.close();
    }
  } finally {
    if (!blockedImage.writableEnded) blockedImage.end();
    await completion;
  }
});
