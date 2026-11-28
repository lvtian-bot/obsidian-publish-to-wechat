import { randomUUID } from "node:crypto";
import { App, Modal, Notice, PluginSettingTab, Setting, SettingGroup, type ButtonComponent, type DropdownComponent, type Plugin } from "obsidian";
import { defaultRemote, type DraftTitleSource, type PublicationAccount, type RemoteSettings, type VaultSettings } from "./publication-settings";

type Publisher = typeof import("./publisher");

export interface SettingsHost extends Plugin {
  settings: VaultSettings;
  root: string;
  publisher(): Publisher;
  readAppSecret(id: string): string | null;
  updateSettings(update: (settings: VaultSettings) => VaultSettings,
    secret?: { id: string; value: string; previousId?: string }): Promise<void>;
}

const titleSourceLabels: Record<DraftTitleSource, string> = {
  property: "笔记的 title 属性",
  filename: "文件名",
  heading: "正文第一个一级标题",
};

const themeLabels: Record<string, string> = { default: "基础", grace: "优雅", simple: "简洁", modern: "现代" };
const colors: Record<string, string> = {
  blue: "蓝色", green: "绿色", vermilion: "朱红色", yellow: "黄色",
  purple: "紫色", sky: "天空蓝", rose: "玫瑰色", olive: "橄榄绿", black: "黑色",
  gray: "灰色", pink: "粉色", red: "红色", orange: "橙色",
};

export function addThemeOptions(select: DropdownComponent, themes: readonly string[]) {
  for (const theme of themes) select.addOption(theme, themeLabels[theme] ?? theme);
}

export function addColorOptions(select: DropdownComponent, current: string) {
  for (const [value, label] of Object.entries(colors)) select.addOption(value, label);
  if (!Object.hasOwn(colors, current)) select.addOption(current, current);
}

export class WechatSettingTab extends PluginSettingTab {
  private accountId = "";
  private accountDraft = { name: "", appId: "", secret: "" };
  private remoteDraft: RemoteSettings = { ...defaultRemote };

  constructor(app: App, private readonly plugin: SettingsHost) {
    super(app, plugin);
    this.select(plugin.settings.defaultAccount);
  }

  hide() {
    this.accountDraft.secret = "";
  }

  private get account(): PublicationAccount | undefined {
    return this.plugin.settings.accounts.find(({ id }) => id === this.accountId);
  }

  private select(id: string) {
    this.accountId = id;
    const account = this.account;
    this.accountDraft = { name: account?.name ?? "", appId: account?.appId ?? "", secret: "" };
    this.remoteDraft = { ...(account?.remote ?? defaultRemote) };
  }

  display() {
    this.containerEl.empty();
    const page = this.containerEl.createDiv();
    page.addClass("wechat-settings");
    this.renderAccount(page);
    this.renderTitleSources(page);
    this.renderTypography(page);
    this.renderRemote(page);
  }

