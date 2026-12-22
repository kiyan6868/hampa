import { randomUUID } from "node:crypto";
import type { Pool } from "./db.ts";

export interface Participant {
  id: string;
  telegram_id: string;
  display_name: string;
  level: string | null;
  organizer: boolean;
}

export function ownsSession(actor: Participant | undefined, owner: string) {
  return actor?.organizer === true && actor.id === owner;
}

export async function register(pool: Pool, telegramId: string, name: string) {
  if (!/^[1-9]\d{0,18}$/.test(telegramId)) throw new Error("شناسهٔ کاربر معتبر نیست.");
  const displayName = name.trim().slice(0, 80) || "بازیکن";
  const result = await pool.query<Participant>(
    `INSERT INTO participants (id, telegram_id, display_name) VALUES ($1,$2,$3)
     ON CONFLICT (telegram_id) DO UPDATE SET display_name=excluded.display_name RETURNING *`,
    [randomUUID(), telegramId, displayName]
  );
  return result.rows[0];
}

export async function activateOrganizer(pool: Pool, telegramId: string) {
  const result = await pool.query("UPDATE participants SET organizer=true WHERE telegram_id=$1", [telegramId]);
  return result.rowCount === 1;
}
