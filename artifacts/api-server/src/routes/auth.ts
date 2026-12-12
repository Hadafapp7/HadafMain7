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
 * Global Multi-Country Transactional SMS Delivery (works for ALL countries worldwide).
 * Uses Swiggy-style clean OTP format:
 *   "Use OTP 626397 to log into your Hadaf account. Do not share it with anyone."
 *
 * Provider cascade (uses whichever credentials are configured in ECS/env):
 *   1. Twilio REST API (180+ countries globally — US, UK, IN, UAE, SA, CA, AU, EU, etc.)
 *   2. MSG91 Global OTP API (190+ countries + India TRAI DLT)
 *   3. Fast2SMS (optional India +91 fast-path)
 *   4. AWS SNS Transactional SMS (200+ countries globally; omits alphanumeric SenderID for +1 US/CA where carriers block it)
 */
async function sendOtpSms(e164Phone: string, code: string, country?: string): Promise<boolean> {
  // Strictly <= 160 GSM-7 characters (61 chars = guaranteed 1 single SMS segment for lowest Twilio cost!)
  const message = `Use OTP ${code} to log into Hadaf. Valid 5 min. Do not share.`;
  const digitsOnly = e164Phone.replace(/\D/g, "");
  const normalizedE164 = `+${digitsOnly}`;

  // 1. Twilio (Global — all countries)
  const twilioSid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const twilioToken = process.env.TWILIO_AUTH_TOKEN?.trim();
  const twilioFrom = process.env.TWILIO_FROM_NUMBER?.trim();
  const twilioMsgSvc = process.env.TWILIO_MESSAGING_SERVICE_SID?.trim();
  if (twilioSid && twilioToken && (twilioFrom || twilioMsgSvc)) {
    try {
      const form = new URLSearchParams();
      form.append("To", normalizedE164);
      form.append("Body", message);
      if (twilioMsgSvc) {
        form.append("MessagingServiceSid", twilioMsgSvc);
      } else if (twilioFrom) {
        form.append("From", twilioFrom);
      }
      const basicAuth = Buffer.from(`${twilioSid}:${twilioToken}`).toString("base64");
      const resp = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(twilioSid)}/Messages.json`,
        {
          method: "POST",
          headers: {
            Authorization: `Basic ${basicAuth}`,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: form.toString(),
        }
      );
      const json: any = await resp.json().catch(() => ({}));
      if (resp.ok && json?.sid) {
        console.log(`[Auth SMS] Sent global OTP SMS via Twilio to ${normalizedE164} (sid=${json.sid})`);
        return true;
      }
      console.warn("[Auth SMS] Twilio failed, trying next provider:", json?.message ?? resp.status);
    } catch (err: any) {
      console.warn("[Auth SMS] Twilio error, trying next provider:", err?.message ?? err);
    }
  }

  // 2. MSG91 (Global 190+ countries + India DLT)
  const msg91Key = process.env.MSG91_AUTH_KEY?.trim();
  const msg91TemplateId = process.env.MSG91_TEMPLATE_ID?.trim();
  if (msg91Key && msg91TemplateId) {
    try {
      const resp = await fetch("https://control.msg91.com/api/v5/otp", {
        method: "POST",
        headers: {
          authkey: msg91Key,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          template_id: msg91TemplateId,
          mobile: digitsOnly,
          otp: code,
        }),
      });
      const json: any = await resp.json().catch(() => ({}));
      if (resp.ok && json?.type === "success") {
        console.log(`[Auth SMS] Sent global OTP SMS via MSG91 to ${normalizedE164}`);
        return true;
      }
      console.warn("[Auth SMS] MSG91 failed, trying next provider:", json);
    } catch (err: any) {
      console.warn("[Auth SMS] MSG91 error, trying next provider:", err?.message ?? err);
    }
  }

  // 3. Fast2SMS (optional India +91 fast-path)
  const fast2SmsKey = process.env.FAST2SMS_API_KEY?.trim();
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

  // 4. AWS SNS Transactional SMS (Global 200+ countries)
  const client = getSnsClient();
  if (!client) {
    console.warn("[Auth SMS] AWS credentials not configured; skipping SNS SMS.");
    return false;
  }

  const isNorthAmerica = digitsOnly.startsWith("1") && digitsOnly.length === 11;
  const senderId = (process.env.AWS_SNS_SENDER_ID || "HADAF").replace(/[^A-Za-z0-9]/g, "").slice(0, 11);

  const attrs: Record<string, { DataType: string; StringValue: string }> = {
    "AWS.SNS.SMS.SMSType": { DataType: "String", StringValue: "Transactional" },
  };
  // US & Canada (+1) carriers reject alphanumeric SenderIDs — only attach SenderID for non-+1 countries
  if (!isNorthAmerica && senderId) {
    attrs["AWS.SNS.SMS.SenderID"] = { DataType: "String", StringValue: senderId };
  }
  if (digitsOnly.startsWith("91") && process.env.AWS_SNS_ENTITY_ID) {
    attrs["AWS.MM.SMS.EntityId"] = { DataType: "String", StringValue: process.env.AWS_SNS_ENTITY_ID };
  }
  if (digitsOnly.startsWith("91") && process.env.AWS_SNS_TEMPLATE_ID) {
    attrs["AWS.MM.SMS.TemplateId"] = { DataType: "String", StringValue: process.env.AWS_SNS_TEMPLATE_ID };
  }

  try {
    const resp = await client.send(
      new PublishCommand({
        PhoneNumber: normalizedE164,
        Message: message,
        MessageAttributes: attrs,
      })
    );
    console.log(`[Auth SMS] Sent global OTP SMS via AWS SNS to ${normalizedE164} (country=${country || "auto"}, messageId=${resp.MessageId})`);
    return true;
  } catch (err: any) {
    console.warn(`[Auth SMS] AWS SNS SMS delivery failed for ${normalizedE164}:`, err?.message ?? err);
    return false;
  }
}

/**
 * Send OTP via Twilio Verify v2 (proper branded app OTP: "Hadaf", global + India DLT routes,
 * built-in Fraud Guard, $0/mo phone number rental!).
 */
async function sendTwilioVerifyOtp(e164Phone: string): Promise<boolean> {
  const sid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const token = process.env.TWILIO_AUTH_TOKEN?.trim();
  const verifySid = process.env.TWILIO_VERIFY_SERVICE_SID?.trim();
  if (!sid || !token || !verifySid) return false;

  const digitsOnly = e164Phone.replace(/\D/g, "");
  const normalizedE164 = `+${digitsOnly}`;
  try {
    const basicAuth = Buffer.from(`${sid}:${token}`).toString("base64");

    // Cancel any existing pending verification first so Twilio Verify ALWAYS generates
    // a brand-new 6-digit OTP on every login or resend (instead of reusing the previous code).
    await fetch(
      `https://verify.twilio.com/v2/Services/${encodeURIComponent(verifySid)}/Verifications/${encodeURIComponent(normalizedE164)}`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${basicAuth}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ Status: "canceled" }).toString(),
      }
    ).catch(() => {});

    const form = new URLSearchParams();
    form.append("To", normalizedE164);
    form.append("Channel", "sms");
    const resp = await fetch(
      `https://verify.twilio.com/v2/Services/${encodeURIComponent(verifySid)}/Verifications`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${basicAuth}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
      }
    );
    const json: any = await resp.json().catch(() => ({}));
    if (resp.ok && json?.sid) {
      console.log(`[Auth SMS] Sent branded Hadaf OTP via Twilio Verify to ${normalizedE164} (sid=${json.sid})`);
      return true;
    }
    console.warn("[Auth SMS] Twilio Verify send failed:", json?.message ?? resp.status);
    return false;
  } catch (err: any) {
    console.warn("[Auth SMS] Twilio Verify send error:", err?.message ?? err);
    return false;
  }
}

