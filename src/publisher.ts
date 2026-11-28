import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { parseFrontmatter } from "baoyu-md";
import { convertMarkdown } from "./baoyu/md-to-wechat";
import { detectImageFormatFromBuffer } from "./baoyu/wechat-image-processor";
import { extractHtmlContent, replaceAllPlaceholders, submitDraft, type ArticleType } from "./baoyu/wechat-api";
import { loadCredentials, loadWechatExtendConfig, resolveAccount } from "./baoyu/wechat-extend-config";
import { credentialsFromFile, defaultSettings, readVaultSettings, setAccountRemote, useRemoteSettings, type PublicationAccount, type VaultSettings } from "./publication-settings";
export { readSshConnections } from "./ssh-configuration";
export { normalizeRemoteConfig } from "./baoyu/wechat-remote-publish";

export interface DraftOptions {
  settings?: () => VaultSettings;
  profile?: PublicationAccount | null;
  readAppSecret?: () => string | null;
  file: string;
  workspace?: string;
  account?: string;
  title?: string;
  author?: string;
  theme?: string;
  color?: string;
  cover?: string;
  type?: ArticleType;
  cite?: boolean;
  resolveImage?: (reference: string) => string | undefined;
}

export const themes = ["default", "grace", "simple", "modern"];

export function workspaceFor(file: string): string {
  let directory = path.dirname(path.resolve(file));
  const noteDirectory = directory;
  while (true) {
    if (fs.existsSync(path.join(directory, ".obsidian")) || fs.existsSync(path.join(directory, ".baoyu-skills"))) {
      return directory;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return noteDirectory;
    directory = parent;
  }
}

export function preferences(workspace: string, vault?: VaultSettings) {
  const settings = loadWechatExtendConfig(workspace);
  return {
    accounts: settings.accounts?.map(({ alias, name, default: preferred }) => ({ alias, name, preferred })) ?? [],
    hasLegacyAccount: Boolean(settings.accounts?.length || settings.remote_publish_host),
    theme: vault?.theme || settings.default_theme || "default",
    color: vault?.color ?? settings.default_color ?? "",
  };
}

function isFile(filename: string): boolean {
  return fs.statSync(filename, { throwIfNoEntry: false })?.isFile() ?? false;
}

function imageResolver(options: DraftOptions, noteDirectory: string, workspace: string) {
  let attachments: Map<string, string[]> | undefined;
  return (input: string): string | undefined => {
    let reference = input.replace(/^!?(?:\[\[)(.*?)\]\]$/, "$1").split("|")[0]!.trim();
    try { reference = decodeURIComponent(reference); } catch { /* 保留原始文件名 */ }
    if (path.isAbsolute(reference)) return isFile(reference) ? reference : undefined;
    const fromObsidian = options.resolveImage?.(reference);
    if (fromObsidian && isFile(fromObsidian)) return fromObsidian;
    const relative = [path.resolve(noteDirectory, reference), path.resolve(workspace, reference)].find(isFile);
    if (relative || /[/\\]/.test(reference)) return relative;

    if (!attachments) {
      attachments = new Map();
      const pending = [workspace];
      while (pending.length) {
        const directory = pending.pop()!;
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
          if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
          const filename = path.join(directory, entry.name);
          if (entry.isDirectory()) pending.push(filename);
          if (entry.isFile() && /\.(jpe?g|png|gif|webp|bmp|tiff?|svg)$/i.test(entry.name)) {
            const paths = attachments.get(entry.name) ?? [];
            paths.push(filename);
            attachments.set(entry.name, paths);
          }
        }
      }
    }
    const matches = attachments.get(reference) ?? [];
    if (matches.length > 1) throw new Error(`找到多个同名图片，请指定库内路径：${reference}`);
    return matches[0];
  };
}

function encodeImage(filename: string): string {
  const buffer = fs.readFileSync(filename);
  const mime = detectImageFormatFromBuffer(buffer)?.contentType ?? "application/octet-stream";
  return `data:${mime};base64,${buffer.toString("base64")}`;
}

