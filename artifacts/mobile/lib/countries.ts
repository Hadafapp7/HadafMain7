export interface CountryOption {
  code: string;     // ISO-3166 alpha-2 (e.g. "IN", "US")
  name: string;     // Display name
  dialCode: string; // E.164 dial code (e.g. "+91", "+1")
  flag: string;     // Emoji flag
  minDigits: number;
  maxDigits: number;
  /** Regex that the national phone digits must match (e.g. India mobile starts with 6-9) */
  pattern?: RegExp;
  example: string;
}

export const COUNTRY_OPTIONS: CountryOption[] = [
  { code: "IN", name: "India", dialCode: "+91", flag: "🇮🇳", minDigits: 10, maxDigits: 10, pattern: /^[6-9]\d{9}$/, example: "9876543210" },
  { code: "US", name: "United States", dialCode: "+1", flag: "🇺🇸", minDigits: 10, maxDigits: 10, pattern: /^[2-9]\d{2}[2-9]\d{6}$/, example: "4155552671" },
  { code: "GB", name: "United Kingdom", dialCode: "+44", flag: "🇬🇧", minDigits: 10, maxDigits: 10, pattern: /^7\d{9}$/, example: "7911123456" },
  { code: "AE", name: "United Arab Emirates", dialCode: "+971", flag: "🇦🇪", minDigits: 9, maxDigits: 9, pattern: /^5\d{8}$/, example: "501234567" },
  { code: "SA", name: "Saudi Arabia", dialCode: "+966", flag: "🇸🇦", minDigits: 9, maxDigits: 9, pattern: /^5\d{8}$/, example: "512345678" },
  { code: "CA", name: "Canada", dialCode: "+1", flag: "🇨🇦", minDigits: 10, maxDigits: 10, pattern: /^[2-9]\d{2}[2-9]\d{6}$/, example: "4165550123" },
  { code: "AU", name: "Australia", dialCode: "+61", flag: "🇦🇺", minDigits: 9, maxDigits: 9, pattern: /^4\d{8}$/, example: "412345678" },
  { code: "DE", name: "Germany", dialCode: "+49", flag: "🇩🇪", minDigits: 10, maxDigits: 11, pattern: /^1\d{9,10}$/, example: "15123456789" },
  { code: "FR", name: "France", dialCode: "+33", flag: "🇫🇷", minDigits: 9, maxDigits: 9, pattern: /^[67]\d{8}$/, example: "612345678" },
  { code: "SG", name: "Singapore", dialCode: "+65", flag: "🇸🇬", minDigits: 8, maxDigits: 8, pattern: /^[89]\d{7}$/, example: "91234567" },
  { code: "PK", name: "Pakistan", dialCode: "+92", flag: "🇵🇰", minDigits: 10, maxDigits: 10, pattern: /^3\d{9}$/, example: "3001234567" },
  { code: "BD", name: "Bangladesh", dialCode: "+880", flag: "🇧🇩", minDigits: 10, maxDigits: 10, pattern: /^1[3-9]\d{8}$/, example: "1712345678" },
  { code: "MY", name: "Malaysia", dialCode: "+60", flag: "🇲🇾", minDigits: 9, maxDigits: 10, pattern: /^1\d{8,9}$/, example: "123456789" },
  { code: "ID", name: "Indonesia", dialCode: "+62", flag: "🇮🇩", minDigits: 9, maxDigits: 12, pattern: /^8\d{8,11}$/, example: "81234567890" },
  { code: "QA", name: "Qatar", dialCode: "+974", flag: "🇶🇦", minDigits: 8, maxDigits: 8, pattern: /^[3567]\d{7}$/, example: "55123456" },
  { code: "KW", name: "Kuwait", dialCode: "+965", flag: "🇰🇼", minDigits: 8, maxDigits: 8, pattern: /^[569]\d{7}$/, example: "50123456" },
  { code: "OM", name: "Oman", dialCode: "+968", flag: "🇴🇲", minDigits: 8, maxDigits: 8, pattern: /^[79]\d{7}$/, example: "92123456" },
  { code: "BH", name: "Bahrain", dialCode: "+973", flag: "🇧🇭", minDigits: 8, maxDigits: 8, pattern: /^3\d{7}$/, example: "36123456" },
  { code: "NL", name: "Netherlands", dialCode: "+31", flag: "🇳🇱", minDigits: 9, maxDigits: 9, pattern: /^6\d{8}$/, example: "612345678" },
  { code: "OTHER", name: "Other Country", dialCode: "+1", flag: "🌍", minDigits: 7, maxDigits: 15, example: "1234567890" },
];

export const USER_COUNTRY_STORAGE_KEY = "@hadaf/user_country_v1";

export function findCountryByCode(code?: string | null): CountryOption {
  const upper = (code || "").trim().toUpperCase();
  return (
    COUNTRY_OPTIONS.find((c) => c.code === upper || c.name.toUpperCase() === upper) ??
    COUNTRY_OPTIONS[0]
  );
}

export function findCountryByDialCode(dial?: string | null): CountryOption | undefined {
  const clean = (dial || "").trim();
  return COUNTRY_OPTIONS.find((c) => c.dialCode === clean);
}

/**
 * Validates a national phone number strictly against the selected country's
 * digit length, carrier prefix rules, and fake/repeating digit patterns.
 */
export function validatePhoneForCountry(
  country: CountryOption,
  rawDigits: string
): { valid: boolean; error?: string } {
  const digits = rawDigits.replace(/\D/g, "");
  if (!digits) {
    return { valid: false, error: "Please enter your mobile number." };
  }
  if (digits.length < country.minDigits || digits.length > country.maxDigits) {
    const lenLabel =
      country.minDigits === country.maxDigits
        ? `exactly ${country.minDigits} digits`
        : `${country.minDigits} to ${country.maxDigits} digits`;
    return {
      valid: false,
      error: `${country.name} mobile numbers must be ${lenLabel} (e.g. ${country.example}).`,
    };
  }
  // Reject obvious fake/placeholder numbers (all same digit or simple sequence)
  if (/^(\d)\1+$/.test(digits) || digits === "1234567890" || digits === "0123456789" || digits === "9876543210") {
    return {
      valid: false,
      error: "Please enter a real, active mobile number.",
    };
  }
  if (country.pattern && !country.pattern.test(digits)) {
    return {
      valid: false,
      error: `That doesn't look like a valid ${country.name} mobile number (e.g. ${country.example}).`,
    };
  }
  return { valid: true };
}
