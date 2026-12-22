import { database, migrate } from "./db.ts";

const pool = database();
try {
  await migrate(pool);
  console.log("ساختار پایگاه داده آماده شد.");
} catch {
  console.error("اجرای migration پایگاه داده ناموفق بود.");
  process.exitCode = 1;
} finally {
  await pool.end();
}
