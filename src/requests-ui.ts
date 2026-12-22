import { InlineKeyboard, mainKeyboard } from "./keyboards.ts";
import type { Context } from "grammy";
import { Domain, get, rows, save } from "./domain.ts";
import type { Request, Session, SessionInput } from "./domain.ts";
import type { Participant } from "./participants.ts";
import { button, dateFormat, latin, sessionCard, tehranTime } from "./organizer-ui.ts";
import type { Draft } from "./organizer-ui.ts";
import { Requests } from "./requests.ts";

export async function requestCard(ctx: Context, domain: Domain, actor: Participant, id: string, asOrganizer = false) {
  await domain.tick();
  const r = await get<Request>(domain.pool, "requests", id);
  const s = r && await get<Session>(domain.pool, "sessions", r.session);
  const keys = new InlineKeyboard();
  if (!r || !s || (asOrganizer ? !(actor.organizer && s.owner === actor.id) : r.player !== actor.id)) {
    return ctx.reply("این درخواست در دسترس نیست.", { reply_markup: mainKeyboard() });
  }
  const state = r.status === "waiting" ? `در انتظار پاسخ تا ${dateFormat.format(r.validUntil)}`
    : r.status === "held" ? `شرایط تغییر کرده. مهلت پذیرش دوباره: ${dateFormat.format(r.validUntil)}`
    : r.status === "confirmed" ? "جای بازیکن تأیید شده." : r.reason ?? "درخواست پایان یافته.";
  const player = !asOrganizer;
  if (player && r.status === "held") await button(domain, keys, actor, "شرایط تازه رو می‌پذیرم", "reconfirm", id, String(r.version));
  if (player && r.status !== "ended" && s.start > domain.clock()) {
    await button(domain, keys, actor, r.status === "waiting" ? "پس گرفتن درخواست" : "انصراف", "leave", id, String(r.version));
  }
  if (!player && r.status === "waiting") {
    await button(domain, keys, actor, "تأیید درخواست", "approve", id);
    await button(domain, keys, actor, "رد درخواست", "reject", id);
  }
  if (player && r.status === "ended" && r.search && s.start > domain.clock()) {
    await button(domain, keys, actor, "دیدن وضعیت سانس", "option", s.id, r.search);
  }
  if (player && r.attendance === "present") {
    await button(domain, keys, actor, "گروه برام مناسب بود", "feedback", id, "yes");
    await button(domain, keys, actor, "گروه برام مناسب نبود", "feedback", id, "no");
  }
  keys.text(player ? "درخواست‌های من" : "سانس‌های من", player ? "my-requests" : "sessions").row()
    .text("جست‌وجو", "search");
  let details = player ? "" : `\nبازیکن: ${r.name}\nسطح خوداظهاری: ${r.level}\nسبک و دنگ پذیرفته شده و شروط خوانده شده‌اند.`;
  let contactUrl: string | undefined;
  if (asOrganizer && r.status === "confirmed" && r.version === s.version) {
    const contact = (await domain.pool.query<Pick<Participant, "telegram_id">>(
      "SELECT telegram_id FROM participants WHERE id=$1", [r.player])).rows[0];
    if (contact) {
      const profile = await ctx.api.getChat(Number(contact.telegram_id)).catch(() => undefined);
      if (profile?.type === "private") {
        if (profile.username) {
          details += `\nآیدی تلگرام: @${profile.username}`;
          contactUrl = `https://t.me/${profile.username}`;
        } else if (!profile.has_private_forwards) {
          contactUrl = `tg://user?id=${contact.telegram_id}`;
        } else {
          details += "\nبازیکن آیدی عمومی نداره و تنظیمات حریم خصوصی تلگرام اجازهٔ نمایش لینک پروفایلش رو نمی‌ده.";
        }
      } else {
        details += "\nراه ارتباط تلگرامی فعلاً در دسترس نیست. بعداً کارت درخواست رو دوباره باز کن.";
      }
    }
  }
  if (contactUrl) keys.row().url("💬 ارتباط با بازیکن", contactUrl);
  return ctx.reply(`${state}\n${sessionCard(s)}${details}`, {
    reply_markup: keys, ...(contactUrl && { protect_content: true })
  });
}

