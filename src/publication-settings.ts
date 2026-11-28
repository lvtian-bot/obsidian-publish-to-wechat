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

export function sanitizePublicationSettings(data: Partial<PublicationSettings> | null): PublicationSettings {
  const settings = { ...defaultSettings };
  for (const key of Object.keys(settings) as (keyof PublicationSettings)[]) {
    const value = data?.[key];
    if (typeof value === "string") settings[key] = value;
  }
  return settings;
}

export function readPublicationSettings(workspace: string): PublicationSettings | undefined {
  const filename = path.join(workspace, ".obsidian", "plugins", "publish-to-wechat", "data.json");
  if (!fs.existsSync(filename)) return;
  return sanitizePublicationSettings(JSON.parse(fs.readFileSync(filename, "utf8")));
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
