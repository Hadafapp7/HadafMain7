export const SIGNUP_GOAL_NEEDS_TOP3_KEY = "@hadaf/signup_goal_needs_top3_v1";

type Listener = (active: boolean) => void;

class SignupWizardStore {
  private active = false;
  private listeners = new Set<Listener>();

  isActive(): boolean {
    return this.active;
  }

  setActive(next: boolean): void {
    if (this.active === next) return;
    this.active = next;
    this.listeners.forEach((fn) => fn(next));
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
}

export const signupWizardState = new SignupWizardStore();

const EMAIL_REGEX = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

export function validateSignUpStep1(input: {
  firstName: string;
  lastName: string;
  email: string;
  emailLocked?: boolean;
}): {
  valid: boolean;
  errors: { firstName: boolean; lastName: boolean; email: boolean };
  message: string | null;
} {
  const firstOk = input.firstName.trim().length > 0;
  const lastOk = input.lastName.trim().length > 0;
  const emailClean = input.email.trim().toLowerCase();
  const emailOk = input.emailLocked ? true : EMAIL_REGEX.test(emailClean);

  const errors = {
    firstName: !firstOk,
    lastName: !lastOk,
    email: !emailOk,
  };

  if (!firstOk || !lastOk || !emailOk) {
    let message = "Please fill in the highlighted fields.";
    if (firstOk && lastOk && !emailOk) {
      message = !emailClean
        ? "Please enter your email address."
        : "Enter a valid lowercase email address (e.g. name@gmail.com).";
    }
    return { valid: false, errors, message };
  }

  return { valid: true, errors, message: null };
}

export function validateSignUpStep2(input: {
  age: string;
  gender: string;
}): {
  valid: boolean;
  errors: { age: boolean; gender: boolean };
  message: string | null;
  parsedAge: number | null;
} {
  const ageStr = input.age.trim();
  const parsed = /^\d+$/.test(ageStr) ? parseInt(ageStr, 10) : NaN;
  const ageOk = !Number.isNaN(parsed) && parsed >= 1 && parsed <= 100;
  const genderOk = input.gender.trim().length > 0;

  const errors = {
    age: !ageOk,
    gender: !genderOk,
  };

  if (!ageOk || !genderOk) {
    let message = "Please fill in the highlighted fields.";
    if (ageStr && !Number.isNaN(parsed) && parsed > 100) {
      message = "Age cannot be more than 100.";
    } else if (ageStr && !ageOk) {
      message = "Please enter a valid age between 1 and 100.";
    }
    return { valid: false, errors, message, parsedAge: null };
  }

  return { valid: true, errors, message: null, parsedAge: parsed };
}

export function validateSignUpGoalStep4(input: {
  title: string;
  description: string;
}): {
  valid: boolean;
  errors: { title: boolean; description: boolean };
  message: string | null;
} {
  const titleOk = input.title.trim().length > 0;
  const descOk = input.description.trim().length > 0;
  const errors = { title: !titleOk, description: !descOk };

  if (!titleOk || !descOk) {
    return {
      valid: false,
      errors,
      message: "Please fill in the highlighted fields.",
    };
  }
  return { valid: true, errors, message: null };
}

const NOISE_NAMES = new Set([
  "hadaf",
  "phone",
  "call",
  "contacts",
  "settings",
  "system ui",
  "messaging app",
  "social app",
  "browser",
]);

/**
 * Picks the top 3 apps strictly from the user's top 5 most used apps
 * (excluding Hadaf/system noise), preserving usage rank order.
 */
export function pickTop3FromTop5MostUsed(
  apps: { appName?: string | null; dailyMinutes?: number; totalMinutes?: number }[]
): string[] {
  const top5 = [...apps]
    .filter((a) => {
      const n = (a.appName || "").trim();
      return n.length > 0 && !NOISE_NAMES.has(n.toLowerCase());
    })
    .sort(
      (a, b) =>
        (b.dailyMinutes ?? b.totalMinutes ?? 0) -
        (a.dailyMinutes ?? a.totalMinutes ?? 0)
    )
    .slice(0, 5);

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const app of top5) {
    const name = app.appName!.trim();
    const key = name.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(name);
    }
    if (unique.length >= 3) break;
  }
  return unique;
}