export async function requestList(ctx: Context, domain: Domain, actor: Participant, sessionId?: string) {
  await domain.tick();
  const keys = new InlineKeyboard();
  const selected = sessionId ? await get<Session>(domain.pool, "sessions", sessionId) : undefined;
  if (sessionId && (!actor.organizer || selected?.owner !== actor.id)) {
    return ctx.reply("دسترسی نداری.", { reply_markup: mainKeyboard() });
  }
  const list = (await rows<Request>(domain.pool, "requests")).filter((r) =>
    sessionId ? r.session === sessionId : r.player === actor.id);
  for (const r of list.sort((a, b) => b.created - a.created)) {
    const s = selected ?? await get<Session>(domain.pool, "sessions", r.session);
    if (s) await button(domain, keys, actor, sessionId ? r.name : `${s.neighborhood} · ${dateFormat.format(s.start)}`,
      sessionId ? "staff-request" : "request-card", r.id);
  }
  keys.text("جست‌وجو", "search");
  return ctx.reply(list.length ? "درخواست مورد نظر رو انتخاب کن." : "درخواستی برای نمایش نیست.", { reply_markup: keys });
}

const fields = {
  start: "زمان شروع (YYYY-MM-DD HH:mm)", address: "نشانی", directions: "راهنمای پیدا کردن گروه",
  level: "سطح آمادگی", style: "سبک", fee: "دنگ", conditions: "سایر شروط"
} as const;
type EditField = keyof typeof fields;

export async function editFields(ctx: Context, domain: Domain, actor: Participant, id: string) {
  const s = await get<Session>(domain.pool, "sessions", id);
  const keys = new InlineKeyboard();
  if (actor.organizer && s?.owner === actor.id) {
    for (const [field, title] of Object.entries(fields)) await button(domain, keys, actor, title, "edit-field", id, field);
  }
  keys.text("سانس‌های من", "sessions");
  await ctx.reply("بخش موردنظر برای ویرایش رو انتخاب کن.", { reply_markup: keys });
}

export async function editPrompt(ctx: Context, domain: Domain, actor: Participant, id: string, field: string) {
  const s = await get<Session>(domain.pool, "sessions", id);
  if (!s || s.owner !== actor.id || !actor.organizer || !Object.hasOwn(fields, field)) return;
  const draft: Draft = { id: actor.id, mode: "edit", step: 0, data: { field }, session: id, version: s.version };
  await save(domain.pool, "drafts", draft);
  return ctx.reply(`مقدار تازهٔ «${fields[field as EditField]}» رو بنویس.`, {
    reply_markup: new InlineKeyboard().text("لغو و بازگشت", "discard")
  });
}

export async function editSave(ctx: Context, domain: Domain, actor: Participant, draft: Draft, raw: string) {
  const field = String(draft.data.field);
  if (!draft.session || draft.version === undefined || !Object.hasOwn(fields, field)) return;
  const trimmed = raw.trim();
  let value: string | number = trimmed;
  if (field === "fee") {
    const fee = latin(trimmed);
    value = /^\d+$/.test(fee) ? Number(fee) : NaN;
  }
  if (field === "start") {
    const match = /^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})$/.exec(latin(trimmed));
    value = match ? tehranTime(match[1], match[2]) : NaN;
  }
  const changes: Partial<SessionInput> = { [field]: value };
  const result = await new Requests(domain).edit(actor, `edit:${ctx.update.update_id}`, draft.session, draft.version, changes);
  if (!result.value.ok && result.value.field === field) {
    return ctx.reply(`${result.value.message}\nمقدار تازهٔ «${fields[field as EditField]}» رو بنویس.`, {
      reply_markup: new InlineKeyboard().text("لغو و بازگشت", "discard")
    });
  }
  await domain.pool.query("DELETE FROM drafts WHERE id=$1", [actor.id]);
  const keys = new InlineKeyboard();
  await button(domain, keys, actor, "دیدن سانس", "manage", draft.session);
  await ctx.reply(result.value.message, { reply_markup: keys });
}
