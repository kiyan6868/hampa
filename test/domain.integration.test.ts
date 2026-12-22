import test from "node:test";
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../src/db.ts";
import { testPool } from "./isolation.ts";
import { activateOrganizer, register } from "../src/participants.ts";
import { Domain, get, hour, isAthleteRequestable } from "../src/domain.ts";
import type { Session, SessionInput } from "../src/domain.ts";
import { Discovery } from "../src/search.ts";
import { Requests } from "../src/requests.ts";
import type { Request } from "../src/domain.ts";
import { Worker } from "../src/worker.ts";
import { enrollPilotMember, Outcomes } from "../src/outcomes.ts";
import { buildReport, exportReport } from "../src/report.ts";

async function fixture() {
  const pool = await testPool();
  await migrate(pool);
  await pool.query(`INSERT INTO pilot_config VALUES (true,'فوتسال','تهران',ARRAY['ونک','یوسف‌آباد'],ARRAY['مبتدی','متوسط']) ON CONFLICT DO NOTHING`);
  const identity = String(randomInt(100_000_000, 999_999_999));
  const guest = await register(pool, identity, "سرپرست آزمایشی");
  await activateOrganizer(pool, identity);
  const owner = await register(pool, identity, "سرپرست آزمایشی");
  let now = Date.UTC(2035, 1, 1, 10);
  const domain = new Domain(pool, () => now);
  const input: SessionInput = {
    start: now + 3 * hour, end: now + 4 * hour, cutoff: now + 2 * hour, decisionDue: null, quorum: null,
    neighborhood: "ونک", address: "نشانی نمونه", directions: "ورودی تمرینی", level: "مبتدی", style: "تفریحی",
    fee: 20_000, free: 1, conditions: ""
  };
  return { pool, guest, owner, domain, input, now, set: (t: number) => { now = t; } };
}
const integration = { skip: !process.env.TEST_DATABASE_URL };
test("validates registration and protects organizer actions", integration, async () => {
  const { pool, guest, owner, domain, input } = await fixture();
  try {
    assert.equal((await domain.create(guest, randomUUID(), input)).value.ok, false);
    assert.equal((await domain.create(owner, randomUUID(), { ...input, free: -1 })).value.ok, false);
    const result = await domain.create(owner, randomUUID(), { ...input, quorum: 10, decisionDue: input.cutoff });
    assert.equal(result.value.ok, true);
    assert.equal((await get<Session>(pool, "sessions", result.value.id!))?.quorum, 10);
  } finally { await pool.end(); }
});

test("adjusts capacity exactly once and cannot reopen manually closed acceptance", integration, async () => {
  const { pool, owner, domain, input, now } = await fixture();
  try {
    const id = (await domain.create(owner, randomUUID(), { ...input, free: 0 })).value.id!;
    const key = randomUUID();
    await Promise.all([domain.capacity(owner, key, id, 1), domain.capacity(owner, key, id, 1)]);
    const open = (await get<Session>(pool, "sessions", id))!;
    assert.equal(open.free, 1);
    assert.equal(isAthleteRequestable(open, now), true);
    await domain.admission(owner, randomUUID(), id, false);
    await domain.capacity(owner, randomUUID(), id, 1);
    assert.equal(isAthleteRequestable((await get<Session>(pool, "sessions", id))!, now), false);
  } finally { await pool.end(); }
});

test("pauses at decision deadline and requires explicit reopening while admission is valid", integration, async () => {
  const { pool, owner, domain, input, now, set } = await fixture();
  try {
    const id = (await domain.create(owner, randomUUID(), { ...input, quorum: 10, decisionDue: now + hour })).value.id!;
    set(now + hour);
    await domain.tick();
    assert.equal((await get<Session>(pool, "sessions", id))?.admission, "paused");
    await domain.decide(owner, randomUUID(), id, true);
    assert.equal((await get<Session>(pool, "sessions", id))?.admission, "paused");
    assert.equal((await domain.admission(owner, randomUUID(), id, true)).value.ok, true);
    set(input.cutoff);
    assert.equal((await domain.admission(owner, randomUUID(), id, true)).value.ok, false);
  } finally { await pool.end(); }
});

