import { access } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { getSetting } from "./settings";
import { createTtlCache, getCachedValue } from "./runtime-cache";

export const DEFAULT_KITT_VOICE_URL = "http://localhost:8400";
const KITT_VOICE_URL_TTL_MS = 5_000;

const kittVoiceUrlCache = createTtlCache<string>();
let voiceServerStartPromise: Promise<boolean> | null = null;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function envFlag(name: string, defaultValue: boolean): boolean {
  const normalized = (process.env[name] ?? "").trim().toLowerCase();
  if (!normalized) return defaultValue;
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return defaultValue;
}

export async function getKittVoiceUrl(): Promise<string> {
  return getCachedValue(kittVoiceUrlCache, KITT_VOICE_URL_TTL_MS, async () =>
    getSetting(
      "kitt_voice_url",
      process.env.KITT_VOICE_URL ?? DEFAULT_KITT_VOICE_URL
    )
  );
}

async function probeKittVoiceHealth(): Promise<{
  available: boolean;
  detail?: unknown;
}> {
  try {
    const voiceUrl = await getKittVoiceUrl();
    const response = await fetch(`${voiceUrl}/health`, {
      signal: AbortSignal.timeout(3_000),
    });

    if (!response.ok) {
      return { available: false };
    }

    return { available: true, detail: await response.json() };
  } catch {
    return { available: false };
  }
}

async function waitForKittVoiceHealth(timeoutMs: number): Promise<boolean> {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const status = await probeKittVoiceHealth();
    if (status.available) {
      return true;
    }
    await sleep(500);
  }

  return false;
}

async function startKittVoiceServer(): Promise<boolean> {
  if (voiceServerStartPromise) {
    return voiceServerStartPromise;
  }

  voiceServerStartPromise = (async () => {
    const currentStatus = await probeKittVoiceHealth();
    if (currentStatus.available) {
      return true;
    }

    const scriptPath = path.join(process.cwd(), "scripts", "kitt-voice-server.py");
    await access(scriptPath);

    const child = spawn("python3", [scriptPath], {
      cwd: process.cwd(),
      env: process.env,
      detached: true,
      stdio: "ignore",
    });
    child.unref();

    return waitForKittVoiceHealth(30_000);
  })().finally(() => {
    voiceServerStartPromise = null;
  });

  return voiceServerStartPromise;
}

export async function requestKittSpeech(text: string): Promise<Response> {
  const status = await checkKittVoiceHealth();
  if (!status.available) {
    throw new Error("KITT voice server unavailable");
  }

  const voiceUrl = await getKittVoiceUrl();

  return fetch(`${voiceUrl}/speak`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: text.trim() }),
    signal: AbortSignal.timeout(60_000),
  });
}

export async function checkKittVoiceHealth(): Promise<{
  available: boolean;
  detail?: unknown;
}> {
  const status = await probeKittVoiceHealth();
  if (status.available || !envFlag("KITT_VOICE_AUTOSTART", true)) {
    return status;
  }

  try {
    const started = await startKittVoiceServer();
    if (!started) {
      return { available: false };
    }
  } catch (error) {
    console.error("[kitt-voice] Failed to auto-start voice server:", error);
    return { available: false };
  }

  return probeKittVoiceHealth();
}
