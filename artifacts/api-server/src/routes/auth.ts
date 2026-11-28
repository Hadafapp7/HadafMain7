import { randomInt } from "crypto";
import { Router, type IRouter } from "express";
import { SNSClient, PublishCommand } from "@aws-sdk/client-sns";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";

const router: IRouter = Router();

let snsClient: SNSClient | null = null;
function getSnsClient(): SNSClient | null {
  if (snsClient) return snsClient;
  const region = process.env.AWS_SNS_REGION || process.env.AWS_REGION || "us-east-1";
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
  if (!accessKeyId || !secretAccessKey) return null;
  snsClient = new SNSClient({
    region,
    credentials: { accessKeyId, secretAccessKey },
  });
  return snsClient;
}

/**
 * Sends a real transactional SMS matching the exact Swiggy OTP format:
 *   SenderID: "HADAF" (displays as XX-HADAF-S under TRAI DLT in India)
 *   Message:  "Use OTP 626397 to log into your Hadaf account. Do not share it with anyone."
 *
 * Supports:
 *   1. Fast2SMS (if FAST2SMS_API_KEY is set — instant India SMS inbox delivery)
 *   2. AWS SNS (uses configured AWS credentials + optional TRAI DLT Entity/Template IDs)
 */
async function sendOtpSms(e164Phone: string, code: string, country?: string): Promise<boolean> {
  const message = `Use OTP ${code} to log into your Hadaf account. Do not share it with anyone.`;

  // 1. Optional Fast2SMS route for India (+91)
  const fast2SmsKey = process.env.FAST2SMS_API_KEY?.trim();
  const digitsOnly = e164Phone.replace(/\D/g, "");
  if (fast2SmsKey && digitsOnly.startsWith("91") && digitsOnly.length === 12) {
    try {
      const local10 = digitsOnly.slice(2);
      const resp = await fetch("https://www.fast2sms.com/dev/bulkV2", {
        method: "POST",
        headers: {
          authorization: fast2SmsKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          route: "otp",
          variables_values: code,
          numbers: local10,
        }),
      });
      const json: any = await resp.json().catch(() => ({}));
      if (resp.ok && json?.return === true) {
        console.log(`[Auth SMS] Sent OTP SMS via Fast2SMS to +91${local10}`);
        return true;
      }
      console.warn("[Auth SMS] Fast2SMS failed, falling back to AWS SNS:", json);
    } catch (err: any) {
      console.warn("[Auth SMS] Fast2SMS error, falling back to AWS SNS:", err?.message ?? err);
    }
  }

  // 2. AWS SNS transactional SMS
  const client = getSnsClient();
  if (!client) {
    console.warn("[Auth SMS] AWS credentials not configured; skipping SNS SMS.");
    return false;
  }

  const senderId = (process.env.AWS_SNS_SENDER_ID || "HADAF").replace(/[^A-Za-z0-9]/g, "").slice(0, 11);

  const attrs: Record<string, { DataType: string; StringValue: string }> = {
    "AWS.SNS.SMS.SenderID": { DataType: "String", StringValue: senderId },
    "AWS.SNS.SMS.SMSType": { DataType: "String", StringValue: "Transactional" },
  };
  if (process.env.AWS_SNS_ENTITY_ID) {
    attrs["AWS.MM.SMS.EntityId"] = { DataType: "String", StringValue: process.env.AWS_SNS_ENTITY_ID };
  }
  if (process.env.AWS_SNS_TEMPLATE_ID) {
    attrs["AWS.MM.SMS.TemplateId"] = { DataType: "String", StringValue: process.env.AWS_SNS_TEMPLATE_ID };
  }

  try {
    const resp = await client.send(
      new PublishCommand({
        PhoneNumber: e164Phone,
        Message: message,
        MessageAttributes: attrs,
      })
    );
    console.log(`[Auth SMS] Sent OTP SMS via AWS SNS to ${e164Phone} (country=${country || "auto"}, messageId=${resp.MessageId})`);
    return true;
  } catch (err: any) {
    console.warn(`[Auth SMS] AWS SNS SMS delivery failed for ${e164Phone}:`, err?.message ?? err);
    return false;
  }
}

// ───────────── Phone one-time codes (a fresh random code for every sign-in) ─────────────
const OTP_TTL_MS = 5 * 60_000;
const OTP_RESEND_MS = 5_000;
const OTP_MAX_ATTEMPTS = 5;
const otpStore = new Map<string, { code: string; expires: number; createdAt: number; attempts: number; country?: string }>();

/**
 * Returns devOtp as autofill fallback unless OTP_RETURN_IN_RESPONSE=false.
 */
const exposeOtpInResponse = (): boolean =>
  process.env.OTP_RETURN_IN_RESPONSE !== "false";

