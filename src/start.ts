import { createBot, welcomeIntro } from "./bot.ts";
import { database } from "./db.ts";
import { register } from "./participants.ts";
import { Domain } from "./domain.ts";
import { telegramDelivery, Worker } from "./worker.ts";

const token = process.env.BOT_TOKEN;
if (!token) {
  console.error("متغیر BOT_TOKEN تنظیم نشده.");
  process.exitCode = 1;
} else {
  const pool = database();
  const domain = new Domain(pool);
  const bot = createBot(token, (id, name) => register(pool, id, name), domain);
  const worker = new Worker(domain, telegramDelivery(bot, domain));
  bot.catch(() => console.error("پردازش یک پیام تلگرام ناموفق بود."));
  const stop = new AbortController();
  const shutdown = () => { stop.abort(); void bot.stop().catch(() => {}); };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  let loop: Promise<void> | undefined;
  try {
    await worker.recover();
    loop = (async () => {
    const { setTimeout } = await import("node:timers/promises");
    while (!stop.signal.aborted) {
      let processed = false;
      try { processed = await worker.once(); }
      catch { console.error("بررسی موعد یا ارسال اعلان ناموفق بود."); }
      if (!processed) await setTimeout(3000, undefined, { signal: stop.signal }).catch(() => {});
    }
    })();
    await bot.start({
      allowed_updates: ["message", "callback_query"],
      onStart: async () => {
        try {
          await bot.api.setMyCommands([
            { command: "start", description: "شروع و انتخاب مسیر" },
            { command: "menu", description: "منوی اصلی هم پا" }
          ]);
        } catch {
          console.error("ثبت منوی تلگرام ناموفق بود. فرمان /menu همچنان فعال است.");
        }
        try {
          await bot.api.setMyDescription(welcomeIntro);
        } catch {
          console.error("تنظیم متن معرفی بات ناموفق بود.");
        }
      }
    });
  } catch {
    console.error("راه‌اندازی بات ناموفق بود. تنظیمات تلگرام و پایگاه داده را بررسی کن.");
    process.exitCode = 1;
  } finally {
    stop.abort();
    await loop;
    await pool.end();
  }
}
