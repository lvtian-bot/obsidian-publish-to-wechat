import path from "node:path";
import { createRequire } from "node:module";
import { App, FileSystemAdapter, ItemView, MarkdownView, Notice, Plugin, PluginSettingTab, Setting, TFile, WorkspaceLeaf } from "obsidian";
import { defaultSettings, sanitizePublicationSettings, type PublicationSettings } from "./publication-settings";

type Publisher = typeof import("./publisher");
type Prepared = Awaited<ReturnType<Publisher["prepareDraft"]>>;
const publishLabel = "预览并发布到公众号";
const viewType = "publish-to-wechat-preview";


class DraftPanel {
  private prepared?: Prepared;
  private busy = false;
  private closed = false;

  constructor(private readonly app: App, readonly source: TFile, private readonly root: string, private readonly publisher: Publisher, private readonly getSettings: () => PublicationSettings) {}

  render(contentEl: HTMLElement) {
    const heading = document.createElement("h3");
    heading.textContent = this.source.basename || this.source.path;
    contentEl.append(heading);
    const prefs = this.publisher.preferences(this.root);
    let type: "news" | "newspic" = "news";
    const configuredAccount = prefs.accounts.find((entry) => entry.alias === this.getSettings().account);
    let account = configuredAccount?.alias ?? prefs.accounts.find((entry) => entry.preferred)?.alias ?? (prefs.accounts.length === 1 ? prefs.accounts[0]!.alias : "");
    let theme = prefs.theme;
    let color = prefs.color;
    let title = "";
    let cover = "";
    let previewButton: HTMLButtonElement;
    let saveButton: HTMLButtonElement;
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "");
    frame.setAttribute("title", "公众号排版预览");
    frame.addClass("wechat-draft-preview");
    frame.hidden = true;
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    const updateButtons = () => {
      previewButton.disabled = this.busy;
      saveButton.disabled = this.busy || !this.prepared || this.prepared.summary.cover === "缺少封面";
    };
    const invalidate = () => {
      if (this.busy) return;
      this.prepared?.dispose();
      this.prepared = undefined;
      frame.hidden = true;
      frame.removeAttribute("srcdoc");
      status.textContent = "请更新预览。";
      updateButtons();
    };

    const controls = document.createElement("div");
    controls.addClass("wechat-draft-controls");
    contentEl.append(controls);
    new Setting(controls).setName("稿件类型").addDropdown((select) => select
      .addOption("news", "文章").addOption("newspic", "贴图").setValue(type)
      .onChange((value) => { type = value as typeof type; invalidate(); }));
    new Setting(controls).setName("公众号").addDropdown((select) => {
      select.addOption("", prefs.accounts.length ? "请选择账号" : "默认账号");
      for (const entry of prefs.accounts) select.addOption(entry.alias, entry.name);
      select.setValue(account).onChange((value) => { account = value; invalidate(); });
    });
    new Setting(controls).setName("标题").addText((input) => input.setPlaceholder("从笔记读取")
      .onChange((value) => { title = value.trim(); invalidate(); }));
    new Setting(controls).setName("封面").addText((input) => input.setPlaceholder("图片路径或留空自动选择")
      .onChange((value) => { cover = value.trim(); invalidate(); }));
    new Setting(controls).setName("排版").addDropdown((select) => {
      for (const name of this.publisher.themes) select.addOption(name, name);
      select.setValue(theme).onChange((value) => { theme = value; invalidate(); });
    }).addText((input) => input.setPlaceholder("配色名称或色值").setValue(color)
      .onChange((value) => { color = value.trim(); invalidate(); }));

