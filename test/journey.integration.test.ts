import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import test from "node:test";
import { createBot } from "../src/bot.ts";
import { Domain, get, hour } from "../src/domain.ts";
import type { Request, Session } from "../src/domain.ts";
import { migrate } from "../src/db.ts";
import { testPool } from "./isolation.ts";
import { activateOrganizer, register } from "../src/participants.ts";
import { Requests } from "../src/requests.ts";
import { Discovery } from "../src/search.ts";
import { Worker } from "../src/worker.ts";
import { notify } from "../src/actions.ts";

interface Message {
  text: string;
  chat_id: number;
  protect_content?: boolean;
  reply_markup?: { inline_keyboard?: { text: string; callback_data?: string; url?: string }[][]; keyboard?: { text: string }[][] };
}
const visibleLabel = (label: string) => label.replace(/^\p{Extended_Pictographic}\uFE0F?\s+/u, "");

test("mock Telegram through both roles, owned controls, applying, card, stale actions and attendance",
  { skip: !process.env.TEST_DATABASE_URL }, async () => {
    const pool = await testPool();
    await migrate(pool);
    await pool.query(`INSERT INTO pilot_config VALUES (true,'فوتسال','تهران',ARRAY['ونک','یوسف‌آباد','فاطمی','گیشا'],ARRAY['مبتدی','متوسط']) ON CONFLICT DO NOTHING`);
    const leader = randomInt(100_000_000, 999_999_999);
    const player = randomInt(100_000_000, 999_999_999);
    const organizer = await register(pool, String(leader), "سرپرست نمونه");
    assert.equal(organizer.organizer, false);
    let now = Date.UTC(2042, 1, 12, 8) + randomInt(10000) * 86_400_000;
    const domain = new Domain(pool, () => now);
    const start = now + 6.5 * hour;
    const api = createBot("123:mock", (id, name) => register(pool, id, name), domain);
    const messages: Message[] = [];
    let profile: { username?: string; has_private_forwards?: true } = { username: "test_player" };
    let profileLookups = 0;
    api.api.config.use(async (_previous, method, payload) => {
      if (method === "sendMessage") messages.push(payload as unknown as Message);
      if (method === "getChat") {
        profileLookups++;
        assert.deepEqual(payload, { chat_id: player });
        return { ok: true, result: { id: player, type: "private", ...profile } } as never;
      }
      return { ok: true, result: method === "getMe"
        ? { id: 123, is_bot: true, first_name: "هم‌پا", username: "hampa_test_bot" }
        : {} } as never;
    });
    let update = randomInt(10_000_000, 999_000_000);
    const user = (id: number) => ({ id, is_bot: false as const, first_name: id === leader ? "سرپرست نمونه" : "بازیکن نمونه" });
    const chat = (id: number) => ({ id, first_name: user(id).first_name, type: "private" as const });
    const click = async (id: number, data: string) => api.handleUpdate({
      update_id: ++update, callback_query: { id: String(update), from: user(id), chat_instance: String(id), data,
        message: { message_id: update, chat: chat(id), date: 0, text: "پیام آزمایشی" } }
    });
    const findButton = (id: number, label: RegExp, since = 0) => {
      const item = messages.slice(since).filter((m) => m.chat_id === id).flatMap((m) => m.reply_markup?.inline_keyboard?.flat() ?? [])
        .find((b) => label.test(visibleLabel(b.text)));
      assert.ok(item?.callback_data, `No callback button for ${label}`);
      return item.callback_data;
    };
    const findMenuButton = (id: number, label: RegExp) => {
      const item = messages.filter((m) => m.chat_id === id).flatMap((m) => m.reply_markup?.keyboard?.flat() ?? [])
        .find((button) => label.test(visibleLabel(button.text)));
      assert.ok(item, `No menu button for ${label}`);
      return item.text;
    };
    const command = async (id: number, text = "/start") => api.handleUpdate({
      update_id: ++update,
      message: { message_id: update, date: 0, chat: chat(id), from: user(id),
        text, entities: [{ offset: 0, length: text.length, type: "bot_command" }] }
    });
    const type = async (id: number, text: string) => api.handleUpdate({
      update_id: ++update,
      message: { message_id: update, date: 0, chat: chat(id), from: user(id), text }
    });
    try {
      await api.init();
      await command(player);
      await command(leader);
      assert.throws(() => findButton(player, /^درخواست‌های من$/));
      assert.throws(() => findButton(player, /^سانس‌های من$/));
      await click(leader, findButton(leader, /^گروه دارم و دنبال آدم هم فاز میگردم$/));
      const firstSessionQuestion = "اول بگو بازی چه روزیه؟";
      assert.equal(messages.at(-1)?.text, firstSessionQuestion);
      await command(leader, "/menu");
      await type(leader, findMenuButton(leader, /^افزودن سانس$/));
      assert.equal(messages.at(-1)?.text, firstSessionQuestion);
      const organizerDay = messages.at(-1)?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data;
      assert.ok(organizerDay);
      await click(leader, organizerDay);
      assert.equal(messages.at(-1)?.text, "خب ساعت شروع بازی کیه؟ اگر توی گزینه ها نمیبینی بنویس ( ۱۸:۳۰ )");
      await type(leader, "۲۵:۰۰");
      assert.match(messages.at(-2)?.text ?? "", /ساعت شروع رو به صورت ساعت و دقیقه/);
      await type(leader, "۰۸:۰۰");
      await type(leader, "۶۰");
      await click(leader, findButton(leader, /^ونک$/));
      await type(leader, "سالن نمونهٔ تست پرسش‌ها");
      await type(leader, "دم ورودی سالن");
      await click(leader, findButton(leader, /^مبتدی$/));
      await click(leader, findButton(leader, /^تفریحی$/));
      assert.equal(messages.at(-1)?.text, "دنگ هر نفر چند تومنه؟ (فقط عدد بنویس اونم به تومان)");
      await type(leader, "۵۰۰۰۰");
      await click(leader, findButton(leader, /^شرط دیگری نداریم$/));
      assert.equal(messages.at(-1)?.text, "چند تا جای خالی دارین؟ (اگر توی گزینه ها نمیبینی فقط عددش و بنویس)");
      await type(leader, "۶");
      assert.equal(messages.at(-1)?.text, "پذیرش چند دقیقه قبل از شروع بسته بشه؟ (اگر توی گزینه ها نیست عددش و بنویس)");
      await type(leader, "۵۰۰");
      await click(leader, findButton(leader, /^مشروط$/));
      assert.equal(messages.at(-1)?.text, "برای برگزاری در مجموع چند نفر لازمه؟ (اگر توی گزینه ها نیست عددش و بنویس)");
      await type(leader, "۱۱");
      assert.equal(messages.at(-1)?.text, "چند دقیقه قبل از بازی باید دربارهٔ برگزاری تصمیم بگیری؟ (اگر توی گزینه ها نیست عددش و بنویس)");
      await type(leader, "۴۰");
      assert.match(messages.at(-2)?.text ?? "", /زمان شروع بازی گذشته/);
      assert.equal((await pool.query("SELECT id FROM sessions")).rowCount, 0);
      const retryDay = messages.at(-1)?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data;
      assert.ok(retryDay);
      await click(leader, retryDay);
      await type(leader, "۱۸:۳۰");
      assert.match(messages.at(-2)?.text ?? "", /مهلت پذیرش گذشته/);
      await type(leader, "۲۰");
      const other = (await pool.query<{ data: Session }>("SELECT data FROM sessions WHERE data->>'address'=$1",
        ["سالن نمونهٔ تست پرسش‌ها"])).rows[0].data;
      assert.equal(other.fee, 50_000);
      assert.equal(other.free, 6);
      assert.equal(other.quorum, 11);
      assert.equal(other.start - other.cutoff, 20 * 60_000);
      assert.equal(other.start - other.decisionDue!, 40 * 60_000);
      const fixed = await register(pool, organizer.telegram_id, "سرپرست نمونه");
      assert.equal(fixed.organizer, true);
      const sessionId = (await domain.create(fixed, randomUUID(), { start, end: start + hour, cutoff: start,
      free: 1, decisionDue: null, quorum: null, neighborhood: "گیشا", level: "مبتدی", style: "تفریحی",
        fee: 0, conditions: "کفش سالن", address: "آدرس آزمایشی", directions: "کنار زمین دو" })).value.id!;
      assert.ok(sessionId);
      await click(player, findButton(player, /^دنبال گروه مناسب میگردم$/));
      await command(player, "/menu");
      assert.ok(findMenuButton(player, /^درخواست‌های من$/));
      const startMenu = messages.length;
      await type(player, findMenuButton(player, /^شروع$/));
      assert.match(messages[startMenu].text, /^اول بگو دنبال گروه مناسب میگردی/);
      assert.ok(findButton(player, /^دنبال گروه مناسب میگردم$/, startMenu));
      await type(player, findMenuButton(player, /^سانس‌های من$/));
      assert.equal(messages.at(-1)?.text, "هنوز سانسی ثبت نکردی.");
      assert.ok(findButton(player, /^ثبت سانس$/));
      await click(player, findButton(player, /^دنبال گروه مناسب میگردم$/));
      assert.equal(messages.at(-2)?.text, "خب حالا چند تا سوال میپرسم ازت تا گروه مناسبت و بهت معرفی کنم.");
      assert.equal(messages.at(-1)?.text, "بگو چه روزی برات مناسبه؟");
      const day = messages.at(-1)?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data;
      assert.ok(day);
      await click(player, day);
      await click(player, findButton(player, /عصر تا شب/));
      assert.equal(messages.at(-1)?.text, "محله ترجیحیت کجاست؟ (اگر محله ات رو توی گزینه ها نمیبینی بنویس)");
      assert.throws(() => findButton(player, /^گیشا$/));
      await type(player, "محله ناشناس");
      assert.match(messages.at(-2)?.text ?? "", /محدودهٔ فعلی/);
      await type(player, "ميدان گيشا");
      assert.equal(messages.at(-1)?.text, "بازیت در چه سطحیه؟");
      await click(player, findButton(player, /^مبتدی$/));
      assert.throws(() => findButton(player, /این گزینه مناسبه/));
      assert.ok(messages.some((message) => message.chat_id === player && /آیدی یا لینک پروفایل/.test(message.text)));
      const submit = findButton(player, /درخواست بده/);
      await click(player, submit);
      await click(player, submit);
      assert.equal((await get<Session>(pool, "sessions", sessionId))?.free, 1);

      await command(leader, "/menu");
      const currentSessions = messages.length;
      await type(leader, findMenuButton(leader, /^سانس‌های من$/));
      const manage = findButton(leader, /^گیشا/, currentSessions);
      await click(player, manage);
      assert.ok(messages.at(-1)?.text.includes("دکمه در دسترس نیست"));
      const currentManagement = messages.length;
      await click(leader, manage);
      await click(leader, findButton(leader, /^درخواست‌ها$/, currentManagement));
      const staffCard = findButton(leader, /^بازیکن نمونه$/);
      const contactLink = () => messages.at(-1)?.reply_markup?.inline_keyboard?.flat().find((button) => button.url)?.url;
      await click(leader, staffCard);
      assert.equal(contactLink(), undefined);
      assert.equal(profileLookups, 0);
      const approve = findButton(leader, /تأیید درخواست/);
      await click(leader, approve);
      assert.match(messages.at(-1)?.text ?? "", /@test_player/);
      assert.equal(contactLink(), "https://t.me/test_player");
      assert.equal(messages.at(-1)?.protect_content, true);
      await click(player, staffCard);
      assert.equal(contactLink(), undefined);
      assert.equal(profileLookups, 1);
      profile = {};
      await click(leader, staffCard);
      assert.equal(contactLink(), `tg://user?id=${player}`);
      profile = { has_private_forwards: true };
      await click(leader, staffCard);
      assert.equal(contactLink(), undefined);
      assert.match(messages.at(-1)?.text ?? "", /حریم خصوصی تلگرام/);
      await click(leader, approve);
      assert.equal((await get<Session>(pool, "sessions", sessionId))?.free, 0);
      const request = (await pool.query<{ data: Request }>("SELECT data FROM requests WHERE session_id=$1", [sessionId])).rows[0].data;
      assert.equal(request.status, "confirmed");
      const card = findButton(player, /پیگیری درخواست/);
      await click(player, card);
      assert.equal(contactLink(), undefined);
      assert.match(messages.at(-1)?.text ?? "", /آدرس آزمایشی.*کنار زمین دو/s);
      assert.ok(findButton(player, /^انصراف$/));

      const edited = await new Requests(domain).edit(fixed, randomUUID(), sessionId, 1, { fee: 1000 });
      assert.equal(edited.value.ok, true);
      profile = { username: "test_player" };
      await click(leader, staffCard);
      assert.equal(contactLink(), undefined);
      await click(player, card);
      await click(player, findButton(player, /^شرایط تازه رو می‌پذیرم$/));
      await click(leader, staffCard);
      assert.equal(contactLink(), "https://t.me/test_player");

      now = start + hour;
      await click(leader, manage);
      await click(leader, findButton(leader, /ثبت نتیجه و حضور/));
      await click(leader, findButton(leader, /^بازی برگزار شد$/));
      await click(leader, findButton(leader, /بازیکن نمونه · حاضر/));
      assert.equal((await get<Request>(pool, "requests", request.id))?.attendance, "present");
      await click(player, card);
      await click(player, findButton(player, /گروه برام مناسب بود/));
      assert.equal(messages.some((message) => message.reply_markup?.inline_keyboard?.flat()
        .some((button) => button.callback_data === "home")), false);
      assert.equal((await get<Request>(pool, "requests", request.id))?.review, "مناسب بود");
    } finally { await pool.end(); }
  });

