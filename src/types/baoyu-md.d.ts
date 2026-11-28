interface ImagePlaceholder {
  originalPath: string;
  placeholder: string;
  alt?: string;
}

interface MermaidOptions {
  theme?: string;
  scale?: number;
  background?: string;
  minWidth?: number;
}

// 项目使用 baoyu-md 0.1.1 的预构建包及以下公开接口。
export const COLOR_PRESETS: Readonly<Record<string, string>>;
export function cleanSummaryText(value: string): string;
export function extractSummaryFromBody(body: string, maxLength: number): string;
export function parseFrontmatter(content: string): { frontmatter: Record<string, string>; body: string };
export function preprocessMermaidInMarkdown(markdown: string, options: {
  baseDir: string;
  renderFn: (code: string, outputPath: string, options: MermaidOptions) => Promise<void>;
  onError?: (error: unknown) => void;
}): Promise<{ markdown: string }>;
export function renderMarkdownDocument(markdown: string, options?: {
  citeStatus?: boolean;
  defaultTitle?: string;
  keepTitle?: boolean;
  primaryColor?: string;
  theme?: string;
}): Promise<{ html: string; style: { fontSize: string } }>;
export function replaceMarkdownImagesWithPlaceholders(markdown: string, prefix: string): { images: ImagePlaceholder[]; markdown: string };
export function resolveColorToken(value?: string): string | undefined;
export function resolveContentImages(images: ImagePlaceholder[], baseDir: string, tempDir: string): Promise<Array<ImagePlaceholder & { localPath: string }>>;
export function resolveMarkdownStyle(options?: { theme?: string }): { primaryColor: string };
export function serializeFrontmatter(frontmatter: Record<string, string>): string;
export function stripWrappingQuotes(value: string): string;
