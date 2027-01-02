// JEVEXA email templates (r179) — PURE renderer only.
//
// renderEmail({ type, locale, timezone, currency, vars }) returns
// { subject, html, text, dir, locale, missingFallbacks, missingKeys }.
// This module contains NO send logic, no provider calls and no
// delivery claims: whether email is enabled/sent at all stays with
// the Worker's EMAIL_NOTIFICATIONS_ENABLED flag (OFF by default) and
// the owner's provider/DKIM setup. The unsubscribe URL is a
// placeholder var ({{unsubscribe_url}} unless vars.unsubscribeUrl is
// given) for the sender to substitute at send time.
//
// Locales mirror the site registry (8 languages): en (source),
// roman_urdu, urdu (rtl), hindi, es, fr, de, ar (rtl). A key missing
// from a locale dictionary falls back to English and is counted in
// missingFallbacks — never rendered blank or as a raw key.
// Money uses the shared exact formatMinorAmount (currency.mjs);
// timestamps render in the account timezone with a UTC secondary line.
import { formatMinorAmount } from "./currency.mjs";

export const EMAIL_TYPES = Object.freeze([
  "product_update", "credit_alert", "weekly_summary", "test", "welcome_credits"
]);

// locale key -> { intl tag, dir, html lang } (mirrors i18n.js registry)
export const EMAIL_LOCALES = Object.freeze({
  en: { intl: "en-US", dir: "ltr", lang: "en" },
  roman_urdu: { intl: "en-PK", dir: "ltr", lang: "ur-Latn" },
  urdu: { intl: "ur-PK", dir: "rtl", lang: "ur" },
  hindi: { intl: "hi-IN", dir: "ltr", lang: "hi" },
  es: { intl: "es-ES", dir: "ltr", lang: "es" },
  fr: { intl: "fr-FR", dir: "ltr", lang: "fr" },
  de: { intl: "de-DE", dir: "ltr", lang: "de" },
  ar: { intl: "ar-EG", dir: "rtl", lang: "ar" }
});

const ALIASES = {
  "en-us": "en", "en-gb": "en", english: "en",
  "roman-urdu": "roman_urdu", romanurdu: "roman_urdu", "ur-latn": "roman_urdu",
  ur: "urdu", "ur-pk": "urdu",
  hi: "hindi", "hi-in": "hindi",
  "es-es": "es", "fr-fr": "fr", "de-de": "de",
  "ar-eg": "ar", arabic: "ar"
};

export function normalizeEmailLocale(locale) {
  const key = String(locale || "").trim().toLowerCase().replace(/_/g, "-");
  if (!key || key === "auto") return "en";
  if (ALIASES[key]) return ALIASES[key];
  const underscored = key.replace(/-/g, "_");
  if (EMAIL_LOCALES[underscored]) return underscored;
  const base = key.split("-")[0];
  return ALIASES[base] || (EMAIL_LOCALES[base] ? base : "en");
}

