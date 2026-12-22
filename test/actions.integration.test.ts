import test from "node:test";
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { migrate } from "../src/db.ts";
import { testPool } from "./isolation.ts";
import { register } from "../src/participants.ts";
import { action, notify } from "../src/actions.ts";

test("rollback includes outbox; concurrent duplicates commit only once",
  { skip: !process.env.TEST_DATABASE_URL }, async () => {
    const pool = await testPool();
    await migrate(pool);
    const actor = await register(pool, String(randomInt(100_000_000, 999_999_999)), "آزمایشی");
    const key = randomUUID();
    try {
      await assert.rejects(action(pool, key, async (sql) => {
        await sql.query("UPDATE participants SET organizer=true WHERE id=$1", [actor.id]);
        await notify(sql, key, actor.id, "test", {}, new Date());
        throw new Error("rollback");
      }), /rollback/);
      assert.equal((await pool.query("SELECT organizer FROM participants WHERE id=$1", [actor.id])).rows[0].organizer, false);
      assert.equal((await pool.query("SELECT 1 FROM notifications WHERE dedupe_key=$1", [key])).rowCount, 0);
      const work = () => action(pool, key, async (sql) => {
        await notify(sql, key, actor.id, "test", {}, new Date());
        return "done";
      });
      const results = await Promise.all([work(), work()]);
      assert.deepEqual(results.map((result) => result.repeated).sort(), [false, true]);
      assert.equal((await pool.query("SELECT 1 FROM notifications WHERE dedupe_key=$1", [key])).rowCount, 1);
    } finally {
      await pool.query("DELETE FROM notifications WHERE dedupe_key=$1", [key]);
      await pool.query("DELETE FROM processed_actions WHERE action_key=$1", [key]);
      await pool.query("DELETE FROM participants WHERE id=$1", [actor.id]);
      await pool.end();
    }
  });
