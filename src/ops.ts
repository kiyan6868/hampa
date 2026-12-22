import { randomUUID } from "node:crypto";
import { database } from "./db.ts";
import { Domain } from "./domain.ts";
import { activateOrganizer } from "./participants.ts";
import { enrollPilotMember, Outcomes } from "./outcomes.ts";
import { exportReport } from "./report.ts";

const args = process.argv.slice(2);
const pool = database();
const domain = new Domain(pool);
const outcome = new Outcomes(domain);
const key = `ops:${randomUUID()}`;
try {
  switch (args[0]) {
    case "organizer":
      if (!await activateOrganizer(pool, args[1] ?? "")) throw new Error("ابتدا سرپرست باید در بات /start را بزند.");
      break;
    case "configure": {
      const [, sport, area, neighborhoods, levels] = args;
      if (!sport || !area || !neighborhoods || !levels) throw new Error("رشته، محدوده، محله‌ها و سطح‌ها را وارد کن.");
      const asList = (s: string) => [...new Set(s.split(",").map((x) => x.trim()).filter(Boolean))];
      if (!asList(neighborhoods).length || !asList(levels).length) throw new Error("محله و سطح معتبر لازم است.");
      await pool.query(`INSERT INTO pilot_config VALUES (true,$1,$2,$3,$4) ON CONFLICT (singleton) DO UPDATE SET
        sport=excluded.sport,area=excluded.area,neighborhoods=excluded.neighborhoods,levels=excluded.levels`,
      [sport, area, asList(neighborhoods), asList(levels)]);
      break;
    }
    case "cohort": {
      if (!await enrollPilotMember(pool, args[1] ?? "")) throw new Error("عضو تازه ثبت نشد. شناسه، عضویت قبلی یا سقف ده نفر را بررسی کن.");
      break;
    }
    case "observe": {
      const [, player, search, session, date] = args;
      const at = Date.parse(date);
      if (!player || !search || !session || !Number.isSafeInteger(at)) throw new Error("شناسه‌ها و زمان مشاهده لازم است.");
      const result = await pool.query(`INSERT INTO pilot_events (event_key,participant_id,search_id,session_id,kind,at,detail)
        SELECT $1, participant_id, search_id, session_id, 'suitable', $5, 'مشاهدهٔ مستقیم تیم'
        FROM pilot_events WHERE kind='shown' AND participant_id=$2 AND search_id=$3 AND session_id=$4 AND at <= $5
        ORDER BY at LIMIT 1 ON CONFLICT DO NOTHING`, [`manual:${player}:${search}:${session}`, player, search, session, new Date(at)]);
      if (!result.rowCount) throw new Error("مشاهدهٔ منطبق یا جدید پیدا نشد.");
      break;
    }
    case "outcome": {
      if (args[2] !== "held" && args[2] !== "not-held") throw new Error("held یا not-held را تعیین کن.");
      const result = await outcome.session("review", key, args[1], args[2]);
      if (!result.value.ok) throw new Error(result.value.message);
      break;
    }
    case "attendance": {
      if (args[2] !== "present" && args[2] !== "absent") throw new Error("present یا absent را تعیین کن.");
      const result = await outcome.attendance("review", key, args[1], args[2] === "present", args[3] ? Date.parse(args[3]) : undefined);
      if (!result.value.ok) throw new Error(result.value.message);
      break;
    }
    case "report":
      console.log(await exportReport(pool, args[1]));
      break;
    default: throw new Error("فرمان معتبر: configure، organizer، cohort، observe، outcome، attendance، report");
  }
} catch (error) {
  console.error(error instanceof Error && !("code" in error) ? error.message : "فرمان پایگاه داده ناموفق بود.");
  process.exitCode = 1;
} finally {
  await pool.end();
}
