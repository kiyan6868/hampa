import { Domain, get, rows, save } from "./domain.ts";
import type { Reply, Request, Session } from "./domain.ts";
import type { Participant } from "./participants.ts";
import { record } from "./search.ts";
import { transaction } from "./actions.ts";
import type { Pool } from "./db.ts";

const bad = (message = "این نتیجه فعلاً قابل ثبت نیست. وضعیت سانس را ببین."): Reply => ({ ok: false, message });
const ok = (message: string, id: string): Reply => ({ ok: true, message, id });

export function eligibleForAttendance(request: Request, session: Session) {
  return request.confirmedAt !== undefined && request.confirmedAt < session.start &&
    (request.status === "confirmed" || request.reason === "برگزاری تا شروع تأیید نشد و تعهدت پایان یافت.");
}

export async function enrollPilotMember(pool: Pool, telegramId: string) {
  return transaction(pool, async (sql) => {
    const result = await sql.query(
      `INSERT INTO cohort_members (participant_id) SELECT id FROM participants WHERE telegram_id=$1
       AND (SELECT count(*) FROM cohort_members)<10 ON CONFLICT (participant_id) DO NOTHING`, [telegramId]);
    return result.rowCount === 1;
  });
}

export class Outcomes {
  readonly domain: Domain;
  constructor(domain: Domain) { this.domain = domain; }

  session(actor: Participant | "review", key: string, id: string, outcome: "held" | "not-held") {
    return this.domain.run(key, async (sql, now) => {
      const session = actor === "review" ? await get<Session>(sql, "sessions", id) : await this.domain.owner(sql, actor, id);
      if (!session || session.end > now || (session.decision === "cancelled" && outcome === "held")) return bad();
      const related = (await rows<Request>(sql, "requests")).filter((r) => r.session === id);
      if (outcome === "not-held" && related.some((r) => r.attendance === "present")) {
        return bad("برای این بازی حضور ثبت شده. تیم پایلوت باید نتیجه را بررسی کند.");
      }
      session.outcome = outcome;
      session.outcomeAt = now;
      session.outcomeSource = actor === "review" ? "review" : "organizer";
      await save(sql, "sessions", session);
      if (outcome === "not-held") {
        for (const r of related.filter((a) => a.attendance === "absent")) {
          delete r.attendance;
          delete r.attendanceSource;
          await save(sql, "requests", r);
        }
      }
      return ok(outcome === "held" ? "برگزاری بازی ثبت شد." : "ثبت شد که بازی برگزار نشده.", id);
    });
  }

  attendance(actor: Participant | "review", key: string, id: string, present: boolean, presentAt?: number) {
    return this.domain.run(key, async (sql, now) => {
      const r = await get<Request>(sql, "requests", id);
      const s = r && (actor === "review" ? await get<Session>(sql, "sessions", r.session) : await this.domain.owner(sql, actor, r.session));
      if (!r || !s || s.end > now || s.outcome !== "held" || !eligibleForAttendance(r, s)) return bad();
      const at = presentAt ?? s.start;
      if (present && (!Number.isSafeInteger(at) || at < s.start || at > s.end)) return bad("زمان حضور باید داخل بازهٔ بازی باشه.");
      r.attendance = present ? "present" : "absent";
      r.attendanceSource = actor === "review" ? "review" : "organizer";
      r.presentAt = present ? at : undefined;
      await save(sql, "requests", r);
      await record(sql, { key, player: r.player, kind: present ? "present" : "absent", at: present ? at : now,
        session: s.id, search: r.search, request: r.id, detail: r.attendanceSource });
      if (present) await this.domain.announce(sql, r.player, `feedback:${r.id}`, now,
        "حضورت ثبت شد. گروه برات مناسب بود؟ می‌تونی از کارت بازی بازخورد بدی.", s.id, r.id);
      return ok("نتیجهٔ حضور ثبت شد.", id);
    });
  }

  review(actor: Participant, key: string, id: string, fits: boolean) {
    return this.domain.run(key, async (sql) => {
      const r = await get<Request>(sql, "requests", id);
      if (!r || r.player !== actor.id || r.attendance !== "present") return bad();
      r.review = fits ? "مناسب بود" : "مناسب نبود";
      await save(sql, "requests", r);
      return ok("ممنون، بازخوردت ثبت شد.", id);
    });
  }
}