test("search filters level and current admission, ranks preferred neighborhood and pages 3 + 1", integration, async () => {
  const { pool, owner, domain, input, set } = await fixture();
  const start = Date.UTC(2036, 1, 1, 15) + randomInt(1_000_000) * 60_000;
  set(start - 2 * hour);
  const data = { ...input, start, end: start + hour, cutoff: start };
  try {
    for (const neighborhood of ["یوسف‌آباد", "ونک", "ونک", "یوسف‌آباد", "ونک"]) {
      await domain.create(owner, randomUUID(), { ...data, neighborhood });
    }
    await domain.create(owner, randomUUID(), { ...data, level: "متوسط" });
    await domain.create(owner, randomUUID(), { ...data, free: 0 });
    const discovery = new Discovery(domain);
    const started = await discovery.start(owner, randomUUID(),
      { from: start, to: start + hour, neighborhood: "ونک", level: "مبتدی" });
    const id = started.value.id!;
    const first = (await discovery.options(owner, id, 3, randomUUID())).value;
    assert.ok("sessions" in first && first.sessions);
    assert.deepEqual(first.sessions.map((s) => s.neighborhood), ["ونک", "ونک", "ونک"]);
    const key = randomUUID();
    const next = (await discovery.options(owner, id, 1, key)).value;
    assert.ok("sessions" in next && next.sessions);
    assert.equal(next.sessions.length, 1);
    assert.equal(next.sessions[0].neighborhood, "یوسف‌آباد");
    assert.equal((await discovery.options(owner, id, 1, key)).repeated, true);
    set(start);
    const final = (await discovery.options(owner, id, 1, randomUUID())).value;
    assert.ok("sessions" in final && final.sessions);
    assert.equal(final.sessions.length, 0);
  } finally { await pool.end(); }
});

test("requests preserve capacity until acceptance, enforce overlap, and serialize last-seat confirmation", integration, async () => {
  const f = await fixture();
  const { pool, domain, owner, input, now } = f;
  const service = new Requests(domain);
  const players = await Promise.all([1, 2, 3].map(async () =>
    register(pool, String(randomInt(100_000_000, 999_999_999)), "بازیکن آزمایشی")));
  const discovery = new Discovery(domain);
  try {
    const a = (await domain.create(owner, randomUUID(), input)).value.id!;
    const adjacent = (await domain.create(owner, randomUUID(), { ...input, start: input.end, end: input.end + hour })).value.id!;
    const search = async (i: number) => (await discovery.start(players[i], randomUUID(),
      { from: input.start, to: input.end + hour, neighborhood: "ونک", level: "مبتدی" })).value.id!;
    const [s0, s1, s2] = await Promise.all([search(0), search(1), search(2)]);
    assert.equal((await service.submit(players[0], randomUUID(), a, s0, 0)).value.ok, false);
    const r1 = (await service.submit(players[0], randomUUID(), a, s0, 1)).value.id!;
    const r2 = (await service.submit(players[1], randomUUID(), a, s1, 1)).value.id!;
    assert.ok(r1 && r2);
    assert.equal((await get<Session>(pool, "sessions", a))?.free, 1);
    assert.equal((await service.submit(players[0], randomUUID(), a, s0, 1)).value.ok, false);
    assert.equal((await service.submit(players[0], randomUUID(), adjacent, s0, 1)).value.ok, true);
    const results = await Promise.all([r1, r2].map((id) => service.decide(owner, randomUUID(), id, true)));
    assert.equal(results.filter((r) => r.value.ok).length, 1);
    assert.equal((await get<Session>(pool, "sessions", a))?.free, 0);
    assert.equal((await service.submit(players[2], randomUUID(), a, s2, 1)).value.ok, false);
    const winnerIndex = results.findIndex((r) => r.value.ok);
    const winner = [r1, r2][winnerIndex];
    const other = [r2, r1][winnerIndex];
    assert.equal((await get<Request>(pool, "requests", other))?.reason, "ظرفیت تکمیل شد.");
    const concurrent = (await domain.create(owner, randomUUID(), { ...input, start: input.end, end: input.end + hour })).value.id!;
    const r3 = (await service.submit(players[2], randomUUID(), concurrent, s2, 1)).value.id!;
    const [approved, added] = await Promise.all([
      service.decide(owner, randomUUID(), r3, true),
      domain.capacity(owner, randomUUID(), concurrent, 1)
    ]);
    assert.equal(approved.value.ok && added.value.ok, true);
    assert.equal((await get<Session>(pool, "sessions", concurrent))?.free, 1);
    const leaveKey = randomUUID();
    await service.leave(players[winnerIndex], leaveKey, winner, 1);
    await service.leave(players[winnerIndex], leaveKey, winner, 1);
    assert.equal((await get<Session>(pool, "sessions", a))?.free, 1);
    assert.equal((await get<Request>(pool, "requests", winner))?.endedAt, now);
  } finally { await pool.end(); }
});