    const formControls = Array.from(controls.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select"));
    const setBusy = (busy: boolean) => {
      this.busy = busy;
      for (const control of formControls) control.disabled = busy;
      updateButtons();
    };
    new Setting(controls)
      .addButton((button) => {
        previewButton = button.buttonEl;
        button.setButtonText("预览").onClick(async () => {
          if (this.busy) return;
          invalidate();
          setBusy(true);
          status.textContent = "正在生成预览…";
          try {
            const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
            const view = activeView?.file === this.source ? activeView : this.app.workspace.getLeavesOfType("markdown")
              .map((leaf) => leaf.view)
              .find((candidate): candidate is MarkdownView => candidate instanceof MarkdownView && candidate.file === this.source);
            await view?.save();
            this.prepared = await this.publisher.prepareDraft({
              file: path.join(this.root, this.source.path), workspace: this.root, account, title, cover, theme, color, type,
              settings: this.getSettings,
              resolveImage: (reference) => {
                const link = this.app.metadataCache.getFirstLinkpathDest(reference, this.source.path);
                return link ? path.join(this.root, link.path) : undefined;
              },
            });
            if (this.closed) {
              this.prepared.dispose();
              return;
            }
            frame.srcdoc = this.prepared.previewHtml();
            frame.hidden = false;
            const { title: renderedTitle, account: renderedAccount, imageCount, cover: renderedCover } = this.prepared.summary;
            status.textContent = `《${renderedTitle}》 · ${renderedAccount} · ${imageCount} 张图片 · ${renderedCover}`;
          } catch (error) {
            this.prepared?.dispose();
            this.prepared = undefined;
            status.textContent = this.publisher.messageFor(error);
          } finally {
            setBusy(false);
          }
        });
      })
      .addButton((button) => {
        saveButton = button.buttonEl;
        button.setButtonText("发布到公众号").setCta().onClick(async () => {
          if (this.busy || !this.prepared) return;
          setBusy(true);
          const draft = this.prepared;
          status.textContent = "正在上传图片并创建草稿…";
          try {
            const result = await draft.save();
            status.textContent = `已存入公众号草稿箱。草稿 ID ${result.media_id}`;
            new Notice(status.textContent, 10000);
          } catch (error) {
            status.textContent = this.publisher.messageFor(error);
            if (this.closed) new Notice(status.textContent, 10000);
          } finally {
            draft.dispose();
            this.prepared = undefined;
            setBusy(false);
          }
        });
      });
    contentEl.append(status, frame);
    updateButtons();
  }

  dispose() {
    this.closed = true;
    if (!this.busy) this.prepared?.dispose();
  }
}

class DraftView extends ItemView {
  private panel?: DraftPanel;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: WechatDraftsPlugin) {
    super(leaf);
  }

  getViewType() { return viewType; }
  getDisplayText() { return "Publish to WeChat"; }
  getIcon() { return "send"; }

  async onOpen() {
    this.contentEl.addClass("wechat-draft-view");
    this.showSource(this.app.workspace.getActiveFile());
    this.registerEvent(this.app.workspace.on("file-open", (file) => this.showSource(file)));
  }

  async onClose() {
    this.panel?.dispose();
    this.panel = undefined;
    this.contentEl.empty();
  }

  showSource(file: TFile | null) {
    if (file && this.panel?.source === file) return;
    // 聚焦侧栏或设置时，保留当前预览。
    if (!file && this.panel) return;
    this.panel?.dispose();
    this.panel = undefined;
    this.contentEl.empty();
    if (!file || file.extension !== "md") {
      const message = document.createElement("p");
      message.textContent = "请先打开一篇 Markdown 笔记。";
      this.contentEl.append(message);
      return;
    }
    try {
      const panel = new DraftPanel(this.app, file, this.plugin.root, this.plugin.publisher(), () => this.plugin.settings);
      panel.render(this.contentEl);
      this.panel = panel;
    } catch (error) {
      this.contentEl.empty();
      const message = document.createElement("p");
      message.textContent = error instanceof Error ? error.message : String(error);
      this.contentEl.append(message);
    }
  }
}

class WechatSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: WechatDraftsPlugin) {
    super(app, plugin);
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    new Setting(containerEl).setName("公众号账号").setHeading();
    new Setting(containerEl).setName("发布入口").setDesc(`点击左侧工具栏图标，或在命令面板运行「${publishLabel}」，在右侧打开发布面板。`);
    let publisher: Publisher;
    let prefs: ReturnType<Publisher["preferences"]>;
    try {
      publisher = this.plugin.publisher();
      prefs = publisher.preferences(this.plugin.root);
    } catch (error) {
      new Setting(containerEl).setName("配置读取失败").setDesc(error instanceof Error ? error.message : "请检查公众号配置。");
      return;
    }

