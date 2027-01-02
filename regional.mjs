// JEVEXA Regional Core (r179 Batch 1) — pure, DOM-free regional engine.
// Single source of truth for timezone / date / time / number formatting,
// greetings, travel detection and regional-preference sync merging.
// No hardcoded UTC offsets anywhere: every zone conversion goes through
// Intl with an IANA time-zone name, so DST (UK BST, US, AU, NZ, ...)
// and fractional offsets (Kathmandu +05:45) are always correct.
//
// Preference shape (user_metadata.regional, localStorage mirror):
//   { v: 1, timezone: '' | IANA,           // '' = Auto (device zone)
//     dateFormat: 'auto'|'dmy'|'mdy'|'ymd'|'long',
//     timeFormat: 'auto'|'12h'|'24h',
//     weekStart: 'auto'|'sun'|'mon'|'sat',
//     numberLocale: 'auto' | BCP-47,       // 'auto' = follow app language
//     greeting: boolean, travelPrompt: boolean, updated_at: epoch-ms }

export const REGIONAL_PREFS_VERSION = 1;
export const TRAVEL_DISMISS_MS = 30 * 24 * 60 * 60 * 1000;

export const DATE_FORMATS = Object.freeze(["auto", "dmy", "mdy", "ymd", "long"]);
export const TIME_FORMATS = Object.freeze(["auto", "12h", "24h"]);
export const WEEK_STARTS = Object.freeze(["auto", "sun", "mon", "sat"]);

// App-language code -> Intl locale (mirrors i18n.js REGISTRY intl values).
export const APP_LANGUAGE_LOCALES = Object.freeze({
  auto: "en-US",
  en: "en-US",
  roman_urdu: "en-PK",
  urdu: "ur-PK",
  hindi: "hi-IN",
  es: "es-ES",
  fr: "fr-FR",
  de: "de-DE",
  ar: "ar-EG"
});

