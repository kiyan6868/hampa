import { randomUUID } from "node:crypto";
import { InlineKeyboard, mainKeyboard } from "./keyboards.ts";
import type { Context } from "grammy";
import { Domain, get, hour, rows, save, settings } from "./domain.ts";
import type { Session, SessionInput } from "./domain.ts";
import type { Participant } from "./participants.ts";

export interface Draft {
  id: string; mode: "session" | "search" | "edit"; step: number; data: Record<string, string | number | null>;
  session?: string; version?: number; flow?: string; correcting?: boolean;
}
export interface Control { id: string; actor: string; name: string; value?: string; extra?: string }
export const dateFormat = new Intl.DateTimeFormat("fa-IR", {
  timeZone: "Asia/Tehran", dateStyle: "medium", timeStyle: "short"
});
const tehran = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit"
});
export function tehranDate(time: number) { return tehran.format(time); }
export function tehranTime(day: string, time: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return NaN;
  const timestamp = Date.parse(`${day}T${time}:00+03:30`);
  return Number.isFinite(timestamp) && tehranDate(timestamp) === day ? timestamp : NaN;
}
export function latin(value: string) {
  return value.replace(/[۰-۹٠-٩]/g, (c) => String("۰۱۲۳۴۵۶۷۸۹".includes(c) ? c.charCodeAt(0) - 1776 : c.charCodeAt(0) - 1632));
}

export async function button(domain: Domain, keys: InlineKeyboard, actor: Participant, label: string,
  name: string, value?: string, extra?: string, icon?: string) {
  const control: Control = { id: randomUUID(), actor: actor.id, name, value, extra };
  await save(domain.pool, "bot_controls", control);
  keys.action(label, control.id, name, icon).row();
}

const steps = ["day", "time", "minutes", "neighborhood", "address", "directions", "level", "style",
  "fee", "conditions", "free", "cutoffMinutes", "conditional", "quorum", "decisionMinutes"] as const;
const correctionSteps: Record<keyof SessionInput, typeof steps[number]> = {
  start: "day", end: "minutes", cutoff: "cutoffMinutes", decisionDue: "decisionMinutes",
  quorum: "quorum", neighborhood: "neighborhood", address: "address", directions: "directions",
  level: "level", style: "style", fee: "fee", conditions: "conditions", free: "free"
};
const numberLabels = {
  minutes: "مدت بازی", fee: "دنگ به تومان", free: "تعداد جای خالی",
  cutoffMinutes: "دقیقه‌های مانده تا شروع برای بستن پذیرش", quorum: "تعداد کل نفرات لازم",
  decisionMinutes: "دقیقه‌های مانده تا شروع برای تصمیم برگزاری"
};
const prompts = [
  "اول بگو بازی چه روزیه؟",
  "خب ساعت شروع بازی کیه؟ اگر توی گزینه ها نمیبینی بنویس ( ۱۸:۳۰ )", "مدت بازی چند دقیقه‌ست؟", "محلهٔ بازی کجاست؟",
  "نشانی دقیق محل بازی رو بنویس.", "بازیکن چطور گروه رو در محل پیدا کنه؟ مثلاً «کنار ورودی زمین ۲».",
  "سطح آمادگی لازم چیه؟", "سبک بازی رو انتخاب کن.", "دنگ هر نفر چند تومنه؟ (فقط عدد بنویس اونم به تومان)", "اگر شرط دیگه‌ای هست کوتاه بنویس.",
  "چند تا جای خالی دارین؟ (اگر توی گزینه ها نمیبینی فقط عددش و بنویس)",
  "پذیرش چند دقیقه قبل از شروع بسته بشه؟ (اگر توی گزینه ها نیست عددش و بنویس)", "برگزاری بازی قطعی‌ست یا به حد نصاب بستگی داره؟",
  "برای برگزاری در مجموع چند نفر لازمه؟ (اگر توی گزینه ها نیست عددش و بنویس)",
  "چند دقیقه قبل از بازی باید دربارهٔ برگزاری تصمیم بگیری؟ (اگر توی گزینه ها نیست عددش و بنویس)"
];

