import fs from "node:fs";
import path from "node:path";

export interface RemoteSettings {
  enabled: boolean;
  host: string;
  user: string;
  port: string;
  identity: string;
}

export interface PublicationAccount {
  id: string;
  name: string;
  appId: string;
  secretId: string;
  remote: RemoteSettings;
}

export const defaultTitleSources = ["property", "filename", "heading"] as const;
export type DraftTitleSource = (typeof defaultTitleSources)[number];

export interface VaultSettings {
  accounts: PublicationAccount[];
  defaultAccount: string;
  titleSources: DraftTitleSource[];
  theme?: string;
  color?: string;
}

export const defaultRemote: RemoteSettings = { enabled: false, host: "", user: "", port: "22", identity: "" };
export const secretName = (id: string) => `publish-to-wechat-${id}`;

export function sanitizeVaultSettings(data: unknown): VaultSettings {
  const record = data && typeof data === "object" ? data as Record<string, unknown> : {};
  const accounts = Array.isArray(record.accounts) ? record.accounts.flatMap((entry): PublicationAccount[] => {
    if (!entry || typeof entry.id !== "string" || !/^[a-z0-9-]+$/.test(entry.id) ||
        typeof entry.name !== "string" || !entry.name || typeof entry.appId !== "string" || !entry.appId) return [];
    const remote = { ...defaultRemote };
    for (const key of ["host", "user", "port", "identity"] as const) {
      if (typeof entry.remote?.[key] === "string") remote[key] = entry.remote[key];
    }
    remote.enabled = entry.remote?.enabled === true;
    const secretId = typeof entry.secretId === "string" && /^[a-z0-9-]+$/.test(entry.secretId) ? entry.secretId : entry.id;
    return [{ id: entry.id, name: entry.name, appId: entry.appId, secretId, remote }];
  }) : [];
  const savedSources = Array.isArray(record.titleSources) ? record.titleSources : [];
  const titleSources = [...new Set(savedSources.filter(
    (source): source is DraftTitleSource => defaultTitleSources.includes(source),
  ))];
  for (const source of defaultTitleSources) {
    if (!titleSources.includes(source)) titleSources.push(source);
  }
  return {
    accounts,
    titleSources,
    defaultAccount: accounts.find((account) => account.id === record.defaultAccount)?.id ?? accounts[0]?.id ?? "",
    theme: typeof record.theme === "string" ? record.theme : undefined,
    color: typeof record.color === "string" ? record.color : undefined,
  };
}

export function readVaultSettings(workspace: string): VaultSettings {
  const filename = path.join(workspace, ".obsidian", "plugins", "publish-to-wechat", "data.json");
  const data = fs.existsSync(filename) ? JSON.parse(fs.readFileSync(filename, "utf8")) : null;
  return sanitizeVaultSettings(data);
}