export function validZone(tz) {
  if (!tz || typeof tz !== "string") return false;
  const zone = tz.trim();
  if (!zone || zone.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export function deviceZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

// Manual zone wins; Auto ('') and invalid values fall back to the device
// zone. Accepts a prefs object, a bare zone string, or null/undefined.
export function effectiveZone(prefs, fallbackDeviceZone) {
  const manual = typeof prefs === "string"
    ? prefs.trim()
    : String(prefs?.timezone || "").trim();
  if (manual && validZone(manual)) return manual;
  const device = typeof fallbackDeviceZone === "string" && fallbackDeviceZone.trim()
    ? fallbackDeviceZone.trim()
    : deviceZone();
  return validZone(device) ? device : "UTC";
}

function validLocaleTag(tag) {
  if (!tag || typeof tag !== "string") return null;
  const clean = tag.trim();
  if (!clean || clean.length > 35 || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(clean)) return null;
  try {
    const [canonical] = Intl.NumberFormat.supportedLocalesOf(clean);
    return canonical || null;
  } catch {
    return null;
  }
}

function normalizeDateFormat(value) {
  const v = String(value || "").trim().toLowerCase().replace(/[\s/_-]+/g, "");
  if (["dmy", "ddmmyyyy", "daymonthyear"].includes(v)) return "dmy";
  if (["mdy", "mmddyyyy", "monthdayyear"].includes(v)) return "mdy";
  if (["ymd", "yyyymmdd", "iso", "yearmonthday"].includes(v)) return "ymd";
  if (["long", "full", "medium"].includes(v)) return "long";
  return "auto";
}

function normalizeTimeFormat(value) {
  const v = String(value || "").trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (["12h", "12", "h12", "12hour"].includes(v)) return "12h";
  if (["24h", "24", "h23", "h24", "24hour"].includes(v)) return "24h";
  return "auto";
}

function normalizeWeekStart(value) {
  if (value === 0 || value === "0") return "sun";
  if (value === 1 || value === "1") return "mon";
  if (value === 6 || value === "6") return "sat";
  const v = String(value || "").trim().toLowerCase();
  if (["sun", "sunday"].includes(v)) return "sun";
  if (["mon", "monday"].includes(v)) return "mon";
  if (["sat", "saturday"].includes(v)) return "sat";
  return "auto";
}

function normalizeBool(value, fallback) {
  if (typeof value === "boolean") return value;
  if (value === "true" || value === 1) return true;
  if (value === "false" || value === 0) return false;
  return fallback;
}

// Always returns a complete, safe prefs object. Unknown/invalid fields
// fall back to Auto/defaults instead of throwing or leaking raw input.
// `legacyTimezone` (old user_metadata.timezone) fills the zone only when
// the regional object carries no zone of its own.
export function normalizeRegionalPrefs(input, legacyTimezone) {
  const raw = typeof input === "string" ? { timezone: input }
    : (input && typeof input === "object" ? input : {});
  let timezone = String(raw.timezone ?? raw.timeZone ?? raw.tz ?? "").trim();
  if (!timezone && typeof legacyTimezone === "string") timezone = legacyTimezone.trim();
  if (timezone.toLowerCase() === "auto") timezone = "";
  if (timezone && !validZone(timezone)) timezone = "";
  const numberRaw = String(raw.numberLocale ?? raw.number_locale ?? raw.locale ?? "auto").trim();
  const numberLocale = (!numberRaw || numberRaw.toLowerCase() === "auto" || numberRaw.toLowerCase() === "app")
    ? "auto"
    : (validLocaleTag(numberRaw) || "auto");
  const updated = Number(raw.updated_at ?? raw.updatedAt ?? 0);
  return {
    v: REGIONAL_PREFS_VERSION,
    timezone,
    dateFormat: normalizeDateFormat(raw.dateFormat ?? raw.date_format),
    timeFormat: normalizeTimeFormat(raw.timeFormat ?? raw.time_format),
    weekStart: normalizeWeekStart(raw.weekStart ?? raw.week_start),
    numberLocale,
    greeting: normalizeBool(raw.greeting, true),
    travelPrompt: normalizeBool(raw.travelPrompt ?? raw.travel_prompt, true),
    updated_at: Number.isFinite(updated) && updated > 0 ? Math.floor(updated) : 0
  };
}

export function defaultRegionalPrefs() {
  return normalizeRegionalPrefs(null);
}

// Newer timestamp wins as a whole object. This is the stale-Auto fix:
// an explicit Auto choice (timezone '') saved on one device carries a
// fresh updated_at, so it beats — and clears — an older manual-zone
// mirror on another device instead of being ignored as "empty".
// Legacy untimestamped copies (updated_at 0 on both sides) keep the
// local/manual value, mirroring the language-sync migration rule.
export function mergeRegionalPrefs(local, remote) {
  const localPrefs = local == null ? null : normalizeRegionalPrefs(local);
  const remotePrefs = remote == null ? null : normalizeRegionalPrefs(remote);
  if (!localPrefs) return remotePrefs || defaultRegionalPrefs();
  if (!remotePrefs) return localPrefs;
  if (remotePrefs.updated_at > localPrefs.updated_at) return remotePrefs;
  if (localPrefs.updated_at > remotePrefs.updated_at) return localPrefs;
  // Equal stamps: a stamped account copy wins; two legacy (0) copies
  // keep local so a pre-regional manual zone is never silently wiped.
  return remotePrefs.updated_at > 0 ? remotePrefs : localPrefs;
}

// Resolve the Intl locale for a call: explicit numberLocale wins, then
// the app language (so formatting follows the UI language), then the
// caller's locale option, then the device default.
export function resolveLocale(prefs, options = {}) {
  const normalized = normalizeRegionalPrefs(prefs);
  if (normalized.numberLocale !== "auto") return normalized.numberLocale;
  const appLang = options.appLanguage || options.language;
  if (appLang && APP_LANGUAGE_LOCALES[String(appLang).toLowerCase()]) {
    return APP_LANGUAGE_LOCALES[String(appLang).toLowerCase()];
  }
  return validLocaleTag(options.locale) || undefined;
}

function toDate(value) {
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

const PREF_KEYS = ["timezone", "timeZone", "tz", "dateFormat", "date_format",
  "timeFormat", "time_format", "weekStart", "week_start", "numberLocale",
  "number_locale", "greeting", "travelPrompt", "travel_prompt", "updated_at", "v"];

// Flexible call shapes for every formatter:
//   fn(value) · fn(value, prefs) · fn(value, prefs, intlOptions)
//   fn(value, { prefs, locale, appLanguage, timeZone, ...intlOptions })
function resolveContext(arg2, arg3) {
  let prefs = null;
  let options = {};
  if (arg2 && typeof arg2 === "object") {
    const looksLikePrefs = PREF_KEYS.some((k) => k in arg2);
    if (arg2.prefs || looksLikePrefs) {
      prefs = arg2.prefs || arg2;
      options = { ...arg2 };
      delete options.prefs;
      for (const k of PREF_KEYS) delete options[k];
    } else {
      options = { ...arg2 };
    }
  } else if (typeof arg2 === "string") {
    prefs = { timezone: arg2 };
  }
  if (arg3 && typeof arg3 === "object") options = { ...options, ...arg3 };
  const normalized = normalizeRegionalPrefs(prefs);
  const zone = options.timeZone && validZone(options.timeZone)
    ? options.timeZone
    : effectiveZone(normalized, options.deviceZone);
  const locale = resolveLocale(normalized, options);
  return { prefs: normalized, options, zone, locale };
}

function hourCycleFor(prefs, options) {
  if (options.hourCycle) return options.hourCycle;
  if (typeof options.hour12 === "boolean") return undefined; // caller wins
  if (prefs.timeFormat === "12h") return "h12";
  if (prefs.timeFormat === "24h") return "h23";
  return undefined;
}

// Explicit DMY/MDY/YMD order is built from parts: Intl option order does
// not control field order, the locale does — parts guarantee the order
// the user picked in every language.
function explicitDate(date, ctx) {
  const parts = new Intl.DateTimeFormat(ctx.locale, {
    timeZone: ctx.zone, day: "2-digit", month: "2-digit", year: "numeric"
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value || "";
  const [d, m, y] = [get("day"), get("month"), get("year")];
  if (ctx.prefs.dateFormat === "mdy") return `${m}/${d}/${y}`;
  if (ctx.prefs.dateFormat === "ymd") return `${y}-${m}-${d}`;
  return `${d}/${m}/${y}`;
}

const DATE_OPTION_KEYS = ["dateStyle", "weekday", "year", "month", "day", "era"];
const TIME_OPTION_KEYS = ["timeStyle", "hour", "minute", "second", "dayPeriod", "fractionalSecondDigits"];
const hasAny = (obj, keys) => keys.some((k) => obj[k] !== undefined);

export function formatDate(value, arg2, arg3) {
  const date = toDate(value);
  if (!date) return "—";
  const ctx = resolveContext(arg2, arg3);
  try {
    if (!hasAny(ctx.options, DATE_OPTION_KEYS) && ["dmy", "mdy", "ymd"].includes(ctx.prefs.dateFormat)) {
      return explicitDate(date, ctx);
    }
    const opts = { ...ctx.options, timeZone: ctx.zone };
    delete opts.locale; delete opts.appLanguage; delete opts.language; delete opts.deviceZone;
    if (!hasAny(opts, DATE_OPTION_KEYS)) {
      opts.dateStyle = ctx.prefs.dateFormat === "long" ? "long" : "medium";
    }
    return new Intl.DateTimeFormat(ctx.locale, opts).format(date);
  } catch {
    return date.toLocaleDateString();
  }
}

export function formatTime(value, arg2, arg3) {
  const date = toDate(value);
  if (!date) return "";
  const ctx = resolveContext(arg2, arg3);
  try {
    const opts = { ...ctx.options, timeZone: ctx.zone };
    delete opts.locale; delete opts.appLanguage; delete opts.language; delete opts.deviceZone;
    if (!hasAny(opts, TIME_OPTION_KEYS)) {
      opts.hour = "2-digit";
      opts.minute = "2-digit";
    }
    const cycle = hourCycleFor(ctx.prefs, opts);
    if (cycle) opts.hourCycle = cycle;
    return new Intl.DateTimeFormat(ctx.locale, opts).format(date);
  } catch {
    return date.toLocaleTimeString();
  }
}

export function formatDateTime(value, arg2, arg3) {
  const date = toDate(value);
  if (!date) return "—";
  const ctx = resolveContext(arg2, arg3);
  try {
    const callerShaped = hasAny(ctx.options, [...DATE_OPTION_KEYS, ...TIME_OPTION_KEYS]);
    if (!callerShaped && ["dmy", "mdy", "ymd"].includes(ctx.prefs.dateFormat)) {
      return `${explicitDate(date, ctx)}, ${formatTime(date, ctx.prefs, ctx.options)}`;
    }
    const opts = { ...ctx.options, timeZone: ctx.zone };
    delete opts.locale; delete opts.appLanguage; delete opts.language; delete opts.deviceZone;
    if (!callerShaped) {
      opts.dateStyle = ctx.prefs.dateFormat === "long" ? "long" : "medium";
      opts.timeStyle = "short";
    }
    const cycle = hourCycleFor(ctx.prefs, opts);
    if (cycle) {
      // timeStyle + hourCycle is valid; keep both so 12h/24h is honoured.
      opts.hourCycle = cycle;
    }
    return new Intl.DateTimeFormat(ctx.locale, opts).format(date);
  } catch {
    return date.toLocaleString();
  }
}

// Numbers: explicit numberLocale is respected exactly (digits included).
// Auto follows the app language with Latin digits, matching the i18n
// engine's policy so credit/price-style numbers stay exact and readable.
export function formatNumber(value, arg2, arg3) {
  const num = Number(value);
  if (!Number.isFinite(num)) return "—";
  const ctx = resolveContext(arg2, arg3);
  const opts = { ...ctx.options };
  delete opts.locale; delete opts.appLanguage; delete opts.language;
  delete opts.deviceZone; delete opts.timeZone;
  let locale = ctx.locale;
  if (locale && ctx.prefs.numberLocale === "auto" && !/-u-/.test(locale)) {
    locale = `${locale}-u-nu-latn`;
  }
  try {
    return new Intl.NumberFormat(locale, opts).format(num);
  } catch {
    return num.toLocaleString("en-US", opts);
  }
}

export function formatRelative(value, arg2, arg3) {
  const date = toDate(value);
  if (!date) return "—";
  const ctx = resolveContext(arg2, arg3);
  const now = toDate(ctx.options.now) || new Date();
  const diffMs = date.getTime() - now.getTime();
  const abs = Math.abs(diffMs);
  const units = [
    ["year", 365.25 * 24 * 3600e3], ["month", 30.44 * 24 * 3600e3],
    ["week", 7 * 24 * 3600e3], ["day", 24 * 3600e3],
    ["hour", 3600e3], ["minute", 60e3], ["second", 1e3]
  ];
  const [unit, size] = units.find(([, s]) => abs >= s) || ["second", 1e3];
  const amount = Math.round(diffMs / size);
  try {
    return new Intl.RelativeTimeFormat(ctx.locale, {
      numeric: ctx.options.numeric || "auto",
      style: ctx.options.style || "long"
    }).format(amount, unit);
  } catch {
    return formatDate(date, ctx.prefs, ctx.options);
  }
}

// Calendar-day key (YYYY-MM-DD) in the effective zone — Today/Yesterday
// grouping must follow the user's zone, not UTC or the device zone.
export function dayKey(value, arg2, arg3) {
  const date = toDate(value);
  if (!date) return "";
  const ctx = resolveContext(arg2, arg3);
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: ctx.zone, year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(date);
    const get = (type) => parts.find((p) => p.type === type)?.value || "";
    return `${get("year")}-${get("month")}-${get("day")}`;
  } catch {
    return date.toDateString();
  }
}

export function hourInZone(value, arg2, arg3) {
  const date = toDate(value);
  if (!date) return NaN;
  const ctx = resolveContext(arg2, arg3);
  try {
    const hour = new Intl.DateTimeFormat("en-GB", {
      timeZone: ctx.zone, hour: "2-digit", hourCycle: "h23"
    }).formatToParts(date).find((p) => p.type === "hour")?.value;
    return Number(hour) % 24;
  } catch {
    return date.getHours();
  }
}

// 05–11 morning · 12–16 afternoon · 17–20 evening · 21–04 night.
export function greetingKey(hourOrDate, arg2, arg3) {
  const hour = typeof hourOrDate === "number"
    ? ((Math.floor(hourOrDate) % 24) + 24) % 24
    : hourInZone(hourOrDate ?? new Date(), arg2, arg3);
  if (!Number.isFinite(hour)) return "morning";
  if (hour >= 5 && hour <= 11) return "morning";
  if (hour >= 12 && hour <= 16) return "afternoon";
  if (hour >= 17 && hour <= 20) return "evening";
  return "night";
}

const GREETINGS = Object.freeze({
  en: {
    morning: ["Good morning", "Morning! Ready when you are", "Good morning — let's get things done"],
    afternoon: ["Good afternoon", "Afternoon! How can I help?", "Good afternoon — what's next?"],
    evening: ["Good evening", "Evening! How can I help?", "Good evening — let's wrap up well"],
    night: ["Working late?", "Good evening — still going strong", "Late night session? I'm here"]
  },
  roman_urdu: {
    morning: ["Subah bakhair", "Subah bakhair! Aaj kya karna hai?", "Assalam-o-Alaikum, subah bakhair"],
    afternoon: ["Dopahar bakhair", "Assalam-o-Alaikum! Kya madad karoon?", "Dopahar bakhair — kya plan hai?"],
    evening: ["Shaam bakhair", "Assalam-o-Alaikum! Shaam bakhair", "Shaam bakhair — kya karna hai?"],
    night: ["Raat ko bhi kaam?", "Assalam-o-Alaikum! Main hazir hoon", "Der raat session? Main saath hoon"]
  },
  urdu: {
    morning: ["صبح بخیر", "السلام علیکم، صبح بخیر", "صبح بخیر! آج کیا کرنا ہے؟"],
    afternoon: ["السلام علیکم", "دوپہر بخیر", "السلام علیکم! کیا مدد کروں؟"],
    evening: ["شام بخیر", "السلام علیکم، شام بخیر", "شام بخیر! کیا کرنا ہے؟"],
    night: ["رات کو بھی کام؟", "السلام علیکم! میں حاضر ہوں", "دیر رات سیشن؟ میں ساتھ ہوں"]
  },
  hindi: {
    morning: ["सुप्रभात", "नमस्ते, सुप्रभात", "सुप्रभात! आज क्या करना है?"],
    afternoon: ["नमस्ते", "शुभ दोपहर", "नमस्ते! मैं कैसे मदद करूँ?"],
    evening: ["शुभ संध्या", "नमस्ते, शुभ संध्या", "शुभ संध्या! क्या करना है?"],
    night: ["देर रात काम?", "नमस्ते! मैं यहाँ हूँ", "रात का सेशन? मैं साथ हूँ"]
  },
  ar: {
    morning: ["صباح الخير", "السلام عليكم، صباح الخير", "صباح الخير! كيف أستطيع المساعدة؟"],
    afternoon: ["السلام عليكم", "نهارك سعيد", "السلام عليكم! كيف أستطيع المساعدة؟"],
    evening: ["مساء الخير", "السلام عليكم، مساء الخير", "مساء الخير! كيف أستطيع المساعدة؟"],
    night: ["تعمل في وقت متأخر؟", "السلام عليكم! أنا هنا", "جلسة ليلية؟ أنا معك"]
  },
  es: {
    morning: ["Buenos días", "¡Buenos días! ¿En qué te ayudo?", "Buenos días, empecemos"],
    afternoon: ["Buenas tardes", "¡Buenas tardes! ¿En qué te ayudo?", "Buenas tardes, ¿qué sigue?"],
    evening: ["Buenas tardes", "¡Buenas noches! ¿En qué te ayudo?", "Buenas tardes, cerremos bien el día"],
    night: ["¿Trabajando hasta tarde?", "Buenas noches, aquí estoy", "¿Sesión nocturna? Te acompaño"]
  },
  fr: {
    morning: ["Bonjour", "Bonjour ! Comment puis-je aider ?", "Bonjour, commençons"],
    afternoon: ["Bonjour", "Bon après-midi ! Comment puis-je aider ?", "Bonjour, quelle est la suite ?"],
    evening: ["Bonsoir", "Bonsoir ! Comment puis-je aider ?", "Bonsoir, finissons bien la journée"],
    night: ["Vous travaillez tard ?", "Bonsoir, je suis là", "Session de nuit ? Je vous accompagne"]
  },
  de: {
    morning: ["Guten Morgen", "Guten Morgen! Wie kann ich helfen?", "Guten Morgen, legen wir los"],
    afternoon: ["Guten Tag", "Guten Tag! Wie kann ich helfen?", "Guten Tag, was steht an?"],
    evening: ["Guten Abend", "Guten Abend! Wie kann ich helfen?", "Guten Abend, runden wir den Tag ab"],
    night: ["Noch spät am Arbeiten?", "Guten Abend, ich bin da", "Nachtsession? Ich bin dabei"]
  }
});

export function normalizeGreetingLanguage(lang) {
  const v = String(lang || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (["roman_urdu", "romanurdu", "ur_latn", "hinglish"].includes(v)) return "roman_urdu";
  if (["urdu", "ur"].includes(v)) return "urdu";
  if (["hindi", "hi"].includes(v)) return "hindi";
  if (["ar", "arabic"].includes(v)) return "ar";
  if (["es", "spanish"].includes(v)) return "es";
  if (["fr", "french"].includes(v)) return "fr";
  if (["de", "german"].includes(v)) return "de";
  return "en";
}

// Deterministic variant per day (stable within a day, rotates daily).
// options: { name, now, seed, variant } — name is appended warmly.
export function greetingText(lang, key, options = {}) {
  const language = normalizeGreetingLanguage(lang);
  const bucket = ["morning", "afternoon", "evening", "night"].includes(key) ? key : "morning";
  const pool = GREETINGS[language][bucket];
  let index = 0;
  if (Number.isInteger(options.variant)) {
    index = ((options.variant % pool.length) + pool.length) % pool.length;
  } else {
    const seedSource = options.seed ?? dayKey(options.now || new Date(), options.prefs);
    let hash = 0;
    for (const ch of String(seedSource)) hash = ((hash * 31) + ch.charCodeAt(0)) >>> 0;
    index = hash % pool.length;
  }
  const base = pool[index];
  const name = String(options.name || "").trim().slice(0, 40);
  if (!name) return base;
  // Question-style variants read badly with ", Name" appended mid-thought;
  // only comma-append to plain greetings, otherwise lead with the name.
  if (/[!?؟]$/.test(base)) return `${name} — ${base}`;
  return `${base}, ${name}`;
}

export function greetingFor(lang, prefs, options = {}) {
  const normalized = normalizeRegionalPrefs(prefs);
  if (!normalized.greeting && options.force !== true) return "";
  const now = options.now || new Date();
  return greetingText(lang, greetingKey(now, normalized, options), { ...options, prefs: normalized, now });
}

// Travel prompt decision. Prompt only when a MANUAL saved zone differs
// from the device zone, the user has not opted out, and no dismissal for
// this zone pair is inside its 30-day window. Auto never prompts.
// GPS / IP country are never consulted — device zone only.
export function travelDecision(savedZone, device, dismissal, now, options = {}) {
  if (savedZone && typeof savedZone === "object" && !Array.isArray(savedZone)) {
    const input = savedZone;
    options = input;
    dismissal = input.dismissal;
    now = input.now;
    device = input.deviceZone;
    savedZone = input.prefs ? normalizeRegionalPrefs(input.prefs).timezone : input.savedZone;
    if (input.prefs && normalizeRegionalPrefs(input.prefs).travelPrompt === false) {
      return { prompt: false, reason: "disabled", savedZone: savedZone || "", deviceZone: device || "" };
    }
  }
  const saved = String(savedZone || "").trim();
  const deviceZ = String(device || "").trim() || deviceZone();
  const at = toDate(now)?.getTime() ?? Date.now();
  const base = { savedZone: saved, deviceZone: deviceZ };
  if (options.travelPrompt === false || options.enabled === false) {
    return { prompt: false, reason: "disabled", ...base };
  }
  if (!saved) return { prompt: false, reason: "auto", ...base };
  if (!validZone(saved)) return { prompt: false, reason: "invalid-saved-zone", ...base };
  if (!validZone(deviceZ)) return { prompt: false, reason: "invalid-device-zone", ...base };
  if (saved === deviceZ) return { prompt: false, reason: "same-zone", ...base };
  if (dismissal === "never" || dismissal?.never === true) {
    return { prompt: false, reason: "never", ...base };
  }
  if (dismissal) {
    const pair = typeof dismissal === "object" ? dismissal.zonePair : null;
    const pairMatches = !pair || pair === `${saved}>${deviceZ}`;
    if (pairMatches) {
      const until = typeof dismissal === "object"
        ? Number(dismissal.dismissedUntil ?? dismissal.until ?? 0)
        : 0;
      const dismissedAt = typeof dismissal === "number"
        ? dismissal
        : Number(dismissal?.dismissedAt ?? dismissal?.at ?? 0);
      const effectiveUntil = until > 0 ? until : (dismissedAt > 0 ? dismissedAt + TRAVEL_DISMISS_MS : 0);
      if (effectiveUntil > at) {
        return { prompt: false, reason: "dismissed", dismissedUntil: effectiveUntil, ...base };
      }
    }
  }
  return { prompt: true, reason: "zone-mismatch", ...base };
}

export function travelDismissal(savedZone, device, now, never = false) {
  const at = toDate(now)?.getTime() ?? Date.now();
  return {
    zonePair: `${String(savedZone || "").trim()}>${String(device || "").trim()}`,
    dismissedAt: at,
    dismissedUntil: at + TRAVEL_DISMISS_MS,
    never: never === true
  };
}

// Next UTC midnight strictly after `now` (quota-reset countdowns).
export function nextUtcMidnight(now) {
  const date = toDate(now) || new Date();
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1));
}

export function countdownParts(target, now) {
  let totalMs;
  if (typeof target === "number" && now === undefined) {
    totalMs = target;
  } else {
    const targetDate = toDate(target);
    const nowDate = toDate(now) || new Date();
    totalMs = targetDate ? targetDate.getTime() - nowDate.getTime() : 0;
  }
  const clamped = Math.max(0, Math.floor(totalMs));
  const totalSeconds = Math.floor(clamped / 1000);
  return {
    totalMs: clamped,
    totalSeconds,
    days: Math.floor(totalSeconds / 86400),
    hours: Math.floor((totalSeconds % 86400) / 3600),
    minutes: Math.floor((totalSeconds % 3600) / 60),
    seconds: totalSeconds % 60,
    expired: totalMs <= 0
  };
}

// Week start as 0=Sunday..6=Saturday. Auto follows the locale's week
// info (Intl.Locale weekInfo: 1=Monday..7=Sunday) when available.
export function weekStartDay(prefs, options = {}) {
  const normalized = normalizeRegionalPrefs(prefs);
  if (normalized.weekStart === "sun") return 0;
  if (normalized.weekStart === "mon") return 1;
  if (normalized.weekStart === "sat") return 6;
  try {
    const locale = resolveLocale(normalized, options) || "en-US";
    const firstDay = new Intl.Locale(locale).weekInfo?.firstDay;
    if (firstDay >= 1 && firstDay <= 7) return firstDay % 7;
  } catch { /* fall through */ }
  return 1;
}

// Short offset label for a zone at an instant, e.g. "GMT+5", "GMT+5:45",
// "GMT+1" (BST) — computed by Intl, never from a hardcoded table.
export function zoneOffsetLabel(zone, value, locale) {
  const date = toDate(value) || new Date();
  const target = validZone(zone) ? zone : deviceZone();
  try {
    const part = new Intl.DateTimeFormat(locale || "en", {
      timeZone: target, timeZoneName: "shortOffset", hour: "2-digit"
    }).formatToParts(date).find((p) => p.type === "timeZoneName");
    return part?.value || "";
  } catch {
    return "";
  }
}

export function allTimezones(preferred = []) {
  try {
    const all = typeof Intl.supportedValuesOf === "function"
      ? Intl.supportedValuesOf("timeZone")
      : [];
    if (Array.isArray(all) && all.length > 50) {
      const first = preferred.filter((tz) => all.includes(tz));
      return [...first, ...all.filter((tz) => !first.includes(tz))];
    }
  } catch { /* fall through */ }
  return [...preferred];
}