test("recovery preserves unknown delivery and expires previously accepted commitment once", {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const pool = await testPool();
  await migrate(pool);
  await pool.query(`INSERT INTO pilot_config VALUES (true,'فوتسال','تهران',ARRAY['ونک','یوسف‌آباد'],ARRAY['مبتدی','متوسط']) ON CONFLICT DO NOTHING`);
  const id = String(randomInt(100_000_000, 999_999_999));
  await register(pool, id, "سرپرست");
  await activateOrganizer(pool, id);
  const actor = await register(pool, id, "سرپرست");
  const player = await register(pool, String(randomInt(100_000_000, 999_999_999)), "بازیکن");
  const t = Date.UTC(2050, 1, 1) + randomInt(100_000) * 60_000;
  const start = t + 3 * hour;
  const old = new Domain(pool, () => t);
  try {
    const sid = (await old.create(actor, randomUUID(), { start, end: start + hour, cutoff: start,
      free: 1, decisionDue: t + hour, quorum: 10, neighborhood: "ونک", level: "مبتدی", style: "تفریحی",
      fee: 0, conditions: "", address: "نشانی", directions: "ورودی اصلی" })).value.id!;
    const search = (await new Discovery(old).start(player, randomUUID(),
      { from: start, to: start + hour, neighborhood: "ونک", level: "مبتدی" })).value.id!;
    const rid = (await new Requests(old).submit(player, randomUUID(), sid, search, 1)).value.id!;
    await new Requests(old).decide(actor, randomUUID(), rid, true);
    const link = randomUUID();
    const client = await pool.connect();
    try { await notify(client, link, player.id, "reminder", { session: sid, request: rid }, new Date(start)); }
    finally { client.release(); }
    await pool.query("UPDATE notifications SET status='sending' WHERE dedupe_key=$1", [link]);
    const restarted = new Domain(pool, () => start);
    const worker = new Worker(restarted, async () => {});
    await worker.recover();
    await restarted.tick();
    await restarted.tick();
    assert.equal((await pool.query("SELECT status FROM notifications WHERE dedupe_key=$1", [link])).rows[0].status, "unknown");
    assert.equal((await get<Request>(pool, "requests", rid))?.status, "ended");
    assert.equal((await get<Session>(pool, "sessions", sid))?.free, 1);
    assert.equal((await get<Session>(pool, "sessions", sid))?.outcome, undefined);
    assert.equal((await pool.query("SELECT 1 FROM notifications WHERE dedupe_key=$1", [`end:${rid}`])).rowCount, 1);
  } finally { await pool.end(); }
});
