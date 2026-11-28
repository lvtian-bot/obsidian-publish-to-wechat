import path from "node:path";
import { createRequire } from "node:module";
import { App, FileSystemAdapter, ItemView, MarkdownView, Notice, Plugin, Setting, TFile, WorkspaceLeaf } from "obsidian";
import { sanitizeVaultSettings, secretName, type VaultSettings } from "./publication-settings";
import { WechatSettingTab } from "./settings-tab";

type Publisher = typeof import("./publisher");
type Prepared = Awaited<ReturnType<Publisher["prepareDraft"]>>;
const publishLabel = "预览并发布到公众号";
const viewType = "publish-to-wechat-preview";


class DraftPanel {
  private prepared?: Prepared;
  private busy = false;
  private closed = false;

  constructor(
    private readonly app: App, readonly source: TFile, private readonly root: string,
    private readonly publisher: Publisher, private readonly getSettings: () => VaultSettings,
    private readonly readAppSecret: (id: string) => string | null,
  ) {}

  render(contentEl: HTMLElement) {
    const heading = document.createElement("h3");
    heading.textContent = this.source.basename || this.source.path;
    contentEl.append(heading);
    const settings = this.getSettings();
    const prefs = this.publisher.preferences(this.root, settings);
    let type: "news" | "newspic" = "news";
    const usePluginAccounts = settings.accounts !== undefined || (!settings.legacy && !prefs.hasLegacyAccount);
    const accounts = usePluginAccounts ? settings.accounts?.map(({ id, name }) => ({ alias: id, name })) ?? [] : prefs.accounts;
    const configuredAccount = prefs.accounts.find((entry) => entry.alias === settings.legacy?.account);
    let account = settings.accounts ? settings.defaultAccount
      : configuredAccount?.alias ?? prefs.accounts.find((entry) => entry.preferred)?.alias ?? (prefs.accounts.length === 1 ? prefs.accounts[0]!.alias : "");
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
    if (accounts.length > 1) new Setting(controls).setName("公众号").addDropdown((select) => {
      if (!account) select.addOption("", "请选择账号");
      for (const entry of accounts) select.addOption(entry.alias, entry.name);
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
            const profiles = this.getSettings().accounts;
            const profile = usePluginAccounts ? profiles?.find(({ id }) => id === account) ?? null : undefined;
            this.prepared = await this.publisher.prepareDraft({
              file: path.join(this.root, this.source.path), workspace: this.root, account, title, cover, theme, color, type,
              settings: this.getSettings,
              profile,
              readAppSecret: profile ? () => this.readAppSecret(profile.secretId) : undefined,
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

  refreshAccounts() {
    this.showSource(this.panel?.source ?? this.app.workspace.getActiveFile(), true);
  }

  showSource(file: TFile | null, refresh = false) {
    if (!refresh && file && this.panel?.source === file) return;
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
      const panel = new DraftPanel(this.app, file, this.plugin.root, this.plugin.publisher(),
        () => this.plugin.settings, (id) => this.plugin.readAppSecret(id));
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

export default class WechatDraftsPlugin extends Plugin {
  root = "";
  settings: VaultSettings = { defaultAccount: "" };
  private writes = Promise.resolve();

  readAppSecret(id: string) {
    return this.app.secretStorage.getSecret(secretName(id));
  }

  updateSettings(update: (settings: VaultSettings) => VaultSettings, secret?: { id: string; value: string; previousId?: string }) {
    const save = this.writes.then(async () => {
      const previous = this.settings;
      const next = update(previous);
      if (secret?.value) this.app.secretStorage.setSecret(secretName(secret.id), secret.value);
      try {
        await this.saveData(next);
      } catch (error) {
        if (secret?.value) this.app.secretStorage.setSecret(secretName(secret.id), "");
        throw error;
      }
      this.settings = next;
      const retiredId = secret?.value ? secret.previousId : secret?.id;
      if (retiredId) {
        try { this.app.secretStorage.setSecret(secretName(retiredId), ""); }
        catch { new Notice("旧 AppSecret 未能从本机密钥存储中清除。"); }
      }
      if (previous.accounts !== next.accounts || previous.defaultAccount !== next.defaultAccount) {
        for (const { view } of this.app.workspace.getLeavesOfType(viewType)) {
          if (view instanceof DraftView) view.refreshAccounts();
        }
      }
    });
    this.writes = save.catch(() => {});
    return save;
  }

  publisher(): Publisher {
    const pluginRequire = createRequire(path.join(this.root, this.manifest.dir!, "main.js"));
    return pluginRequire("./publisher.cjs") as Publisher;
  }

  async onload() {
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter) || !this.manifest.dir) return;
    this.root = adapter.getBasePath();
    this.settings = sanitizeVaultSettings(await this.loadData());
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
