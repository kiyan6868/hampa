import assert from "node:assert/strict";
import test from "node:test";
import { hour, isAthleteRequestable, sessionIssue } from "../src/domain.ts";
import type { Session, SessionInput, Setup } from "../src/domain.ts";
import { rank, resolveNeighborhood } from "../src/search.ts";
import { latin, tehranDate, tehranTime } from "../src/organizer-ui.ts";
import { eligibleForAttendance } from "../src/outcomes.ts";

const now = Date.UTC(2026, 11, 22, 10);
const input: SessionInput = {
  start: now + 3 * hour, end: now + 4 * hour, cutoff: now + 2 * hour, decisionDue: null, quorum: null,
  neighborhood: "ونک", address: "سالن", directions: "زمین دوم", level: "مبتدی", style: "تفریحی",
  fee: 0, free: 1, conditions: ""
};
const config: Setup = { sport: "فوتسال", area: "تهران", neighborhoods: ["ونک", "فاطمی"], levels: ["مبتدی", "متوسط"] };
const session = (changes: Partial<Session> = {}): Session => ({
  ...input, id: "sample", owner: "owner", admission: "open", decision: "confirmed", version: 1, ...changes
});

test("session validation requires usable time, neighborhood, level, capacity and conditional quorum", () => {
  assert.equal(sessionIssue(input, config, now), undefined);
  const cases: [Partial<SessionInput>, keyof SessionInput, RegExp][] = [
    [{ start: NaN }, "start", /درست وارد نشده/],
    [{ start: now }, "start", /گذشته/],
    [{ end: input.start }, "end", /بیشتر از صفر/],
    [{ cutoff: input.start + 1 }, "cutoff", /قبل از اون/],
    [{ cutoff: now }, "cutoff", /مهلت پذیرش گذشته/],
    [{ level: "نامعتبر" }, "level", /سطح/],
    [{ neighborhood: "بیرون" }, "neighborhood", /محدوده/],
    [{ free: -1 }, "free", /بین ۰ تا ۱۰۰/],
    [{ quorum: 0, decisionDue: now + hour }, "quorum", /بیشتر از صفر/],
    [{ quorum: 1, free: 2, decisionDue: now + hour }, "quorum", /از ۲ جای خالی کمتره/],
    [{ quorum: 10, decisionDue: null }, "decisionDue", /مشخص باشه/],
    [{ quorum: 10, decisionDue: now }, "decisionDue", /مهلت تصمیم برگزاری گذشته/],
    [{ directions: "" }, "directions", /وارد نشده/],
    [{ fee: -1 }, "fee", /نامنفی/]
  ];
  for (const [changes, field, reason] of cases) {
    const issue = sessionIssue({ ...input, ...changes }, config, now);
    assert.equal(issue?.field, field);
    assert.match(issue.message, reason);
  }
});

test("discovery keeps eligible neighborhood alternatives and closes at a deadline even before a sweep", () => {
  const query = { from: input.start, to: input.end, neighborhood: "ونک", level: "مبتدی" };
  const sessions = [session({ id: "alternative", neighborhood: "فاطمی" }), session({ id: "preferred" }),
    session({ id: "outside", end: input.end + 1 }), session({ id: "bad-level", level: "متوسط" })];
  assert.deepEqual(rank(sessions, query, now).map((item) => item.id), ["preferred", "alternative"]);
  assert.equal(isAthleteRequestable(session({ decision: "conditional", decisionDue: now }), now), false);
  assert.equal(isAthleteRequestable(session(), input.cutoff), false);
});

test("Persian input maps to the Tehran time without local server ambiguity", () => {
  assert.equal(latin("۱۸:۳۰"), "18:30");
  assert.equal(tehranDate(tehranTime("2026-12-22", "18:30")), "2026-12-22");
  assert.equal(new Date(tehranTime("2026-12-22", "18:30")).toISOString(), "2026-12-22T15:00:00.000Z");
  assert.equal(tehranTime("2026-02-30", "18:30"), NaN);
  assert.equal(tehranTime("2026-12-22", "24:00"), NaN);
});

test("typed neighborhood resolves to an unambiguous pilot name without guessing outside the catalog", () => {
  const catalog = ["ونک", "یوسف‌آباد", "فاطمی", "گیشا", "امیرآباد"];
  assert.equal(resolveNeighborhood("محله یوسف آباد، تهران", catalog), "یوسف‌آباد");
  assert.equal(resolveNeighborhood("ميدان گيشا", catalog), "گیشا");
  assert.equal(resolveNeighborhood("امیرآباد", catalog), "امیرآباد");
  assert.equal(resolveNeighborhood("تهرانپارس", catalog), undefined);
  assert.equal(resolveNeighborhood("یوسف‌آباد و گیشا", catalog), undefined);
  assert.equal(resolveNeighborhood("محله یوسف‌ آباد", ["یوسف‌آباد", "یوسف آباد"]), undefined);
});

test("an explicit withdrawal does not qualify as retained pilot attendance evidence", () => {
  const base = { id: "request", session: "sample", player: "player", search: "search", version: 1,
    status: "ended" as const, validUntil: now, created: now, confirmedAt: now, level: "مبتدی", name: "نمونه" };
  assert.equal(eligibleForAttendance({ ...base, reason: "انصراف ثبت شد." }, session()), false);
  assert.equal(eligibleForAttendance({ ...base, reason: "برگزاری تا شروع تأیید نشد و تعهدت پایان یافت." }, session()), true);
});