test("deadline ends waiting requests and unconfirmed start releases commitment without inventing an outcome", integration, async () => {
  const { pool, owner, domain, input, now, set } = await fixture();
  try {
    const service = new Requests(domain);
    const first = await register(pool, String(randomInt(100_000_000, 999_999_999)), "نمونه");
    const second = await register(pool, String(randomInt(100_000_000, 999_999_999)), "نمونه");
    const sid = (await domain.create(owner, randomUUID(), { ...input, free: 2, quorum: 10, decisionDue: now + hour })).value.id!;
    const discovery = new Discovery(domain);
    const apply = async (p: typeof first) => {
      const s = (await discovery.start(p, randomUUID(), { from: input.start, to: input.end, level: "مبتدی", neighborhood: "ونک" })).value.id!;
      return (await service.submit(p, randomUUID(), sid, s, 1)).value.id!;
    };
    const confirmed = await apply(first);
    assert.equal((await service.decide(owner, randomUUID(), confirmed, true)).value.ok, true);
    const pending = await apply(second);
    set(now + hour);
    assert.equal((await service.decide(owner, randomUUID(), pending, true)).value.ok, false);
    assert.equal((await get<Request>(pool, "requests", pending))?.reason, "برگزاری تأیید نشده.");
    assert.equal((await get<Request>(pool, "requests", confirmed))?.status, "confirmed");
    set(input.start);
    await domain.tick();
    await domain.tick();
    const ended = (await get<Request>(pool, "requests", confirmed))!;
    const session = (await get<Session>(pool, "sessions", sid))!;
    assert.equal(ended.status, "ended");
    assert.equal(ended.attendance, undefined);
    assert.equal(session.outcome, undefined);
    assert.equal(session.free, 2);
    assert.equal(session.decision, "unconfirmed");
  } finally { await pool.end(); }
});