// Dictionaries. Every locale carries every key; English is the source
// and the fallback. Placeholders: {name} {headline} {detail} {plan}
// {credits} {creditsUsed} {balance} {threshold} {amount}.
export const EMAIL_DICTIONARIES = {
  en: {
    greeting: "Hello {name},",
    product_update_subject: "JEVEXA update: {headline}",
    product_update_heading: "{headline}",
    product_update_body: "{detail}\n\nOpen your JEVEXA workspace to see it in action.",
    credit_alert_subject: "JEVEXA credit alert: {balance} credits left",
    credit_alert_heading: "Your credit balance is low",
    credit_alert_body: "Your balance is {balance} credits, at or below your alert level of {threshold} credits on the {plan} plan. Top up with a one-time Boost or upgrade your plan to keep working without interruption.",
    weekly_summary_subject: "Your JEVEXA week: {creditsUsed} credits used",
    weekly_summary_heading: "Your weekly summary",
    weekly_summary_body: "This week you used {creditsUsed} credits on the {plan} plan. Your current balance is {balance} credits.",
    test_subject: "JEVEXA email notifications test",
    test_heading: "Test email",
    test_body: "This is a test of JEVEXA email notifications. If you received it, notification email is working for your account.",
    welcome_credits_subject: "Welcome to JEVEXA: {credits} credits added",
    welcome_credits_heading: "Welcome to JEVEXA",
    welcome_credits_body: "{credits} welcome credits have been added to your account. Use them across all 10 JEVEXA workspaces.",
    amount_line: "Amount: {amount}.",
    timestamp_label: "Time",
    utc_label: "UTC",
    support_line: "Questions? Contact support@jevexaai.com.",
    unsubscribe: "Unsubscribe from these emails"
  },
  roman_urdu: {
    greeting: "Assalam-o-Alaikum {name},",
    product_update_subject: "JEVEXA update: {headline}",
    product_update_heading: "{headline}",
    product_update_body: "{detail}\n\nApna JEVEXA workspace khol kar isay khud dekh lein.",
    credit_alert_subject: "JEVEXA credit alert: {balance} credits reh gaye",
    credit_alert_heading: "Aap ka credit balance kam hai",
    credit_alert_body: "Aap ka balance {balance} credits hai, jo {plan} plan par aap ke alert level {threshold} credits par ya us se kam hai. Kaam bina rukawat jaari rakhne ke liye one-time Boost lein ya plan upgrade karein.",
    weekly_summary_subject: "Aap ka JEVEXA hafta: {creditsUsed} credits istemal hue",
    weekly_summary_heading: "Aap ki haftawar summary",
    weekly_summary_body: "Is hafte aap ne {plan} plan par {creditsUsed} credits istemal kiye. Aap ka mojooda balance {balance} credits hai.",
    test_subject: "JEVEXA email notifications test",
    test_heading: "Test email",
    test_body: "Yeh JEVEXA email notifications ki test email hai. Agar yeh aap ko mil gayi hai to aap ke account ke liye notification email kaam kar raha hai.",
    welcome_credits_subject: "JEVEXA mein khush amdeed: {credits} credits mil gaye",
    welcome_credits_heading: "JEVEXA mein khush amdeed",
    welcome_credits_body: "{credits} welcome credits aap ke account mein shamil kar diye gaye hain. Inhein tamam 10 JEVEXA workspaces mein istemal karein.",
    amount_line: "Raqam: {amount}.",
    timestamp_label: "Waqt",
    utc_label: "UTC",
    support_line: "Sawal hai? support@jevexaai.com par rabta karein.",
    unsubscribe: "In emails se unsubscribe karein"
  },
  urdu: {
    greeting: "السلام علیکم {name}،",
    product_update_subject: "JEVEXA اپڈیٹ: {headline}",
    product_update_heading: "{headline}",
    product_update_body: "{detail}\n\nاسے دیکھنے کے لیے اپنا JEVEXA ورک اسپیس کھولیں۔",
    credit_alert_subject: "JEVEXA کریڈٹ الرٹ: {balance} کریڈٹس باقی ہیں",
    credit_alert_heading: "آپ کا کریڈٹ بیلنس کم ہے",
    credit_alert_body: "آپ کا بیلنس {balance} کریڈٹس ہے، جو {plan} پلان پر آپ کی الرٹ حد {threshold} کریڈٹس پر یا اس سے کم ہے۔ کام بغیر رکاوٹ جاری رکھنے کے لیے ون ٹائم Boost لیں یا پلان اپ گریڈ کریں۔",
    weekly_summary_subject: "آپ کا JEVEXA ہفتہ: {creditsUsed} کریڈٹس استعمال ہوئے",
    weekly_summary_heading: "آپ کا ہفتہ وار خلاصہ",
    weekly_summary_body: "اس ہفتے آپ نے {plan} پلان پر {creditsUsed} کریڈٹس استعمال کیے۔ آپ کا موجودہ بیلنس {balance} کریڈٹس ہے۔",
    test_subject: "JEVEXA ای میل نوٹیفکیشنز ٹیسٹ",
    test_heading: "ٹیسٹ ای میل",
    test_body: "یہ JEVEXA ای میل نوٹیفکیشنز کی ٹیسٹ ای میل ہے۔ اگر یہ آپ کو مل گئی ہے تو آپ کے اکاؤنٹ کے لیے نوٹیفکیشن ای میل کام کر رہا ہے۔",
    welcome_credits_subject: "JEVEXA میں خوش آمدید: {credits} کریڈٹس مل گئے",
    welcome_credits_heading: "JEVEXA میں خوش آمدید",
    welcome_credits_body: "{credits} ویلکم کریڈٹس آپ کے اکاؤنٹ میں شامل کر دیے گئے ہیں۔ انہیں تمام 10 JEVEXA ورک اسپیسز میں استعمال کریں۔",
    amount_line: "رقم: {amount}۔",
    timestamp_label: "وقت",
    utc_label: "UTC",
    support_line: "کوئی سوال ہے؟ support@jevexaai.com پر رابطہ کریں۔",
    unsubscribe: "ان ای میلز سے ان سبسکرائب کریں"
  },
  hindi: {
    greeting: "नमस्ते {name},",
    product_update_subject: "JEVEXA अपडेट: {headline}",
    product_update_heading: "{headline}",
    product_update_body: "{detail}\n\nइसे देखने के लिए अपना JEVEXA वर्कस्पेस खोलें।",
    credit_alert_subject: "JEVEXA क्रेडिट अलर्ट: {balance} क्रेडिट बचे हैं",
    credit_alert_heading: "आपका क्रेडिट बैलेंस कम है",
    credit_alert_body: "आपका बैलेंस {balance} क्रेडिट है, जो {plan} प्लान पर आपके अलर्ट स्तर {threshold} क्रेडिट पर या उससे कम है। काम बिना रुकावट जारी रखने के लिए वन-टाइम Boost लें या प्लान अपग्रेड करें।",
    weekly_summary_subject: "आपका JEVEXA सप्ताह: {creditsUsed} क्रेडिट उपयोग हुए",
    weekly_summary_heading: "आपका साप्ताहिक सारांश",
    weekly_summary_body: "इस सप्ताह आपने {plan} प्लान पर {creditsUsed} क्रेडिट उपयोग किए। आपका वर्तमान बैलेंस {balance} क्रेडिट है।",
    test_subject: "JEVEXA ईमेल नोटिफिकेशन टेस्ट",
    test_heading: "टेस्ट ईमेल",
    test_body: "यह JEVEXA ईमेल नोटिफिकेशन की टेस्ट ईमेल है। यदि यह आपको मिल गई है तो आपके खाते के लिए नोटिफिकेशन ईमेल काम कर रहा है।",
    welcome_credits_subject: "JEVEXA में स्वागत है: {credits} क्रेडिट मिले",
    welcome_credits_heading: "JEVEXA में स्वागत है",
    welcome_credits_body: "{credits} वेलकम क्रेडिट आपके खाते में जोड़ दिए गए हैं। इन्हें सभी 10 JEVEXA वर्कस्पेस में उपयोग करें।",
    amount_line: "राशि: {amount}।",
    timestamp_label: "समय",
    utc_label: "UTC",
    support_line: "कोई सवाल है? support@jevexaai.com पर संपर्क करें।",
    unsubscribe: "इन ईमेल से अनसब्सक्राइब करें"
  },
  es: {
    greeting: "Hola {name},",
    product_update_subject: "Novedades de JEVEXA: {headline}",
    product_update_heading: "{headline}",
    product_update_body: "{detail}\n\nAbre tu espacio de trabajo de JEVEXA para verlo en acción.",
    credit_alert_subject: "Alerta de créditos JEVEXA: quedan {balance} créditos",
    credit_alert_heading: "Tu saldo de créditos es bajo",
    credit_alert_body: "Tu saldo es de {balance} créditos, en o por debajo de tu nivel de alerta de {threshold} créditos en el plan {plan}. Recarga con un Boost único o mejora tu plan para seguir trabajando sin interrupciones.",
    weekly_summary_subject: "Tu semana en JEVEXA: {creditsUsed} créditos usados",
    weekly_summary_heading: "Tu resumen semanal",
    weekly_summary_body: "Esta semana usaste {creditsUsed} créditos en el plan {plan}. Tu saldo actual es de {balance} créditos.",
    test_subject: "Prueba de notificaciones por correo de JEVEXA",
    test_heading: "Correo de prueba",
    test_body: "Este es un correo de prueba de las notificaciones de JEVEXA. Si lo recibiste, el correo de notificaciones funciona para tu cuenta.",
    welcome_credits_subject: "Bienvenido a JEVEXA: {credits} créditos añadidos",
    welcome_credits_heading: "Bienvenido a JEVEXA",
    welcome_credits_body: "Se han añadido {credits} créditos de bienvenida a tu cuenta. Úsalos en los 10 espacios de trabajo de JEVEXA.",
    amount_line: "Importe: {amount}.",
    timestamp_label: "Hora",
    utc_label: "UTC",
    support_line: "¿Preguntas? Escribe a support@jevexaai.com.",
    unsubscribe: "Cancelar la suscripción a estos correos"
  },
  fr: {
    greeting: "Bonjour {name},",
    product_update_subject: "Nouveauté JEVEXA : {headline}",
    product_update_heading: "{headline}",
    product_update_body: "{detail}\n\nOuvrez votre espace de travail JEVEXA pour le voir en action.",
    credit_alert_subject: "Alerte crédits JEVEXA : il reste {balance} crédits",
    credit_alert_heading: "Votre solde de crédits est faible",
    credit_alert_body: "Votre solde est de {balance} crédits, au niveau ou en dessous de votre seuil d'alerte de {threshold} crédits sur le plan {plan}. Rechargez avec un Boost unique ou passez à un plan supérieur pour continuer sans interruption.",
    weekly_summary_subject: "Votre semaine JEVEXA : {creditsUsed} crédits utilisés",
    weekly_summary_heading: "Votre résumé hebdomadaire",
    weekly_summary_body: "Cette semaine, vous avez utilisé {creditsUsed} crédits sur le plan {plan}. Votre solde actuel est de {balance} crédits.",
    test_subject: "Test des notifications e-mail JEVEXA",
    test_heading: "E-mail de test",
    test_body: "Ceci est un e-mail de test des notifications JEVEXA. Si vous l'avez reçu, l'e-mail de notification fonctionne pour votre compte.",
    welcome_credits_subject: "Bienvenue sur JEVEXA : {credits} crédits ajoutés",
    welcome_credits_heading: "Bienvenue sur JEVEXA",
    welcome_credits_body: "{credits} crédits de bienvenue ont été ajoutés à votre compte. Utilisez-les dans les 10 espaces de travail JEVEXA.",
    amount_line: "Montant : {amount}.",
    timestamp_label: "Heure",
    utc_label: "UTC",
    support_line: "Des questions ? Contactez support@jevexaai.com.",
    unsubscribe: "Se désabonner de ces e-mails"
  },
  de: {
    greeting: "Hallo {name},",
    product_update_subject: "JEVEXA-Update: {headline}",
    product_update_heading: "{headline}",
    product_update_body: "{detail}\n\nÖffnen Sie Ihren JEVEXA-Arbeitsbereich, um es in Aktion zu sehen.",
    credit_alert_subject: "JEVEXA-Credit-Warnung: noch {balance} Credits",
    credit_alert_heading: "Ihr Credit-Guthaben ist niedrig",
    credit_alert_body: "Ihr Guthaben beträgt {balance} Credits und liegt damit auf oder unter Ihrer Warnschwelle von {threshold} Credits im {plan}-Plan. Laden Sie mit einem einmaligen Boost auf oder wechseln Sie in einen höheren Plan, um ohne Unterbrechung weiterzuarbeiten.",
    weekly_summary_subject: "Ihre JEVEXA-Woche: {creditsUsed} Credits verbraucht",
    weekly_summary_heading: "Ihre wöchentliche Zusammenfassung",
    weekly_summary_body: "Diese Woche haben Sie im {plan}-Plan {creditsUsed} Credits verbraucht. Ihr aktuelles Guthaben beträgt {balance} Credits.",
    test_subject: "Test der JEVEXA-E-Mail-Benachrichtigungen",
    test_heading: "Test-E-Mail",
    test_body: "Dies ist eine Test-E-Mail der JEVEXA-Benachrichtigungen. Wenn Sie sie erhalten haben, funktioniert die Benachrichtigungs-E-Mail für Ihr Konto.",
    welcome_credits_subject: "Willkommen bei JEVEXA: {credits} Credits gutgeschrieben",
    welcome_credits_heading: "Willkommen bei JEVEXA",
    welcome_credits_body: "{credits} Willkommens-Credits wurden Ihrem Konto gutgeschrieben. Nutzen Sie sie in allen 10 JEVEXA-Arbeitsbereichen.",
    amount_line: "Betrag: {amount}.",
    timestamp_label: "Zeit",
    utc_label: "UTC",
    support_line: "Fragen? Kontaktieren Sie support@jevexaai.com.",
    unsubscribe: "Diese E-Mails abbestellen"
  },
  ar: {
    greeting: "مرحباً {name}،",
    product_update_subject: "تحديث JEVEXA: {headline}",
    product_update_heading: "{headline}",
    product_update_body: "{detail}\n\nافتح مساحة عمل JEVEXA الخاصة بك لرؤيته عملياً.",
    credit_alert_subject: "تنبيه رصيد JEVEXA: تبقى {balance} من الرصيد",
    credit_alert_heading: "رصيدك منخفض",
    credit_alert_body: "رصيدك هو {balance}، وهو عند مستوى التنبيه {threshold} أو أقل منه في خطة {plan}. اشحن برصيد Boost لمرة واحدة أو رقِّ خطتك لمواصلة العمل دون انقطاع.",
    weekly_summary_subject: "أسبوعك في JEVEXA: استخدمت {creditsUsed} من الرصيد",
    weekly_summary_heading: "ملخصك الأسبوعي",
    weekly_summary_body: "هذا الأسبوع استخدمت {creditsUsed} من الرصيد في خطة {plan}. رصيدك الحالي هو {balance}.",
    test_subject: "اختبار إشعارات البريد الإلكتروني من JEVEXA",
    test_heading: "بريد اختباري",
    test_body: "هذا بريد اختباري لإشعارات JEVEXA. إذا وصلك، فبريد الإشعارات يعمل لحسابك.",
    welcome_credits_subject: "مرحباً بك في JEVEXA: تمت إضافة {credits} من الرصيد",
    welcome_credits_heading: "مرحباً بك في JEVEXA",
    welcome_credits_body: "تمت إضافة {credits} من رصيد الترحيب إلى حسابك. استخدمه في جميع مساحات عمل JEVEXA العشر.",
    amount_line: "المبلغ: {amount}.",
    timestamp_label: "الوقت",
    utc_label: "UTC",
    support_line: "لديك أسئلة؟ تواصل مع support@jevexaai.com.",
    unsubscribe: "إلغاء الاشتراك في هذه الرسائل"
  }
};

