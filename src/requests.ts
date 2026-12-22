import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { Domain, allocated, get, hour, isAthleteRequestable, rows, save, sessionIssue, settings } from "./domain.ts";
import type { Reply, Request, Session, SessionInput } from "./domain.ts";
import type { Participant } from "./participants.ts";
import { matches, record } from "./search.ts";
import type { Search } from "./search.ts";

const reject = (message = "این اقدام دیگه معتبر نیست. وضعیت را دوباره ببین."): Reply => ({ ok: false, message });
const ok = (message: string, id?: string): Reply => ({ ok: true, message, id });

export async function overlap(sql: PoolClient, player: string, session: Session, except?: string) {
  for (const request of await rows<Request>(sql, "requests")) {
    if (request.player !== player || request.id === except || !["waiting", "confirmed"].includes(request.status)) continue;
    const other = await get<Session>(sql, "sessions", request.session);
    if (other && session.start < other.end && other.start < session.end) return true;
  }
  return false;
}

export class Requests {
  readonly domain: Domain;
  constructor(domain: Domain) { this.domain = domain; }

  submit(actor: Participant, key: string, sessionId: string, searchId: string, version: number) {
    return this.domain.run(key, async (sql, now) => {
      const session = await get<Session>(sql, "sessions", sessionId);
      const search = await get<Search>(sql, "searches", searchId);
      const player = (await sql.query<Participant>("SELECT * FROM participants WHERE id=$1", [actor.id])).rows[0];
      if (!session || !search || search.player !== actor.id || session.version !== version ||
        !matches(session, search, now) || player?.level !== search.level) {
        return reject("این گزینه تغییر کرده یا دیگه قابل‌پیوستن نیست. دوباره جست‌وجو کن.");
      }
      if (await overlap(sql, actor.id, session)) return reject("در این ساعت درخواست باز یا جای تأییدشده داری. اول وضعیت بازی‌های خودت را بررسی کن.");
      const request: Request = {
        id: randomUUID(), session: session.id, player: actor.id, search: search.id, version,
        status: "waiting", validUntil: Math.min(now + 2 * hour, session.cutoff), created: now,
        level: search.level, name: player.display_name
      };
      await save(sql, "requests", request);
      await record(sql, { key: `request:${request.id}`, player: actor.id, kind: "requested", at: now,
        session: session.id, search: search.id, request: request.id });
      await this.domain.announce(sql, session.owner, `request:${request.id}`, now,
        "برای سانست درخواست تازه اومده. از بخش درخواست‌ها بررسی کن.", session.id, request.id);
      return ok("درخواستت ثبت شد و منتظر پاسخ سرپرسته.", request.id);
    });
  }

  decide(actor: Participant, key: string, requestId: string, confirm: boolean) {
    return this.domain.run(key, async (sql, now) => {
      const r = await get<Request>(sql, "requests", requestId);
      const s = r && await this.domain.owner(sql, actor, r.session);
      if (!r || !s || r.status !== "waiting" || r.version !== s.version) return reject();
      if (!confirm) { await this.domain.end(sql, r, "سرپرست درخواست را نپذیرفت.", now); return ok("درخواست رد شد.", r.id); }
      if (!isAthleteRequestable(s, now) || await overlap(sql, r.player, s, r.id)) return reject("درخواست دیگه قابل تأیید نیست.");
      r.status = "confirmed";
      r.confirmedAt = now;
      r.latestConfirmedVersion = s.version;
      r.latestConfirmedAt = now;
      s.free--;
      await save(sql, "sessions", s);
      await save(sql, "requests", r);
      await record(sql, { key: `approved:${r.id}`, player: r.player, kind: "approved", at: now,
        session: s.id, search: r.search, request: r.id });
      await this.domain.announce(sql, r.player, `approved:${r.id}`, now, "جای تو تأیید شد. جزئیات بازی را در کارت ببین.", s.id, r.id);
      if (!s.free) await this.domain.endWaiting(sql, s, "ظرفیت تکمیل شد.", now);
      return ok("درخواست تأیید شد.", r.id);
    });
  }

