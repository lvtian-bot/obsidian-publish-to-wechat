import fs from "node:fs";
import path from "node:path";
import type { ResolvedAccount } from "./baoyu/wechat-extend-config";

export interface PublicationSettings {
  account: string;
  credentialsFile: string;
  remoteAlias: string;
  remoteHost: string;
  remoteUser: string;
  remotePort: string;
  remoteIdentity: string;
}

export const defaultSettings: PublicationSettings = {
  account: "", credentialsFile: "", remoteAlias: "", remoteHost: "", remoteUser: "", remotePort: "", remoteIdentity: "",
};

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

export interface VaultSettings {
  accounts?: PublicationAccount[];
  defaultAccount: string;
  theme?: string;
  color?: string;
  legacy?: PublicationSettings;
}

export const defaultRemote: RemoteSettings = { enabled: false, host: "", user: "", port: "22", identity: "" };
export const secretName = (id: string) => `publish-to-wechat-${id}`;

export function sanitizePublicationSettings(data: Partial<PublicationSettings> | null): PublicationSettings {
  const settings = { ...defaultSettings };
  for (const key of Object.keys(settings) as (keyof PublicationSettings)[]) {
    const value = data?.[key];
    if (typeof value === "string") settings[key] = value;
  }
  return settings;
}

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
  }) : undefined;
  const legacy = record.legacy && typeof record.legacy === "object" ? record.legacy
    : Object.keys(defaultSettings).some((key) => Object.hasOwn(record, key)) ? record : undefined;
  return {
    accounts,
    defaultAccount: accounts?.find((account) => account.id === record.defaultAccount)?.id ?? accounts?.[0]?.id ?? "",
    theme: typeof record.theme === "string" ? record.theme : undefined,
    color: typeof record.color === "string" ? record.color : undefined,
    legacy: legacy ? sanitizePublicationSettings(legacy as Partial<PublicationSettings>) : undefined,
  };
}

export function readVaultSettings(workspace: string): VaultSettings | undefined {
  const filename = path.join(workspace, ".obsidian", "plugins", "publish-to-wechat", "data.json");
  if (!fs.existsSync(filename)) return;
  return sanitizeVaultSettings(JSON.parse(fs.readFileSync(filename, "utf8")));
}

export function setAccountRemote(account: ResolvedAccount, remote: RemoteSettings): ResolvedAccount {
  return {
    ...account,
    default_publish_method: remote.enabled ? "remote-api" : "api",
    remote_publish_host: remote.host,
    remote_publish_user: remote.user || undefined,
    remote_publish_port: Number(remote.port),
    remote_publish_identity_file: remote.identity || undefined,
  };
}

export function credentialsFromFile(workspace: string, configuredFile = "", allowDefault = true) {
  if (!configuredFile && !allowDefault) return;
  const filename = path.resolve(workspace, configuredFile || "docs/env.md");
  let text: string;
  try {
    text = fs.readFileSync(filename, "utf8");
  } catch {
    if (configuredFile) throw new Error("无法读取公众号凭据文件，请检查路径。");
    return;
  }
  const values = new Map<string, string>();
  for (const match of text.matchAll(/^[ \t]*(?:export[ \t]+)?(WECHAT_APP_ID|WECHAT_APP_SECRET|WEIXIN_AppID|WEIXIN_APPSecret)[ \t]*=[ \t]*([^\r\n]*)/gm)) {
    values.set(match[1]!, match[2]!.trim().replace(/^(['"])(.*)\1$/, "$2"));
  }
  for (const [id, secret] of [["WECHAT_APP_ID", "WECHAT_APP_SECRET"], ["WEIXIN_AppID", "WEIXIN_APPSecret"]]) {
    const appId = values.get(id!);
    const appSecret = values.get(secret!);
    if (appId && appSecret) return { appId, appSecret };
  }
  if (configuredFile) throw new Error("公众号凭据文件需要包含一组完整的 AppID 和 AppSecret。");
}

export function useRemoteSettings(account: ResolvedAccount, settings: PublicationSettings): ResolvedAccount {
  if (settings.remoteAlias.trim()) return { ...account, default_publish_method: "remote-api" };
  const port = settings.remotePort.trim();
  if (port && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) throw new Error("SSH 端口须在 1 到 65535 之间。");
  return {
    ...account,
    default_publish_method: "remote-api",
    remote_publish_host: settings.remoteHost.trim() || account.remote_publish_host,
    remote_publish_user: settings.remoteUser.trim() || account.remote_publish_user,
    remote_publish_port: port ? Number(port) : account.remote_publish_port,
    remote_publish_identity_file: settings.remoteIdentity.trim() || account.remote_publish_identity_file,
  };
}
