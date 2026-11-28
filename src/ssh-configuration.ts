import { glob, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { RemoteSettings } from "./publication-settings";

interface Directive {
  name: string;
  values: string[];
}

function parseLine(line: string): Directive | undefined {
  const directive = /^\s*([a-z][a-z0-9]*)\s*(?:=\s*)?(.*)$/i.exec(line);
  if (!directive) return;
  const values: string[] = [];
  for (const token of directive[2]!.matchAll(/"([^"]*)"|([^\s#"]+)|(#.*$)/g)) {
    if (token[3]) break;
    values.push(token[1] ?? token[2]!);
  }
  return { name: directive[1]!.toLowerCase(), values };
}

async function readConfig(file: string, directory: string, ancestors: string[] = []): Promise<Directive[]> {
  const filePath = path.resolve(file);
  if (ancestors.length >= 16 || ancestors.includes(filePath)) throw new Error("SSH 配置包含循环引用。");
  const directives: Directive[] = [];
  for (const line of (await readFile(filePath, "utf8")).replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const directive = parseLine(line);
    if (!directive) continue;
    if (directive.name !== "include") {
      directives.push(directive);
      continue;
    }
    for (const value of directive.values) {
      const pattern = value.replace(/^~(?=[/\\])/, os.homedir()).replaceAll("\\", "/");
      const files: string[] = [];
      for await (const entry of glob(pattern, { cwd: directory })) files.push(entry);
      for (const entry of files.sort()) {
        directives.push(...await readConfig(path.resolve(directory, entry), directory, [...ancestors, filePath]));
      }
    }
  }
  return directives;
}

function matchesHost(patterns: string[], host: string): boolean {
  let included = false;
  for (const pattern of patterns) {
    const negated = pattern.startsWith("!");
    const value = negated ? pattern.slice(1) : pattern;
    const expression = Array.from(value, (char) => {
      if (char === "*") return ".*";
      if (char === "?") return ".";
      return char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }).join("");
    if (!new RegExp(`^${expression}$`, "i").test(host)) continue;
    if (negated) return false;
    included = true;
  }
  return included;
}

export async function readSshConnections(directory = path.join(os.homedir(), ".ssh")): Promise<RemoteSettings[]> {
  let directives: Directive[];
  try {
    directives = await readConfig(path.join(directory, "config"), directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("找不到 ~/.ssh/config。");
    throw error;
  }
  if (directives.some(({ name, values }) => name === "match" && !(values.length === 1 && values[0]?.toLowerCase() === "all"))) {
    throw new Error("SSH 配置含有条件匹配，请手动填写连接参数。");
  }
  const aliases = new Set(directives.filter(({ name }) => name === "host")
    .flatMap(({ values }) => values).filter((alias) => /^[a-z0-9_][a-z0-9_.-]*$/i.test(alias)));
  return Array.from(aliases, (alias) => {
    const fields = new Map<string, string>();
    let active = true;
    for (const { name, values } of directives) {
      if (name === "host" || name === "match") {
        active = name === "match" || matchesHost(values, alias);
      } else if (active && values[0] && !fields.has(name)) {
        fields.set(name, values[0]);
      }
    }
    const host = fields.get("hostname")?.replaceAll("%h", alias) || alias;
    const localUser = os.userInfo().username;
    const user = fields.get("user") || localUser;
    const port = fields.get("port") || "22";
    const identity = fields.get("identityfile") || "";
    return { enabled: true, host, user, port, identity: identity.toLowerCase() === "none" ? "" : identity };
  });
}
