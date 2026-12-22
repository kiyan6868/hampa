import type { Context } from "grammy";
import { InlineKeyboard } from "./keyboards.ts";
import { Domain, get, rows } from "./domain.ts";
import type { Request, Session } from "./domain.ts";
import type { Participant } from "./participants.ts";
import { eligibleForAttendance } from "./outcomes.ts";
import { button } from "./organizer-ui.ts";

export async function outcomeMenu(ctx: Context, domain: Domain, actor: Participant, id: string) {
  const keys = new InlineKeyboard();
  const s = await get<Session>(domain.pool, "sessions", id);
  if (!actor.organizer || !s || s.owner !== actor.id || s.end > domain.clock()) {
    return ctx.reply("ثبت نتیجه در دسترس نیست.", { reply_markup: keys.text("سانس‌های من", "sessions") });
  }
  if (s.decision !== "cancelled") await button(domain, keys, actor, "بازی برگزار شد", "outcome", id, "held");
  await button(domain, keys, actor, "بازی برگزار نشد", "outcome", id, "not-held");
  if (s.outcome === "held") {
    const requests = (await rows<Request>(domain.pool, "requests")).filter((r) => r.session === id && eligibleForAttendance(r, s));
    for (const r of requests) {
      await button(domain, keys, actor, `${r.name} · حاضر`, "attendance", r.id, "present");
      await button(domain, keys, actor, `${r.name} · غایب`, "attendance", r.id, "absent");
    }
  }
  keys.text("سانس‌های من", "sessions");
  const state = s.outcome === "held" ? "برگزار شد" : s.outcome === "not-held" ? "برگزار نشد" : "نامشخص";
  return ctx.reply(`نتیجهٔ ثبت‌شده: ${state}. فقط وقتی از حضور یا غیبت مطمئنی، یکی رو ثبت کن.`, { reply_markup: keys });
}