async function checkTwilioVerifyOtp(e164Phone: string, code: string): Promise<boolean> {
  const sid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const token = process.env.TWILIO_AUTH_TOKEN?.trim();
  const verifySid = process.env.TWILIO_VERIFY_SERVICE_SID?.trim();
  if (!sid || !token || !verifySid) return false;

  const digitsOnly = e164Phone.replace(/\D/g, "");
  const normalizedE164 = `+${digitsOnly}`;
  try {
    const form = new URLSearchParams();
    form.append("To", normalizedE164);
    form.append("Code", code);
    const basicAuth = Buffer.from(`${sid}:${token}`).toString("base64");
    const resp = await fetch(
      `https://verify.twilio.com/v2/Services/${encodeURIComponent(verifySid)}/VerificationCheck`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${basicAuth}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
      }
    );
    const json: any = await resp.json().catch(() => ({}));
    return resp.ok && json?.status === "approved";
  } catch (err: any) {
    console.warn("[Auth SMS] Twilio Verify check error:", err?.message ?? err);
    return false;
  }
}

// ───────────── Phone one-time codes (cost-optimized for Twilio) ─────────────
const OTP_TTL_MS = 5 * 60_000;
const OTP_RESEND_MS = 60_000; // 60s cooldown prevents accidental double-tap SMS charges
const OTP_MAX_ATTEMPTS = 5;
const MAX_SMS_PER_PHONE_PER_DAY = 3; // Max 3 OTP SMS per phone number per 24h
const MAX_SMS_PER_IP_PER_HOUR = 6;   // Max 6 OTP SMS per IP per hour
const GLOBAL_DAILY_SMS_CAP = Number(process.env.TWILIO_DAILY_SMS_CAP || 100);