test("session change freezes entry criteria, uses a bounded hold and rejects older controls", integration, async () => {
  const { pool, owner, domain, input, now, set } = await fixture();
  try {
    const service = new Requests(domain);
    const player = await register(pool, String(randomInt(100_000_000, 999_999_999)), "نمونه");
    const sid = (await domain.create(owner, randomUUID(), input)).value.id!;
    const search = (await new Discovery(domain).start(player, randomUUID(), {
      from: input.start, to: input.end, level: "مبتدی", neighborhood: "ونک"
    })).value.id!;
    const rid = (await service.submit(player, randomUUID(), sid, search, 1)).value.id!;
    await service.decide(owner, randomUUID(), rid, true);
    assert.equal((await service.edit(owner, randomUUID(), sid, 1, { level: "متوسط" })).value.ok, false);
    const invalidStart = (await service.edit(owner, randomUUID(), sid, 1, { start: now - 1 })).value;
    assert.equal(invalidStart.ok, false);
    assert.equal(invalidStart.field, "start");
    assert.match(invalidStart.message, /زمان شروع بازی گذشته/);
    assert.equal((await get<Session>(pool, "sessions", sid))?.version, 1);
    assert.equal((await service.edit(owner, randomUUID(), sid, 1, { fee: 45_000 })).value.ok, true);
    assert.equal((await get<Request>(pool, "requests", rid))?.validUntil, input.start);
    assert.equal((await service.reconfirm(player, randomUUID(), rid, 1)).value.ok, false);
    assert.equal((await service.reconfirm(player, randomUUID(), rid, 2)).value.ok, true);
    assert.equal((await get<Session>(pool, "sessions", sid))?.free, 0);
    await service.edit(owner, randomUUID(), sid, 2, { start: now + 9 * hour });
    assert.equal((await get<Request>(pool, "requests", rid))?.validUntil, now + 5 * hour);
    set(now + hour);
    await service.edit(owner, randomUUID(), sid, 3, { fee: 60_000 });
    assert.equal((await get<Request>(pool, "requests", rid))?.validUntil, now + 5 * hour);
    set(now + 5 * hour);
    assert.equal((await service.reconfirm(player, randomUUID(), rid, 4)).value.ok, false);
    assert.equal((await get<Session>(pool, "sessions", sid))?.free, 1);
  } finally { await pool.end(); }
});

test("opt-in notification is revalidated and deduplicated; reminder is sent once", integration, async () => {
  const { pool, owner, domain, input, set } = await fixture();
  const start = Date.UTC(2045, 1, 1, 15) + randomInt(1_000_000) * 60_000;
  set(start - 5 * hour);
  const player = await register(pool, String(randomInt(100_000_000, 999_999_999)), "بازیکن تست");
  const discovery = new Discovery(domain);
  const submissions = new Requests(domain);
  const matching: string[] = [];
  const worker = new Worker(domain, async (job) => { if (job.recipient === player.id) matching.push(job.kind); });
  const drain = async () => {
    for (let i = 0; i < 500; i++) if (!await worker.once()) break;
  };
  try {
    const s = (await discovery.start(player, randomUUID(),
      { from: start, to: start + hour, neighborhood: "ونک", level: "مبتدی" })).value.id!;
    assert.equal((await discovery.alert(player, randomUUID(), s, true)).value.ok, true);
    const id = (await domain.create(owner, randomUUID(),
      { ...input, start, end: start + hour, cutoff: start, free: 0 })).value.id!;
    await domain.capacity(owner, randomUUID(), id, 1);
    const sql = await pool.connect();
    try { await worker.plan(sql, domain.clock()); } finally { sql.release(); }
    assert.equal((await pool.query("SELECT status FROM notifications WHERE dedupe_key=$1", [`match:${s}:${id}`])).rows[0].status, "pending");
    await discovery.alert(player, randomUUID(), s, false);
    await drain();
    assert.equal(matching.includes("match"), false);
    await domain.capacity(owner, randomUUID(), id, -1);
    await discovery.alert(player, randomUUID(), s, true);
    await domain.capacity(owner, randomUUID(), id, 1);
    await drain();
    await drain();
    assert.equal(matching.filter((kind) => kind === "match").length, 1);
    const r = (await submissions.submit(player, randomUUID(), id, s, 1)).value.id!;
    await submissions.decide(owner, randomUUID(), r, true);
    set(start - hour);
    await drain();
    await drain();
    assert.equal(matching.filter((kind) => kind === "reminder").length, 1);
  } finally { await pool.end(); }
});

