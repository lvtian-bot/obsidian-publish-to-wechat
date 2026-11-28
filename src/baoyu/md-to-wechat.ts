import fs from "node:fs";
import path from "node:path";
import { lexer, Parser, TextRenderer, type Token } from "marked";
import type { DraftTitleSource } from "../publication-settings";

import {
  cleanSummaryText,
  extractSummaryFromBody,
  parseFrontmatter,
  preprocessMermaidInMarkdown,
  renderMarkdownDocument,
  replaceMarkdownImagesWithPlaceholders,
  resolveColorToken,
  resolveContentImages,
  resolveMarkdownStyle,
  serializeFrontmatter,
  stripWrappingQuotes,
} from "baoyu-md";
import { closeRenderer, renderMermaidToPng } from "baoyu-chrome-cdp/mermaid";

interface ImageInfo {
  placeholder: string;
  localPath: string;
  originalPath: string;
  alt?: string;
}

interface ParsedResult {
  title: string;
  author: string;
  summary: string;
  htmlPath: string;
  contentImages: ImageInfo[];
}

function headingTitle(token: Token | undefined): string {
  if (token?.type !== "heading" || token.depth !== 1 || !token.tokens) return "";
  return stripWrappingQuotes(new Parser().parseInline(token.tokens, new TextRenderer()));
}

function firstHeadingTitle(tokens: Token[]): string {
  return headingTitle(tokens.find((token) => token.type === "heading" && token.depth === 1));
}

function resolveDraftTitle(
  noteName: string, property: string | undefined, order: readonly DraftTitleSource[],
  readHeadingTitle: () => string, override = "",
): string {
  const explicit = stripWrappingQuotes(override);
  if (explicit) return explicit;
  for (const source of order) {
    const title = source === "filename" ? noteName
      : source === "property" ? stripWrappingQuotes(property ?? "")
      : readHeadingTitle();
    if (title) return title;
  }
  return noteName;
}

export function noteDraftTitle(file: string, order: readonly DraftTitleSource[]): string {
  const { frontmatter, body } = parseFrontmatter(fs.readFileSync(file, "utf8"));
  return resolveDraftTitle(path.parse(file).name, frontmatter.title, order, () => firstHeadingTitle(lexer(body)));
}

export async function convertMarkdown(
  markdownPath: string,
  options: {
    markdown: string;
    tempDir: string;
    resolveLocalImage: (reference: string) => string | undefined;
    title?: string;
    titleSources: readonly DraftTitleSource[];
    theme?: string;
    color?: string;
    citeStatus?: boolean;
    preview?: {
      signal: AbortSignal;
      onRendered: (html: string, placeholders: string[], fontSize: string) => void;
      onImage: (image: ImageInfo) => Promise<void>;
    };
  },
): Promise<ParsedResult> {
  const baseDir = path.dirname(markdownPath);
  const citeStatus = options?.citeStatus ?? true;

  const { frontmatter, body } = parseFrontmatter(options.markdown);

  const tokens = lexer(body);
  const noteName = path.parse(markdownPath).name;
  const title = resolveDraftTitle(noteName, frontmatter.title, options.titleSources,
    () => firstHeadingTitle(tokens), options.title);
  const repeatsTitle = headingTitle(tokens.find((token) => token.type !== "space")) === title;

  const author = stripWrappingQuotes(frontmatter.author ?? "");
  const frontmatterSummary = stripWrappingQuotes(frontmatter.description ?? "")
    || stripWrappingQuotes(frontmatter.summary ?? "");
  let summary = cleanSummaryText(frontmatterSummary);
  if (!summary) {
    summary = extractSummaryFromBody(body, 120);
  }

  let mermaidError: unknown;
  let mermaidProcessedBody: string;
  try {
    const result = await preprocessMermaidInMarkdown(body, {
      baseDir: options.tempDir,
      renderFn: async (code, outputPath, renderingOptions) => {
        await renderMermaidToPng(code, outputPath, renderingOptions);
      },
      onError: (error) => { mermaidError = error; },
    });
    mermaidProcessedBody = result.markdown;
  } finally {
    await closeRenderer();
  }
  if (mermaidError) throw new Error("Mermaid 渲染失败", { cause: mermaidError });

  const { images, markdown: rewrittenBody } = replaceMarkdownImagesWithPlaceholders(
    mermaidProcessedBody,
    "WECHATIMGPH_",
  );
  const rewrittenMarkdown = `${serializeFrontmatter({ ...frontmatter, title })}${rewrittenBody}`;

  const tempDir = options.tempDir;
  const htmlPath = path.join(tempDir, "temp-article.html");

  const { html, style } = await renderMarkdownDocument(rewrittenMarkdown, {
    citeStatus,
    defaultTitle: title,
    keepTitle: !repeatsTitle,
    primaryColor: options.color === ""
      ? resolveMarkdownStyle({ theme: options.theme }).primaryColor
      : resolveColorToken(options.color),
    theme: options?.theme,
  });
  fs.writeFileSync(htmlPath, html, "utf-8");

  const preview = options.preview;
  preview?.signal.throwIfAborted();
  preview?.onRendered(html, images.map(({ placeholder }) => placeholder), style.fontSize);

  const contentImages: ImageInfo[] = [];
  let failed: { error: unknown } | undefined;
  for (const image of images) {
    preview?.signal.throwIfAborted();
    const reference = image.originalPath.trim().replace(/^<([^>]+)>(?:\s+.*)?$/, "$1");
    try {
      const localPath = /^https?:\/\//i.test(reference)
        ? (await resolveContentImages([{ ...image, originalPath: reference }], baseDir, tempDir))[0]?.localPath
        : options.resolveLocalImage(reference) ?? (
            await resolveContentImages([{ ...image, originalPath: reference }], tempDir, tempDir)
          )[0]?.localPath;
      if (!localPath || !fs.existsSync(localPath) || !fs.statSync(localPath).isFile()) {
        throw new Error(`找不到正文图片：${image.originalPath}`);
      }
      preview?.signal.throwIfAborted();
      const resolved = { ...image, localPath };
      contentImages.push(resolved);
      if (preview) await preview.onImage(resolved);
    } catch (error) {
      if (!preview || preview.signal.aborted) throw error;
      failed ??= { error };
    }
  }
  if (failed) throw failed.error;

  return {
    title,
    author,
    summary,
    htmlPath,
    contentImages,
  };
}
