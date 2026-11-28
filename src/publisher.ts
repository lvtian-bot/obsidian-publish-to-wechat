import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { COLOR_PRESETS, parseFrontmatter, resolveMarkdownStyle } from "baoyu-md";
import { convertMarkdown } from "./baoyu/md-to-wechat";
import { detectImageFormatFromBuffer } from "./baoyu/wechat-image-processor";
import { articleImageTag, extractHtmlContent, replaceAllPlaceholders, submitDraft, type ArticleType, type DraftCredentials } from "./baoyu/wechat-api";
import { readVaultSettings, type PublicationAccount, type VaultSettings } from "./publication-settings";
export { noteDraftTitle } from "./baoyu/md-to-wechat";
export { readSshConnections } from "./ssh-configuration";
export { normalizeRemoteConfig } from "./baoyu/wechat-remote-publish";

export interface DraftOptions {
  settings: () => VaultSettings;
  profile: PublicationAccount | null;
  readCredentials: () => DraftCredentials | Promise<DraftCredentials>;
  file: string;
  workspace?: string;
  title?: string;
  author?: string;
  theme?: string;
  color?: string;
  cover?: string;
  type?: ArticleType;
  cite?: boolean;
  resolveImage?: (reference: string) => string | undefined;
  progressivePreview?: {
    signal: AbortSignal;
    onDocument: (html: string) => void;
    onImage: (placeholder: string, source: string) => void;
  };
}

export const themes = ["default", "grace", "simple", "modern"];
export const defaultTypography = { theme: "default", color: "sky" } as const;
export const articlePreviewWidth = 390;
const articlePagePadding = 20;
const sidebarBodyFontSize = 14;

