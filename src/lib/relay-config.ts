import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import type { RelayConfig } from "@/lib/types";

const STORE_DIR = path.join(process.cwd(), ".data");
const CONFIG_FILE = path.join(STORE_DIR, "relay-config.json");

const defaultConfig: RelayConfig = {
  claudeBaseUrl: "https://api.anthropic.com",
  codexBaseUrl: "https://api.openai.com/v1",
};

function buildTempFilePath(filePath: string) {
  return `${filePath}.${process.pid}.${Date.now()}.${Math.random()
    .toString(16)
    .slice(2)}.tmp`;
}

async function writeFileAtomic(filePath: string, content: string) {
  const tempFilePath = buildTempFilePath(filePath);
  await writeFile(tempFilePath, content, "utf8");
  await rename(tempFilePath, filePath);
}

async function ensureConfigFile() {
  await mkdir(STORE_DIR, { recursive: true });
  try {
    await readFile(CONFIG_FILE, "utf8");
  } catch {
    await writeFileAtomic(CONFIG_FILE, JSON.stringify(defaultConfig, null, 2));
  }
}

function normalizeUrl(value: string, fallback: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    return fallback;
  }
  return trimmed.endsWith("/") ? trimmed.slice(0, -1) : trimmed;
}

export async function getRelayConfig(): Promise<RelayConfig> {
  await ensureConfigFile();
  const raw = await readFile(CONFIG_FILE, "utf8");
  const parsed = JSON.parse(raw) as Partial<RelayConfig>;

  return {
    claudeBaseUrl: normalizeUrl(
      typeof parsed.claudeBaseUrl === "string" ? parsed.claudeBaseUrl : "",
      defaultConfig.claudeBaseUrl,
    ),
    codexBaseUrl: normalizeUrl(
      typeof parsed.codexBaseUrl === "string" ? parsed.codexBaseUrl : "",
      defaultConfig.codexBaseUrl,
    ),
  };
}

export async function saveRelayConfig(config: RelayConfig): Promise<RelayConfig> {
  const nextConfig: RelayConfig = {
    claudeBaseUrl: normalizeUrl(config.claudeBaseUrl, defaultConfig.claudeBaseUrl),
    codexBaseUrl: normalizeUrl(config.codexBaseUrl, defaultConfig.codexBaseUrl),
  };

  await ensureConfigFile();
  await writeFileAtomic(CONFIG_FILE, JSON.stringify(nextConfig, null, 2));
  return nextConfig;
}