  leave(actor: Participant, key: string, requestId: string, version?: number) {
    return this.domain.run(key, async (sql, now) => {
      const r = await get<Request>(sql, "requests", requestId);
      const s = r && await get<Session>(sql, "sessions", r.session);
      if (!s || !r || r.player !== actor.id || r.status === "ended" || now >= s.start || (version !== undefined && version !== r.version)) return reject();
      const wasAllocated = allocated(r);
      if (wasAllocated) { s.free++; await save(sql, "sessions", s); }
      await this.domain.end(sql, r, wasAllocated ? "انصراف ثبت شد و جا آزاد شد." : "درخواست پس گرفته شد.", now);
      return ok(r.reason!, r.id);
    });
  }

  edit(actor: Participant, key: string, id: string, version: number, changes: Partial<Pick<SessionInput,
    "start" | "address" | "directions" | "level" | "style" | "fee" | "conditions">>) {
    return this.domain.run(key, async (sql, now) => {
      const s = await this.domain.owner(sql, actor, id);
      const config = await settings(sql);
      if (!s || !config || s.version !== version || s.start <= now || s.decision === "cancelled") return reject();
      const active = (await rows<Request>(sql, "requests")).filter((r) => r.session === id && r.status !== "ended");
      const changed = (Object.keys(changes) as (keyof typeof changes)[]).filter((k) => changes[k] !== s[k]);
      if (!changed.length) return ok("شرایط عوض نشد.", s.id);
      if (changed.some((k) => ["level", "style", "conditions"].includes(k)) && active.some(allocated)) {
        return reject("تا وقتی جای تأییدشده یا جای رزروشده برای پذیرش دوباره داری، سطح، سبک و شروط ورود ثابت‌اند.");
      }
      const fresh = { ...s, ...changes };
      if (changes.start !== undefined) {
        const shift = fresh.start - s.start;
        fresh.end += shift;
        fresh.cutoff += shift;
        if (fresh.decisionDue !== null) fresh.decisionDue += shift;
      }
      // Existing elapsed cutoffs are not extended by an unrelated edit.
      const checkAt = Math.min(now, fresh.cutoff - 1, (fresh.decisionDue ?? Infinity) - 1);
      const issue = sessionIssue(fresh, config, now, checkAt);
      if (issue) return { ok: false, ...issue };
      fresh.version++;
      await save(sql, "sessions", fresh);
      for (const r of active) {
        if (r.status === "waiting") {
          await this.domain.end(sql, r, "شرایط بازی عوض شده. کارت تازه را ببین و اگر مناسبه دوباره درخواست بده.", now);
        } else {
          const until = Math.min(now + 5 * hour, fresh.start, r.status === "held" ? r.validUntil : Infinity);
          r.status = "held";
          r.version = fresh.version;
          r.validUntil = until;
          await save(sql, "requests", r);
          await this.domain.announce(sql, r.player, `edit:${r.id}:${fresh.version}`, now,
            "شرایط بازی تغییر کرد. کارت تازه را ببین و دوباره قبول کن یا انصراف بده.", fresh.id, r.id);
        }
      }
      return ok("شرایط سانس به‌روز شد.", s.id);
    });
  }

  reconfirm(actor: Participant, key: string, requestId: string, version: number) {
    return this.domain.run(key, async (sql, now) => {
      const r = await get<Request>(sql, "requests", requestId);
      const s = r && await get<Session>(sql, "sessions", r.session);
      if (!r || !s || r.player !== actor.id || r.status !== "held" || r.version !== version || s.version !== version) return reject();
      if (await overlap(sql, actor.id, s, r.id)) return reject("زمان تازه تداخل داره. اول یکی از تعهدهای هم‌زمان رو لغو کن.");
      r.status = "confirmed";
      r.latestConfirmedVersion = s.version;
      r.latestConfirmedAt = now;
      await save(sql, "requests", r);
      return ok("شرایط تازه را پذیرفتی و جات محفوظ است.", r.id);
    });
  }
}
