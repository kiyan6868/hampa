import type { PoolClient } from "pg";
import type { Pool } from "./db.ts";

export async function transaction<T>(pool: Pool, work: (sql: PoolClient) => Promise<T>) {
  const sql = await pool.connect();
  try {
    await sql.query("BEGIN");
    await sql.query("SELECT id FROM domain_guard WHERE id=1 FOR UPDATE");
    const result = await work(sql);
    await sql.query("COMMIT");
    return result;
  } catch (error) {
    await sql.query("ROLLBACK");
    throw error;
  } finally {
    sql.release();
  }
}

export async function action<T>(pool: Pool, key: string, work: (sql: PoolClient) => Promise<T>) {
  return transaction(pool, async (sql) => {
    const earlier = (await sql.query<{ result: T }>("SELECT result FROM processed_actions WHERE action_key=$1", [key])).rows[0];
    if (earlier) return { value: earlier.result, repeated: true };
    const value = await work(sql);
    await sql.query("INSERT INTO processed_actions (action_key,result) VALUES ($1,$2::jsonb)", [key, JSON.stringify(value)]);
    return { value, repeated: false };
  });
}

export async function notify(sql: PoolClient, key: string, recipient: string, kind: string, payload: object, due: Date) {
  await sql.query(
    `INSERT INTO notifications (dedupe_key,recipient,kind,payload,due_at)
     VALUES ($1,$2,$3,$4,$5) ON CONFLICT (dedupe_key) DO NOTHING`,
    [key, recipient, kind, payload, due]
  );
}
