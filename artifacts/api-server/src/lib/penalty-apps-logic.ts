/** Returns ISO week string e.g. "2026-W50" (Mon-Sun standard). */
export function getIsoWeekKey(date: Date = new Date()): string {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

export function getPreviousIsoWeekKey(date: Date = new Date()): string {
  return getIsoWeekKey(new Date(date.getTime() - 7 * 86_400_000));
}

const DEFAULT_BLOCKED_OR_EXEMPT_KEYWORDS = [
  // Social media (already blocked by default — except WhatsApp which is exempt)
  "instagram",
  "snapchat",
  "youtube",
  "tiktok",
  "musically",
  "facebook",
  "twitter",
  "reddit",
  "threads",
  "twitch",
  "pinterest",
  "discord",
  "sharechat",
  "moj",
  "telegram",
  "linkedin",
  // Exempt communication / self / system
  "whatsapp",
  "hadaf",
  "phone",
  "dialer",
  "incallui",
  "settings",
  "launcher",
  // Browsers (already blocked by default)
  "chrome",
  "brave",
  "firefox",
  "edge",
  "emmx",
  "opera",
  "sbrowser",
  "duckduckgo",
  "browser",
  "vivaldi",
  "kiwi",
  // Games (already blocked by default)
  "game",
  "games",
  "gaming",
  "pubg",
  "bgmi",
  "freefire",
  "free fire",
  "roblox",
  "minecraft",
  "clash",
  "brawl",
  "ludo",
  "candycrush",
  "candy crush",
  "subwaysurf",
  "genshin",
  "call of duty",
  "fifa",
];

/**
 * Returns true if the app is already covered by default Penalty/Cool Down blocking
 * (Social Media excl. WhatsApp, Games, Browsers) or is exempt (WhatsApp/Hadaf/System).
 */
export function isDefaultOrExemptPenaltyApp(
  appName?: string | null,
  packageName?: string | null,
  category?: string | null
): boolean {
  const n = (appName || "").trim().toLowerCase();
  const p = (packageName || "").trim().toLowerCase();
  const c = (category || "").trim().toLowerCase();
  if (n === "x" || n === "x (twitter)" || p === "com.x.android") return true;
  if (c === "social" || c === "games" || c === "game" || c === "gaming" || c === "browser") {
    return true;
  }
  return DEFAULT_BLOCKED_OR_EXEMPT_KEYWORDS.some(
    (kw) => n.includes(kw) || p.includes(kw) || c.includes(kw)
  );
}

/**
 * Pure filter for the Weekly Penalty/Cool Down suggestion list:
 *  - Excludes apps already in default blocked categories (Social, Games, Browsers) & WhatsApp
 *  - Excludes apps the user has already added previously
 *  - Requires weekly usage > 5 hours (> 300 minutes)
 *  - Returns at most top 3 apps sorted by weekly usage descending
 */
export function pickWeeklyPenaltySuggestions<
  T extends { appName: string; packageName?: string | null; category?: string | null; weeklyTotalMinutes: number }
>(weeklyTopApps: T[], alreadyAddedNames: string[]): T[] {
  const addedSet = new Set(alreadyAddedNames.map((n) => n.trim().toLowerCase()));
  return weeklyTopApps
    .filter((a) => {
      if (!a.appName || a.weeklyTotalMinutes <= 300) return false; // Strictly > 5 hours
      if (addedSet.has(a.appName.trim().toLowerCase())) return false;
      if (isDefaultOrExemptPenaltyApp(a.appName, a.packageName, a.category)) return false;
      return true;
    })
    .sort((a, b) => b.weeklyTotalMinutes - a.weeklyTotalMinutes)
    .slice(0, 3);
}