  private renderAccount(page: HTMLElement) {
    const account = this.account;
    const group = new SettingGroup(page).setHeading("公众号账号");
    group.addSetting((row) => row.setName("选择公众号").addDropdown((select) => {
      for (const { id, name } of this.plugin.settings.accounts) {
        select.addOption(id, id === this.plugin.settings.defaultAccount ? `${name}（默认）` : name);
      }
      if (!account) select.addOption("", "新公众号");
      select.setValue(this.accountId).onChange((id) => { this.select(id); this.display(); });
    }).addButton((button) => button.setButtonText("添加公众号").setDisabled(!account).onClick(() => {
      this.select("");
      this.display();
    })));

    const secretConfigured = account ? Boolean(this.plugin.readAppSecret(account.secretId)) : false;
    const save = new Setting(group.listEl);
    const showChanges = () => {
      const { name, appId, secret } = this.accountDraft;
      const changed = name.trim() !== (account?.name ?? "") || appId.trim() !== (account?.appId ?? "") || Boolean(secret.trim());
      save.setName(changed ? "有未保存的更改" : !secretConfigured ? "未配置"
        : account?.id === this.plugin.settings.defaultAccount ? "默认公众号" : "已配置");
      return changed;
    };
    for (const [key, label] of [["name", "公众号名称"], ["appId", "AppID"], ["secret", "AppSecret"]] as const) {
      const field = new Setting(group.listEl).setName(label);
      group.listEl.insertBefore(field.settingEl, save.settingEl);
      field.addText((input) => {
        if (key === "secret") {
          input.inputEl.type = "password";
          input.inputEl.autocomplete = "new-password";
          input.setPlaceholder(secretConfigured ? "已配置，输入新值可更新" : "");
        }
        input.setValue(this.accountDraft[key]).onChange((value) => {
          this.accountDraft[key] = value;
          saveButtonDisabled(!showChanges());
        });
      });
    }
    if (account) {
      save.addButton((button) => button.setButtonText("删除公众号").onClick(() => this.confirmDelete(account)));
      save.addButton((button) => button.setButtonText("设为默认").setDisabled(account.id === this.plugin.settings.defaultAccount).onClick(async () => {
        try {
          await this.plugin.updateSettings((settings) => ({ ...settings, defaultAccount: account.id }));
          this.display();
        } catch { new Notice("无法保存公众号设置。"); }
      }));
    }
    let saving = false;
    let saveButtonDisabled = (_disabled: boolean) => {};
    save.addButton((button) => {
      saveButtonDisabled = (disabled) => { button.setDisabled(saving || disabled); };
      button.setButtonText("保存公众号设置").setCta().setDisabled(!showChanges()).onClick(async () => {
        if (saving) return;
        saving = true;
        button.setDisabled(true);
        try {
          await this.saveAccount(account);
        } finally {
          saving = false;
          button.setDisabled(!showChanges());
        }
      });
    });
  }

  private async saveAccount(previous?: PublicationAccount) {
    const name = this.accountDraft.name.trim();
    const appId = this.accountDraft.appId.trim();
    const secret = this.accountDraft.secret.trim();
    if (!name || !appId) { new Notice("请填写公众号名称和 AppID。"); return; }
    if (!secret && (!previous || appId !== previous.appId || !this.plugin.readAppSecret(previous.secretId))) {
      new Notice("请填写 AppSecret。");
      return;
    }
    const id = previous?.id ?? randomUUID();
    const secretId = secret ? randomUUID() : previous!.secretId;
    try {
      await this.plugin.updateSettings((settings) => {
        const { accounts } = settings;
        if (accounts.some((account) => account.id !== id && account.appId === appId)) throw new Error("这个 AppID 已添加。");
        const current = accounts.find((account) => account.id === id);
        if (previous && !current) throw new Error("公众号不存在。");
        const updated = { id, name, appId, secretId, remote: { ...(current?.remote ?? defaultRemote) } };
        return {
          ...settings,
          accounts: current ? accounts.map((account) => account.id === id ? updated : account) : [...accounts, updated],
          defaultAccount: settings.defaultAccount || id,
        };
      }, secret ? { id: secretId, value: secret, previousId: previous?.secretId } : undefined);
      this.select(id);
      this.display();
    } catch (error) {
      new Notice(error instanceof Error && error.message === "这个 AppID 已添加。" ? error.message : "无法保存公众号设置。");
    }
  }

  private confirmDelete(account: PublicationAccount) {
    const modal = new Modal(this.app);
    modal.titleEl.textContent = "删除公众号";
    modal.contentEl.createEl("p", { text: `删除「${account.name}」及其 SSH 设置？` });
    new Setting(modal.contentEl)
      .addButton((button) => button.setButtonText("取消").onClick(() => modal.close()))
      .addButton((button) => button.setButtonText("删除公众号").setWarning().onClick(async () => {
        button.setDisabled(true);
        try {
          await this.plugin.updateSettings((settings) => {
            const accounts = settings.accounts.filter(({ id }) => id !== account.id);
            return {
              ...settings, accounts,
              defaultAccount: settings.defaultAccount === account.id ? accounts[0]?.id ?? "" : settings.defaultAccount,
            };
          }, { id: account.secretId, value: "" });
          modal.close();
          this.select(this.plugin.settings.defaultAccount);
          this.display();
        } catch { new Notice("无法删除公众号。"); button.setDisabled(false); }
      }));
    modal.open();
  }