router.post("/auth/phone-otp/request", async (req, res) => {
  const raw = req.body?.phone;
  const country = typeof req.body?.country === "string" ? req.body.country.trim().toUpperCase() : undefined;
  const digits = typeof raw === "string" ? raw.replace(/\D/g, "") : "";
  if (digits.length < 8) {
    res.status(400).json({ error: "Please enter a valid phone number." });
    return;
  }

  const previous = otpStore.get(digits);
  if (previous && Date.now() - previous.createdAt < OTP_RESEND_MS) {
    res.status(429).json({ error: "Please wait a few seconds before requesting another code." });
    return;
  }

  const code = String(randomInt(100000, 1000000));
  otpStore.set(digits, { code, expires: Date.now() + OTP_TTL_MS, createdAt: Date.now(), attempts: 0, country });
  console.log(`[Auth] One-time code for +${digits}: ${code} (valid 5 minutes)`);

  // Attempt real SMS delivery via AWS SNS (appears in user's SMS inbox under HADAFAPP / HADAF-APP)
  const smsDelivered = await sendOtpSms(`+${digits}`, code, country);

  res.json({
    sent: true,
    smsDelivered,
    ...(exposeOtpInResponse() ? { devOtp: code } : {}),
  });
});

router.post("/auth/phone-login", async (req, res) => {
  const { phone } = req.body;
  if (!phone || typeof phone !== "string") {
    res.status(400).json({ error: "Phone number is required." });
    return;
  }

  const cleanPhone = phone.replace(/[^0-9]/g, "");
  if (cleanPhone.length < 8) {
    res.status(400).json({ error: "Invalid phone number." });
    return;
  }

  // The one-time code must have been requested for this number and match exactly.
  const submittedOtp = typeof req.body?.otp === "string" ? req.body.otp.trim() : "";
  const entry = otpStore.get(cleanPhone);
  if (!entry || entry.expires < Date.now()) {
    otpStore.delete(cleanPhone);
    res.status(400).json({ error: "This code has expired. Please request a new one." });
    return;
  }
  entry.attempts += 1;
  if (entry.attempts > OTP_MAX_ATTEMPTS) {
    otpStore.delete(cleanPhone);
    res.status(400).json({ error: "Too many wrong attempts. Please request a new code." });
    return;
  }
  if (submittedOtp !== entry.code) {
    res.status(400).json({ error: "Incorrect code. Please try again." });
    return;
  }
  otpStore.delete(cleanPhone); // single use

  const secret = process.env.CLERK_SECRET_KEY;
  if (!secret) {
    res.status(500).json({ error: "Clerk secret key is not configured." });
    return;
  }

  try {
    let user: any = null;
    const domains = ["hadaf.app", "maxxspace.com", "emalupe.com"];

    for (const domain of domains) {
      const emailToSearch = `phone-${cleanPhone}@${domain}`;
      const searchRes = await fetch(
        `https://api.clerk.com/v1/users?email_address=${encodeURIComponent(emailToSearch)}`,
        { headers: { Authorization: `Bearer ${secret}` } }
      );
      const users = (await searchRes.json()) as any;
      if (Array.isArray(users) && users.length > 0) {
        user = users[0];
        console.log(`[Auth] Found existing Clerk user for phone +${cleanPhone}:`, user.id);
        break;
      }
    }

    if (!user) {
      const virtualEmail = `phone-${cleanPhone}@hadaf.app`;
      console.log(`[Auth] Creating new Clerk user for phone +${cleanPhone} with ${virtualEmail}`);
      const createRes = await fetch("https://api.clerk.com/v1/users", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secret}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email_address: [virtualEmail],
          skip_password_requirement: true,
        }),
      });
      user = (await createRes.json()) as any;
      if (!user || !user.id) {
        console.error("[Auth] User creation failed:", user);
        res.status(500).json({ error: "Failed to initialize user session on authentication server." });
        return;
      }
    }

    // Generate passwordless sign-in ticket token
    const tokenRes = await fetch("https://api.clerk.com/v1/sign_in_tokens", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ user_id: user.id }),
    });
    const tokenData = (await tokenRes.json()) as any;

    if (!tokenData.token) {
      console.error("[Auth] Token creation failed:", tokenData);
      res.status(500).json({ error: "Failed to issue authentication ticket." });
      return;
    }

    console.log(`[Auth] Issued sign-in ticket for phone +${cleanPhone}:`, tokenData.id);
    const reqCountry =
      (typeof req.body?.country === "string" ? req.body.country.trim().toUpperCase() : "") ||
      entry.country ||
      (cleanPhone.startsWith("91") ? "IN" : "");
    if (reqCountry && user?.id) {
      db.update(usersTable)
        .set({ country: reqCountry })
        .where(eq(usersTable.id, user.id))
        .catch(() => {});
    }
    res.json({
      success: true,
      ticket: tokenData.token,
      phone: `+${cleanPhone}`,
      country: reqCountry || null,
    });
  } catch (err: any) {
    console.error("[Auth] Phone login exception:", err);
    res.status(500).json({ error: "An unexpected error occurred during phone login." });
  }
});

export default router;
