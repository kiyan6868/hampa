import { GrammyError } from "grammy";
import { InlineKeyboard, mainKeyboard } from "./keyboards.ts";
import type { Bot } from "grammy";
import type { PoolClient } from "pg";
import { transaction } from "./actions.ts";
import { Domain, get, hour, rows } from "./domain.ts";
import type { Request, Session } from "./domain.ts";
import type { Participant } from "./participants.ts";
import { matches, rank } from "./search.ts";
import type { Search } from "./search.ts";
import { button, sessionCard } from "./organizer-ui.ts";

export interface Notification {
  dedupe_key: string; recipient: string; kind: "status" | "match" | "reminder";
  payload: { session?: string; search?: string; request?: string; version?: number; message?: string };
  attempts: number; status: string;
}
type Delivery = (job: Notification, recipient: Participant) => Promise<void>;

export async function queueMatchOrReminder(sql: PoolClient, key: string, player: string, kind: "match" | "reminder",
  payload: Notification["payload"], due: number) {
  await sql.query(`INSERT INTO notifications (dedupe_key,recipient,kind,payload,due_at) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (dedupe_key) DO UPDATE SET payload=excluded.payload,due_at=excluded.due_at,status='pending'
    WHERE notifications.status='skipped' OR (notifications.status='pending' AND notifications.payload <> excluded.payload)`,
  [key, player, kind, payload, new Date(due)]);
}

function reminderEligible(s: Session, r: Request, now: number) {
  const target = s.start - hour;
  return s.decision === "confirmed" && r.status === "confirmed" && r.latestConfirmedVersion === s.version
    && now >= target && now < s.start && (s.decisionAt ?? Infinity) < target && (r.latestConfirmedAt ?? Infinity) < target;
}

export class Worker {
  readonly domain: Domain;
  readonly deliver: Delivery;
  constructor(domain: Domain, deliver: Delivery) { this.domain = domain; this.deliver = deliver; }

  async recover() {
    await this.domain.pool.query(`UPDATE notifications SET status=CASE WHEN kind='status' THEN 'pending' ELSE 'unknown' END
      WHERE status='sending'`);
  }

  async plan(sql: PoolClient, now: number) {
    const sessions = await rows<Session>(sql, "sessions");
    for (const search of await rows<Search>(sql, "searches")) {
      if (!search.alert || search.to <= now) continue;
      for (const s of rank(sessions, search, now)) {
        await queueMatchOrReminder(sql, `match:${search.id}:${s.id}`, search.player, "match",
          { session: s.id, search: search.id, version: s.version }, now);
      }
    }
    for (const r of await rows<Request>(sql, "requests")) {
      const s = sessions.find((item) => item.id === r.session);
      if (!s || !reminderEligible(s, r, now)) continue;
      await queueMatchOrReminder(sql, `reminder:${r.player}:${s.id}`, r.player, "reminder",
        { session: s.id, request: r.id, version: s.version }, s.start - hour);
    }
  }

  async claim() {
    return transaction(this.domain.pool, async (sql) => {
      const now = this.domain.clock();
      await this.domain.advance(sql, now);
      await this.plan(sql, now);
      const jobs = (await sql.query<Notification>(
        "SELECT * FROM notifications WHERE status='pending' AND due_at <= $1 ORDER BY due_at,dedupe_key LIMIT 50", [new Date(now)]
      )).rows;
      for (const job of jobs) {
        const p = (await sql.query<Participant>("SELECT * FROM participants WHERE id=$1", [job.recipient])).rows[0];
        const s = job.payload.session ? await get<Session>(sql, "sessions", job.payload.session) : undefined;
        let allowed = Boolean(p);
        if (job.kind === "match") {
          const search = job.payload.search ? await get<Search>(sql, "searches", job.payload.search) : undefined;
          allowed = Boolean(p && s && search?.alert && search.player === p.id && search.level === p.level
            && search.to > now && matches(s, search, now) && s.version === job.payload.version);
        }
        if (job.kind === "reminder") {
          const r = job.payload.request ? await get<Request>(sql, "requests", job.payload.request) : undefined;
          allowed = Boolean(p && s && r && s.version === job.payload.version && reminderEligible(s, r, now));
        }
        await sql.query("UPDATE notifications SET status=$2, attempts=attempts+$3 WHERE dedupe_key=$1",
          [job.dedupe_key, allowed ? "sending" : "skipped", allowed ? 1 : 0]);
        if (allowed) return { job, recipient: p };
      }
    });
  }

  async once() {
    const next = await this.claim();
    if (!next) return false;
    const { job, recipient } = next;
    let status = "sent";
    let due = this.domain.clock();
    try {
      await this.deliver(job, recipient);
    } catch (error) {
      if (error instanceof GrammyError && (error.error_code === 429 || error.error_code >= 500) && job.attempts < 3) {
        status = "pending";
        due += (error.parameters.retry_after ?? 30) * 1000;
      } else {
        status = error instanceof GrammyError ? "failed" : "unknown";
      }
    }
    await this.domain.pool.query("UPDATE notifications SET status=$2,due_at=$3 WHERE dedupe_key=$1",
      [job.dedupe_key, status, new Date(due)]);
    return true;
  }
}

export function telegramDelivery(bot: Bot, domain: Domain): Delivery {
  return async (job, p) => {
    const keys = new InlineKeyboard();
    const payload = job.payload;
    const session = payload.session ? await get<Session>(domain.pool, "sessions", payload.session) : undefined;
    let message = payload.message ?? "وضعیت بازی به‌روز شد.";
    if (job.kind === "match" && session && payload.search) {
      message = `یه سانس مناسب پیدا شد!\n${sessionCard(session)}`;
      await button(domain, keys, p, "دیدن بازی", "option", session.id, payload.search);
      await button(domain, keys, p, "لغو اعلان این جست‌وجو", "unsubscribe", payload.search);
    } else if (job.kind === "reminder" && session) {
      message = `یادآوری بازی امروز\n${sessionCard(session)}`;
    }
    if (payload.request) {
      const view = job.dedupe_key.startsWith("request:") && session?.owner === p.id ? "staff-request" : "request-card";
      await button(domain, keys, p, "وضعیت درخواست و کارت بازی", view, payload.request);
    }
    else if (session && job.kind === "status") keys.text("درخواست‌های من", "my-requests").row();
    const keyboard = keys.inline_keyboard.some((row) => row.length) ? keys : mainKeyboard();
    await bot.api.sendMessage(Number(p.telegram_id), message, { reply_markup: keyboard });
  };
}