export async function showDraft(ctx: Context, domain: Domain, actor: Participant, draft: Draft, entry = false) {
  const config = await settings(domain.pool);
  if (!config) return ctx.reply("محدوده و شرایط پایلوت هنوز تنظیم نشده. از تیم پایلوت پیگیری کن.", {
    reply_markup: mainKeyboard()
  });
  const keys = new InlineKeyboard();
  const dayOptions = Array.from({ length: 7 }, (_, index) => {
    const time = domain.clock() + 24 * hour * index;
    return [new Intl.DateTimeFormat("fa-IR", { weekday: "long", day: "numeric", month: "long",
      timeZone: "Asia/Tehran" }).format(time), tehranDate(time)];
  });
  const field = steps[draft.step];
  const choices: Record<string, string[][]> = {
    day: dayOptions, time: ["16:00", "18:00", "20:00", "22:00"].map((s) => [s, s]),
    minutes: ["60", "90", "120"].map((s) => [s, s]),
    neighborhood: config.neighborhoods.map((s) => [s, s]),
    level: config.levels.map((s) => [s, s]), style: [["تفریحی", "تفریحی"], ["رقابتی", "رقابتی"]],
    fee: [["رایگان", "0"]], conditions: [["شرط دیگری نداریم", ""]],
    free: ["1", "2", "3", "4", "5"].map((s) => [s, s]), cutoffMinutes: ["0", "30", "60"].map((s) => [s, s]),
    conditional: [["قطعی", "no"], ["مشروط", "yes"]], quorum: ["6", "8", "10", "12"].map((s) => [s, s]),
    decisionMinutes: ["30", "60", "120"].map((s) => [s, s])
  };
  const icons = ["📅", "🕒", "⏱️", "📍", "📍", "🧭", "🎯", "⚽", "💰", "📝", "👥", "⏳", "📣", "👥", "⏳"];
  for (const [label, value] of choices[field] ?? []) {
    await button(domain, keys, actor, label, "draft", value, `${draft.flow}:${draft.step}`, icons[draft.step]);
  }
  keys.text("لغو و بازگشت", "discard");
  if (entry) {
    await ctx.reply("برای اینکه آدم مناسب رو بتونم بهت معرفی کنم باید سانسی که بازی برگزار میشه رو ثبت کنی.", {
      reply_markup: mainKeyboard()
    });
  }
  return ctx.reply(prompts[draft.step], { reply_markup: keys });
}

export async function sessionMenu(ctx: Context, domain: Domain, actor: Participant) {
  const keys = new InlineKeyboard().text("ثبت سانس", actor.organizer ? "new-session" : "organize").row();
  const all = (await rows<Session>(domain.pool, "sessions")).filter((s) => s.owner === actor.id);
  for (const s of all.sort((a,b) => b.start - a.start)) {
    await button(domain, keys, actor, `${s.neighborhood} · ${dateFormat.format(s.start)}`, "manage", s.id);
  }
  await ctx.reply(all.length ? "سانس‌هات رو اینجا می‌بینی." : "هنوز سانسی ثبت نکردی.", { reply_markup: keys });
}

const decisionNames = { conditional: "مشروط به حد نصاب", confirmed: "قطعی", unconfirmed: "برگزاری تأیید نشده", cancelled: "لغوشده" };
export function sessionCard(s: Session) {
  const fee = s.fee ? `${s.fee.toLocaleString("fa-IR")} تومان` : "رایگان";
  return [`${dateFormat.format(s.start)} تا ${dateFormat.format(s.end)}`, `${s.neighborhood} · ${s.address}`,
    `محل قرار: ${s.directions}`, `سطح: ${s.level} · سبک: ${s.style}`, `دنگ: ${fee}`,
    ...(s.conditions ? [`شرط ورود: ${s.conditions}`] : []), `برگزاری: ${decisionNames[s.decision]}`].join("\n");
}

export async function manage(ctx: Context, domain: Domain, actor: Participant, id: string) {
  await domain.tick();
  const s = await get<Session>(domain.pool, "sessions", id);
  if (!s || s.owner !== actor.id || !actor.organizer) return ctx.reply("این سانس در دسترس نیست.", {
    reply_markup: mainKeyboard()
  });
  const keys = new InlineKeyboard();
  if (domain.clock() < s.start && s.decision !== "cancelled") {
    await button(domain, keys, actor, "یک جا اضافه شد", "capacity", id, "1");
    await button(domain, keys, actor, "یک جا پر شد", "capacity", id, "-1");
    if (domain.clock() < s.cutoff) {
      await button(domain, keys, actor, s.admission === "open" ? "بستن پذیرش" : "باز کردن پذیرش",
        "admission", id, s.admission === "open" ? "no" : "yes");
    }
    if (s.decision !== "confirmed") await button(domain, keys, actor, "قطعی کردن بازی", "decide", id, "yes");
    await button(domain, keys, actor, "لغو بازی", "decide", id, "no");
    await button(domain, keys, actor, "ویرایش سانس", "edit", id);
    await button(domain, keys, actor, "درخواست‌ها", "requests", id);
  } else if (domain.clock() >= s.end && s.decision !== "cancelled") {
    await button(domain, keys, actor, "ثبت نتیجه و حضور", "outcomes", id);
  }
  keys.text("سانس‌های من", "sessions");
  const acceptance = s.decision === "cancelled" || domain.clock() >= s.cutoff ? "پایان یافته"
    : s.admission === "paused" ? "متوقف تا تصمیم برگزاری" : s.admission === "closed" ? "بسته"
    : s.free ? "باز" : "ظرفیت تکمیل شد";
  await ctx.reply(`${sessionCard(s)}\nجای خالی: ${s.free.toLocaleString("fa-IR")} · پذیرش: ${acceptance}`, { reply_markup: keys });
}

