import { Router, type IRouter } from "express";
import { db, usersTable, goalsTable, focusSessionsTable } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { requireAuth } from "../middlewares/requireAuth";
import { maybeSendWelcomeEmail } from "../lib/email";
import { decryptUserPii, encryptUserPiiFields } from "../lib/pii";
import { ensureSchema } from "../lib/schema-sync";
import dns from "dns";
import net from "net";

const router: IRouter = Router();

const validateEmailDomain = async (emailStr: string): Promise<boolean> => {
  const parts = emailStr.split("@");
  if (parts.length !== 2) return false;
  const domain = parts[1].toLowerCase();
  
  const commonDomains = ["gmail.com", "yahoo.com", "outlook.com", "hotmail.com", "icloud.com", "mail.com", "proton.me", "protonmail.com", "zoho.com", "gmx.com", "aol.com"];
  
  // 1. Get MX records
  const mxRecords: dns.MxRecord[] = await new Promise((resolve) => {
    dns.resolveMx(domain, (err, addresses) => {
      if (err || !addresses) resolve([]);
      else resolve(addresses.sort((a, b) => a.priority - b.priority));
    });
  });

  if (mxRecords.length === 0) {
    return false;
  }

  // 2. For common public providers, run strict SMTP verification
  const mxHost = mxRecords[0].exchange;
  return new Promise((resolve) => {
    const socket = net.createConnection(25, mxHost);
    socket.setTimeout(4000);

    let step = 0;
    let success = false;

    socket.on("connect", () => {
      // Socket connected
    });

    socket.on("data", (data) => {
      const response = data.toString();
      if (response.startsWith("220") && step === 0) {
        socket.write("HELO hadaf.app\r\n");
        step = 1;
      } else if (response.startsWith("250") && step === 1) {
        socket.write("MAIL FROM:<verify@hadaf.app>\r\n");
        step = 2;
      } else if (response.startsWith("250") && step === 2) {
        socket.write(`RCPT TO:<${emailStr}>\r\n`);
        step = 3;
      } else if (step === 3) {
        if (response.startsWith("250")) {
          success = true;
        }
        socket.write("QUIT\r\n");
      }
    });

    socket.on("timeout", () => {
      socket.destroy();
      // If outbound port 25 is firewalled/blocked by ISP, fallback to true since MX records exist
      console.log("[SMTP Debug] Timeout reached. Falling back to MX presence.");
      resolve(true);
    });

    socket.on("error", (err) => {
      socket.destroy();
      // Fallback to true if SMTP port 25 is blocked to prevent false-positives
      console.log("[SMTP Debug] Connection error, falling back to MX presence:", err.message);
      resolve(true);
    });

    socket.on("close", () => {
      resolve(success);
    });
  });
};

const getMeHandler = async (req: any, res: any): Promise<void> => {
  const userId = req.userId;
  if (!userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    await ensureSchema();
    let [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, userId));

    const [goalsDoneRow] = await db
      .select({ count: sql<number>`count(*)` })
      .from(goalsTable)
      .where(and(eq(goalsTable.userId, userId), eq(goalsTable.status, "done")));

    const [sessionsSummaryRow] = await db
      .select({
        count: sql<number>`count(*)`,
        totalMinutes: sql<number>`coalesce(sum(${focusSessionsTable.plannedDurationMinutes}), 0)`,
      })
      .from(focusSessionsTable)
      .where(and(eq(focusSessionsTable.userId, userId), eq(focusSessionsTable.status, "completed")));

    const goalsDoneCount = Number(goalsDoneRow?.count ?? 0);
    const completedSessionsCount = Number(sessionsSummaryRow?.count ?? 0);
    const totalFocusMinutes = Number(sessionsSummaryRow?.totalMinutes ?? 0);

    if (!user) {
      res.status(200).json({
        id: userId,
        name: null,
        email: null,
        avatarUrl: null,
        phone: null,
        gender: null,
        age: null,
        xp: 0,
        level: 1,
        currentStreak: 0,
        bestStreak: 0,
        goalsDoneCount,
        completedSessionsCount,
        totalFocusMinutes,
      });
      return;
    }

    user = await decryptUserPii(user);

    // Self-healing logic for profiles provisioned with virtual emails
    if (user && !user.phone && user.email && user.email.startsWith("phone-")) {
      const extractedDigits = user.email.replace("phone-", "").split("@")[0];
      const parsedPhone = "+" + extractedDigits;
      const encryptedPhone = await encryptUserPiiFields({ phone: parsedPhone });
      
      const [repairedUser] = await db
        .update(usersTable)
        .set({
          phone: encryptedPhone.phone,
          email: null,
        })
        .where(eq(usersTable.id, userId))
        .returning();
        
      if (repairedUser) {
        user = await decryptUserPii(repairedUser);
      }
    }

    res.status(200).json({
      ...user,
      level: Math.min(100, Math.max(1, user.level ?? 1)),
      goalsDoneCount,
      completedSessionsCount,
      totalFocusMinutes,
    });
  } catch (err: any) {
    console.error("[Users] Get me error:", err);
    res.status(500).json({ error: "Failed to fetch user profile" });
  }
};