export async function prepareDraft(options: DraftOptions) {
  const file = path.resolve(options.file);
  if (path.extname(file).toLowerCase() !== ".md" || !isFile(file)) throw new Error("请选择存在的 Markdown 文件");
  const workspace = path.resolve(options.workspace ?? workspaceFor(file));
  if (!fs.statSync(workspace, { throwIfNoEntry: false })?.isDirectory()) throw new Error("找不到笔记库目录");
  const noteDirectory = path.dirname(file);
  const config = loadWechatExtendConfig(workspace);
  const settings = options.settings ?? (() => readVaultSettings(workspace));
  const initialSettings = settings();
  const usingPluginAccounts = options.profile !== undefined;
  const requestedAccount = options.account || initialSettings?.legacy?.account || undefined;
  const account = usingPluginAccounts
    ? resolveAccount({ default_author: config.default_author, need_open_comment: config.need_open_comment, only_fans_can_comment: config.only_fans_can_comment })
    : resolveAccount(config, requestedAccount);
  if (!usingPluginAccounts) {
    if (requestedAccount && requestedAccount !== account.alias) throw new Error(`找不到公众号账号：${requestedAccount}`);
    if (config.accounts && config.accounts.length > 1 && !account.alias) throw new Error("请先选择公众号账号");
  }
  const theme = options.theme || initialSettings?.theme || config.default_theme || "default";
  if (!themes.includes(theme)) throw new Error(`未知排版主题：${theme}`);
  const articleType = options.type ?? "news";
  if (articleType !== "news" && articleType !== "newspic") throw new Error("稿件类型应为 news 或 newspic");
  const color = options.color ?? initialSettings?.color ?? config.default_color;
  const markdown = fs.readFileSync(file, "utf8");
  const { frontmatter } = parseFrontmatter(markdown);
  const value = (keys: string[]) => keys.map((key) => frontmatter[key]).find((entry) => typeof entry === "string" && entry.trim())?.trim();
  const resolveLocalImage = imageResolver(options, noteDirectory, workspace);
  const cover = articleType === "news" ? options.cover || value(["coverImage", "featureImage", "cover_image", "cover", "image"]) : undefined;
  const coverPath = cover && (/^https?:\/\//i.test(cover) ? cover : resolveLocalImage(cover));
  if (cover && !coverPath) throw new Error(`找不到封面图片：${cover}`);

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "publish-to-wechat-"));
  const dispose = () => fs.rmSync(tempDir, { recursive: true, force: true });
  try {
    const rendered = await convertMarkdown(file, { markdown, title: options.title, theme, color, citeStatus: options.cite ?? (articleType === "news"), tempDir, resolveLocalImage });
    const html = fs.readFileSync(rendered.htmlPath, "utf8");
    const body = extractHtmlContent(html);
    const images = rendered.contentImages;
    if (articleType === "newspic" && images.length === 0) throw new Error("贴图需要至少一张正文图片");
    const summary = {
      title: rendered.title,
      author: options.author || rendered.author || account.default_author || "",
      account: options.profile?.name || (usingPluginAccounts ? "未配置公众号" : account.name || account.alias || "默认账号"),
      articleType,
      theme,
      color: color || "",
      imageCount: images.length,
      cover: articleType === "newspic" ? "首张贴图" : coverPath ? "指定封面" : images.length ? "首张正文图片" : "缺少封面",
    };
    const previewHtml = () => {
      let preview = html;
      for (const image of images) {
        preview = replaceAllPlaceholders(preview, image.placeholder, `<img src="${encodeImage(image.localPath)}" style="display:block;max-width:100%;margin:1.5em auto;">`);
      }
      return preview.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">`);
    };
    let submitted = false;
    return {
      summary,
      previewHtml,
      dispose,
      async save() {
        if (submitted) throw new Error("本次预览已提交过，请刷新预览后核对草稿箱");
        if (summary.cover === "缺少封面") throw new Error("请选择封面或在正文中加入图片");
        submitted = true;
        let target = account;
        let sshAlias = "";
        let credentials: { appId: string; appSecret: string } | undefined;
        if (usingPluginAccounts) {
          const profile = options.profile;
          if (!profile) throw new Error("请先在设置中添加公众号。");
          if (settings()?.accounts?.find(({ id }) => id === profile.id) !== profile) {
            throw new Error("公众号设置已更改，请重新预览。");
          }
          const appSecret = options.readAppSecret?.();
          if (!appSecret) throw new Error("请在本机的插件设置中填写 AppSecret。");
          target = setAccountRemote(account, profile.remote);
          credentials = { appId: profile.appId, appSecret };
        } else {
          const saved = settings()?.legacy ?? (options.settings ? defaultSettings : undefined);
          const useOverrides = saved && (account.alias ?? "") === saved.account;
          if (saved) target = useRemoteSettings(account, useOverrides ? saved : defaultSettings);
          sshAlias = useOverrides ? saved.remoteAlias.trim() : "";
          if (target.default_publish_method === "remote-api" && !sshAlias && !target.remote_publish_host?.trim()) {
            throw new Error("请先在 Publish to WeChat 设置中填写远程 SSH 主机或配置别名。");
          }
          const credentialsFile = useOverrides ? saved.credentialsFile : "";
          credentials = credentialsFile ? credentialsFromFile(workspace, credentialsFile) : undefined;
          if (!credentials) {
            try { credentials = loadCredentials(account, workspace); } catch (error) {
              credentials = credentialsFromFile(workspace, "", (config.accounts?.length ?? 0) <= 1);
              if (!credentials) throw error;
            }
          }
        }
        const result = await submitDraft({
          workspace, baseDir: noteDirectory, account: target, title: summary.title, author: summary.author,
          credentials, sshAlias,
          html: body, images, articleType, coverPath: coverPath || undefined,
          digest: (value(["digest", "summary", "description"]) || rendered.summary).slice(0, 120),
          sourceUrl: value(["sourceUrl", "contentSourceUrl", "content_source_url"]),
        });
        return { ...summary, status: "draft" as const, media_id: result.mediaId, method: result.method };
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

export function messageFor(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/([?&](?:access_token|secret|appid)=)[^&\s"']+/gi, "$1[已隐藏]");
}

async function cli(): Promise<void> {
  const args = parseArgs({ allowPositionals: true, options: {
    help: { type: "boolean", short: "h" }, workspace: { type: "string" }, account: { type: "string" },
    title: { type: "string" }, author: { type: "string" }, theme: { type: "string" }, color: { type: "string" },
    cover: { type: "string" }, type: { type: "string" }, "no-cite": { type: "boolean" }, output: { type: "string" },
  } });
  const [operation, file] = args.positionals;
  if (args.values.help) {
    console.log("使用方法\n  node publisher.cjs preview <笔记.md> [--output 预览.html]\n  node publisher.cjs draft <笔记.md>\n\n选项：--workspace --account --title --author --theme --color --cover --type news|newspic --no-cite");
    return;
  }
  if (!file || args.positionals.length !== 2 || (operation !== "preview" && operation !== "draft")) {
    throw new Error("请指定 preview 或 draft 以及 Markdown 文件，详见 --help");
  }
  if (args.values.output && operation !== "preview") throw new Error("--output 只用于预览");
  const prepared = await prepareDraft({ ...args.values, file, type: args.values.type as ArticleType, cite: args.values["no-cite"] ? false : undefined });
  try {
    if (operation === "draft") {
      console.log(JSON.stringify(await prepared.save()));
    } else {
      const previewFile = args.values.output && path.resolve(args.values.output);
      if (previewFile) fs.writeFileSync(previewFile, prepared.previewHtml(), { encoding: "utf8", flag: "wx" });
      console.log(JSON.stringify({ ...prepared.summary, status: "preview", previewFile }));
    }
  } finally {
    prepared.dispose();
  }
}

if (require.main === module) {
  cli().catch((error) => {
    console.error(JSON.stringify({ status: "error", error: messageFor(error) }));
    process.exitCode = 1;
  });
}