const otpStore = new Map<
  string,
  { code: string; provider: "twilio_verify" | "local"; expires: number; createdAt: number; attempts: number; country?: string }
>();
const phoneDailyCount = new Map<string, { day: string; count: number }>();
const ipHourlyCount = new Map<string, { hourKey: string; count: number }>();
let globalDailySms = { day: "", count: 0 };

function todayUtcKey(): string {
  return new Date().toISOString().slice(0, 10);
}
function hourUtcKey(): string {
  return new Date().toISOString().slice(0, 13);
}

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

  const now = Date.now();
  const previous = otpStore.get(digits);
  if (previous && now - previous.createdAt < OTP_RESEND_MS) {
    const waitSecs = Math.ceil((OTP_RESEND_MS - (now - previous.createdAt)) / 1000);
    res.status(429).json({ error: `Please wait ${waitSecs}s before requesting another code.` });
    return;
  }

  // Cost-protection: per-phone daily limit (max 3/day)
  const dayKey = todayUtcKey();
  const pRec = phoneDailyCount.get(digits);
  if (pRec && pRec.day === dayKey && pRec.count >= MAX_SMS_PER_PHONE_PER_DAY) {
    res.status(429).json({ error: "Daily OTP limit reached for this number. Please try again tomorrow." });
    return;
  }

  // Cost-protection: per-IP hourly limit (max 6/hour)
  const clientIp = String(req.headers["x-forwarded-for"] || req.ip || "unknown").split(",")[0].trim();
  const hrKey = hourUtcKey();
  const ipRec = ipHourlyCount.get(clientIp);
  if (ipRec && ipRec.hourKey === hrKey && ipRec.count >= MAX_SMS_PER_IP_PER_HOUR) {
    res.status(429).json({ error: "Too many OTP requests from this network. Please wait an hour." });
    return;
  }

  // Cost-protection: global daily SMS circuit breaker
  if (globalDailySms.day !== dayKey) {
    globalDailySms = { day: dayKey, count: 0 };
  }
  if (globalDailySms.count >= GLOBAL_DAILY_SMS_CAP) {
    res.status(503).json({ error: "SMS service temporarily at daily capacity. Please try again later." });
    return;
  }

  // 1. Use Twilio Verify ONLY when explicitly enabled (ENABLE_TWILIO_VERIFY=true);
  //    otherwise use the built-in fresh 6-digit OTP + native Hadaf OTP notification flow.
  const useTwilioVerify = process.env.ENABLE_TWILIO_VERIFY === "true";
  const sentViaVerify = useTwilioVerify ? await sendTwilioVerifyOtp(`+${digits}`) : false;
  let smsDelivered = sentViaVerify;
  let code = "";

  if (sentViaVerify) {
    otpStore.set(digits, {
      code: "",
      provider: "twilio_verify",
      expires: now + OTP_TTL_MS,
      createdAt: now,
      attempts: 0,
      country,
    });
  } else {
    code = String(randomInt(100000, 1000000));
    otpStore.set(digits, {
      code,
      provider: "local",
      expires: now + OTP_TTL_MS,
      createdAt: now,
      attempts: 0,
      country,
    });
    console.log(`[Auth] Fallback one-time code for +${digits}: ${code} (valid 5 minutes)`);
    smsDelivered = await sendOtpSms(`+${digits}`, code, country);
  }

  if (smsDelivered) {
    phoneDailyCount.set(digits, { day: dayKey, count: (pRec && pRec.day === dayKey ? pRec.count : 0) + 1 });
    ipHourlyCount.set(clientIp, { hourKey: hrKey, count: (ipRec && ipRec.hourKey === hrKey ? ipRec.count : 0) + 1 });
    globalDailySms.count += 1;
  }

  res.json({
    sent: true,
    smsDelivered,
    resendAfterSeconds: Math.round(OTP_RESEND_MS / 1000),
    ...(!sentViaVerify && exposeOtpInResponse() ? { devOtp: code } : {}),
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

  if (entry.provider === "twilio_verify") {
    const approved = await checkTwilioVerifyOtp(`+${cleanPhone}`, submittedOtp);
    if (!approved) {
      res.status(400).json({ error: "Incorrect code. Please try again." });
      return;
    }
  } else if (submittedOtp !== entry.code) {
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
