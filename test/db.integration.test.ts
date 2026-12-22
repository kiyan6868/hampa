import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { migrate } from "../src/db.ts";
import { testPool } from "./isolation.ts";

test("PostgreSQL migrations are repeatable and cohort reporting omits private identity",
  { skip: !process.env.TEST_DATABASE_URL }, async () => {
    const pool = await testPool();
    try {
      await migrate(pool);
      await migrate(pool);
      const id = randomUUID();
      await pool.query("INSERT INTO participants (id,telegram_id,display_name) VALUES ($1,$2,'نمونه')",
        [id, `test-${id}`]);
      await pool.query("INSERT INTO cohort_members (participant_id) VALUES ($1)", [id]);
      const result = await pool.query("SELECT * FROM report_cohort WHERE participant_id=$1", [id]);
      assert.deepEqual(result.rows, [{ participant_id: id, first_search_at: null }]);
      await pool.query("DELETE FROM cohort_members WHERE participant_id=$1", [id]);
      await pool.query("DELETE FROM participants WHERE id=$1", [id]);
    } finally {
      await pool.end();
    }
  });
