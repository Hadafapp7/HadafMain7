import { eq } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";

/** Free trial length: every feature is unlocked for this many days after signup. */
export const TRIAL_DAYS = 15;
/** After the trial (no Pro subscription) Focus stays unlocked; Analytics & Goals are Pro-only. */
export const LIMITED_MAX_FOCUS_MINUTES = null;
export const LIMITED_MAX_FOCUS_SESSIONS_PER_DAY = null;

export const INDIA_MONTHLY_PRICE_INR = 299;
export const INDIA_YEARLY_PRICE_INR = 599;
export const GLOBAL_MONTHLY_PRICE_USD = 9.99;
export const GLOBAL_YEARLY_PRICE_USD = 17.99;

export type PlanKind = "pro" | "trial" | "limited";

export interface RegionalPricing {
  isIndia: boolean;
  countryCode: string;
  currency: "INR" | "USD";
  monthlyAmount: number;
  monthlyPriceLabel: string;
  yearlyAmount: number;
  yearlyPriceLabel: string;
}

export interface PlanInfo {
  plan: PlanKind;
  isPro: boolean;
  trialDays: number;
  trialEndsAt: string;
  trialDaysLeft: number;
  proExpiresAt: string | null;
  pricing: RegionalPricing;
  limits: {
    goals: boolean;
    analytics: boolean;
    maxFocusMinutes: number | null;
    maxFocusSessionsPerDay: number | null;
  };
}

interface PlanUser {
  trialStartedAt: Date;
  subscriptionTier: string;
  subscriptionExpiresAt: Date | null;
  country?: string | null;
}

export function resolveRegionalPricing(opts?: {
  userCountry?: string | null;
  countryHeader?: string | null;
  timezoneHeader?: string | null;
  acceptLanguage?: string | null;
}): RegionalPricing {
  const userCc = (opts?.userCountry ?? "").trim().toUpperCase();
  const cc = userCc || (opts?.countryHeader ?? "").trim().toUpperCase();
  const tz = (opts?.timezoneHeader ?? "").trim().toLowerCase();
  const lang = (opts?.acceptLanguage ?? "").trim().toLowerCase();

  // If the user explicitly selected a country during signup/profile, honor it strictly!
  const isIndia = userCc
    ? userCc === "IN" || userCc === "INDIA"
    : cc === "IN" ||
      tz === "asia/kolkata" ||
      tz === "asia/calcutta" ||
      lang.includes("-in") ||
      lang.includes("_in");

  if (isIndia) {
    return {
      isIndia: true,
      countryCode: "IN",
      currency: "INR",
      monthlyAmount: INDIA_MONTHLY_PRICE_INR,
      monthlyPriceLabel: `₹${INDIA_MONTHLY_PRICE_INR}`,
      yearlyAmount: INDIA_YEARLY_PRICE_INR,
      yearlyPriceLabel: `₹${INDIA_YEARLY_PRICE_INR}`,
    };
  }
  return {
    isIndia: false,
    countryCode: cc || "US",
    currency: "USD",
    monthlyAmount: GLOBAL_MONTHLY_PRICE_USD,
    monthlyPriceLabel: `$${GLOBAL_MONTHLY_PRICE_USD}`,
    yearlyAmount: GLOBAL_YEARLY_PRICE_USD,
    yearlyPriceLabel: `$${GLOBAL_YEARLY_PRICE_USD}`,
  };
}

export function computePlan(
  user: PlanUser,
  now: Date = new Date(),
  regionHints?: { countryHeader?: string | null; timezoneHeader?: string | null; acceptLanguage?: string | null },
): PlanInfo {
  const trialEnds = new Date(user.trialStartedAt.getTime() + TRIAL_DAYS * 86_400_000);
  const proActive =
    user.subscriptionTier === "pro" &&
    (!user.subscriptionExpiresAt || user.subscriptionExpiresAt.getTime() > now.getTime());
  const trialMsLeft = trialEnds.getTime() - now.getTime();
  const trialDaysLeft = Math.max(0, Math.ceil(trialMsLeft / 86_400_000));
  const plan: PlanKind = proActive ? "pro" : trialMsLeft > 0 ? "trial" : "limited";
  const pricing = resolveRegionalPricing({
    userCountry: user.country,
    ...regionHints,
  });

  return {
    plan,
    isPro: proActive,
    trialDays: TRIAL_DAYS,
    trialEndsAt: trialEnds.toISOString(),
    trialDaysLeft,
    proExpiresAt: user.subscriptionExpiresAt ? user.subscriptionExpiresAt.toISOString() : null,
    pricing,
    limits:
      plan === "limited"
        ? {
            goals: false,
            analytics: false,
            maxFocusMinutes: LIMITED_MAX_FOCUS_MINUTES,
            maxFocusSessionsPerDay: LIMITED_MAX_FOCUS_SESSIONS_PER_DAY,
          }
        : { goals: true, analytics: true, maxFocusMinutes: null, maxFocusSessionsPerDay: null },
  };
}

export async function getUserPlan(
  userId: string,
  regionHints?: { countryHeader?: string | null; timezoneHeader?: string | null; acceptLanguage?: string | null },
): Promise<PlanInfo> {
  const [u] = await db
    .select({
      trialStartedAt: usersTable.trialStartedAt,
      subscriptionTier: usersTable.subscriptionTier,
      subscriptionExpiresAt: usersTable.subscriptionExpiresAt,
      country: usersTable.country,
    })
    .from(usersTable)
    .where(eq(usersTable.id, userId));

  if (!u) {
    return computePlan(
      { trialStartedAt: new Date(), subscriptionTier: "free", subscriptionExpiresAt: null, country: null },
      new Date(),
      regionHints,
    );
  }
  return computePlan(u, new Date(), regionHints);
}
