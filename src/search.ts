import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { Domain, get, isAthleteRequestable, rows, save, settings } from "./domain.ts";
import type { Session } from "./domain.ts";
import type { Participant } from "./participants.ts";

export interface Query {
  from: number; to: number; neighborhood: string; level: string;
}
export interface Search extends Query {
  id: string; player: string; alert: boolean; seen: string[];
}

function neighborhoodText(value: string) {
  return value.normalize("NFKC")
    .replace(/ي|ى/g, "ی").replace(/ك/g, "ک")
    .replace(/[\u0640\u064B-\u065F]/g, "");
}

function neighborhoodKey(value: string) {
  return neighborhoodText(value).replace(/[\u200c\u200d\u200e\u200f\s-]+/g, "");
}

export function resolveNeighborhood(input: string, neighborhoods: readonly string[]) {
  if (input.length > 120) return undefined;
  const plain = neighborhoodText(input).replace(/[،,]/g, " ").trim()
    .replace(/^(?:(?:تهران|محله(?:\u200cی)?|محدوده(?:\u200cی)?|میدان|اطراف|حوالی)\s+)+/u, "")
    .replace(/\s+تهران$/u, "");
  const exact = neighborhoods.find((name) => name === input.trim() || name === plain.trim());
  if (exact) return exact;
  const key = neighborhoodKey(plain);
  if (!key) return undefined;
  const matches = neighborhoods.filter((name) => neighborhoodKey(name) === key);
  return matches.length === 1 ? matches[0] : undefined;
}

export function matches(session: Session, query: Query, now: number) {
  return isAthleteRequestable(session, now) && session.start >= query.from && session.end <= query.to && session.level === query.level;
}
export function rank(sessions: Session[], query: Query, now: number) {
  return sessions.filter((s) => matches(s, query, now)).sort((a, b) =>
    Number(b.neighborhood === query.neighborhood) - Number(a.neighborhood === query.neighborhood)
    || a.start - b.start || a.id.localeCompare(b.id));
}

interface Event {
  key: string; player: string; kind: string; at: number; session?: string; search?: string; request?: string; detail?: string;
}
export async function record(sql: PoolClient, event: Event) {
  await sql.query(`INSERT INTO pilot_events (event_key,participant_id,kind,at,session_id,search_id,request_id,detail)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
  [event.key, event.player, event.kind, new Date(event.at), event.session ?? null, event.search ?? null, event.request ?? null, event.detail ?? null]);
}

export class Discovery {
  readonly domain: Domain;
  constructor(domain: Domain) { this.domain = domain; }

  alert(actor: Participant, key: string, id: string, active: boolean) {
    return this.domain.run(key, async (sql, now) => {
      const search = await get<Search>(sql, "searches", id);
      const player = (await sql.query<Participant>("SELECT * FROM participants WHERE id=$1", [actor.id])).rows[0];
      if (!search || search.player !== actor.id || (active && (search.to <= now || player?.level !== search.level))) {
        return { ok: false, message: "این جست‌وجو دیگه معتبر نیست. با شرایط فعلی دوباره جست‌وجو کن." };
      }
      if (active && rank(await rows<Session>(sql, "sessions"), search, now).some((s) => !search.seen.includes(s.id))) {
        return { ok: false, message: "برای این جست‌وجو هنوز گزینه داری. دوباره جست‌وجو کن." };
      }
      search.alert = active;
      await save(sql, "searches", search);
      return { ok: true, message: active ? "اگر برای همین زمان و محدوده جا باز بشه، خبرت می‌کنم." : "اعلان این جست‌وجو لغو شد.", id };
    });
  }

  start(actor: Participant, key: string, query: Query) {
    return this.domain.run(key, async (sql, now) => {
      const config = await settings(sql);
      if (!config || !config.levels.includes(query.level) || !config.neighborhoods.includes(query.neighborhood)
        || !Number.isSafeInteger(query.from) || !Number.isSafeInteger(query.to) || query.from >= query.to || query.to <= now) {
        return { ok: false, message: "بازه، سطح یا محله معتبر نیست. دوباره جست‌وجو کن." };
      }
      const search: Search = { ...query, id: randomUUID(), player: actor.id, alert: false, seen: [] };
      await sql.query("UPDATE participants SET level=$2 WHERE id=$1", [actor.id, query.level]);
      for (const earlier of await rows<Search>(sql, "searches")) {
        if (earlier.player === actor.id && earlier.level !== query.level && earlier.alert) {
          earlier.alert = false;
          await save(sql, "searches", earlier);
        }
      }
      await save(sql, "searches", search);
      await sql.query("UPDATE cohort_members SET first_search_at=COALESCE(first_search_at,$2) WHERE participant_id=$1", [actor.id, new Date(now)]);
      await record(sql, { key: `search:${search.id}`, player: actor.id, kind: "search", at: now, search: search.id });
      return { ok: true, message: "جست‌وجو ثبت شد.", id: search.id };
    });
  }

  async options(actor: Participant, id: string, count: number, key: string) {
    const result = await this.domain.run(key, async (sql, now) => {
      const search = await get<Search>(sql, "searches", id);
      if (!search || search.player !== actor.id || search.to <= now) return { ok: false, message: "این جست‌وجو در دسترس نیست." };
      const ranked = rank(await rows<Session>(sql, "sessions"), search, now);
      const options = ranked.filter((s) => !search.seen.includes(s.id)).slice(0, count);
      search.seen.push(...options.map((s) => s.id));
      await save(sql, "searches", search);
      if (count === 1) await record(sql, { key, player: actor.id, kind: "next", at: now, search: id });
      for (const session of options) await record(sql, { key: `${key}:shown:${session.id}`, player: actor.id,
        kind: "shown", at: now, session: session.id, search: id });
      return { ok: true, message: "گزینه‌ها", sessions: options, more: ranked.some((s) => !search.seen.includes(s.id)) };
    });
    return result.repeated ? { value: { ok: false, message: "این گزینه‌ها قبلاً بررسی شده‌اند." }, repeated: true } : result;
  }
}