export function workspaceFor(file: string): string {
  let directory = path.dirname(path.resolve(file));
  const noteDirectory = directory;
  while (true) {
    if (fs.existsSync(path.join(directory, ".obsidian"))) {
      return directory;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return noteDirectory;
    directory = parent;
  }
}

export function preferences(vault: VaultSettings) {
  const theme = vault.theme && themes.includes(vault.theme) ? vault.theme : defaultTypography.theme;
  const savedColor = vault.color?.trim();
  if (savedColor) return { theme, color: savedColor };
  if (theme === defaultTypography.theme) return defaultTypography;

  // 原来没有保存配色时，保留该主题在升级前实际使用的主色。
  const primaryColor = resolveMarkdownStyle({ theme }).primaryColor;
  const preset = Object.entries(COLOR_PRESETS).find(([, color]) => color === primaryColor);
  return { theme, color: preset?.[0] ?? primaryColor };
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

function encodeImage(buffer: Buffer): string {
  const mime = detectImageFormatFromBuffer(buffer)?.contentType ?? "application/octet-stream";
  return `data:${mime};base64,${buffer.toString("base64")}`;
}

function previewDocument(html: string, phone: boolean, fontSize?: string): string {
  const preview = phone
    ? `<!doctype html><html lang="zh-Hans"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html{scrollbar-width:none}</style></head><body style="box-sizing:border-box;max-width:${articlePreviewWidth}px;margin:0 auto;padding:${articlePagePadding}px;background:#fff;color:#333;overflow-wrap:break-word">${extractHtmlContent(html)}</body></html>`
    : html;
  const pixels = fontSize?.match(/^(\d+(?:\.\d+)?)px$/i)?.[1];
  const bodySize = Number(pixels);
  // 预览整体等比缩放，保留主题字号比例和参考手机宽度下的换行。
  const zoom = bodySize > 0 ? `<style>body{zoom:${sidebarBodyFontSize / bodySize}}</style>` : "";
  return preview.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">${zoom}`);
}

export async function prepareDraft(options: DraftOptions) {
  const file = path.resolve(options.file);
  if (path.extname(file).toLowerCase() !== ".md" || !isFile(file)) throw new Error("请选择存在的 Markdown 文件");
  const workspace = path.resolve(options.workspace ?? workspaceFor(file));
  if (!fs.statSync(workspace, { throwIfNoEntry: false })?.isDirectory()) throw new Error("找不到笔记库目录");
  const noteDirectory = path.dirname(file);
  const { profile } = options;
  const settings = options.settings();
  const defaults = preferences(settings);
  const theme = options.theme || defaults.theme;
  if (!themes.includes(theme)) throw new Error(`未知排版主题：${theme}`);
  const articleType = options.type ?? "news";
  if (articleType !== "news" && articleType !== "newspic") throw new Error("稿件类型应为 news 或 newspic");
  const color = options.color ?? defaults.color;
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
    const progress = options.progressivePreview;
    const rendered = await convertMarkdown(file, {
      markdown, title: options.title, titleSources: settings.titleSources, theme, color,
      citeStatus: options.cite ?? (articleType === "news"), tempDir, resolveLocalImage,
      preview: progress && {
        signal: progress.signal,
        onRendered: (html, placeholders, fontSize) => {
          let preview = previewDocument(html, articleType === "news", fontSize);
          for (const placeholder of placeholders) {
            const tag = `<img data-wechat-preview-image="${placeholder}" style="display:block;width:100%;min-height:72px;margin:1.5em auto;background:#f2f2f2;">`;
            preview = replaceAllPlaceholders(preview, placeholder, tag);
          }
          progress.onDocument(preview);
        },
        onImage: async (image) => {
          const buffer = await fs.promises.readFile(image.localPath);
          progress.signal.throwIfAborted();
          progress.onImage(image.placeholder, encodeImage(buffer));
        },
      },
    });
    const html = fs.readFileSync(rendered.htmlPath, "utf8");
    const body = extractHtmlContent(html);
    const images = rendered.contentImages;
    if (articleType === "newspic" && images.length === 0) throw new Error("贴图需要至少一张正文图片");
    const summary = {
      title: rendered.title,
      author: options.author || rendered.author || "",
      account: profile?.name ?? "未配置公众号",
      articleType,
      theme,
      color: color || "",
      imageCount: images.length,
      cover: articleType === "newspic" ? "首张贴图" : coverPath ? "指定封面" : images.length ? "首张正文图片" : "缺少封面",
    };
    const previewHtml = (layout: "document" | "phone" = "document") => {
      const phone = layout === "phone" && articleType === "news";
      let preview = previewDocument(html, phone);
      for (const image of images) {
        const source = encodeImage(fs.readFileSync(image.localPath));
        const tag = phone ? articleImageTag(source) : `<img src="${source}" style="display:block;max-width:100%;margin:1.5em auto;">`;
        preview = replaceAllPlaceholders(preview, image.placeholder, tag);
      }
      return preview;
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
        const credentials = await options.readCredentials();
        if (profile && options.settings().accounts.find(({ id }) => id === profile.id) !== profile) {
          throw new Error("公众号设置已更改，请重新预览。");
        }
        if (profile && credentials.appId !== profile.appId) throw new Error("提供的 AppID 与所选公众号不一致。");
        const remote = profile?.remote;
        const result = await submitDraft({
          baseDir: noteDirectory, title: summary.title, author: summary.author, credentials,
          remote: remote?.enabled ? {
            host: remote.host, user: remote.user, port: Number(remote.port), identityFile: remote.identity || undefined,
          } : undefined,
          html: body, images, articleType, coverPath: coverPath || undefined,
          digest: (value(["digest", "summary", "description"]) || rendered.summary).slice(0, 120),
          sourceUrl: value(["sourceUrl", "contentSourceUrl", "content_source_url"]),
        });
        return { ...summary, account: profile?.name ?? "命令行指定公众号", status: "draft" as const, media_id: result.mediaId, method: result.method };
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

function cliProfile(settings: VaultSettings, account?: string): PublicationAccount | null {
  const id = account ?? settings.defaultAccount;
  const byId = settings.accounts.find((profile) => profile.id === id);
  if (byId || account === undefined) return byId ?? null;
  const matches = settings.accounts.filter((profile) => profile.name === account);
  if (matches.length > 1) throw new Error("有多个同名公众号，请用 --account 指定账号 ID。");
  if (!matches.length) throw new Error("找不到 --account 指定的公众号。");
  return matches[0]!;
}

async function readCliCredentials(fromStdin: boolean): Promise<DraftCredentials> {
  if (!fromStdin || process.stdin.isTTY) throw new Error("命令行提交需要通过 --credentials-stdin 从标准输入提供公众号凭据。");
  let data: unknown;
  try {
    data = JSON.parse(await text(process.stdin));
  } catch {
    throw new Error("无法读取公众号凭据，请通过标准输入提供包含 appId 和 appSecret 的 JSON 对象。");
  }
  if (!data || typeof data !== "object" ||
      !("appId" in data) || typeof data.appId !== "string" || !data.appId.trim() ||
      !("appSecret" in data) || typeof data.appSecret !== "string" || !data.appSecret.trim()) {
    throw new Error("公众号凭据需要包含 appId 和 appSecret。");
  }
  return { appId: data.appId.trim(), appSecret: data.appSecret.trim() };
}

async function cli(): Promise<void> {
  const args = parseArgs({ allowPositionals: true, options: {
    help: { type: "boolean", short: "h" }, workspace: { type: "string" }, account: { type: "string" },
    title: { type: "string" }, author: { type: "string" }, theme: { type: "string" }, color: { type: "string" },
    cover: { type: "string" }, type: { type: "string" }, "no-cite": { type: "boolean" }, output: { type: "string" },
    "credentials-stdin": { type: "boolean" },
  } });
  const [operation, file] = args.positionals;
  if (args.values.help) {
    console.log("使用方法\n  node publisher.cjs preview <笔记.md> [--output 预览.html]\n  node publisher.cjs draft <笔记.md> --credentials-stdin\n\n选项：--workspace --account --title --author --theme --color --cover --type news|newspic --no-cite\n提交时从标准输入读取包含 appId 和 appSecret 的 JSON 对象。");
    return;
  }
  if (!file || args.positionals.length !== 2 || (operation !== "preview" && operation !== "draft")) {
    throw new Error("请指定 preview 或 draft 以及 Markdown 文件，详见 --help");
  }
  if (args.values.output && operation !== "preview") throw new Error("--output 只用于预览");
  if (args.values["credentials-stdin"] && operation !== "draft") throw new Error("--credentials-stdin 只用于提交草稿");
  const workspace = path.resolve(args.values.workspace ?? workspaceFor(file));
  const settings = readVaultSettings(workspace);
  const prepared = await prepareDraft({
    ...args.values, file, workspace, type: args.values.type as ArticleType, cite: args.values["no-cite"] ? false : undefined,
    settings: () => settings,
    profile: cliProfile(settings, args.values.account),
    readCredentials: () => readCliCredentials(args.values["credentials-stdin"] === true),
  });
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