export async function advanceDraft(ctx: Context, domain: Domain, actor: Participant, draft: Draft, raw: string) {
  const field = steps[draft.step];
  const value = latin(raw.trim());
  const config = await settings(domain.pool);
  if (!actor.organizer || !field) return;
  if (!config) return showDraft(ctx, domain, actor, draft);
  let issue: string | undefined;
  if (Object.hasOwn(numberLabels, field)) {
    if (!/^\d{1,10}$/.test(value)) {
      issue = `برای «${numberLabels[field as keyof typeof numberLabels]}» فقط عدد صحیح نامنفی با حداکثر ۱۰ رقم بنویس.`;
    }
  } else if (field === "time" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    issue = "ساعت شروع رو به صورت ساعت و دقیقه بنویس، مثلاً ۱۸:۳۰.";
  } else if (field === "day" && !Number.isFinite(tehranTime(value, "00:00"))) {
    issue = "تاریخ بازی معتبر نیست. یکی از روزهای پیشنهادی رو انتخاب کن.";
  } else if (field === "level" && !config.levels.includes(raw)) {
    issue = "این سطح توی گزینه‌های فعلی بات نیست. یکی از سطح‌های پیشنهادی رو انتخاب کن.";
  } else if (field === "neighborhood" && !config.neighborhoods.includes(raw)) {
    issue = "این محله توی محدودهٔ فعلی بات نیست. یکی از محله‌های پیشنهادی رو انتخاب کن.";
  } else if (field === "conditional" && value !== "yes" && value !== "no") {
    issue = "وضعیت برگزاری رو با یکی از دکمه‌های «قطعی» یا «مشروط» انتخاب کن.";
  } else if (["address", "directions", "style", "conditions"].includes(field)) {
    const max = field === "directions" ? 160 : field === "style" ? 60 : 240;
    if (!value && field !== "conditions") issue = `پاسخ سؤال «${prompts[draft.step]}» خالیه. یه پاسخ وارد کن.`;
    if (value.length > max) issue = `این پاسخ بیشتر از ${max.toLocaleString("fa-IR")} نویسه‌ست. کوتاه‌ترش کن.`;
  }
  if (issue) { await ctx.reply(issue); return showDraft(ctx, domain, actor, draft); }
  draft.data[field] = value;
  const complete = draft.correcting ? field !== "day"
    : (field === "conditional" && value === "no") || draft.step === steps.length - 1;
  if (!complete) {
    draft.step++;
    await save(domain.pool, "drafts", draft);
    return showDraft(ctx, domain, actor, draft);
  }
  const d = draft.data;
  const start = tehranTime(String(d.day), String(d.time));
  const input: SessionInput = {
    start, end: start + Number(d.minutes) * 60_000,
    cutoff: start - Number(d.cutoffMinutes) * 60_000,
    decisionDue: d.conditional === "yes" ? start - Number(d.decisionMinutes) * 60_000 : null,
    quorum: d.conditional === "yes" ? Number(d.quorum) : null,
    neighborhood: String(d.neighborhood), address: String(d.address), directions: String(d.directions),
    level: String(d.level), style: String(d.style), fee: Number(d.fee), conditions: String(d.conditions), free: Number(d.free)
  };
  const result = await domain.create(actor, `update:${ctx.update.update_id}`, input);
  if (result.value.field) {
    draft.step = steps.indexOf(correctionSteps[result.value.field]);
    draft.correcting = true;
    draft.flow = randomUUID();
    await save(domain.pool, "drafts", draft);
    await ctx.reply(result.value.message);
    return showDraft(ctx, domain, actor, draft);
  }
  await domain.pool.query("DELETE FROM drafts WHERE id=$1", [actor.id]);
  await ctx.reply(result.value.message, { reply_markup: new InlineKeyboard().text("سانس‌های من", "sessions") });
  if (result.value.id) return manage(ctx, domain, actor, result.value.id);
}