test("report separates observed suitability, unknown attendance, and verified attendance after unconfirmed start", integration, async () => {
  const { pool, owner, domain, input, now, set } = await fixture();
  const discovery = new Discovery(domain);
  const service = new Requests(domain);
  const outcomes = new Outcomes(domain);
  const p = await register(pool, String(randomInt(100_000_000, 999_999_999)), "بازیکن گزارش");
  const folder = await mkdtemp(join(tmpdir(), "hampa-report-test-"));
  try {
    assert.equal(await enrollPilotMember(pool, p.telegram_id), true);
    for (let i = 0; i < 9; i++) {
      const other = await register(pool, String(randomInt(100_000_000, 999_999_999)), "نمونهٔ بدون جست‌وجو");
      assert.equal(await enrollPilotMember(pool, other.telegram_id), true);
    }
    const eleventh = await register(pool, String(randomInt(100_000_000, 999_999_999)), "نمونهٔ خارج از گروه");
    assert.equal(await enrollPilotMember(pool, eleventh.telegram_id), false);
    const sid = (await domain.create(owner, randomUUID(),
      { ...input, quorum: 10, decisionDue: now + hour })).value.id!;
    const search = (await discovery.start(p, randomUUID(),
      { from: input.start, to: input.end, level: "مبتدی", neighborhood: "ونک" })).value.id!;
    await discovery.options(p, search, 3, randomUUID());
    await pool.query(`INSERT INTO pilot_events (event_key,participant_id,session_id,search_id,kind,at,detail)
      VALUES ($1,$2,$3,$4,'suitable',$5,'اعلام تناسب')`, [randomUUID(), p.id, sid, search, new Date(now)]);
    assert.equal((await buildReport(pool)).journey.find((r) => r.participant_id === p.id)?.suitable_seconds, null);
    set(now + 300_000);
    const rid = (await service.submit(p, randomUUID(), sid, search, 1)).value.id!;
    await service.decide(owner, randomUUID(), rid, true);
    set(input.end);
    await domain.tick();
    const current = await buildReport(pool);
    const row = current.requestRows.find((e) => e.request_id === rid);
    assert.equal(row?.attendance, "unknown");
    assert.equal(row?.outcome, "unknown");
    assert.equal(current.journey.find((r) => r.participant_id === p.id)?.suitable_in_five_minutes, true);
    assert.equal(current.journey.find((r) => r.participant_id === p.id)?.suitable_seconds, 300);
    assert.equal(current.summary.cohort, 10);
    assert.equal(current.summary.suitable, 1);
    assert.equal((await outcomes.session("review", randomUUID(), sid, "held")).value.ok, true);
    assert.equal((await outcomes.attendance("review", randomUUID(), rid, true)).value.ok, true);
    assert.equal((await get<Request>(pool, "requests", rid))?.status, "ended");
    const after = await buildReport(pool);
    assert.equal(after.journey.find((r) => r.participant_id === p.id)?.attended_within_seven_days, true);
    assert.equal(after.requestRows.find((r) => r.request_id === rid)?.attendance, "present");
    assert.equal(JSON.stringify(after).includes(p.telegram_id), false);
    await domain.run(randomUUID(), async (sql) => {
      const original = (await get<Request>(sql, "requests", rid))!;
      const first = (await get<Session>(sql, "sessions", sid))!;
      const next = randomUUID();
      await sql.query("INSERT INTO sessions (id,data) VALUES ($1,$2)", [next, { ...first, id: next }]);
      const nextRequest = randomUUID();
      await sql.query("INSERT INTO requests (id,data) VALUES ($1,$2)",
        [nextRequest, { ...original, id: nextRequest, session: next }]);
      return { ok: true, message: "نمونه" };
    });
    const exported = await exportReport(pool, folder);
    assert.deepEqual(exported, { cohort: 10, suitable: 1, attended: 1, seats_filled: 2 });
    const csv = await readFile(join(folder, "requests.csv"), "utf8");
    assert.ok(csv.includes('"confirmation_seconds"'));
    assert.ok(csv.includes('"present"'));
    assert.equal(csv.includes(p.telegram_id), false);
    const manual = await readFile(new URL("../docs/pilot-manual.csv", import.meta.url), "utf8");
    assert.ok(manual.includes("usual_search_result") && manual.includes("organizer_fit_after_attendance"));
  } finally {
    await pool.query("DELETE FROM cohort_members WHERE participant_id=$1", [p.id]);
    await pool.end();
    for (const file of ["summary.json", "journey.csv", "requests.csv", "events.csv"]) await rm(join(folder, file), { force: true });
    const { rmdir } = await import("node:fs/promises");
    await rmdir(folder);
  }
});
