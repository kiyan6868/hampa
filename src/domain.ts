import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { action, notify, transaction } from "./actions.ts";
import type { Pool } from "./db.ts";
import type { Participant } from "./participants.ts";
import { ownsSession } from "./participants.ts";

export const hour = 3_600_000;
const invalid = "این اقدام معتبر نیست. وضعیت فعلی را بررسی کن.";
export type Reply = { ok: boolean; message: string; id?: string; field?: keyof SessionInput };
const bad = (message = invalid): Reply => ({ ok: false, message });
const good = (message: string, id?: string): Reply => ({ ok: true, message, id });

export interface Setup {
  sport: string; area: string; neighborhoods: string[]; levels: string[];
}
export interface SessionInput {
  start: number; end: number; cutoff: number; decisionDue: number | null;
  quorum: number | null; neighborhood: string; address: string; directions: string;
  level: string; style: string; fee: number; conditions: string; free: number;
}
export interface Session extends SessionInput {
  id: string; owner: string; version: number;
  decision: "conditional" | "confirmed" | "unconfirmed" | "cancelled";
  decisionAt?: number;
  admission: "open" | "closed" | "paused";
  outcome?: "held" | "not-held";
  outcomeAt?: number;
  outcomeSource?: "organizer" | "review";
}
export interface Request {
  id: string; session: string; player: string; search: string; version: number;
  status: "waiting" | "confirmed" | "held" | "ended";
  validUntil: number; created: number; confirmedAt?: number; endedAt?: number; reason?: string;
  level: string; name: string; latestConfirmedVersion?: number; latestConfirmedAt?: number;
  attendance?: "present" | "absent"; review?: string; presentAt?: number;
  attendanceSource?: "organizer" | "review";
}
type Table = "sessions" | "requests" | "searches" | "drafts" | "bot_controls";
interface RecordData { id: string }

export async function rows<T>(sql: Pick<PoolClient, "query">, table: Table) {
  return (await sql.query<{ data: T }>(`SELECT data FROM ${table}`)).rows.map(({ data }) => data);
}
export async function get<T>(sql: Pick<PoolClient, "query">, table: Table, id: string) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return undefined;
  return (await sql.query<{ data: T }>(`SELECT data FROM ${table} WHERE id=$1`, [id])).rows[0]?.data;
}
export async function save(sql: Pick<PoolClient, "query">, table: Table, row: RecordData) {
  await sql.query(`INSERT INTO ${table} (id,data) VALUES ($1,$2) ON CONFLICT (id) DO UPDATE SET data=excluded.data`, [row.id, row]);
}
export async function settings(sql: Pick<PoolClient, "query">) {
  return (await sql.query<Setup>("SELECT sport, area, neighborhoods, levels FROM pilot_config")).rows[0];
}
const safeNumber = (x: number) => Number.isSafeInteger(x);
export function sessionIssue(input: SessionInput, config: Setup, now: number, deadlineCheckAt = now): Pick<Required<Reply>, "field" | "message"> | undefined {
  if (!safeNumber(input.start)) return { field: "start", message: "تاریخ یا ساعت شروع درست وارد نشده. تاریخ معتبر و ساعتی مثل ۱۸:۳۰ وارد کن." };
  if (input.start <= now) return { field: "start", message: "زمان شروع بازی گذشته یا همین الانه. روز و ساعتی در آینده انتخاب کن." };
  if (!safeNumber(input.end) || input.end <= input.start) {
    return { field: "end", message: "مدت بازی باید بیشتر از صفر دقیقه باشه تا پایان بازی بعد از شروعش باشه." };
  }
  if (!safeNumber(input.cutoff) || input.cutoff > input.start) {
    return { field: "cutoff", message: "پذیرش باید تا زمان شروع بازی یا قبل از اون بسته بشه. صفر یا تعداد دقیقه قبل از شروع رو وارد کن." };
  }
  if (input.cutoff <= deadlineCheckAt) {
    return { field: "cutoff", message: "با این تعداد دقیقه قبل از بازی، مهلت پذیرش گذشته یا همین الان تموم می‌شه. تعداد دقیقه کمتری وارد کن." };
  }
  if (!config.neighborhoods.includes(input.neighborhood)) return { field: "neighborhood", message: "این محله توی محدودهٔ فعلی بات نیست. یکی از محله‌های پیشنهادی رو انتخاب کن." };
  if (!config.levels.includes(input.level)) return { field: "level", message: "این سطح توی گزینه‌های فعلی بات نیست. یکی از سطح‌های پیشنهادی رو انتخاب کن." };
  const textFields = [
    ["address", "نشانی محل بازی", 240], ["directions", "راهنمای پیدا کردن گروه", 160],
    ["style", "سبک بازی", 60], ["conditions", "شرط ورود", 240]
  ] as const;
  for (const [field, label, max] of textFields) {
    const value = input[field];
    if (typeof value !== "string" || (field !== "conditions" && !value.trim())) {
      return { field, message: `${label} وارد نشده. این بخش رو پر کن.` };
    }
    if (value.length > max) return { field, message: `${label} بیشتر از ${max.toLocaleString("fa-IR")} نویسه‌ست. کوتاه‌ترش کن.` };
  }
  if (!safeNumber(input.fee) || input.fee < 0) return { field: "fee", message: "دنگ باید عدد صحیح و نامنفی به تومان باشه. برای بازی رایگان صفر وارد کن." };
  if (!safeNumber(input.free) || input.free < 0 || input.free > 100) {
    return { field: "free", message: "تعداد جای خالی باید یه عدد صحیح بین ۰ تا ۱۰۰ باشه." };
  }
  if (input.quorum !== null || input.decisionDue !== null) {
    if (input.quorum === null || !safeNumber(input.quorum) || input.quorum <= 0) {
      return { field: "quorum", message: "حد نصاب باید تعداد کل نفرات لازم برای بازی و بیشتر از صفر باشه." };
    }
    if (input.free > input.quorum) {
      return { field: "quorum", message: `حد نصاب ${input.quorum.toLocaleString("fa-IR")} نفره و از ${input.free.toLocaleString("fa-IR")} جای خالی کمتره. تعداد کل نفرات لازم باید دست‌کم به اندازهٔ جاهای خالی باشه.` };
    }
    if (input.decisionDue === null || !safeNumber(input.decisionDue) || input.decisionDue > input.start) {
      return { field: "decisionDue", message: "مهلت تصمیم برگزاری باید مشخص باشه و بعد از شروع بازی نباشه. تعداد دقیقه قبل از شروع رو وارد کن." };
    }
    if (input.decisionDue <= deadlineCheckAt) {
      return { field: "decisionDue", message: "با این تعداد دقیقه قبل از بازی، مهلت تصمیم برگزاری گذشته یا همین الان تموم می‌شه. تعداد دقیقه کمتری وارد کن." };
    }
  }
}

