import fs from "node:fs";
import path from "node:path";

import {
  cleanSummaryText,
  extractSummaryFromBody,
  extractTitleFromMarkdown,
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

export function resolveDraftTitle(noteName: string, property: unknown, override = ""): string {
  return stripWrappingQuotes(override)
    || (typeof property === "string" ? stripWrappingQuotes(property) : "")
    || noteName;
}

export async function convertMarkdown(
  markdownPath: string,
  options: {
    markdown: string;
    tempDir: string;
    resolveLocalImage: (reference: string) => string | undefined;
    title?: string;
    theme?: string;
    color?: string;
    citeStatus?: boolean;
  },
): Promise<ParsedResult> {
  const baseDir = path.dirname(markdownPath);
  const citeStatus = options?.citeStatus ?? true;

  const { frontmatter, body } = parseFrontmatter(options.markdown);

  const noteName = path.basename(markdownPath, path.extname(markdownPath));
  const title = resolveDraftTitle(noteName, frontmatter.title, options.title);
  const repeatsTitle = /^#[ \t]+\S/.test(body.trimStart()) && extractTitleFromMarkdown(body) === title;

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

  const { html } = await renderMarkdownDocument(rewrittenMarkdown, {
    citeStatus,
    defaultTitle: title,
    keepTitle: !repeatsTitle,
    primaryColor: options.color === ""
      ? resolveMarkdownStyle({ theme: options.theme }).primaryColor
      : resolveColorToken(options.color),
    theme: options?.theme,
  });
  fs.writeFileSync(htmlPath, html, "utf-8");

  const contentImages = [];
  for (const image of images) {
    const reference = image.originalPath.trim().replace(/^<([^>]+)>(?:\s+.*)?$/, "$1");
    const localPath = /^https?:\/\//i.test(reference)
      ? (await resolveContentImages([{ ...image, originalPath: reference }], baseDir, tempDir))[0]?.localPath
      : options.resolveLocalImage(reference) ?? (
          await resolveContentImages([{ ...image, originalPath: reference }], tempDir, tempDir)
        )[0]?.localPath;
    if (!localPath || !fs.existsSync(localPath) || !fs.statSync(localPath).isFile()) {
      throw new Error(`找不到正文图片：${image.originalPath}`);
    }
    contentImages.push({ ...image, localPath });
  }

  return {
    title,
    author,
    summary,
    htmlPath,
    contentImages,
  };
}