const updateMeHandler = async (req: any, res: any): Promise<void> => {
  const userId = req.userId;
  if (!userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const { name, avatarUrl, email, phone, country, gender, age } = req.body || {};

  // Verify email domain actually exists and can receive mail
  if (email) {
    const emailRegex = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
    if (!emailRegex.test(email)) {
      res.status(400).json({ error: "Email must contain lowercase letters only." });
      return;
    }

    const isDomainValid = await validateEmailDomain(email);
    if (!isDomainValid) {
      res.status(400).json({ error: "Email address does not exist. Please enter a valid email." });
      return;
    }
  }

  try {
    const encryptedFields = await encryptUserPiiFields({
      ...(name !== undefined && { name: name ? name.trim() : null }),
      ...(email !== undefined && { email: email ? email.trim() : null }),
      ...(phone !== undefined && { phone: phone ? phone.trim() : null }),
      ...(gender !== undefined && { gender: gender ? gender.trim() : null }),
      ...(age !== undefined && { age: age ? age.trim() : null }),
    });

    const [updatedRaw] = await db
      .update(usersTable)
      .set({
        ...encryptedFields,
        ...(country !== undefined && { country: country ? String(country).trim().toUpperCase() : null }),
        ...(avatarUrl !== undefined && { avatarUrl }),
      })
      .where(eq(usersTable.id, userId))
      .returning();

    const updated = await decryptUserPii(updatedRaw);
    res.status(200).json(updated);

    // First time the user saves an email address -> welcome email.
    if (updated?.email) void maybeSendWelcomeEmail(userId);
  } catch (err: any) {
    console.error("[Users] Update me error:", err);
    res.status(500).json({ error: "Failed to update user profile" });
  }
};

// Support both endpoint mappings (OpenAPI standard and legacy users prefix)
router.get("/me", requireAuth, getMeHandler);
router.get("/users/me", requireAuth, getMeHandler);
router.patch("/me", requireAuth, updateMeHandler);
router.patch("/users/me", requireAuth, updateMeHandler);

// Point 6: Store user's live location & auto-detected country in database
router.post("/users/location", requireAuth, async (req: any, res: any): Promise<void> => {
  const userId = req.userId;
  if (!userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const lat = typeof req.body?.latitude === "number" ? req.body.latitude : null;
  const lng = typeof req.body?.longitude === "number" ? req.body.longitude : null;
  const city = typeof req.body?.city === "string" ? req.body.city.trim().slice(0, 120) : null;
  const country = typeof req.body?.country === "string" ? req.body.country.trim().toUpperCase().slice(0, 10) : null;

  try {
    await ensureSchema();
    await db.execute(
      sql`UPDATE users SET
        latitude = COALESCE(${lat}, latitude),
        longitude = COALESCE(${lng}, longitude),
        location_city = COALESCE(${city}, location_city),
        country = COALESCE(${country}, country),
        location_updated_at = now()
      WHERE id = ${userId}`
    );
    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Failed to save location" });
  }
});

// Point 7: Public app version metadata for in-app update bottom sheet
router.get("/app-version", (_req: any, res: any): void => {
  res.json({
    latestVersion: process.env.LATEST_APP_VERSION || "1.0.4",
    minVersion: process.env.MIN_APP_VERSION || "1.0.4",
    storeUrl:
      process.env.PLAY_STORE_URL ||
      "https://play.google.com/store/apps/details?id=in.co.hadaf.app",
    iosStoreUrl: process.env.APP_STORE_URL || "",
    releaseNotes:
      process.env.LATEST_RELEASE_NOTES ||
      "Performance improvements, smoother mini-player, and Cool Down enhancements.",
  });
});

export default router;
