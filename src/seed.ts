import { database } from "./db.ts";
import { Domain, hour } from "./domain.ts";
import { activateOrganizer, register } from "./participants.ts";
import { tehranDate } from "./organizer-ui.ts";

const url = process.env.DATABASE_URL;
let demoDatabase = false;
try { demoDatabase = Boolean(url && /_(demo|test)$/.test(new URL(url).pathname)); } catch { /* report below */ }
if (!demoDatabase) {
  console.error("دادهٔ نمونه فقط در دیتابیسی با پسوند _demo یا _test ساخته می‌شود.");
  process.exit(1);
}

const pool = database(url);
const domain = new Domain(pool);
const neighborhoods = ["ونک", "یوسف‌آباد", "فاطمی", "گیشا", "امیرآباد", "انقلاب"];
const levels = ["مبتدی", "متوسط", "پیشرفته"];
try {
  await pool.query(`INSERT INTO pilot_config VALUES (true,'فوتسال تفریحی','محدودهٔ آزمایشی تهران',$1,$2)
    ON CONFLICT (singleton) DO UPDATE SET
      neighborhoods=pilot_config.neighborhoods || ARRAY(
        SELECT name FROM unnest(EXCLUDED.neighborhoods) AS n(name) WHERE NOT (name=ANY(pilot_config.neighborhoods))),
      levels=pilot_config.levels || ARRAY(
        SELECT name FROM unnest(EXCLUDED.levels) AS l(name) WHERE NOT (name=ANY(pilot_config.levels)))`, [neighborhoods, levels]);
  const organizers = [process.argv[2] || "9800000001", "9800000002", "9800000003"];
  const nextDay = tehranDate(domain.clock() + 24 * hour);
  const actors = [];
  for (const [i, telegramId] of organizers.entries()) {
    await register(pool, telegramId, `سرپرست نمونه ${i + 1}`);
    await activateOrganizer(pool, telegramId);
    actors.push(await register(pool, telegramId, `سرپرست نمونه ${i + 1}`));
  }
  for (const [i, neighborhood] of neighborhoods.entries()) {
    const actor = actors[i % actors.length];
    for (const level of levels) {
      for (const time of ["15:00", "19:00"]) {
        const start = Date.parse(`${nextDay}T${time}:00+03:30`);
        const result = await domain.create(actor, `demo:${actor.telegram_id}:${nextDay}:${neighborhood}:${level}:${time}`, {
          start, end: start + hour, cutoff: start - 30 * 60_000, neighborhood,
          level, fee: 70_000, free: 2, address: `سالن نمونهٔ ${neighborhood} — فقط برای تمرین`,
          directions: "زمین ۱، کنار ورودی — نمونه", style: "تفریحی", conditions: "کفش مناسب سالن",
          quorum: i === 1 ? 10 : null, decisionDue: i === 1 ? start - 2 * hour : null
        });
        if (!result.value.ok) throw new Error("ثبت سانس نمونه ناموفق بود.");
      }
    }
  }
  for (let i = 0; i < 4; i++) await register(pool, String(9800000100 + i), `بازیکن نمونه ${i + 1}`);
  console.log(`${neighborhoods.length * levels.length * 2} سانس ساختگی برای فردا آماده‌اند.`);
} catch {
  console.error("ساخت دادهٔ نمونه ناموفق بود. migration و تنظیمات پایگاه آزمایشی را بررسی کن.");
  process.exitCode = 1;
} finally {
  await pool.end();
}
