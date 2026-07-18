import { Pool } from "pg";

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on("error", (err) => {
  console.error("[db] Unexpected pool error:", err.message);
});

function hasErrorCode(error: unknown, codes: string[]): boolean {
  if (!error || typeof error !== "object") return false;

  const maybeError = error as { code?: unknown; errors?: unknown[] };
  if (typeof maybeError.code === "string" && codes.includes(maybeError.code)) {
    return true;
  }

  return Array.isArray(maybeError.errors)
    ? maybeError.errors.some((nested) => hasErrorCode(nested, codes))
    : false;
}

export function isDatabaseUnavailableError(error: unknown): boolean {
  return hasErrorCode(error, ["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT"]);
}

export function getDatabaseErrorMessage(error: unknown): string {
  if (isDatabaseUnavailableError(error)) {
    return "Database is not running. Start the local Postgres service on port 5434 and refresh.";
  }

  return error instanceof Error ? error.message : "Database request failed";
}

export async function query<T>(text: string, params?: unknown[]): Promise<T[]> {
  const start = Date.now();
  const result = await pool.query(text, params);
  const duration = Date.now() - start;

  if (duration > 1000) {
    console.warn(`[db] Slow query (${duration}ms):`, text.slice(0, 100));
  }

  return result.rows as T[];
}

export async function queryOne<T>(
  text: string,
  params?: unknown[]
): Promise<T | null> {
  const rows = await query<T>(text, params);
  return rows[0] ?? null;
}

export { pool };