  private renderTitleSources(page: HTMLElement) {
    const group = new SettingGroup(page).setHeading("默认标题来源");
    let saving = false;
    const render = (focusSource?: DraftTitleSource) => {
      group.listEl.empty();
      group.addSetting((row) => row.setDesc("依次使用第一个有值的来源。在发布面板手动填写的标题优先。"));
      const { titleSources } = this.plugin.settings;
      let focusButton: HTMLButtonElement | undefined;
      titleSources.forEach((source, index) => group.addSetting((row) => {
        row.setName(titleSourceLabels[source]);
        for (const [label, target] of [["上移", index - 1], ["下移", index + 1]] as const) {
          const canMove = target >= 0 && target < titleSources.length;
          row.addButton((button) => {
            button.setButtonText(label).setDisabled(!canMove).onClick(async () => {
              if (!canMove || saving) return;
              saving = true;
              const next = [...titleSources];
              [next[index], next[target]] = [next[target]!, next[index]!];
              try {
                await this.plugin.updateSettings((settings) => ({ ...settings, titleSources: next }));
              } catch (error) {
                new Notice(this.plugin.publisher().messageFor(error));
              } finally {
                saving = false;
                render(source);
              }
            });
            if (focusSource === source && canMove) focusButton ??= button.buttonEl;
          });
        }
      }));
      if (group.listEl.isConnected) focusButton?.focus({ preventScroll: true });
    };
    render();
  }

  private renderTypography(page: HTMLElement) {
    const group = new SettingGroup(page).setHeading("排版");
    const publisher = this.plugin.publisher();
    const defaults = publisher.defaultTypography;
    const initial = publisher.preferences(this.plugin.settings);
    let themeField: DropdownComponent;
    let colorField: DropdownComponent;
    let restore: ButtonComponent;
    const isDefault = ({ theme, color }: typeof initial) => theme === defaults.theme && color === defaults.color;
    const saveTypography = async (change: Pick<VaultSettings, "theme" | "color">) => {
      themeField.setDisabled(true);
      colorField.setDisabled(true);
      restore.setDisabled(true);
      try {
        await this.plugin.updateSettings((settings) => ({ ...settings, ...publisher.preferences(settings), ...change }));
      } catch (error) {
        new Notice(publisher.messageFor(error));
      } finally {
        const current = publisher.preferences(this.plugin.settings);
        themeField.setValue(current.theme).setDisabled(false);
        colorField.setValue(current.color).setDisabled(false);
        restore.setDisabled(isDefault(current));
      }
    };

    group.addSetting((row) => row.setName("默认主题").setDesc("打开发布面板时自动选用。").addDropdown((select) => {
      themeField = select;
      addThemeOptions(select, publisher.themes);
      select.setValue(initial.theme).onChange((theme) => saveTypography({ theme }));
    }));
    group.addSetting((row) => row.setName("默认配色").addDropdown((select) => {
      colorField = select;
      addColorOptions(select, initial.color);
      select.setValue(initial.color).onChange((color) => saveTypography({ color }));
    }));
    group.addSetting((row) => row.addButton((button) => {
      restore = button;
      button.setButtonText("恢复默认排版").setDisabled(isDefault(initial)).onClick(() => saveTypography(defaults));
    }));
  }

