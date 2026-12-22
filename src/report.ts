import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Pool } from "./db.ts";
import { rows } from "./domain.ts";
import type { Request, Session } from "./domain.ts";

interface Cohort { participant_id: string; first_search_at: Date | null }
interface Event {
  participant_id: string; search_id: string | null; session_id: string | null; request_id: string | null;
  kind: string; at: Date; detail: string | null;
}

export async function buildReport(pool: Pool) {
  const cohort = (await pool.query<Cohort>("SELECT * FROM report_cohort ORDER BY participant_id")).rows;
  const events = (await pool.query<Event>(`SELECT event.participant_id,event.search_id,event.session_id,event.request_id,
    event.kind,event.at,event.detail FROM pilot_events event JOIN report_cohort c USING (participant_id) ORDER BY event.at,event.event_key`)).rows;
  const eligible = new Set(cohort.map((member) => member.participant_id));
  const sessions = new Map((await rows<Session>(pool, "sessions")).map((s) => [s.id, s]));
  const requests = (await rows<Request>(pool, "requests")).filter((r) => eligible.has(r.player));
  const journey = cohort.map((member) => {
    const start = member.first_search_at?.getTime();
    const first = events.find((event) => event.participant_id === member.participant_id
      && (event.kind === "requested" || (event.kind === "suitable" && event.detail === "مشاهدهٔ مستقیم تیم")));
    const seconds = start !== undefined && first ? (first.at.getTime() - start) / 1000 : null;
    const attendance = requests.some((r) => r.player === member.participant_id && r.attendance === "present"
      && r.presentAt !== undefined && start !== undefined && r.presentAt >= start && r.presentAt <= start + 7 * 86_400_000);
    return {
      participant_id: member.participant_id, first_search_at: member.first_search_at,
      suitable_seconds: seconds, suitable_in_five_minutes: seconds !== null && seconds >= 0 && seconds <= 300,
      attended_within_seven_days: attendance
    };
  });
  const requestRows = requests.map((r) => ({
    request_id: r.id, participant_id: r.player, session_id: r.session, search_id: r.search,
    state: r.status, reason: r.reason ?? null,
    confirmation_seconds: r.confirmedAt !== undefined ? (r.confirmedAt - r.created) / 1000 : null,
    outcome: sessions.get(r.session)?.outcome ?? "unknown",
    attendance: r.attendance ?? "unknown", present_at: r.presentAt === undefined ? null : new Date(r.presentAt),
    attendance_source: r.attendanceSource ?? null, player_feedback: r.review ?? null
  }));
  return {
    summary: { cohort: journey.length, suitable: journey.filter((item) => item.suitable_in_five_minutes).length,
      attended: journey.filter((item) => item.attended_within_seven_days).length,
      seats_filled: new Set(requests.filter((r) => r.attendance === "present").map((r) => `${r.player}:${r.session}`)).size },
    journey, requestRows, events
  };
}

function csv(headers: string[], records: object[]) {
  const cell = (value: unknown) => {
    const source = value instanceof Date ? value.toISOString() : String(value ?? "");
    return `"${(/^[=+@\-\t\r]/.test(source) ? "'" : "") + source.replaceAll('"', '""')}"`;
  };
  return "\ufeff" + [headers.map(cell).join(","), ...records.map((r) =>
    headers.map((key) => cell((r as Record<string, unknown>)[key])).join(","))].join("\r\n");
}

export async function exportReport(pool: Pool, folder = "reports") {
  const data = await buildReport(pool);
  await mkdir(folder, { recursive: true });
  await Promise.all([
    writeFile(join(folder, "summary.json"), JSON.stringify(data.summary, null, 2)),
    writeFile(join(folder, "journey.csv"), csv(["participant_id","first_search_at","suitable_seconds","suitable_in_five_minutes","attended_within_seven_days"], data.journey)),
    writeFile(join(folder, "requests.csv"), csv(["request_id","participant_id","session_id","search_id","state","reason","confirmation_seconds","outcome",
      "attendance","present_at","attendance_source","player_feedback"], data.requestRows)),
    writeFile(join(folder, "events.csv"), csv(["participant_id","search_id","session_id","request_id","kind","at","detail"], data.events))
  ]);
  return data.summary;
}