export function isAthleteRequestable(session: Session, now: number) {
  return session.admission === "open" && session.free > 0 && now < session.cutoff && now < session.start
    && session.decision !== "cancelled" && session.decision !== "unconfirmed"
    && !(session.decision === "conditional" && session.decisionDue !== null && now >= session.decisionDue);
}
export const allocated = (r: Request) => r.status === "confirmed" || r.status === "held";

export class Domain {
  readonly pool: Pool;
  readonly clock: () => number;

  constructor(pool: Pool, clock: () => number = Date.now) {
    this.pool = pool;
    this.clock = clock;
  }

  async owner(sql: PoolClient, actor: Participant, id: string) {
    const session = await get<Session>(sql, "sessions", id);
    return session && ownsSession(actor, session.owner) ? session : undefined;
  }

  async run<T extends Reply>(key: string, work: (sql: PoolClient, now: number) => Promise<T>) {
    return action(this.pool, key, async (sql) => {
      const now = this.clock();
      await this.advance(sql, now);
      return work(sql, now);
    });
  }

  async announce(sql: PoolClient, player: string, key: string, now: number, message: string, session?: string, request?: string) {
    await notify(sql, key, player, "status", { message, session, request }, new Date(now));
  }

  async end(sql: PoolClient, request: Request, reason: string, now: number) {
    if (request.status === "ended") return;
    request.status = "ended";
    request.reason = reason;
    request.endedAt = now;
    await save(sql, "requests", request);
    await sql.query(`INSERT INTO pilot_events (event_key, participant_id, session_id, search_id, request_id, kind, at, detail)
      VALUES ($1,$2,$3,$4,$5,'ended',$6,$7) ON CONFLICT DO NOTHING`,
    [`end:${request.id}`, request.player, request.session, request.search, request.id, new Date(now), reason]);
    await this.announce(sql, request.player, `end:${request.id}`, now, reason, request.session, request.id);
  }

  async endWaiting(sql: PoolClient, session: Session, reason: string, at: number) {
    for (const request of await rows<Request>(sql, "requests")) {
      if (request.session !== session.id || request.status !== "waiting") continue;
      await this.end(sql, request, request.validUntil < at ? "درخواست منقضی شد." : reason,
        Math.min(request.validUntil, at));
    }
  }

