import { readdir, readFile } from "node:fs/promises";
import pg from "pg";

export function database(url = process.env.DATABASE_URL) {
  if (!url) throw new Error("متغیر DATABASE_URL تنظیم نشده.");
  const pool = new pg.Pool({ connectionString: url });
  pool.on("error", () => console.error("یک اتصال غیرفعال پایگاه داده قطع شد."));
  return pool;
}

export type Pool = ReturnType<typeof database>;

export async function migrate(pool: Pool) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const encoding = (await client.query<{ server_encoding: string }>("SHOW server_encoding")).rows[0].server_encoding;
    if (encoding !== "UTF8") throw new Error("پایگاه داده باید UTF-8 باشد.");
    await client.query("SELECT pg_advisory_xact_lock(2041801)");
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)");
    const folder = new URL("../migrations/", import.meta.url);
    for (const name of (await readdir(folder)).filter((file) => file.endsWith(".sql")).sort()) {
      if ((await client.query("SELECT 1 FROM schema_migrations WHERE name = $1", [name])).rowCount) continue;
      await client.query(await readFile(new URL(name, folder), "utf8"));
      await client.query("INSERT INTO schema_migrations VALUES ($1)", [name]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
