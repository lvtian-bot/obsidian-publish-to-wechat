import path from "node:path";
import { createRequire } from "node:module";
import { App, FileSystemAdapter, ItemView, MarkdownView, Notice, Plugin, Setting, TFile, WorkspaceLeaf, type TextComponent } from "obsidian";
import { sanitizeVaultSettings, secretName, type VaultSettings } from "./publication-settings";
import { addColorOptions, addThemeOptions, WechatSettingTab } from "./settings-tab";

type Publisher = typeof import("./publisher");
type Prepared = Awaited<ReturnType<Publisher["prepareDraft"]>>;
const publishLabel = "预览并发布到公众号";
const viewType = "publish-to-wechat-preview";


class DraftPanel {
  private prepared?: Prepared;
  private busy = false;
  private closed = false;
  private previewAbort?: AbortController;
  refreshDefaultTitle?: () => void;

  constructor(
    private readonly app: App, readonly source: TFile, private readonly root: string,
    private readonly publisher: Publisher, private readonly getSettings: () => VaultSettings,
    private readonly readAppSecret: (id: string) => string | null,
  ) {}

  render(contentEl: HTMLElement) {
    const filePath = () => path.join(this.root, this.source.path);
    const settings = this.getSettings();
    const prefs = this.publisher.preferences(settings);
    let type: "news" | "newspic" = "news";
    const { accounts } = settings;
    let account = settings.defaultAccount;
    let theme = prefs.theme;
    let color = prefs.color;
    let title = "";
    let cover = "";
    let titleInput: TextComponent;
    let previewButton: HTMLButtonElement;
    let saveButton: HTMLButtonElement;
    const frame = document.createElement("iframe");
    // 允许面板填充图片节点，预览仍禁用脚本且只能加载本地数据图片。
    frame.setAttribute("sandbox", "allow-same-origin");
    frame.setAttribute("title", "公众号排版预览");
    frame.addClass("wechat-draft-preview");
    frame.style.setProperty("--wechat-article-preview-width", `${this.publisher.articlePreviewWidth}px`);
    frame.hidden = true;
    const pendingImages = new Map<string, string>();
    let documentBeforePreview: Document | null = null;
    const applyPreviewImages = () => {
      if (this.closed || frame.hidden) return;
      const doc = frame.contentDocument;
      if (!doc || doc === documentBeforePreview) return;
      for (const [placeholder, source] of pendingImages) {
        const images = doc.querySelectorAll<HTMLImageElement>(`img[data-wechat-preview-image="${placeholder}"]`);
        if (!images.length) continue;
        for (const image of images) {
          image.src = source;
          image.style.minHeight = "";
          image.style.background = "";
          if (type === "newspic") {
            image.style.width = "";
            image.style.maxWidth = "100%";
          }
          image.removeAttribute("data-wechat-preview-image");
        }
        pendingImages.delete(placeholder);
      }
    };
    frame.addEventListener("load", applyPreviewImages);
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    status.addClass("wechat-draft-status");
    const updateButtons = () => {
      previewButton.disabled = this.busy;
      saveButton.disabled = this.busy || !this.prepared || this.prepared.summary.cover === "缺少封面";
    };
    const invalidate = () => {
      if (this.busy) return;
      this.prepared?.dispose();
      this.prepared = undefined;
      pendingImages.clear();
      frame.hidden = true;
      frame.removeAttribute("srcdoc");
      status.textContent = "请更新预览。";
      updateButtons();
    };

    const controls = document.createElement("div");
    controls.addClass("wechat-draft-controls");
    contentEl.append(controls);
    const target = document.createElement("div");
    target.addClass("wechat-draft-target");
    controls.append(target);
    new Setting(target).setName("稿件类型").addDropdown((select) => select
      .addOption("news", "文章").addOption("newspic", "贴图").setValue(type)
      .onChange((value) => { type = value as typeof type; invalidate(); }));
    if (accounts.length > 1) new Setting(target).setName("公众号").addDropdown((select) => {
      for (const { id, name } of accounts) select.addOption(id, name);
      select.setValue(account).onChange((value) => { account = value; invalidate(); });
    });
    new Setting(controls).setName("标题").addText((input) => {
      titleInput = input;
      input.setPlaceholder("从笔记读取").setValue(this.publisher.noteDraftTitle(filePath(), settings.titleSources))
        .onChange((value) => { title = value.trim(); invalidate(); });
    });
    new Setting(controls).setName("封面").addText((input) => input.setPlaceholder("图片路径或留空自动选择")
      .onChange((value) => { cover = value.trim(); invalidate(); }));
    new Setting(controls).setName("排版").addDropdown((select) => {
      addThemeOptions(select, this.publisher.themes);
      select.selectEl.setAttribute("aria-label", "主题");
      select.setValue(theme).onChange((value) => { theme = value; invalidate(); });
    }).addDropdown((select) => {
      addColorOptions(select, color);
      select.selectEl.setAttribute("aria-label", "配色");
      select.setValue(color).onChange((value) => { color = value; invalidate(); });
    });

    const formControls = Array.from(controls.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select"));
    const setBusy = (busy: boolean) => {
      this.busy = busy;
      for (const control of formControls) control.disabled = busy;
      updateButtons();
    };
    const actions = new Setting(controls);
    actions.settingEl.addClass("wechat-draft-actions");
    actions
      .addButton((button) => {
        previewButton = button.buttonEl;
        button.setButtonText("预览").onClick(async () => {
          if (this.busy) return;
          invalidate();
          setBusy(true);
          const controller = new AbortController();
          this.previewAbort = controller;
          status.textContent = "正在生成预览…";
          try {
            const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
            const view = activeView?.file === this.source ? activeView : this.app.workspace.getLeavesOfType("markdown")
              .map((leaf) => leaf.view)
              .find((candidate): candidate is MarkdownView => candidate instanceof MarkdownView && candidate.file === this.source);
            await view?.save();
            if (this.closed) return;
            const profile = this.getSettings().accounts.find(({ id }) => id === account) ?? null;
            this.prepared = await this.publisher.prepareDraft({
              file: filePath(), workspace: this.root, title, cover, theme, color, type,
              settings: this.getSettings,
              profile,
              progressivePreview: {
                signal: controller.signal,
                onDocument: (html) => {
                  if (this.closed) return;
                  documentBeforePreview = frame.contentDocument;
                  frame.classList.toggle("wechat-draft-preview-phone", type === "news");
                  frame.srcdoc = html;
                  frame.hidden = false;
                },
                onImage: (placeholder, source) => {
                  if (this.closed) return;
                  pendingImages.set(placeholder, source);
                  applyPreviewImages();
                },
              },
              readCredentials: () => {
                if (!profile) throw new Error("请先在设置中添加公众号。");
                const appSecret = this.readAppSecret(profile.secretId);
                if (!appSecret) throw new Error("请在本机的插件设置中填写 AppSecret。");
                return { appId: profile.appId, appSecret };
              },
              resolveImage: (reference) => {
                const link = this.app.metadataCache.getFirstLinkpathDest(reference, this.source.path);
                return link ? path.join(this.root, link.path) : undefined;
              },
            });
            if (this.closed) {
              this.prepared.dispose();
              return;
            }
            const { title: renderedTitle, account: renderedAccount, imageCount, cover: renderedCover } = this.prepared.summary;
            titleInput.setValue(renderedTitle);
            status.textContent = `《${renderedTitle}》 · ${renderedAccount} · ${imageCount} 张图片 · ${renderedCover}`;
          } catch (error) {
            this.prepared?.dispose();
            this.prepared = undefined;
            if (!this.closed) status.textContent = this.publisher.messageFor(error);
          } finally {
            this.previewAbort = undefined;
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
    this.refreshDefaultTitle = () => {
      if (title || this.busy) return;
      try {
        const nextTitle = this.publisher.noteDraftTitle(filePath(), this.getSettings().titleSources);
        if (titleInput.getValue() === nextTitle) return;
        titleInput.setValue(nextTitle);
        invalidate();
      } catch (error) {
        status.textContent = this.publisher.messageFor(error);
      }
    };
    updateButtons();
  }

  dispose() {
    this.closed = true;
    this.previewAbort?.abort();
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

  refreshDefaultTitle() {
    this.panel?.refreshDefaultTitle?.();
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
  settings: VaultSettings = sanitizeVaultSettings(null);
  private writes = Promise.resolve();
  private loadedPublisher?: Publisher;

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
      const accountsChanged = previous.accounts !== next.accounts || previous.defaultAccount !== next.defaultAccount;
      if (accountsChanged || previous.titleSources !== next.titleSources) {
        for (const { view } of this.app.workspace.getLeavesOfType(viewType)) {
          if (!(view instanceof DraftView)) continue;
          if (accountsChanged) view.refreshAccounts();
          else view.refreshDefaultTitle();
        }
      }
    });
    this.writes = save.catch(() => {});
    return save;
  }

  publisher(): Publisher {
    if (!this.loadedPublisher) {
      const pluginRequire = createRequire(path.join(this.root, this.manifest.dir!, "main.js"));
      const publisherPath = pluginRequire.resolve("./publisher.cjs");
      // Obsidian 重载插件时，独立发布模块可能仍留在 Node 的缓存中。
      delete pluginRequire.cache[publisherPath];
      this.loadedPublisher = pluginRequire(publisherPath) as Publisher;
    }
    return this.loadedPublisher;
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
