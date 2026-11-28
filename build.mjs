import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { zipSync } from "fflate";

const require = createRequire(import.meta.url);
const read = (file) => fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const { id, version, minAppVersion } = JSON.parse(read("manifest.json"));
const metadata = JSON.parse(read("package.json"));
const lock = JSON.parse(read("package-lock.json"));
const versions = JSON.parse(read("versions.json"));
if ([metadata.version, lock.version, lock.packages[""].version].some((value) => value !== version) || versions[version] !== minAppVersion) {
  throw new Error("请同步 manifest.json、package.json、package-lock.json 和 versions.json 中的版本");
}
const output = `dist/${id}`;
const mdEntry = require.resolve("baoyu-md");
const mermaidEntry = require.resolve("baoyu-chrome-cdp/mermaid");

function replaceRequired(source, original, replacement) {
  if (!source.includes(original)) throw new Error(`上游打包位置变化：${original}`);
  return source.replace(original, () => replacement);
}

function cssFiles(directory) {
  return Object.fromEntries(fs.readdirSync(directory).filter((file) => file.endsWith(".css")).map((name) => [name, read(path.join(directory, name))]));
}

const bundledAssets = {
  name: "baoyu-assets",
  setup(context) {
    context.onResolve({ filter: /^baoyu-md$|^baoyu-chrome-cdp\/mermaid$/ }, ({ path: name }) => ({
      path: name === "baoyu-md" ? mdEntry : mermaidEntry,
    }));
    context.onLoad({ filter: /[\\/]baoyu-md[\\/]dist[\\/]index\.cjs$/ }, ({ path: entry }) => {
      const dirname = path.dirname(entry);
      const themeCss = cssFiles(path.join(dirname, "themes"));
      const codeCss = cssFiles(path.join(dirname, "code-themes"));
      let source = read(entry);
      const configLoader = source.match(/^function loadExtendConfig\(\) \{\n[\s\S]*?^\}/m)?.[0];
      if (!configLoader) throw new Error("找不到上游排版配置读取函数");
      source = replaceRequired(source, configLoader, "function loadExtendConfig() { return {}; }");
      const start = source.indexOf("function discoverThemesFromDir(");
      const end = source.indexOf("function normalizeThemeCss(", start);
      if (start < 0 || end < 0) throw new Error("找不到宝玉主题读取函数");
      const original = source.slice(start, end);
      const assetCode = `
const embeddedThemes = ${JSON.stringify(themeCss)};
const embeddedCodeThemes = ${JSON.stringify(codeCss)};
const themeFiles = {
  existsSync: (file) => file === THEME_DIR || Object.hasOwn(embeddedThemes, import_node_path.default.basename(file)),
  readdirSync: () => Object.keys(embeddedThemes),
  readFileSync: (file) => embeddedThemes[import_node_path.default.basename(file)],
};
`;
      source = replaceRequired(source, original, assetCode + original.replaceAll("import_node_fs.default", "themeFiles"));
      source = replaceRequired(source, 'return import_node_fs3.default.readFileSync(filePath, "utf-8");', 'return embeddedCodeThemes[import_node_path3.default.basename(filePath)] ?? "";');
      return { contents: source, loader: "js", resolveDir: dirname };
    });
    context.onLoad({ filter: /[\\/]baoyu-chrome-cdp[\\/]dist[\\/]mermaid\.cjs$/ }, ({ path: entry }) => {
      const dirname = path.dirname(entry);
      const script = read(path.join(dirname, "assets", "mermaid.min.js"));
      const source = replaceRequired(read(entry),
        '  const assetsDir = resolveAssetsDir();\n  cachedMermaidScript = import_node_fs2.default.readFileSync(import_node_path2.default.join(assetsDir, "mermaid.min.js"), "utf-8");',
        `  cachedMermaidScript = ${JSON.stringify(script)};`,
      );
      return { contents: source, loader: "js", resolveDir: dirname };
    });
  },
};

const notices = [
  read("THIRD-PARTY-NOTICES.md"),
  read("src/baoyu/LICENSE"),
  `Mermaid 10.9.1\n\n${read("src/baoyu/LICENSE.mermaid")}`,
];
for (const [directory, metadata] of Object.entries(lock.packages)) {
  if (!directory || metadata.dev || !fs.existsSync(directory)) continue;
  const localLicense = fs.readdirSync(directory).find((name) => /^(li[cs]en[cs]e|copying)(?:\..*)?$/i.test(name) && fs.statSync(path.join(directory, name)).isFile());
  const license = localLicense ?? (directory.endsWith("/baoyu-md") ? "src/LICENSE" : undefined);
  if (!license) continue;
  notices.push(`${directory.replace(/^.*node_modules\//, "")} ${metadata.version}\n\n${read(path.join(directory, license))}`);
}
const licenseText = notices.join("\n\n----------------------------------------\n\n");
// BRAT 只下载插件入口、清单和样式，随入口保留相同的许可声明。
const licenseBanner = `/*!\n${licenseText.replaceAll("*/", "* /")}\n*/`;
fs.mkdirSync(output, { recursive: true });
const common = {
  bundle: true, format: "cjs", platform: "node", target: "node20", legalComments: "inline", minify: true,
  plugins: [bundledAssets], loader: { ".wasm": "binary" },
};
await Promise.all([
  build({ ...common, entryPoints: ["src/main.ts"], external: ["obsidian"], outfile: `${output}/main.js`, banner: { js: licenseBanner } }),
  build({ ...common, entryPoints: ["src/publisher.ts"], outfile: `${output}/publisher.cjs` }),
]);
fs.writeFileSync(`${output}/LICENSES.txt`, licenseText);
for (const file of ["manifest.json", "styles.css", "README.md"]) fs.copyFileSync(file, `${output}/${file}`);

const names = ["main.js", "publisher.cjs", "manifest.json", "styles.css", "README.md", "LICENSES.txt"];
const archive = zipSync(Object.fromEntries(names.map((file) => [`${id}/${file}`, fs.readFileSync(`${output}/${file}`)])), { level: 9 });
const archivePath = `dist/${id}-${version}.zip`;
fs.writeFileSync(archivePath, archive);
const unpackedBytes = names.reduce((total, file) => total + fs.statSync(`${output}/${file}`).size, 0);
console.log(JSON.stringify({ archivePath, files: names.length, zipBytes: archive.length, unpackedBytes }));