  private renderRemote(page: HTMLElement) {
    const account = this.account;
    const group = new SettingGroup(page).setHeading("远程发布（SSH）");
    const draft = this.remoteDraft;
    const fields: Setting[] = [];
    const toggle = new Setting(group.listEl).setName("使用 SSH 远程发布")
      .setDesc(account ? `应用于${account.name}。通过已加入微信 IP 白名单的服务器提交草稿。` : "请先保存公众号设置。");
    toggle.addToggle((control) => control.setValue(draft.enabled).setDisabled(!account).onChange((enabled) => {
      draft.enabled = enabled;
      renderFields();
      showChanges();
    }));
    const apply = (value: RemoteSettings) => {
      Object.assign(draft, value);
      renderFields();
      showChanges();
    };
    const renderFields = () => {
      for (const field of fields.splice(0)) field.settingEl.remove();
      if (!draft.enabled || !account) return;
      const addField = () => {
        const field = new Setting(group.listEl);
        group.listEl.insertBefore(field.settingEl, save.settingEl);
        fields.push(field);
        return field;
      };
      addField().setDesc("点击后读取 ~/.ssh/config，回填下方四项。").addButton((button) => {
        button.setButtonText("从 SSH 配置读取").onClick(async () => {
          button.setDisabled(true);
          try {
            const connections = await this.plugin.publisher().readSshConnections();
            if (draft !== this.remoteDraft || !draft.enabled) return;
            if (!connections.length) { new Notice("SSH 配置中没有可选择的连接。"); return; }
            if (connections.length === 1) { apply(connections[0]!); return; }
            const modal = new Modal(this.app);
            modal.titleEl.textContent = "选择 SSH 连接";
            for (const connection of connections) {
              new Setting(modal.contentEl).setName(connection.host).setDesc(`${connection.user} · ${connection.port}`)
                .addButton((select) => select.setButtonText("选择").onClick(() => {
                  if (draft === this.remoteDraft) apply(connection);
                  modal.close();
                }));
            }
            modal.open();
          } catch (error) {
            const message = error instanceof Error && /^(找不到 ~\/\.ssh\/config|SSH 配置含有|SSH 配置包含)/.test(error.message) ? error.message : "无法读取 SSH 配置。";
            new Notice(message);
          } finally { button.setDisabled(false); }
        });
      });
      for (const [key, label] of [["host", "服务器地址"], ["user", "登录用户"], ["port", "SSH 端口"], ["identity", "SSH 私钥路径"]] as const) {
        addField().setName(label).addText((input) => input.setValue(draft[key]).onChange((value) => {
          draft[key] = value.trim();
          showChanges();
        }));
      }
    };
    const save = new Setting(group.listEl);
    const changed = () => Boolean(account && JSON.stringify({ ...draft, port: draft.port || "22" }) !== JSON.stringify(this.account?.remote));
    let saving = false;
    let setSaveDisabled = (_disabled: boolean) => {};
    const showChanges = () => {
      save.setName(this.account?.remote.enabled ? "当前提交方式：SSH 远程发布" : "当前提交方式：本机直连");
      save.setDesc(changed() ? "有未保存的更改" : "");
      setSaveDisabled(!changed());
    };
    save.addButton((button) => {
      setSaveDisabled = (disabled) => { button.setDisabled(saving || disabled); };
      button.setButtonText("保存 SSH 设置").setCta().onClick(async () => {
        if (saving || !account || !changed()) return;
        const submitted = JSON.stringify(draft);
        const remote = { ...draft, port: draft.port || "22" };
        if (remote.enabled && (!remote.host || !remote.user)) { new Notice("请填写服务器地址和登录用户。"); return; }
        if (remote.enabled && (!/^\d+$/.test(remote.port) || Number(remote.port) < 1 || Number(remote.port) > 65535)) {
          new Notice("SSH 端口须在 1 到 65535 之间。"); return;
        }
        if (remote.enabled) {
          try { this.plugin.publisher().normalizeRemoteConfig({ host: remote.host, user: remote.user, port: Number(remote.port) }); }
          catch { new Notice("SSH 主机或用户格式不正确。"); return; }
        }
        saving = true;
        button.setDisabled(true);
        try {
          await this.plugin.updateSettings((settings) => ({
            ...settings, accounts: settings.accounts.map((entry) => entry.id === account.id ? { ...entry, remote } : entry),
          }));
          if (draft === this.remoteDraft && JSON.stringify(draft) === submitted) {
            Object.assign(draft, remote);
            renderFields();
          }
        } catch { new Notice("无法保存 SSH 设置。"); }
        finally { saving = false; showChanges(); }
      });
    });
    renderFields();
    showChanges();
  }
}
