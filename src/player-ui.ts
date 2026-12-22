import type { Context } from "grammy";
import { InlineKeyboard, mainKeyboard } from "./keyboards.ts";
import { get, isAthleteRequestable, rows, save, settings } from "./domain.ts";
import type { Domain, Session } from "./domain.ts";
import type { Participant } from "./participants.ts";
import { button, dateFormat, latin, sessionCard, tehranDate, tehranTime } from "./organizer-ui.ts";
import type { Draft } from "./organizer-ui.ts";
import { Discovery, matches, resolveNeighborhood } from "./search.ts";
import type { Search } from "./search.ts";

export async function searchDraft(ctx: Context, domain: Domain, actor: Participant, draft: Draft, entry = false) {
  const config = await settings(domain.pool);
  if (!config) return ctx.reply("پایلوت هنوز آماده نیست. بعداً دوباره بررسی کن.", {
    reply_markup: mainKeyboard()
  });
  const keys = new InlineKeyboard();
  const days = Array.from({ length: 7 }, (_, i) => {
    const t = domain.clock() + i * 86_400_000;
    return [new Intl.DateTimeFormat("fa-IR", { weekday: "long", day: "numeric", month: "long",
      timeZone: "Asia/Tehran" }).format(t), tehranDate(t)];
  });
  const options = [days, [["ظهر تا عصر", "12:00-18:00"], ["عصر تا شب", "18:00-23:59"]],
    config.neighborhoods.slice(0, 3).map((x) => [x, x]), config.levels.map((x) => [x, x])][draft.step];
  const icons = ["📅", "🕒", "📍", "🎯"];
  for (const [label, value] of options) {
    await button(domain, keys, actor, label, "search-draft", value, `${draft.flow}:${draft.step}`, icons[draft.step]);
  }
  if (draft.step === 0) {
    const active = (await rows<Search>(domain.pool, "searches")).filter((s) => s.player === actor.id && s.alert && s.to > domain.clock());
    for (const s of active) await button(domain, keys, actor, `لغو اعلان ${s.neighborhood} · ${dateFormat.format(s.from)}`, "unsubscribe", s.id);
  }
  keys.text("بازگشت", "discard");
  if (entry) {
    await ctx.reply("خب حالا چند تا سوال میپرسم ازت تا گروه مناسبت و بهت معرفی کنم.", { reply_markup: mainKeyboard() });
  }
  return ctx.reply(["بگو چه روزی برات مناسبه؟", "چه ساعتی؟ می‌تونی مثل ۱۸:۰۰-۲۱:۰۰ هم بنویسی.",
    "محله ترجیحیت کجاست؟ (اگر محله ات رو توی گزینه ها نمیبینی بنویس)", "بازیت در چه سطحیه؟"][draft.step], { reply_markup: keys });
}

export async function listOptions(ctx: Context, domain: Domain, actor: Participant, id: string, count: number, key: string) {
  const result = (await new Discovery(domain).options(actor, id, count, key)).value;
  const nav = new InlineKeyboard();
  if ("more" in result && result.more) await button(domain, nav, actor, "گزینهٔ بعدی", "next", id);
  if (result.ok && (!("more" in result) || !result.more)) await button(domain, nav, actor, "اگر جا باز شد خبرم کن", "subscribe", id);
  nav.text("تغییر جست‌وجو", "search");
  const sessions = "sessions" in result ? result.sessions ?? [] : [];
  if (sessions.length) {
    for (const s of sessions) await showOption(ctx, domain, actor, s, id);
    await ctx.reply("اگر این گزینه‌ها مناسب نیستند، می‌تونی جست‌وجو رو ادامه بدی.", { reply_markup: nav });
  } else await ctx.reply(result.ok ? "فعلاً گزینهٔ دیگری با این شرایط نداریم." : result.message, { reply_markup: nav });
}

export async function showOption(ctx: Context, domain: Domain, actor: Participant, session: Session, searchId: string) {
  const s = await get<Session>(domain.pool, "sessions", session.id);
  const search = await get<Search>(domain.pool, "searches", searchId);
  const keys = new InlineKeyboard();
  if (!s || !search || search.player !== actor.id || !matches(s, search, domain.clock())) {
    keys.text("تغییر جست‌وجو", "search");
    return ctx.reply("این بازی دیگه با شرایط جست‌وجو قابل‌پیوستن نیست.", { reply_markup: keys });
  }
  if (isAthleteRequestable(s, domain.clock())) {
    await button(domain, keys, actor, "شرایط و دنگ رو می‌پذیرم؛ درخواست بده", "apply", s.id, `${searchId}:${s.version}`);
  }
  keys.text("تغییر جست‌وجو", "search");
  return ctx.reply(`${sessionCard(s)}\n\nاگه درخواستت تأیید بشه، سرپرست برای هماهنگی آیدی یا لینک پروفایل تلگرامت رو می‌بینه.`, { reply_markup: keys });
}

export async function advanceSearch(ctx: Context, domain: Domain, actor: Participant, draft: Draft, raw: string) {
  const config = await settings(domain.pool);
  if (!config) return searchDraft(ctx, domain, actor, draft);
  const value = latin(raw.trim());
  const parts = value.split("-");
  const neighborhood = draft.step === 2 ? resolveNeighborhood(raw, config.neighborhoods) : undefined;
  if (draft.step === 2 && !neighborhood) {
    await ctx.reply("این محله رو توی محدودهٔ فعلی هم پا پیدا نکردم. اسمش رو دوباره بنویس یا یکی از گزینه‌ها رو انتخاب کن.");
    return searchDraft(ctx, domain, actor, draft);
  }
  const valid = [
    /^\d{4}-\d{2}-\d{2}$/.test(value),
    parts.length === 2 && parts.every((s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s)) && parts[0] < parts[1],
    Boolean(neighborhood),
    config.levels.includes(raw)
  ][draft.step];
  if (!valid) { await ctx.reply("این انتخاب معتبر نیست. دوباره انتخاب کن."); return searchDraft(ctx, domain, actor, draft); }
  draft.data[String(draft.step)] = neighborhood ?? (draft.step < 2 ? value : raw);
  if (draft.step < 3) {
    draft.step++;
    await save(domain.pool, "drafts", draft);
    return searchDraft(ctx, domain, actor, draft);
  }
  const [from, to] = String(draft.data["1"]).split("-");
  const result = await new Discovery(domain).start(actor, `search-update:${ctx.update.update_id}`, {
    from: tehranTime(String(draft.data["0"]), from), to: tehranTime(String(draft.data["0"]), to),
    neighborhood: String(draft.data["2"]), level: raw
  });
  await domain.pool.query("DELETE FROM drafts WHERE id=$1", [actor.id]);
  if (result.value.id) return listOptions(ctx, domain, actor, result.value.id, 3, `first:${result.value.id}`);
  return ctx.reply(result.value.message, { reply_markup: new InlineKeyboard().text("تغییر جست‌وجو", "search") });
}