const FOOTER_IDENTITY =
  "JEVEXA AI Automation Studio — Owner/Founder Muhammad Maaz, Yazman, Punjab, Pakistan — jevexaai.com";

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[ch]);
}

function fill(template, values) {
  return String(template).replace(/\{(\w+)\}/g, (match, key) =>
    values[key] == null ? "" : String(values[key]));
}

function validTimezone(timezone) {
  const tz = String(timezone || "").trim();
  if (!tz) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

export function renderEmail({ type, locale, timezone, currency, vars = {} } = {}) {
  if (!EMAIL_TYPES.includes(type))
    throw new RangeError("Unknown email type: " + String(type));
  const loc = normalizeEmailLocale(locale);
  const meta = EMAIL_LOCALES[loc];
  const dict = EMAIL_DICTIONARIES[loc] || {};
  const missingKeys = [];
  const t = key => {
    if (typeof dict[key] === "string") return dict[key];
    missingKeys.push(key);
    return EMAIL_DICTIONARIES.en[key] || "";
  };

  const intlTag = meta.intl + "-u-nu-latn";
  const num = value => {
    const n = Number(value);
    return Number.isFinite(n)
      ? new Intl.NumberFormat(intlTag).format(n) : String(value ?? "");
  };
  const money = vars.amountMinor == null ? null
    : formatMinorAmount(vars.amountMinor, currency || vars.currency || "USD", meta.intl);

  const values = {
    name: vars.name || "",
    headline: vars.headline || "",
    detail: vars.detail || "",
    plan: vars.plan || "",
    credits: vars.credits == null ? "" : num(vars.credits),
    creditsUsed: vars.creditsUsed == null ? "" : num(vars.creditsUsed),
    balance: vars.balance == null ? "" : num(vars.balance),
    threshold: vars.threshold == null ? "" : num(vars.threshold),
    amount: money || ""
  };

  const when = vars.timestamp instanceof Date ? vars.timestamp
    : new Date(vars.timestamp ?? vars.now ?? Date.now());
  const stamp = Number.isNaN(when.getTime()) ? new Date() : when;
  const tz = validTimezone(timezone || vars.timezone);
  const localStamp = new Intl.DateTimeFormat(intlTag, {
    timeZone: tz, dateStyle: "medium", timeStyle: "short"
  }).format(stamp) + " (" + tz + ")";
  const utcStamp = new Intl.DateTimeFormat("en-GB-u-nu-latn", {
    timeZone: "UTC", dateStyle: "medium", timeStyle: "short", hourCycle: "h23"
  }).format(stamp) + " UTC";

  const subject = fill(t(type + "_subject"), values)
    .replace(/[\r\n]+/g, " ").trim();
  const heading = fill(t(type + "_heading"), values).trim();
  const greeting = values.name ? fill(t("greeting"), values).trim() : "";
  const bodyLines = [greeting, fill(t(type + "_body"), values).trim()]
    .filter(Boolean);
  if (money) bodyLines.push(fill(t("amount_line"), values).trim());
  const timeLine = t("timestamp_label") + ": " + localStamp;
  const utcLine = t("utc_label") + ": " + utcStamp;
  const unsubscribeUrl = vars.unsubscribeUrl || "{{unsubscribe_url}}";
  const unsubscribeLabel = t("unsubscribe");
  const supportLine = t("support_line");

  const text = [
    heading,
    "",
    ...bodyLines,
    "",
    timeLine,
    utcLine,
    "",
    supportLine,
    FOOTER_IDENTITY,
    unsubscribeLabel + ": " + unsubscribeUrl
  ].join("\n");

  const paragraphs = bodyLines
    .flatMap(line => line.split(/\n{2,}/))
    .map(line => "<p>" + escapeHtml(line).replace(/\n/g, "<br>") + "</p>")
    .join("\n");
  const html = [
    '<!DOCTYPE html>',
    '<html lang="' + meta.lang + '" dir="' + meta.dir + '">',
    '<body style="font-family:Arial,Helvetica,sans-serif;color:#111;line-height:1.6">',
    "<h1>" + escapeHtml(heading) + "</h1>",
    paragraphs,
    "<p>" + escapeHtml(t("timestamp_label")) + ": <bdi>" + escapeHtml(localStamp) + "</bdi><br>",
    escapeHtml(t("utc_label")) + ": <bdi>" + escapeHtml(utcStamp) + "</bdi></p>",
    "<p>" + escapeHtml(supportLine) + "</p>",
    "<hr>",
    "<p>" + escapeHtml(FOOTER_IDENTITY) + "<br>",
    '<a href="' + escapeHtml(unsubscribeUrl) + '">' + escapeHtml(unsubscribeLabel) + "</a></p>",
    "</body>",
    "</html>"
  ].join("\n");

  return {
    subject,
    html,
    text,
    dir: meta.dir,
    locale: loc,
    timezone: tz,
    missingFallbacks: missingKeys.length,
    missingKeys
  };
}
