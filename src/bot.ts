import { Bot } from "grammy";
import { InlineKeyboard, mainKeyboard, menuAction } from "./keyboards.ts";
import { randomUUID } from "node:crypto";
import type { Context } from "grammy";
import { Domain, get, save } from "./domain.ts";
import type { Control, Draft } from "./organizer-ui.ts";
import { advanceDraft, manage, sessionMenu, showDraft } from "./organizer-ui.ts";
import { advanceSearch, listOptions, searchDraft, showOption } from "./player-ui.ts";
import { editFields, editPrompt, editSave, requestCard, requestList } from "./requests-ui.ts";
import { Requests } from "./requests.ts";
import { button } from "./organizer-ui.ts";
import type { Session } from "./domain.ts";
import { Discovery } from "./search.ts";
import { Outcomes } from "./outcomes.ts";
import { outcomeMenu } from "./outcomes-ui.ts";
import type { Request } from "./domain.ts";
import { activateOrganizer } from "./participants.ts";
import type { Participant } from "./participants.ts";

export const welcomeIntro = [
  "⚽ سلام! دنبال گروه فوتسال می‌گردی یا برای بازی فوتسالت بازیکن می‌خوای؟",
  "",
  "👋 پس به هم پا خوش اومدی.",
  "",
  "اینجا قراره گروه مناسبت برای یه دست فوتسال جذاب رو پیدا کنی.",
  "",
  "برای پیدا کردن گروه یا ثبت سانس بازی هات، «شروع» رو بزن."
].join("\n");