  async advance(sql: PoolClient, now: number) {
    for (const session of await rows<Session>(sql, "sessions")) {
      if (session.decision === "conditional" && session.decisionDue !== null && now >= session.decisionDue) {
        session.decision = "unconfirmed";
        session.admission = now >= session.start ? "closed" : "paused";
        await save(sql, "sessions", session);
        await this.endWaiting(sql, session, "برگزاری تأیید نشده.", session.decisionDue);
        if (now < session.start) {
          for (const r of await rows<Request>(sql, "requests")) {
            if (r.session === session.id && allocated(r)) {
              await this.announce(sql, r.player, `undecided:${r.id}:${session.version}`, now,
                "برگزاری تأیید نشده. می‌تونی وضعیت بازی را ببینی یا انصراف بدی.", session.id);
            }
          }
        }
      }
      if (now >= session.start && session.decision === "unconfirmed") {
        session.admission = "closed";
        for (const r of await rows<Request>(sql, "requests")) {
          if (r.session === session.id && allocated(r)) {
            session.free++;
            const earlierHold = r.status === "held" && r.validUntil < session.start;
            await this.end(sql, r, earlierHold ? "مهلت پذیرش تغییرها تمام شد." : "برگزاری تا شروع تأیید نشد و تعهدت پایان یافت.",
              earlierHold ? r.validUntil : session.start);
          }
        }
        await save(sql, "sessions", session);
      }
    }
    for (const request of await rows<Request>(sql, "requests")) {
      if (now < request.validUntil) continue;
      if (request.status === "waiting") await this.end(sql, request, "درخواست منقضی شد.", request.validUntil);
      if (request.status === "held") {
        const session = await get<Session>(sql, "sessions", request.session);
        if (session) { session.free++; await save(sql, "sessions", session); }
        await this.end(sql, request, "مهلت پذیرش تغییرها تمام شد.", request.validUntil);
      }
    }
  }

  async tick() {
    await transaction(this.pool, async (sql) => this.advance(sql, this.clock()));
  }

  create(actor: Participant, key: string, draft: SessionInput) {
    return this.run(key, async (sql, now) => {
      const config = await settings(sql);
      if (!actor.organizer) return bad();
      if (!config) return bad("تنظیمات پایلوت در دسترس نیست. از تیم پایلوت پیگیری کن.");
      const issue = sessionIssue(draft, config, now);
      if (issue) return { ok: false, ...issue };
      const session: Session = { ...draft, id: randomUUID(), owner: actor.id, version: 1,
        admission: "open", decision: draft.quorum === null ? "confirmed" : "conditional",
        decisionAt: draft.quorum === null ? now : undefined };
      await save(sql, "sessions", session);
      return good("سانس ثبت شد.", session.id);
    });
  }

  capacity(actor: Participant, key: string, id: string, delta: number) {
    return this.run(key, async (sql, now) => {
      const session = await this.owner(sql, actor, id);
      if (!session || now >= session.start || session.decision === "cancelled"
        || !safeNumber(delta) || delta === 0 || session.free + delta < 0 || session.free + delta > 100) return bad();
      session.free += delta;
      await save(sql, "sessions", session);
      if (!session.free) await this.endWaiting(sql, session, "ظرفیت تکمیل شد.", now);
      return good(`جای خالی: ${session.free.toLocaleString("fa-IR")}`, id);
    });
  }

  admission(actor: Participant, key: string, id: string, open: boolean) {
    return this.run(key, async (sql, now) => {
      const session = await this.owner(sql, actor, id);
      if (!session || session.decision === "cancelled" || now >= session.cutoff) return bad();
      if (open && (!session.free || session.decision === "unconfirmed"
        || (session.admission === "paused" && session.decision !== "confirmed"))) return bad("فعلاً پذیرش قابل بازگشایی نیست.");
      session.admission = open ? "open" : "closed";
      await save(sql, "sessions", session);
      if (!open) await this.endWaiting(sql, session, "پذیرش سانس بسته شد.", now);
      return good(open ? "پذیرش باز شد." : "پذیرش بسته شد.", id);
    });
  }

  decide(actor: Participant, key: string, id: string, confirm: boolean) {
    return this.run(key, async (sql, now) => {
      const session = await this.owner(sql, actor, id);
      if (!session || now >= session.start || session.decision === "cancelled") return bad();
      if (confirm && session.decision === "confirmed") return good("برگزاری بازی قطعی است.", id);
      session.decision = confirm ? "confirmed" : "cancelled";
      session.decisionAt = now;
      if (!confirm) session.admission = "closed";
      for (const r of await rows<Request>(sql, "requests")) {
        if (r.session !== id || r.status === "ended") continue;
        if (confirm && allocated(r)) await this.announce(sql, r.player, `decision:${r.id}`, now, "برگزاری بازی قطعی شد.", id);
        if (!confirm) {
          if (allocated(r)) session.free++;
          await this.end(sql, r, "سانس لغو شد.", now);
        }
      }
      await save(sql, "sessions", session);
      return good(confirm ? "برگزاری قطعی شد." : "سانس لغو شد.", id);
    });
  }
}
