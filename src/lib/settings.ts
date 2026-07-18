import { query, queryOne } from "./db";

/* ─── Auto-migrate ───────────────────────────────────── */

let migrated = false;
const DEFAULT_MLX_MODEL = "mlx-community/Qwen2.5-7B-Instruct-4bit";
const DEFAULT_ASSISTANT_VOICE_CONTROL = "true";
const LEGACY_ASSISTANT_VOICE_CONTROL = "false";

async function ensureTable(): Promise<void> {
  if (migrated) return;
  await query(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      label TEXT,
      category TEXT DEFAULT 'general',
      is_secret BOOLEAN DEFAULT FALSE,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  // Seed known keys if empty
  await query(`
    INSERT INTO settings (key, value, label, category, is_secret) VALUES
      ('email_from_name', 'Your Name', 'From Name', 'email', FALSE),
      ('hubspot_access_token', '', 'Access Token', 'hubspot', TRUE),
      ('hubspot_portal_id', '', 'Portal ID', 'hubspot', FALSE),
      ('fireflies_api_key', '', 'API Key', 'fireflies', TRUE),
      ('default_booking_link', '', 'Default Booking Link', 'booking', FALSE),
      ('zoom_account_id', '', 'Account ID', 'zoom', FALSE),
      ('zoom_client_id', '', 'Client ID', 'zoom', FALSE),
      ('zoom_client_secret', '', 'Client Secret', 'zoom', TRUE),
      ('google_places_api_key', '', 'Places API Key', 'google_maps', TRUE),
      ('mlx_base_url', 'http://localhost:8080/v1', 'MLX API URL', 'ai', FALSE),
      ('mlx_model', '${DEFAULT_MLX_MODEL}', 'MLX Model', 'ai', FALSE),
      ('assistant_backend', 'mlx', 'Assistant Backend (mlx | claude | openclaw)', 'ai', FALSE),
      ('assistant_sidecar_url', '', 'OpenClaw Sidecar URL', 'ai', FALSE),
      ('assistant_sidecar_model', 'openclaw', 'OpenClaw Request Model', 'ai', FALSE),
      ('assistant_sidecar_api_key', '', 'OpenClaw API Key', 'ai', TRUE),
      ('assistant_memory_enabled', 'true', 'Persist Conversation State', 'ai', FALSE),
      ('assistant_voice_control_enabled', '${DEFAULT_ASSISTANT_VOICE_CONTROL}', 'Allow Sidecar Voice Control', 'ai', FALSE),
      ('kitt_voice_url', 'http://localhost:8400', 'KITT Voice Server URL', 'ai', FALSE),
      ('claude_code_oauth_token', '', 'Claude Code OAuth Token (run: claude setup-token)', 'ai', TRUE),
      ('claude_model', '', 'Claude Model (blank = default)', 'ai', FALSE),
      ('claude_bin_path', '', 'Claude CLI Path (blank = claude)', 'ai', FALSE),
      ('mcp_bridge_secret', '', 'MCP Bridge Secret (auto-generated)', 'ai', TRUE)
    ON CONFLICT (key) DO NOTHING
  `);

  await query(
    `UPDATE settings
        SET value = $1, updated_at = NOW()
      WHERE key = 'assistant_voice_control_enabled'
        AND value = $2`,
    [DEFAULT_ASSISTANT_VOICE_CONTROL, LEGACY_ASSISTANT_VOICE_CONTROL]
  );

  migrated = true;
}

/* ─── CRUD ───────────────────────────────────────────── */

export interface Setting {
  key: string;
  value: string;
  label: string | null;
  category: string;
  is_secret: boolean;
  updated_at: string;
}

/**
 * Get a single setting value. Falls back to env var, then defaultValue.
 */
export async function getSetting(
  key: string,
  defaultValue = ""
): Promise<string> {
  await ensureTable();
  const row = await queryOne<{ value: string }>(
    `SELECT value FROM settings WHERE key = $1`,
    [key]
  );

  const dbValue = row?.value ?? "";
  if (dbValue) return dbValue;

  // Fall back to env var (key uppercased with dots replaced by underscores)
  const envKey = key.toUpperCase().replace(/\./g, "_");
  return process.env[envKey] ?? defaultValue;
}

/**
 * Set a setting value.
 */
export async function setSetting(key: string, value: string): Promise<void> {
  await ensureTable();
  await query(
    `INSERT INTO settings (key, value, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
    [key, value]
  );
}

/**
 * Get all settings, grouped by category.
 * Secret values are masked unless raw=true.
 */
export async function getAllSettings(
  raw = false
): Promise<Record<string, Setting[]>> {
  await ensureTable();
  const rows = await query<Setting>(
    `SELECT key, value, label, category, is_secret, updated_at
     FROM settings
     ORDER BY category, key`
  );

  const grouped: Record<string, Setting[]> = {};

  for (const row of rows) {
    const category = row.category || "general";
    if (!grouped[category]) grouped[category] = [];

    grouped[category].push({
      ...row,
      value: row.is_secret && !raw && row.value
        ? `${"•".repeat(Math.min(row.value.length, 20))}${row.value.slice(-4)}`
        : row.value,
    });
  }

  return grouped;
}

/**
 * Batch update multiple settings.
 */
export async function updateSettings(
  updates: Array<{ key: string; value: string }>
): Promise<void> {
  await ensureTable();
  for (const { key, value } of updates) {
    await setSetting(key, value);
  }
}