export function createBot(token: string, identify?: (telegramId: string, name: string) => Promise<Participant>, domain?: Domain) {
  const bot = new Bot(token);
  const privateActor = async (ctx: Context) => {
    if (ctx.chat?.type !== "private" || !ctx.from || ctx.from.is_bot) return;
    return identify?.(String(ctx.from.id), ctx.from.first_name);
  };
  const replyWithMenu = (ctx: Context, text: string) => ctx.reply(text, { reply_markup: mainKeyboard() });
  const welcome = async (ctx: Context) => {
    const keys = new InlineKeyboard()
      .text("دنبال گروه مناسب میگردم", "search").row()
      .action("گروه دارم و دنبال آدم هم فاز میگردم", "organize", "organize", "👥");
    return ctx.reply("اول بگو دنبال گروه مناسب میگردی یا گروه مناسب داری و دنبال آدمی میگردی که با گروهتون جور باشه؟", {
      reply_markup: keys
    });
  };
  const navigate = async (ctx: Context, domain: Domain, actor: Participant, data: string) => {
    if (data === "start") return welcome(ctx);
    if (data === "home") return true;
    if (data === "my-requests") return requestList(ctx, domain, actor);
    if (data === "discard") {
      await domain.pool.query("DELETE FROM drafts WHERE id=$1", [actor.id]);
      return replyWithMenu(ctx, "این مرحله لغو شد.");
    }
    if (data === "sessions") return sessionMenu(ctx, domain, actor);
    if (data === "search") {
      const draft: Draft = { id: actor.id, mode: "search", step: 0, data: {}, flow: randomUUID() };
      await save(domain.pool, "drafts", draft);
      return searchDraft(ctx, domain, actor, draft, true);
    }
    if (data === "organize" || (data === "new-session" && actor.organizer)) {
      if (!actor.organizer && !await activateOrganizer(domain.pool, actor.telegram_id)) {
        return replyWithMenu(ctx, "ثبت بازی شروع نشد. دوباره امتحان کن.");
      }
      const draft: Draft = { id: actor.id, mode: "session", step: 0, data: {}, flow: randomUUID() };
      await save(domain.pool, "drafts", draft);
      return showDraft(ctx, domain, actor, draft, true);
    }
  };
  bot.command("start", async (ctx) => {
    if (ctx.chat.type !== "private" || !ctx.from || ctx.from.is_bot) return;
    await privateActor(ctx);
    await welcome(ctx);
  });
  // Telegram keeps the reply keyboard available after the selected flow opens.
  bot.command("menu", () => {});
  bot.on("callback_query:data", async (ctx) => {
    if (ctx.chat?.type !== "private") return;
    await ctx.answerCallbackQuery();
    const actor = await privateActor(ctx);
    if (!actor || !domain) return;
    const data = ctx.callbackQuery.data;
    if (await navigate(ctx, domain, actor, data)) return;
    const control = await get<Control>(domain.pool, "bot_controls", data);
    if (!control || control.actor !== actor.id) {
      return replyWithMenu(ctx, "این دکمه در دسترس نیست. از منو دوباره شروع کن.");
    }
    if (control.name === "draft") {
      const draft = await get<Draft>(domain.pool, "drafts", actor.id);
      if (draft?.mode === "session" && `${draft.flow}:${draft.step}` === control.extra) {
        return advanceDraft(ctx, domain, actor, draft, control.value ?? "");
      }
      return replyWithMenu(ctx, "این سؤال دیگه فعال نیست. از منو دوباره شروع کن.");
    }
    if (control.name === "search-draft") {
      const draft = await get<Draft>(domain.pool, "drafts", actor.id);
      if (draft?.mode === "search" && `${draft.flow}:${draft.step}` === control.extra) {
        return advanceSearch(ctx, domain, actor, draft, control.value ?? "");
      }
      return replyWithMenu(ctx, "این سؤال دیگه فعال نیست. از منو دوباره شروع کن.");
    }
    if (control.name === "next" && control.value) return listOptions(ctx, domain, actor, control.value, 1, control.id);
    const id = control.value ?? "";
    const key = `control:${control.id}`;
    if (control.name === "subscribe" || control.name === "unsubscribe") {
      const r = await new Discovery(domain).alert(actor, key, id, control.name === "subscribe");
      const nav = new InlineKeyboard();
      if (control.name === "subscribe" && r.value.ok) await button(domain, nav, actor, "لغو اعلان این جست‌وجو", "unsubscribe", id);
      return ctx.reply(r.value.message, { reply_markup: nav.text("تغییر جست‌وجو", "search") });
    }
    const requests = new Requests(domain);
    if (control.name === "requests") return requestList(ctx, domain, actor, id);
    if (control.name === "request-card" || control.name === "staff-request") {
      return requestCard(ctx, domain, actor, id, control.name === "staff-request");
    }
    if (control.name === "outcomes") return outcomeMenu(ctx, domain, actor, id);
    if (control.name === "outcome" || control.name === "attendance" || control.name === "feedback") {
      const outcomes = new Outcomes(domain);
      if (control.name === "feedback") {
        const r = await outcomes.review(actor, key, id, control.extra === "yes");
        await ctx.reply(r.value.message);
        return requestCard(ctx, domain, actor, id);
      }
      const r = control.name === "outcome" ? await outcomes.session(actor, key, id, control.extra === "held" ? "held" : "not-held")
        : await outcomes.attendance(actor, key, id, control.extra === "present");
      await ctx.reply(r.value.message);
      const session = control.name === "outcome" ? id : (await get<Request>(domain.pool, "requests", id))?.session;
      if (session) return outcomeMenu(ctx, domain, actor, session);
      return;
    }
    if (control.name === "edit") return editFields(ctx, domain, actor, id);
    if (control.name === "edit-field") return editPrompt(ctx, domain, actor, id, control.extra ?? "");
    if (control.name === "option") {
      const s = await get<Session>(domain.pool, "sessions", id);
      if (s) return showOption(ctx, domain, actor, s, control.extra ?? "");
      return replyWithMenu(ctx, "این سانس دیگه در دسترس نیست.");
    }
    if (control.name === "apply") {
      const [searchId, version] = (control.extra ?? "").split(":");
      const r = await requests.submit(actor, key, id, searchId, Number(version));
      const nav = new InlineKeyboard();
      if (r.value.id) await button(domain, nav, actor, "پیگیری درخواست", "request-card", r.value.id);
      nav.text("تغییر جست‌وجو", "search").row().text("درخواست‌های من", "my-requests");
      return ctx.reply(r.repeated ? "این اقدام قبلاً بررسی شده." : r.value.message, { reply_markup: nav });
    }
    const response = control.name === "approve" || control.name === "reject"
      ? await requests.decide(actor, key, id, control.name === "approve")
      : control.name === "leave" ? await requests.leave(actor, key, id, Number(control.extra))
      : control.name === "reconfirm" ? await requests.reconfirm(actor, key, id, Number(control.extra)) : undefined;
    if (response) {
      await ctx.reply(response.repeated ? "این اقدام قبلاً بررسی شده." : response.value.message);
      return requestCard(ctx, domain, actor, id, control.name === "approve" || control.name === "reject");
    }
    const result = control.name === "capacity" ? await domain.capacity(actor, key, id, Number(control.extra))
      : control.name === "admission" ? await domain.admission(actor, key, id, control.extra === "yes")
      : control.name === "decide" ? await domain.decide(actor, key, id, control.extra === "yes")
      : undefined;
    if (result) await ctx.reply(result.repeated ? "این اقدام قبلاً بررسی شده." : result.value.message);
    if (result || control.name === "manage") return manage(ctx, domain, actor, id);
  });
  bot.on("message:text", async (ctx) => {
    const actor = await privateActor(ctx);
    if (!actor || !domain) return;
    const selected = menuAction(ctx.message.text);
    if (selected) {
      await navigate(ctx, domain, actor, selected);
      return;
    }
    const draft = await get<Draft>(domain.pool, "drafts", actor.id);
    if (draft?.mode === "session") return advanceDraft(ctx, domain, actor, draft, ctx.message.text);
    if (draft?.mode === "search") return advanceSearch(ctx, domain, actor, draft, ctx.message.text);
    if (draft?.mode === "edit") return editSave(ctx, domain, actor, draft, ctx.message.text);
  });
  return bot;
}
