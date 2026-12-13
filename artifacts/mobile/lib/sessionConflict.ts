/**
 * Pure schedule-conflict checker between Focus Sessions and Goal Sessions.
 * Guarantees Focus Sessions and Goal Sessions NEVER coincide or overlap!
 */
export interface SchedulableGoal {
  id: string;
  title: string;
  type: "daily" | "scheduled" | string;
  status: string;
  startTime: string;
  durationMinutes: number;
  scheduledDate?: string | null;
  createdAt?: string | Date | null;
  archived?: boolean;
}

export interface FocusGoalConflict {
  type: "active_now" | "overlaps_upcoming";
  goalId: string;
  goalTitle: string;
  goalStartMs: number;
  goalEndMs: number;
  minutesUntilStart: number;
  maxAllowedFocusMinutes: number;
  startClockLabel: string;
  message: string;
}

function parseClock(value: string | null | undefined): { hour: number; minute: number } | null {
  const m = String(value ?? "").trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!m) return null;
  let hour = parseInt(m[1], 10);
  const minute = parseInt(m[2], 10);
  if (m[3]) hour = (hour % 12) + (m[3].toUpperCase() === "PM" ? 12 : 0);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

function formatClock12(ms: number): string {
  const d = new Date(ms);
  const h24 = d.getHours();
  const m = d.getMinutes();
  const suffix = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 || 12;
  return `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

function localDayStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function getGoalTimeWindows(goal: SchedulableGoal, nowMs: number): { startMs: number; endMs: number }[] {
  const clock = parseClock(goal.startTime);
  if (!clock) return [];
  const durMs = Math.max(1, Number(goal.durationMinutes) || 0) * 60_000;
  const out: { startMs: number; endMs: number }[] = [];

  const pushForDay = (day: Date) => {
    const start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), clock.hour, clock.minute, 0, 0);
    const startMs = start.getTime();
    const endMs = startMs + durMs;
    if (endMs > nowMs) {
      out.push({ startMs, endMs });
    }
  };

  if (goal.type === "daily") {
    const base = new Date(nowMs);
    for (let offset = -1; offset <= 1; offset++) {
      pushForDay(new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset));
    }
  } else {
    const dateKey =
      goal.scheduledDate ||
      (goal.createdAt ? localDayStr(new Date(goal.createdAt as any)) : localDayStr(new Date(nowMs)));
    const [y, m, d] = dateKey.split("-").map(Number);
    if (y && m && d) {
      pushForDay(new Date(y, m - 1, d));
    }
  }
  return out;
}

/**
 * Checks whether creating a Focus Session starting at `nowMs` for `focusDurationMinutes`
 * would coincide with any pending Goal Session (either currently running or starting before the Focus Session ends).
 *
 * Example: now = 1:30, goal starts at 1:40 (in 10 mins), focusDuration = 15 mins ->
 * returns a conflict telling the user they already have a Goal Session in 10 mins and cannot start a 15-min Focus Session!
 */
export function checkFocusGoalConflict(
  nowMs: number,
  focusDurationMinutes: number,
  goals: SchedulableGoal[]
): FocusGoalConflict | null {
  const safeDur = Math.max(1, Math.round(focusDurationMinutes));
  const focusStartMs = nowMs;
  const focusEndMs = nowMs + safeDur * 60_000;

  let earliestConflict: FocusGoalConflict | null = null;

  for (const g of goals) {
    if (!g || g.archived === true) continue;
    if (String(g.status).toLowerCase() !== "pending") continue;

    const windows = getGoalTimeWindows(g, nowMs);
    for (const w of windows) {
      // Standard interval overlap: [focusStartMs, focusEndMs) overlaps [w.startMs, w.endMs)
      if (w.startMs < focusEndMs && w.endMs > focusStartMs) {
        const isActiveNow = w.startMs <= nowMs && nowMs < w.endMs;
        const msUntil = Math.max(0, w.startMs - nowMs);
        const minsUntil = isActiveNow ? 0 : Math.max(1, Math.ceil(msUntil / 60_000));
        const maxAllowed = isActiveNow ? 0 : Math.max(0, Math.floor(msUntil / 60_000));
        const startClockLabel = formatClock12(w.startMs);

        const message = isActiveNow
          ? `Your Goal Session "${g.title}" is currently in progress. Finish it before starting a Focus Session.`
          : `You already have a Goal Session ("${g.title}") in ${minsUntil} min${minsUntil === 1 ? "" : "s"} (${startClockLabel}), so you cannot create a ${safeDur}-min Focus Session.${
              maxAllowed >= 1
                ? ` Choose ${maxAllowed} min${maxAllowed === 1 ? "" : "s"} or less, or wait until your Goal Session finishes.`
                : " Wait until your Goal Session finishes."
            }`;

        const candidate: FocusGoalConflict = {
          type: isActiveNow ? "active_now" : "overlaps_upcoming",
          goalId: g.id,
          goalTitle: g.title,
          goalStartMs: w.startMs,
          goalEndMs: w.endMs,
          minutesUntilStart: minsUntil,
          maxAllowedFocusMinutes: maxAllowed,
          startClockLabel,
          message,
        };

        if (!earliestConflict || candidate.goalStartMs < earliestConflict.goalStartMs) {
          earliestConflict = candidate;
        }
      }
    }
  }

  return earliestConflict;
}
