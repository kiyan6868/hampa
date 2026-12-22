import test from "node:test";
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { migrate } from "../src/db.ts";
import { testPool } from "./isolation.ts";
import { activateOrganizer, ownsSession, register } from "../src/participants.ts";

test("player identity is stable and activation never authorizes access to another owner's session",
  { skip: !process.env.TEST_DATABASE_URL }, async () => {
    const pool = await testPool();
    const telegramId = String(randomInt(100_000_000, 999_999_999));
    try {
      await migrate(pool);
      assert.equal(await activateOrganizer(pool, telegramId), false);
      const player = await register(pool, telegramId, "نمونه");
      assert.equal(ownsSession(player, player.id), false);
      assert.equal(await activateOrganizer(pool, telegramId), true);
      const organizer = await register(pool, telegramId, "بازیکن نمونه");
      assert.equal(organizer.id, player.id);
      assert.equal(ownsSession(organizer, organizer.id), true);
      assert.equal(ownsSession(organizer, "different"), false);
      assert.equal(ownsSession(undefined, organizer.id), false);
    } finally {
      await pool.query("DELETE FROM participants WHERE telegram_id=$1", [telegramId]);
      await pool.end();
    }
  });