    const settings = { ...this.plugin.settings };
    if (!prefs.accounts.some((entry) => entry.alias === settings.account)) {
      settings.account = prefs.accounts.find((entry) => entry.preferred)?.alias ?? (prefs.accounts.length === 1 ? prefs.accounts[0]!.alias : "");
      if (settings.account !== this.plugin.settings.account) Object.assign(settings, defaultSettings, { account: settings.account });
    }
    new Setting(containerEl).setName("公众号").setDesc("账号列表沿用笔记库里的宝玉配置。").addDropdown((select) => {
      select.addOption("", prefs.accounts.length ? "请选择公众号" : "默认账号");
      for (const entry of prefs.accounts) select.addOption(entry.alias, entry.name);
      select.setValue(settings.account).onChange((value) => {
        if (value === settings.account) return;
        Object.assign(settings, value === this.plugin.settings.account ? this.plugin.settings : { ...defaultSettings, account: value });
        renderDetails();
      });
    });
    const configuration = containerEl.createDiv();
    const renderDetails = () => {
      configuration.empty();
      const ssh = publisher.remoteDefaults(this.plugin.root, settings.account);
      const knownFile = prefs.accounts.length <= 1 && publisher.hasCredentialsFile(this.plugin.root);
      const text = (key: keyof PublicationSettings, label: string, placeholder: string, description?: string) => {
        const row = new Setting(configuration).setName(label);
        if (description) row.setDesc(description);
        row.addText((input) => input.setPlaceholder(placeholder).setValue(settings[key]).onChange((value) => { settings[key] = value.trim(); }));
      };
      text("credentialsFile", "公众号凭据文件", knownFile ? "docs/env.md（已识别）" : "输入本地文件路径",
        knownFile ? "留空会沿用现有凭据，必要时读取 docs/env.md 中的 AppID 和 AppSecret。" : "填写已有凭据文件的路径，可相对于笔记库。留空会沿用环境变量或宝玉配置。");
      new Setting(configuration).setName("远程发布（SSH）").setHeading();
      text("remoteAlias", "SSH 配置别名", "输入 SSH 配置中的 Host 名称",
        "填写别名后，主机、用户、端口和密钥由系统 SSH 配置决定。");
      text("remoteHost", "SSH 主机", ssh.host,
        "使用微信 IP 白名单中的服务器转发请求。留空时沿用已有宝玉配置。");
      text("remoteUser", "SSH 用户", ssh.user);
      text("remotePort", "SSH 端口", ssh.port);
      text("remoteIdentity", "SSH 私钥路径", ssh.identity,
        "仅填写本机文件路径。留空时沿用已有配置或系统 SSH 的默认身份。");
    };
    renderDetails();
    new Setting(containerEl).addButton((control) => control.setButtonText("保存设置").setCta().onClick(async () => {
      if (!settings.account && prefs.accounts.length) {
        new Notice("请先选择公众号。");
        return;
      }
      if (settings.remoteAlias && !/^[a-z0-9_][a-z0-9_.-]*$/i.test(settings.remoteAlias)) {
        new Notice("SSH 配置别名格式不正确。");
        return;
      }
      if (!settings.remoteAlias && !settings.remoteHost && !publisher.remoteDefaults(this.plugin.root, settings.account).host) {
        new Notice("请填写远程 SSH 主机或配置别名。");
        return;
      }
      if (!settings.remoteAlias && settings.remotePort && (!/^\d+$/.test(settings.remotePort) || Number(settings.remotePort) < 1 || Number(settings.remotePort) > 65535)) {
        new Notice("SSH 端口须在 1 到 65535 之间。");
        return;
      }
      if (settings.credentialsFile && !publisher.hasCredentialsFile(this.plugin.root, settings.credentialsFile)) {
        new Notice("无法从凭据文件读取完整的 AppID 和 AppSecret。");
        return;
      }
      control.setDisabled(true);
      try {
        await this.plugin.saveData(settings);
        this.plugin.settings = { ...settings };
        new Notice("公众号设置已保存。");
      } catch {
        new Notice("无法保存公众号设置。");
      } finally {
        control.setDisabled(false);
      }
    }));
  }
}

export default class WechatDraftsPlugin extends Plugin {
  root = "";
  settings: PublicationSettings = { ...defaultSettings };

  publisher(): Publisher {
    const pluginRequire = createRequire(path.join(this.root, this.manifest.dir!, "main.js"));
    return pluginRequire("./publisher.cjs") as Publisher;
  }

  async onload() {
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter) || !this.manifest.dir) return;
    this.root = adapter.getBasePath();
    this.settings = sanitizePublicationSettings(await this.loadData());
    this.addSettingTab(new WechatSettingTab(this.app, this));
    this.registerView(viewType, (leaf) => new DraftView(leaf, this));
    const open = async () => {
      try {
        const workspace = this.app.workspace;
        const source = workspace.getActiveFile();
        let leaf: WorkspaceLeaf | undefined = workspace.getLeavesOfType(viewType)[0];
        if (!leaf) {
          leaf = workspace.getRightLeaf(false) ?? undefined;
          if (!leaf) throw new Error("无法打开右侧发布面板。");
          await leaf.setViewState({ type: viewType, active: false });
        }
        await workspace.revealLeaf(leaf);
        if (leaf.view instanceof DraftView) leaf.view.showSource(source);
      } catch (error) {
        new Notice(error instanceof Error ? error.message : String(error), 10000);
      }
    };
    this.addRibbonIcon("send", publishLabel, open).addClass("publish-to-wechat-ribbon");
    this.addCommand({ id: "open-draft", name: publishLabel, callback: open });
  }
}
