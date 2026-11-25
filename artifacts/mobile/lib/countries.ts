export interface CountryOption {
  code: string;     // ISO-3166 alpha-2 (e.g. "IN", "US")
  name: string;     // Display name
  dialCode: string; // E.164 dial code (e.g. "+91", "+1")
  flag: string;     // Emoji flag
}

export const COUNTRY_OPTIONS: CountryOption[] = [
  { code: "IN", name: "India", dialCode: "+91", flag: "🇮🇳" },
  { code: "US", name: "United States", dialCode: "+1", flag: "🇺🇸" },
  { code: "GB", name: "United Kingdom", dialCode: "+44", flag: "🇬🇧" },
  { code: "AE", name: "United Arab Emirates", dialCode: "+971", flag: "🇦🇪" },
  { code: "SA", name: "Saudi Arabia", dialCode: "+966", flag: "🇸🇦" },
  { code: "CA", name: "Canada", dialCode: "+1", flag: "🇨🇦" },
  { code: "AU", name: "Australia", dialCode: "+61", flag: "🇦🇺" },
  { code: "DE", name: "Germany", dialCode: "+49", flag: "🇩🇪" },
  { code: "FR", name: "France", dialCode: "+33", flag: "🇫🇷" },
  { code: "SG", name: "Singapore", dialCode: "+65", flag: "🇸🇬" },
  { code: "PK", name: "Pakistan", dialCode: "+92", flag: "🇵🇰" },
  { code: "BD", name: "Bangladesh", dialCode: "+880", flag: "🇧🇩" },
  { code: "MY", name: "Malaysia", dialCode: "+60", flag: "🇲🇾" },
  { code: "ID", name: "Indonesia", dialCode: "+62", flag: "🇮🇩" },
  { code: "QA", name: "Qatar", dialCode: "+974", flag: "🇶🇦" },
  { code: "KW", name: "Kuwait", dialCode: "+965", flag: "🇰🇼" },
  { code: "OM", name: "Oman", dialCode: "+968", flag: "🇴🇲" },
  { code: "BH", name: "Bahrain", dialCode: "+973", flag: "🇧🇭" },
  { code: "NL", name: "Netherlands", dialCode: "+31", flag: "🇳🇱" },
  { code: "OTHER", name: "Other Country", dialCode: "+1", flag: "🌍" },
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
