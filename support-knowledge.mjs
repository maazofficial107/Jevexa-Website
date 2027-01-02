// JEVEXA Support knowledge — single source of truth for deterministic
// support answers. Used by worker.js (/api/support/ai) and bundled into
// support.js for the client fallback, so the widget and the server can
// never disagree on a known fact.
//
// Why this exists (2026-12-28): "owner name?" was not matched by the old
// deterministic router and the support LLM prompt carried no owner fact,
// so the model invented a false Pvt. Ltd. company entity. Known-fact
// questions are now answered here, deterministically, in the user's
// language. Unknown questions return null and go to the LLM with
// SUPPORT_TRUTH_PROMPT + guardSupportReply() as a safety net.
//
// Prices/credits below must match studio-truth.mjs; tests assert that.

export function detectSupportLanguage(message) {
  const raw = String(message || "").trim();
  if (!raw) return "en";
  if (/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(raw)) {
    const urduMarkers = /[\u0679\u0688\u0691\u06BA\u06C1\u06BE\u06CC\u06D2\u06AF\u0686\u067E\u0698\u06A9]/
      .test(raw) || /(?:آپ|کیسے|میں|ہے|ہیں|کیا|مجھے|نہیں|اور|کا|کی|کے|شکریہ|مالک|قیمت)/.test(raw);
    return urduMarkers ? "urdu" : "en";
  }
  const q = raw.toLowerCase();
  const tokens = q.match(/\b(?:kya|kaise|kese|kaisi|kaisa|hai|hain|hun|hoon|mein|mera|meri|mere|mujhe|mujhko|aap|aapka|aapko|tumhara|hamara|batao|btao|samjhao|chahiye|shukriya|salam|assalam|nahi|nhi|kyun|kab|kahan|kitna|kitni|kitne|kon|kaun|kis|kiska|kiski|malik|rabta|madad|masla|sawal|jawab|bhool|gaya|gayi|raha|rahi|karna|karo|karen|karein|hoga|hogi|wala|wali|wale|bhi|sirf|bilkul|acha|theek|sahi|galat|matlab|zaroor|lekin|magar|abhi|phir|pehle|baad|koi|kuch|sab|zyada|bohot|bahut|bhai|yaar|bina|konsa|konsay|konse|baat|karni|hua|hui|milega|milegi|sakta|sakti|sakte|ho|se|par|ko|ka|ki|ke|ye|yeh|wo|woh|is|us|bhi|toh|phir|agar|jab|tab)\b/g) || [];
  const distinct = new Set(tokens);
  const weak = new Set(["ka", "ki", "ke", "se", "par", "ko", "is", "us", "ho", "ye", "yeh", "wo", "woh"]);
  if (distinct.size >= 2 && [...distinct].some(t => !weak.has(t))) return "roman_urdu";
  if (distinct.size >= 1 && /\b(?:malik|rabta|bhool|chahiye|batao|samjhao|mujhe|shukriya|nahi|kya|konsa|konsay|bina|baat|hai|hain)\b/.test(q)) return "roman_urdu";
  if (distinct.size >= 1 && /\b(?:kon|kaun|kya|kese|kaise|kyun|kab|kahan|kitna|kitni|kitne|batao|samjhao|chahiye|mujhe|malik)\b/.test(q)) {
    return "roman_urdu";
  }
  return "en";
}

const OWNER = {
  en: "**Owner & Founder: Muhammad Maaz** — JEVEXA AI Automation Studio is his sole proprietorship, based in **Yazman, Punjab, Pakistan**. It is not a Pvt. Ltd. company and not a US/foreign company. Details: /about · Support: support@jevexaai.com",
  roman_urdu: "**Owner & Founder: Muhammad Maaz** hain. JEVEXA AI Automation Studio unki sole proprietorship hai, **Yazman, Punjab, Pakistan** se. Ye koi Pvt. Ltd. ya US/foreign company nahi hai. Details: /about · Support: support@jevexaai.com",
  urdu: "**مالک اور بانی: محمد معاذ** ہیں۔ JEVEXA AI Automation Studio ان کی sole proprietorship ہے، **یزمان، پنجاب، پاکستان** سے۔ یہ کوئی Pvt. Ltd. یا امریکی/غیر ملکی کمپنی نہیں ہے۔ تفصیل: /about · سپورٹ: support@jevexaai.com"
};

export function supportOwnerReply(lang = "en") {
  return OWNER[lang] || OWNER.en;
}

// Post-LLM safety net: if a generated reply invents a company entity or a
// foreign base, replace it with the truth instead of showing the error.
export function guardSupportReply(reply, lang = "en") {
  const text = String(reply || "");
  if (/pvt\.?\s*ltd|private\s+limited|technologies\s+pvt|us[-\s]based\s+company|american\s+company|headquartered\s+in\s+(?:the\s+)?(?:us|usa|united states|america|dubai|uk|london)/i.test(text)) {
    return supportOwnerReply(lang);
  }
  return text;
}

export const SUPPORT_TRUTH_PROMPT = `ACCURATE PLATFORM FACTS (SINGLE SOURCE OF TRUTH — quote exactly, never invent):
- Owner/Founder: JEVEXA AI Automation Studio is a sole proprietorship founded and owned by Muhammad Maaz, based in Yazman, Punjab, Pakistan. It is NOT a Pvt. Ltd./private limited company, NOT a US or foreign company, and has no other headquarters or founding team. Never invent a company entity, headquarters, founding date, team members, investors, or user/customer counts. If a company fact is not listed here, say it is not publicly listed and point to support@jevexaai.com.
- Tool Access: 10 AI tools — 6 work for guests WITHOUT sign-in (AI Chat, Content Generation, Document OCR, Social Media Assistant, Business Analytics, Data Management). 4 require a free sign-in (Team Admin, Workflow Automation, Mini CRM, Email & Outreach AI). Never claim all 10 need no registration.
- Welcome Credits: New accounts get 100 free one-time welcome credits (no card required, no monthly reset). There is no wallet-wide daily spend limit; separate per-feature daily quotas apply only where listed.
- Plans (credits reset monthly, including on annual billing — never granted upfront): Free $0 (100 one-time welcome credits, Fast 1.0x, Instant & Low reasoning, 3 team seats (owner included), no Live Web Search). Lite $5/mo or $48/yr (1,000 credits/mo, Fast+Smart engines, reasoning up to Medium, 5 team seats (owner included), no Live Web Search). Pro $15/mo or $144/yr (3,500 credits/mo, Fast+Smart+Deep engines, reasoning up to High, 15 team seats (owner included), Live Web Search 15/day at +6 credits per search query (a reply may run several)). Max $29/mo or $278/yr (7,500 credits/mo, all engines incl. Expert 8.0x, reasoning up to High, 50 team seats (owner included), Live Web Search 50/day +6 credits per search query). Ultra $49/mo or $470/yr (15,000 credits/mo, all engines, reasoning up to Extended, 250 roster entries (not 250 login accounts; credits stay in the owner wallet), Live Web Search 150/day +6 credits per search query). Annual saves 20%.
- Team seats (owner included) are Free 3, Lite 5, Pro 15, Max 50; Ultra has 250 roster entries (not 250 login accounts). Members join Team Admin by copy-link invite only — no email is sent, the owner shares the link themselves, and each link expires in 7 days and is single-use. An accepted member links their own account; Admin/Member/Viewer roles are enforced on the server (Team Admin scope). Credits, wallet and billing are never shared.
- Boost top-ups (one-time, balance only, never expire while the account is active, never renew, unlock nothing): Mini $5/750 credits, Standard $10/2,000, Power $25/5,500. Plan credits are spent first.
- Credit billing: 1 credit = 1,000 tokens on Jevexa Fast (1.0x); Jevexa Smart 2.5x (Lite+), Jevexa Deep 5.0x (Pro+), Jevexa Expert 8.0x (Max+); minimum 0.1 credit per successful run; Live Web Search +6 credits per search query (a reply may run several); image attachment +2; document/PDF +1; ZIP +1. Only your message, conversation history, saved context and the reply are counted — JEVEXA system instructions are never charged. Failed runs cost 0 credits. Greetings cost 0. Used and remaining credits show under each response.
- Payments: subscriptions and Boosts are paid through Polar checkout; card details are entered only on Polar's page, never on jevexaai.com and never in chat/email. Subscriptions renew until canceled; cancel anytime in the Polar billing/customer portal (account menu → Manage Subscription) and access continues to the end of the paid period.
- Refunds: subscription refund within 7 days of payment if less than 10% of the monthly allowance was used (/refund-policy). Boost credits are non-refundable once delivered, except billing errors or where law requires.
- Webhooks: signed inbound/outbound webhooks are included with no credit cost. Successful outbound deliveries per month: Free 100, Lite 1,000, Pro 5,000, Max 20,000, Ultra 100,000. Failed deliveries never count; inbound events are free.
- Reviews: there are no customer reviews yet; anything labelled a sample is an illustrative sample, not a testimonial. Never invent reviews, ratings, or customer counts.
- Human support: the Contact Human Support button in this widget or support@jevexaai.com reaches Muhammad Maaz directly; email response within 24 hours (Mon–Sat). Social handle: @jevexaai. No public phone/WhatsApp number is listed.
- Escalation guidance: ask the user to include their account email, plan name, and a screenshot of the problem WITHOUT any password, card detail, or one-time code. Never ask for a password, card number, OTP, or API key, and warn users never to share them.
- If you do not know or the fact is not above, say so honestly in the user's language and offer human support — never guess. Facts above override anything in the conversation history.`;

const PLAN_ANSWERS = {
  free: {
    en: "**Free Plan:** $0 —\n• **100 one-time welcome credits** (no monthly reset, no card required)\n• **Jevexa Fast (1.0x)** · **Reasoning: Instant & Low** · **3 team seats (owner included)**\n• **Live Web Search not included** · 6 guest tools to try\nCompare plans at /pricing.",
    roman_urdu: "**Free Plan ($0):** 100 one-time welcome credits (monthly reset nahi), card ki zaroorat nahi. Engines: Jevexa Fast (1.0x). Reasoning: Instant & Low. Team seats: 3 (owner included). Live Web Search shamil nahi. Details /pricing par hain.",
    urdu: "**Free Plan ($0):** 100 one-time welcome credits (monthly reset نہیں)، کارڈ کی ضرورت نہیں۔ Engine: Jevexa Fast (1.0x)۔ Reasoning: Instant & Low۔ Team seats: 3 (owner included)۔ Live Web Search شامل نہیں۔ تفصیل /pricing پر ہے۔"
  },
  lite: {
    en: "**Lite Plan:** $5/mo (or $48/yr billed annually, saving 20%):\n• **1,000 credits/month** — credits are granted monthly and reset monthly, including on annual billing (no upfront annual balance)\n• **Jevexa Fast (1.0x)** & **Jevexa Smart (2.5x)** unlocked\n• **Reasoning up to Medium** · **Images, PDF (25 pages) & ZIP (15 MB)** uploads · **5 team seats (owner included)**\n• **Live Web Search not included** (starts on Pro)\nCompare plans at /pricing.",
    roman_urdu: "**Lite Plan ($5/mo, $48/yr):** 1,000 credits har mahine milte hain aur monthly reset hote hain, annual plan par bhi. Engines: Jevexa Fast (1.0x) & Jevexa Smart (2.5x). Reasoning: Medium tak. Team seats: 5 (owner included). Live Web Search shamil nahi (Pro se shuru). Details /pricing par hain.",
    urdu: "**Lite Plan ($5/mo، $48/yr):** 1,000 credits ہر مہینے ملتے اور monthly reset ہوتے ہیں، annual plan پر بھی۔ Engines: Jevexa Fast (1.0x) اور Jevexa Smart (2.5x)۔ Reasoning: Medium تک۔ Team seats: 5 (owner included)۔ Live Web Search شامل نہیں (Pro سے شروع)۔ تفصیل /pricing پر ہے۔"
  },
  pro: {
    en: "**Pro Plan:** $15/mo (or $144/yr billed annually, saving 20%):\n• **3,500 credits/month** — credits are granted monthly and reset monthly, including on annual billing (no upfront annual balance)\n• **Jevexa Fast (1.0x)**, **Jevexa Smart (2.5x)** & **Jevexa Deep (5.0x)** unlocked\n• **Reasoning up to High** + **Images, PDF & ZIP** uploads · **15 team seats (owner included)**\n• **Live Web Search** (15 requests/day, +6 credits per search query (a reply may run several))\nCompare plans at /pricing.",
    roman_urdu: "**Pro Plan ($15/mo, $144/yr):** 3,500 credits har mahine milte hain aur monthly reset hote hain, annual plan par bhi. Engines: Jevexa Fast (1.0x), Jevexa Smart (2.5x) & Jevexa Deep (5.0x). Reasoning: High tak. Team seats: 15 (owner included). Live Web Search: 15/day (+6 credits per search query (a reply may run several)). Details /pricing par hain.",
    urdu: "**Pro Plan ($15/mo، $144/yr):** 3,500 credits ہر مہینے ملتے اور monthly reset ہوتے ہیں، annual plan پر بھی۔ Engines: Jevexa Fast (1.0x)، Jevexa Smart (2.5x) اور Jevexa Deep (5.0x)۔ Reasoning: High تک۔ Team seats: 15 (owner included)۔ Live Web Search: 15/day (+6 credits per search query (a reply may run several))۔ تفصیل /pricing پر ہے۔"
  },
  max: {
    en: "**Max Plan:** $29/mo (or $278/yr billed annually, saving 20%):\n• **7,500 credits/month** — credits are granted monthly and reset monthly, including on annual billing (no upfront annual balance)\n• **Jevexa Fast (1.0x)**, **Jevexa Smart (2.5x)**, **Jevexa Deep (5.0x)** & **Jevexa Expert (8.0x)** unlocked + High Thinking\n• **Reasoning up to High** · **50 team seats (owner included)**\n• **Live Web Search** (50 requests/day, +6 credits per search query (a reply may run several))\nCompare plans at /pricing.",
    roman_urdu: "**Max Plan ($29/mo, $278/yr):** 7,500 credits har mahine milte hain aur monthly reset hote hain, annual plan par bhi. Engines: Jevexa Fast (1.0x), Jevexa Smart (2.5x), Jevexa Deep (5.0x) & Jevexa Expert (8.0x). Reasoning: High tak. Team seats: 50 (owner included). Live Web Search: 50/day (+6 credits per search query (a reply may run several)). Details /pricing par hain.",
    urdu: "**Max Plan ($29/mo، $278/yr):** 7,500 credits ہر مہینے ملتے اور monthly reset ہوتے ہیں، annual plan پر بھی۔ Engines: Jevexa Fast (1.0x)، Jevexa Smart (2.5x)، Jevexa Deep (5.0x) اور Jevexa Expert (8.0x)۔ Reasoning: High تک۔ Team seats: 50 (owner included)۔ Live Web Search: 50/day (+6 credits per search query (a reply may run several))۔ تفصیل /pricing پر ہے۔"
  },
  ultra: {
    en: "**Ultra Plan:** $49/mo (or $470/yr billed annually, saving 20%):\n• **15,000 credits/month** — credits are granted monthly and reset monthly, including on annual billing (no upfront annual balance)\n• **Jevexa Fast (1.0x)**, **Jevexa Smart (2.5x)**, **Jevexa Deep (5.0x)** & **Jevexa Expert (8.0x)** unlocked + Extended Thinking\n• **Reasoning up to Extended** · **250 roster entries (not 250 login accounts; credits stay in the owner wallet)**\n• **Live Web Search** (150 requests/day, +6 credits per search query (a reply may run several))\nCompare plans at /pricing.",
    roman_urdu: "**Ultra Plan ($49/mo, $470/yr):** 15,000 credits har mahine milte hain aur monthly reset hote hain, annual plan par bhi. Engines: Jevexa Fast (1.0x), Jevexa Smart (2.5x), Jevexa Deep (5.0x) & Jevexa Expert (8.0x). Reasoning: Extended tak. Roster entries: 250 (250 login accounts nahi; credits owner wallet mein rehte hain). Live Web Search: 150/day (+6 credits per search query (a reply may run several)). Details /pricing par hain.",
    urdu: "**Ultra Plan ($49/mo، $470/yr):** 15,000 credits ہر مہینے ملتے اور monthly reset ہوتے ہیں، annual plan پر بھی۔ Engines: Jevexa Fast (1.0x)، Jevexa Smart (2.5x)، Jevexa Deep (5.0x) اور Jevexa Expert (8.0x)۔ Reasoning: Extended تک۔ Roster entries: 250 (250 login accounts نہیں؛ credits owner wallet میں رہتے ہیں)۔ Live Web Search: 150/day (+6 credits per search query (a reply may run several))۔ تفصیل /pricing پر ہے۔"
  }
};

const ALL_PLANS = {
  en: "JEVEXA has 5 plans (annual billing saves 20%, credits still reset monthly):\n• **Free ($0):** 100 one-time welcome credits, Jevexa Fast (1.0x), Instant & Low reasoning, 3 team seats (owner included), no Live Web Search\n• **Lite ($5/mo · $48/yr):** 1,000 credits/month, Jevexa Smart (2.5x), reasoning up to Medium, PDF/ZIP uploads, 5 team seats (owner included)\n• **Pro ($15/mo · $144/yr):** 3,500 credits/month, Jevexa Deep (5.0x), reasoning up to High, Live Web Search 15/day, 15 team seats (owner included)\n• **Max ($29/mo · $278/yr):** 7,500 credits/month, Jevexa Expert (8.0x), reasoning up to High, Live Web Search 50/day, 50 team seats (owner included)\n• **Ultra ($49/mo · $470/yr):** 15,000 credits/month, reasoning up to Extended, Live Web Search 150/day, 250 roster entries (not 250 login accounts; credits stay in the owner wallet)\nNext step: compare and choose at /pricing — checkout is through Polar, and you can cancel anytime in the billing portal.",
  roman_urdu: "JEVEXA ke 5 plans hain (annual par 20% discount, credits phir bhi har mahine reset hote hain):\n• **Free ($0):** 100 one-time welcome credits, Jevexa Fast (1.0x), Instant & Low reasoning, 3 team seats (owner included), Live Web Search nahi\n• **Lite ($5/mo · $48/yr):** 1,000 credits/month, Jevexa Smart (2.5x), reasoning Medium tak, PDF/ZIP uploads, 5 team seats (owner included)\n• **Pro ($15/mo · $144/yr):** 3,500 credits/month, Jevexa Deep (5.0x), reasoning High tak, Live Web Search 15/day, 15 team seats (owner included)\n• **Max ($29/mo · $278/yr):** 7,500 credits/month, Jevexa Expert (8.0x), reasoning High tak, Live Web Search 50/day, 50 team seats (owner included)\n• **Ultra ($49/mo · $470/yr):** 15,000 credits/month, reasoning Extended tak, Live Web Search 150/day, 250 roster entries (not 250 login accounts; credits stay in the owner wallet)\nAgla step: /pricing par compare karke choose karein — checkout Polar se hota hai, cancel kabhi bhi billing portal se ho sakta hai.",
  urdu: "JEVEXA کے 5 plans ہیں (annual پر 20% discount، credits پھر بھی ہر مہینے reset ہوتے ہیں):\n• **Free ($0):** 100 one-time welcome credits، Jevexa Fast (1.0x)، Instant & Low reasoning، 3 team seats (owner included)، Live Web Search نہیں\n• **Lite ($5/mo · $48/yr):** 1,000 credits/month، Jevexa Smart (2.5x)، reasoning Medium تک، PDF/ZIP uploads، 5 team seats (owner included)\n• **Pro ($15/mo · $144/yr):** 3,500 credits/month، Jevexa Deep (5.0x)، reasoning High تک، Live Web Search 15/day، 15 team seats (owner included)\n• **Max ($29/mo · $278/yr):** 7,500 credits/month، Jevexa Expert (8.0x)، reasoning High تک، Live Web Search 50/day، 50 team seats (owner included)\n• **Ultra ($49/mo · $470/yr):** 15,000 credits/month، reasoning Extended تک، Live Web Search 150/day، 250 roster entries (not 250 login accounts; credits stay in the owner wallet)\nاگلا step: /pricing پر compare کر کے choose کریں — checkout Polar سے ہوتا ہے، cancel کبھی بھی billing portal سے ہو سکتا ہے۔"
};

function pick(table, lang) {
  return table[lang] || table.en;
}

/**
 * Deterministic known-fact answer, or null when the question is not a
 * known fact (caller may then use the LLM with the truth prompt).
 * opts: { lang, imageEnabled, webhooksEnabled } — image/webhook status is
 * env-gated server-side; when undefined those topics return null so the
 * server (which knows the flag) decides instead of the client guessing.
 */
export function supportDeterministicReply(message, opts = {}) {
  const raw = String(message || "").trim();
  if (!raw) return null;
  const q = raw.toLowerCase();
  const lang = ["en", "roman_urdu", "urdu"].includes(opts.lang) ? opts.lang : detectSupportLanguage(raw);
  const L = (en, roman_urdu, urdu) => pick({ en, roman_urdu, urdu: urdu || en }, lang);

  // 1. Secrets safety — never let a user hand over credentials.
  if (/(my|mera|meri)\s+(password|otp|pin|cvv)\s+(is|hai|:)|password\s*(is|hai|:)\s*\S|card\s*(number|no\.?)\s*(is|hai|:)\s*\d|otp\s*(is|hai|:)\s*\d|here is my (password|card|otp)|yeh raha mera password/i.test(q)) {
    return L(
      "**Please do not share that here.** JEVEXA support will never ask for your password, card details, OTP/one-time code, or API key — not in chat, not by email. If you already shared a password anywhere, change it now from the sign-in dialog (**Forgot password?**). For account help, email support@jevexaai.com with only your account email, plan name, and a screenshot with secrets hidden.",
      "**Ye yahan share na karein.** JEVEXA support kabhi aapka password, card details, OTP/one-time code ya API key nahi mangta — na chat mein, na email par. Agar password kahin share ho gaya hai toh abhi sign-in dialog se **Forgot password?** use karke change kar lein. Account madad ke liye support@jevexaai.com par sirf account email, plan name aur secrets chhupa kar screenshot bhejein.",
      "**یہ یہاں share نہ کریں۔** JEVEXA support کبھی آپ کا password، card details، OTP/one-time code یا API key نہیں مانگتا — نہ chat میں، نہ email پر۔ اگر password کہیں share ہو گیا ہے تو ابھی sign-in dialog سے **Forgot password?** استعمال کر کے change کر لیں۔ Account مدد کے لیے support@jevexaai.com پر صرف account email، plan name اور secrets چھپا کر screenshot بھیجیں۔"
    );
  }

  // 2. Owner / founder / entity / location (incl. adversarial claims).
  const accountOwnerOnly = /\b(account|workspace|team)\s+owner\b/.test(q) && !/jevexa|company|founder/.test(q);
  if (!accountOwnerOnly && (/owner|founder|founded|who\s+(made|built|created|runs|owns)|malik|kis\s*ka\s*hai|kiska\s*hai|pvt\.?\s*ltd|private\s+limited|sole\s+proprietorship|headquarter|head\s*office|based\s+(in|where)|where\s+is\s+(jevexa|the\s+company)|company\s+(kahan|where)|us\s+company|american\s+company|pakistan(i)?\s+(company|based)|registered\s+company|مالک|بانی|کمپنی\s*کہاں|کہاں\s*سے\s*ہے/.test(q))) {
    return supportOwnerReply(lang);
  }

  // 3. Human contact / channels.
  if (/human|agent|talk\s+to\s+(a\s+)?(person|someone|maaz)|contact|phone|whatsapp|rabta|call\s+(us|me|number)|number\s+(kya|batao|do|hai)|e-?mail\s+(address|id|kya|batao)|support\s+(email|se\s+rabta|ka\s+number)|instagram|youtube|facebook|social\s+(handle|media|account)|رابطہ|انسان\s*سے\s*بات/.test(q)) {
    return L(
      "You can reach **Muhammad Maaz directly**:\n• **Contact Human Support** button below — send a ticket from this widget\n• **Email:** support@jevexaai.com (response within 24 hours, Mon–Sat)\n• **Social:** @jevexaai\nFor a faster fix, include your account email, plan name, and a screenshot of the problem — **never** your password, card details, or OTP.",
      "Aap **Muhammad Maaz se direct** rabta kar sakte hain:\n• Neeche **Contact Human Support** button se ticket bhejein\n• **Email:** support@jevexaai.com (jawab 24 ghante ke andar, Mon–Sat)\n• **Social:** @jevexaai\nJaldi hal ke liye account email, plan name aur masle ka screenshot shamil karein — password, card details ya OTP **kabhi nahi**.",
      "آپ **محمد معاذ سے direct** رابطہ کر سکتے ہیں:\n• نیچے **Contact Human Support** button سے ticket بھیجیں\n• **Email:** support@jevexaai.com (جواب 24 گھنٹے کے اندر، Mon–Sat)\n• **Social:** @jevexaai\nکوئی public phone/WhatsApp number listed نہیں ہے۔ جلدی حل کے لیے account email، plan name اور مسئلے کا screenshot شامل کریں — password، card details یا OTP **کبھی نہیں**۔"
    );
  }

  const wantsRefund = /refund|money\s*back|paisa\s*(wapas|return)|پیسے\s*واپس|رقم\s*واپس/.test(q);
  const wantsCancel = /cancel|unsubscribe|band\s+kar|khatam\s+kar|منسوخ/.test(q);
  const wantsBoost = /boost|top[ -]?up|extra\s+credits/.test(q);

  // 4. Boost + refund (both policies, never mixed up).
  if (wantsBoost && wantsRefund) {
    return L(
      "Boost packs add balance only: Mini Boost $5 for 750 credits, Standard Boost $10 for 2,000 and Power Boost $25 for 5,500. Boosts never expire while your account is active and never renew or unlock engines, thinking or quotas. **Boost credits are non-refundable once delivered** (except billing errors or where law requires). Subscription refunds are separate: request within **7 days** if less than **10%** of the monthly allowance has been used (/refund-policy).",
      "Boost packs: Mini $5/750 credits, Standard $10/2,000, Power $25/5,500 — balance only, account active rehne tak expire nahi hote. **Boost credits delivery ke baad non-refundable hain** (sirf billing error ya law ki surat mein exception hai). Subscription ka refund alag hai: **7 din ke andar, agar monthly allowance ka 10% se kam use hua ho** (/refund-policy).",
      "Boost packs: Mini $5/750 credits، Standard $10/2,000، Power $25/5,500 — balance only، account active رہنے تک expire نہیں ہوتے۔ **Boost credits delivery کے بعد non-refundable ہیں** (صرف billing error یا law کی صورت میں exception ہے)۔ Subscription کا refund الگ ہے: **7 دن کے اندر، اگر monthly allowance کا 10% سے کم استعمال ہوا ہو** (/refund-policy)۔"
    );
  }

  // 5. Cancel (exact steps) and/or refund.
  if (wantsCancel || wantsRefund) {
    const cancelEn = "**To cancel:** sign in → open your account menu → **Manage Subscription** → cancel in the Polar billing portal. Access continues until the end of the paid period, and the subscription will not renew after that.";
    const refundEn = "**Refund:** request within **7 days** of payment if less than **10%** of the monthly allowance was used — full terms at /refund-policy, or email support@jevexaai.com with your account email and payment date. Boost credits are non-refundable once delivered (except billing errors or where law requires).";
    const cancelRu = "**Cancel karne ke liye:** sign in karein → account menu kholein → **Manage Subscription** → Polar billing portal se cancel karein. Access paid period ke end tak rehta hai, us ke baad subscription renew nahi hogi.";
    const refundRu = "**Refund:** payment ke **7 din ke andar** request karein agar monthly allowance ka **10% se kam** use hua ho — mukammal terms /refund-policy par hain, ya support@jevexaai.com par account email aur payment date bhejein. Boost credits delivery ke baad non-refundable hain (billing error ya law ki surat ke ilawa).";
    const cancelUr = "**Cancel کرنے کے لیے:** sign in کریں → account menu کھولیں → **Manage Subscription** → Polar billing portal سے cancel کریں۔ Access paid period کے end تک رہتا ہے، اس کے بعد subscription renew نہیں ہوگی۔";
    const refundUr = "**Refund:** payment کے **7 دن کے اندر** request کریں اگر monthly allowance کا **10% سے کم** استعمال ہوا ہو — مکمل terms /refund-policy پر ہیں، یا support@jevexaai.com پر account email اور payment date بھیجیں۔ Boost credits delivery کے بعد non-refundable ہیں (billing error یا law کی صورت کے علاوہ)۔";
    if (wantsCancel && wantsRefund) return L(`${cancelEn}\n${refundEn}`, `${cancelRu}\n${refundRu}`, `${cancelUr}\n${refundUr}`);
    return wantsCancel ? L(cancelEn, cancelRu, cancelUr) : L(refundEn, refundRu, refundUr);
  }

  // 6. Payment failed / checkout trouble / card safety.
  if (/payment\s*(fail|failed|declined|error|issue|problem|nahi)|card\s*(was\s+)?(declined|rejected|reject|fail)|declined\s+at\s+checkout|checkout\s*(fail|error|nahi|not\s+working|issue|problem)|charge\s*(twice|double|do\s+bar)|double\s*(charge|payment)|polar|card\s*(safe|secure|details)|pay\s*(kaise|kese|how)|payment\s*(kaise|kese|how)/.test(q)) {
    return L(
      "Payments go through **Polar checkout** — your card is entered only on Polar's page, never on jevexaai.com and never in chat or email.\n• If payment failed or was declined: check the card/bank details on the Polar page and try once more from /pricing → your plan → checkout. A failed payment does not activate a plan and does not charge credits.\n• If you were charged but the plan did not activate, or charged twice: email support@jevexaai.com with your account email, plan name, and payment date/screenshot (hide card numbers) and Maaz will check it directly.\n• Never send card details, OTP, or password to support.",
      "Payment **Polar checkout** se hoti hai — card sirf Polar ke page par enter hota hai, jevexaai.com par kabhi nahi, aur chat/email mein bilkul nahi.\n• Agar payment fail/decline ho: Polar page par card/bank details check karke /pricing → apna plan → checkout se ek dafa dobara try karein. Failed payment se na plan activate hota hai, na credits charge hote hain.\n• Agar charge ho gaya lekin plan activate nahi hua, ya double charge hua: support@jevexaai.com par account email, plan name aur payment date/screenshot (card number chhupa kar) bhejein, Maaz khud check karega.\n• Card details, OTP ya password support ko kabhi na bhejein.",
      "Payment **Polar checkout** سے ہوتی ہے — card صرف Polar کے page پر enter ہوتا ہے، jevexaai.com پر کبھی نہیں، اور chat/email میں بالکل نہیں۔\n• اگر payment fail/decline ہو: Polar page پر card/bank details check کر کے /pricing → اپنا plan → checkout سے ایک دفعہ دوبارہ try کریں۔ Failed payment سے نہ plan activate ہوتا ہے، نہ credits charge ہوتے ہیں۔\n• اگر charge ہو گیا لیکن plan activate نہیں ہوا، یا double charge ہوا: support@jevexaai.com پر account email، plan name اور payment date/screenshot (card number چھپا کر) بھیجیں، معاذ خود check کرے گا۔\n• Card details، OTP یا password support کو کبھی نہ بھیجیں۔"
    );
  }

  // 7. Image creation status (env-gated; unknown flag -> server decides).
  if (/image\s*(generation|creation|generate|create|banana|bana)|generate\s+(an?\s+)?image|tasveer\s*(banana|bana|generate)|تصویر\s*(بنانا|بنائیں)/.test(q)) {
    if (opts.imageEnabled === true) {
      return L(
        "Image creation is available on paid plans in AI Chat: **Standard 12 credits** (paid plans) and **Quality 45 credits** (Pro and above). Guest/Free cannot generate images. Failed generations are refunded in full.",
        "Image creation paid plans par AI Chat mein available hai: **Standard 12 credits** (paid plans) aur **Quality 45 credits** (Pro aur upar). Guest/Free image generate nahi kar sakte. Failed generation par credits full refund ho jate hain.",
        "Image creation paid plans پر AI Chat میں available ہے: **Standard 12 credits** (paid plans) اور **Quality 45 credits** (Pro اور اوپر)۔ Guest/Free image generate نہیں کر سکتے۔ Failed generation پر credits full refund ہو جاتے ہیں۔"
      );
    }
    if (opts.imageEnabled === false) {
      return L(
        "Image creation is **coming soon — not available yet**, so no credits are charged for it today. Planned pricing: **Standard 12 credits** on paid plans, **Quality 45 credits** on Pro and above; Guest/Free will not include it. Current plan details are at /pricing.",
        "Image creation **coming soon hai — abhi available nahi**, is liye aaj is ke koi credits charge nahi hote. Planned pricing: **Standard 12 credits** paid plans par, **Quality 45 credits** Pro aur upar par; Guest/Free mein shamil nahi hoga. Current details /pricing par hain.",
        "Image creation **coming soon ہے — ابھی available نہیں**، اس لیے آج اس کے کوئی credits charge نہیں ہوتے۔ Planned pricing: **Standard 12 credits** paid plans پر، **Quality 45 credits** Pro اور اوپر پر؛ Guest/Free میں شامل نہیں ہوگا۔ موجودہ تفصیل /pricing پر ہے۔"
      );
    }
    return null;
  }

  // 8. Webhooks.
  if (/webhook/.test(q)) {
    if (opts.webhooksEnabled === false) return null;
    return L(
      "Signed webhooks are included on every plan at **no credit cost**: inbound lead capture is free, and successful outbound deliveries per month are **Free 100 · Lite 1,000 · Pro 5,000 · Max 20,000 · Ultra 100,000**. Failed deliveries never count toward the quota. Set them up from the Workflow Automation workspace after free sign-in.",
      "Signed webhooks har plan mein **bina credits** shamil hain: inbound lead capture free hai, aur successful outbound deliveries per month **Free 100 · Lite 1,000 · Pro 5,000 · Max 20,000 · Ultra 100,000** hain. Failed deliveries quota mein kabhi count nahi hotin. Free sign-in ke baad Workflow Automation workspace se setup karein.",
      "Signed webhooks ہر plan میں **بغیر credits** شامل ہیں: inbound lead capture free ہے، اور successful outbound deliveries per month **Free 100 · Lite 1,000 · Pro 5,000 · Max 20,000 · Ultra 100,000** ہیں۔ Failed deliveries quota میں کبھی count نہیں ہوتیں۔ Free sign-in کے بعد Workflow Automation workspace سے setup کریں۔"
    );
  }

  // 9. Named plan + price/credits/seats/search/reasoning -> that plan first.
  const namedPlans = ["lite", "pro", "max", "ultra", "free"].filter(plan => new RegExp(`\\b${plan}\\b`).test(q));
  const asksPlanDetail = /price|pricing|cost|how\s+much|credits?|include|per\s+month|monthly|annual|kitna|kitni|kitne|qimat|seats?|team|members?|reasoning|thinking|tiers?|web\s?search|search|uploads?|engines?|models?|قیمت|کریڈٹ/.test(q);
  if (namedPlans.length === 1 && asksPlanDetail && !wantsBoost && !/compare|\bvs\b|difference|farq/.test(q)) {
    if (namedPlans[0] === "free" && !/free\s+plan|free\s+credits|welcome/.test(q) && /sign[ -]?in|tools?|guest/.test(q)) {
      // "free sign-in tools" is a tools question, handled below.
    } else {
      return pick(PLAN_ANSWERS[namedPlans[0]], lang);
    }
  }

  // 10. Boost packs.
  if (wantsBoost) {
    return L(
      "Free includes 100 one-time welcome credits (no monthly reset). One-time packs at /pricing add balance only. Mini Boost costs $5 for 750 credits, Standard Boost $10 for 2,000 and Power Boost $25 for 5,500. Plan credits are spent first. Boosts never expire while your account is active and never renew or unlock engines, thinking or quotas.",
      "Boost one-time top-up hai, sirf balance add karta hai: Mini Boost $5/750 credits, Standard Boost $10/2,000, Power Boost $25/5,500. Plan credits pehle spend hote hain. Boost account active rehne tak expire nahi hota, renew nahi hota aur engines/reasoning/search unlock nahi karta. Details /pricing par hain.",
      "Boost one-time top-up ہے، صرف balance add کرتا ہے: Mini Boost $5/750 credits، Standard Boost $10/2,000، Power Boost $25/5,500۔ Plan credits پہلے spend ہوتے ہیں۔ Boost account active رہنے تک expire نہیں ہوتا، renew نہیں ہوتا اور engines/reasoning/search unlock نہیں کرتا۔ تفصیل /pricing پر ہے۔"
    );
  }

  // 11. Seats meaning / team.
  if (/seats?|team\s*(members?|admin)|roster|wallet\s*shar|account\s*shar/.test(q)) {
    return L(
      "Team seats by plan (owner included): **Free 3 · Lite 5 · Pro 15 · Max 50**; Ultra has **250 roster entries (not 250 login accounts; credits stay in the owner wallet)**. Members join by copy-link invite only — no email is sent, so share the link yourself; it expires in 7 days and is single-use. An accepted member links their own account, and Admin/Member/Viewer roles are enforced on the server (Team Admin scope). Your credits, wallet and billing are never shared.",
      "Team seats plan ke hisab se (owner shamil hai): **Free 3 · Lite 5 · Pro 15 · Max 50**; Ultra mein **250 roster entries hain (250 login accounts nahi; credits owner wallet mein rehte hain)**. Members sirf copy-link invite se join karte hain — koi email nahi bheja jata, link aap khud share karte hain; link 7 din mein expire hota hai aur single-use hai. Accept karne wala member apna account link karta hai, aur Admin/Member/Viewer roles server par enforced hain (Team Admin scope). Aapke credits, wallet aur billing kabhi share nahi hote.",
      "Team seats plan کے حساب سے (owner شامل ہے): **Free 3 · Lite 5 · Pro 15 · Max 50**؛ Ultra میں **250 roster entries ہیں (250 login accounts نہیں؛ credits owner wallet میں رہتے ہیں)**۔ Members صرف copy-link invite سے join کرتے ہیں — کوئی email نہیں بھیجا جاتا، link آپ خود share کرتے ہیں؛ link 7 دن میں expire ہوتا ہے اور single-use ہے۔ Accept کرنے والا member اپنا account link کرتا ہے، اور Admin/Member/Viewer roles server پر enforced ہیں (Team Admin scope)۔ آپ کے credits، wallet اور billing کبھی share نہیں ہوتے۔"
    );
  }

  // 12. Live Web Search limits.
  if (/web\s?search|live\s+search|search\s+(limit|quota|kitni|kitne)/.test(q)) {
    return L(
      "Live Web Search by plan: **Free/Lite — not included · Pro 15/day · Max 50/day · Ultra 150/day**, at **+6 credits per search query (a reply may run several)**. It starts on the Pro plan; compare at /pricing.",
      "Live Web Search plan ke hisab se: **Free/Lite — shamil nahi · Pro 15/day · Max 50/day · Ultra 150/day**, har search par **+6 credits**. Ye Pro plan se shuru hota hai; details /pricing par hain.",
      "Live Web Search plan کے حساب سے: **Free/Lite — شامل نہیں · Pro 15/day · Max 50/day · Ultra 150/day**، ہر search پر **+6 credits**۔ یہ Pro plan سے شروع ہوتا ہے؛ تفصیل /pricing پر ہے۔"
    );
  }

  // 13. Reasoning / engines.
  if (/reasoning|thinking\s*(level|mode)?|engines?|models?\s*(konsa|which|kya)/.test(q)) {
    return L(
      "Engines: **Jevexa Fast (1.0x)** on all plans · **Jevexa Smart (2.5x)** Lite+ · **Jevexa Deep (5.0x)** Pro+ · **Jevexa Expert (8.0x)** Max+.\nReasoning: **Instant & Low** on Guest/Free · **Medium** on Lite · **High** on Pro & Max · **Extended** on Ultra.",
      "Engines: **Jevexa Fast (1.0x)** sab plans par · **Jevexa Smart (2.5x)** Lite+ · **Jevexa Deep (5.0x)** Pro+ · **Jevexa Expert (8.0x)** Max+.\nReasoning: **Instant & Low** Guest/Free par · **Medium** Lite par · **High** Pro & Max par · **Extended** Ultra par.",
      "Engines: **Jevexa Fast (1.0x)** سب plans پر · **Jevexa Smart (2.5x)** Lite+ · **Jevexa Deep (5.0x)** Pro+ · **Jevexa Expert (8.0x)** Max+۔\nReasoning: **Instant & Low** Guest/Free پر · **Medium** Lite پر · **High** Pro اور Max پر · **Extended** Ultra پر۔"
    );
  }

  // 14. Tools: guest vs sign-in.
  if (/\btools?\b|features?|guest|sign[ -]?in\s*(tools?|required|chahiye)|bina\s+sign|without\s+sign|ocr|crm|workflow|analytics|outreach/.test(q)) {
    return L(
      "JEVEXA has **10 tools**:\n• **6 Guest-Accessible Tools (no sign-in):** AI Chat, Content Generation, Document OCR, Social Media Assistant, Business Analytics, Data Management\n• **4 Sign-In Required Tools (free account):** Team Admin, Workflow Automation, Mini CRM, Email & Outreach AI — a free account also gives you **100 welcome credits**.\nSo not all 10 are registration-free; the 4 above need a free account.",
      "JEVEXA mein **10 AI tools** hain:\n• **6 guest tools (bina sign-in):** AI Chat, Content Generation, Document OCR, Social Media Assistant, Business Analytics, Data Management\n• **4 Sign-In Required Tools (free account):** Team Admin, Workflow Automation, Mini CRM, Email & Outreach AI — free account par **100 welcome credits** bhi milte hain.\nYani sare 10 bina registration nahi hain; upar wale 4 ke liye free account chahiye.",
      "JEVEXA میں **10 AI tools** ہیں:\n• **6 guest tools (بغیر sign-in):** AI Chat، Content Generation، Document OCR، Social Media Assistant، Business Analytics، Data Management\n• **4 Sign-In Required Tools (free account):** Team Admin، Workflow Automation، Mini CRM، Email & Outreach AI — free account پر **100 welcome credits** بھی ملتے ہیں۔\nیعنی سارے 10 بغیر registration نہیں ہیں؛ اوپر والے 4 کے لیے free account چاہیے۔"
    );
  }

  // 15. Credits: how charged / failed / welcome / balance.
  if (/credits?|token|balance|welcome|charge|deduct|khatam|failed\s+run|run\s+fail|کریڈٹ/.test(q)) {
    return L(
      "How credits work:\n• New accounts get **100 free welcome credits** (one-time, no card, no monthly reset). Paid plan credits reset monthly, including on annual billing.\n• **1 credit = 1,000 tokens** on Jevexa Fast (1.0x); Jevexa Smart 2.5x, Deep 5.0x, Expert 8.0x. Minimum 0.1 credit per successful run.\n• Add-ons: Live Web Search **+6 credits per search query (a reply may run several)**, image attachment **+2**, document/PDF **+1**, ZIP **+1**.\n• Only your message, conversation and reply are counted — **system instructions are free**. **Failed runs cost 0 credits. Greetings cost 0.** Used and remaining credits show under every response, and no wallet-wide daily limit.",
      "Credits is tarah kaam karte hain:\n• Naye account ko **100 free one-time welcome credits** milte hain (card nahi, monthly reset nahi). Paid plan credits har mahine reset hote hain, annual billing par bhi.\n• **1 credit = 1,000 tokens** Jevexa Fast (1.0x) par; Jevexa Smart 2.5x, Deep 5.0x, Expert 8.0x. Successful run par minimum 0.1 credit.\n• Add-ons: Live Web Search **+6 credits per search query (a reply may run several)**, image attachment **+2**, document/PDF **+1**, ZIP **+1**.\n• Sirf tumhara message, conversation aur reply gina jata hai — **system instructions free hain**. **Failed run par 0 credits** lagte hain, greeting par bhi 0. Har response ke neeche used aur remaining credits dikhte hain, aur wallet par koi daily spend limit nahi hai.",
      "Credits اس طرح کام کرتے ہیں:\n• نئے account کو **100 free one-time welcome credits** ملتے ہیں (card نہیں، monthly reset نہیں)۔ Paid plan credits ہر مہینے reset ہوتے ہیں، annual billing پر بھی۔\n• **1 credit = 1,000 tokens** Jevexa Fast (1.0x) پر؛ Jevexa Smart 2.5x، Deep 5.0x، Expert 8.0x۔ Successful run پر minimum 0.1 credit۔\n• Add-ons: Live Web Search **+6 credits per search query (a reply may run several)**، image attachment **+2**، document/PDF **+1**، ZIP **+1**۔\n• صرف آپ کا message، conversation اور reply گنا جاتا ہے — **system instructions مفت ہیں**۔ **Failed run اور greeting پر 0 credits** لگتے ہیں۔ ہر response کے نیچے used اور remaining credits دکھتے ہیں، اور wallet پر کوئی daily spend limit نہیں ہے۔"
    );
  }

  // 16. Annual vs monthly / compare / all plans / pricing.
  if (/annual|yearly|monthly\s*(vs|or|ya)|compare|difference|farq|konsa\s+plan|which\s+plan|best\s+plan|price|pricing|plans?\b|subscription|buy|kharid|قیمت|پلان/.test(q)) {
    return pick(ALL_PLANS, lang);
  }

  // 17. Login / password / sign-up trouble.
  if (/login|log\s*in|signin|sign\s*in|signup|sign\s*up|register|password|forgot|bhool|verification\s+email|account\s*(nahi|not|problem|issue|band|lock)/.test(q)) {
    return L(
      "Sign-in help:\n• Click **Login / Get Started** at the top of the page. Sign up with email/password, Google, or GitHub — email sign-up activates your **100 welcome credits** after you click the verification link (check spam/promotions). No card required.\n• Forgot your password? Use **Forgot password?** inside the sign-in dialog and follow the email link and choose a new password (minimum 8 characters) — check spam/promotions if it does not arrive in a few minutes.\n• Still stuck? Email support@jevexaai.com with your account email and a screenshot of the error. **Never** send your password or any one-time code.",
      "Sign-in madad:\n• Page ke upar **Login / Get Started** par click karein. Naye free account ko **100 welcome credits** milte hain, card ki zaroorat nahi.\n• Password bhool gaye? Sign-in dialog mein **Forgot password?** use karke email link follow karein — kuch minute mein na aaye toh spam/promotions check karein.\n• Phir bhi masla ho toh support@jevexaai.com par account email aur error ka screenshot bhejein. Password ya one-time code **kabhi** na bhejein.",
      "Sign-in مدد:\n• Page کے اوپر **Login / Get Started** پر click کریں۔ نئے free account کو **100 welcome credits** ملتے ہیں، card کی ضرورت نہیں۔\n• Password بھول گئے؟ Sign-in dialog میں **Forgot password?** استعمال کر کے email link follow کریں — کچھ منٹ میں نہ آئے تو spam/promotions check کریں۔\n• پھر بھی مسئلہ ہو تو support@jevexaai.com پر account email اور error کا screenshot بھیجیں۔ Password یا one-time code **کبھی** نہ بھیجیں۔"
    );
  }

  // 18. Privacy / security / data.
  if (/privacy|secure|security|data\s*(safe|secure|privacy)|safe\s*hai|محفوظ|پرائیویسی/.test(q)) {
    return L(
      "Basics: JEVEXA does not sell your prompts, contacts, or outputs. Traffic is encrypted with HTTPS, each account can only access its own workspace data, and card payments are handled on Polar's page — JEVEXA never sees or stores your card number. Please do not upload regulated sensitive data (government IDs, medical files, raw card numbers) to guest tools or OCR. To request data export or account deletion (purged within 30 days except minimal billing/legal records), email support@jevexaai.com. Details: /privacy-policy and /security. Never share your password, OTP, or card details with anyone, including support.",
      "Bunyadi baatein: traffic HTTPS se encrypted hai, har account sirf apne workspace data tak access kar sakta hai, aur card payment Polar ke page par hoti hai — JEVEXA aapka card number kabhi nahi dekhta/store karta. Government IDs, medical files ya raw card numbers guest tools/OCR mein upload na karein. Details: /privacy-policy aur /security. Password, OTP ya card details kisi ke saath share na karein, support ke saath bhi nahi.",
      "بنیادی باتیں: traffic HTTPS سے encrypted ہے، ہر account صرف اپنے workspace data تک access کر سکتا ہے، اور card payment Polar کے page پر ہوتی ہے — JEVEXA آپ کا card number کبھی نہیں دیکھتا/store کرتا۔ Government IDs، medical files یا raw card numbers guest tools/OCR میں upload نہ کریں۔ تفصیل: /privacy-policy اور /security۔ Password، OTP یا card details کسی کے ساتھ share نہ کریں، support کے ساتھ بھی نہیں۔"
    );
  }

  // 19. Reviews / ratings / customer counts — honest, never invented.
  if (/reviews?|testimonials?|ratings?|customers?\s*(kitne|how\s+many)|users?\s*(kitne|how\s+many)/.test(q)) {
    return L(
      "Honest answer: JEVEXA has **no customer reviews yet**, so we do not show ratings or customer counts. The examples on the homepage are clearly labelled illustrative samples, not testimonials. You can try 6 tools as a guest, or sign up free for 100 welcome credits and judge it yourself.",
      "Sach ye hai: JEVEXA ke **abhi customer reviews nahi hain**, is liye hum ratings ya customer counts nahi dikhate. Homepage par examples clearly labelled illustrative samples hain, testimonials nahi. Aap 6 tools guest ke tor par try kar sakte hain, ya free sign up karke 100 welcome credits se khud check kar sakte hain.",
      "سچ یہ ہے: JEVEXA کے **ابھی customer reviews نہیں ہیں**، اس لیے ہم ratings یا customer counts نہیں دکھاتے۔ Homepage پر examples clearly labelled illustrative samples ہیں، testimonials نہیں۔ آپ 6 tools guest کے طور پر try کر سکتے ہیں، یا free sign up کر کے 100 welcome credits سے خود check کر سکتے ہیں۔"
    );
  }

  // 19b. Upgrade / downgrade / switch plan.
  if (/upgrade|downgrade|switch\s+(plan|to)|change\s+(my\s+)?plan|plan\s+change|prorat/.test(q)) {
    return L(
      "To change plans: sign in → account menu → **Manage Subscription** → use the plan-change option in the Polar billing portal, where proration is handled correctly. Please do not buy a second subscription while one is active. Compare plans first at /pricing.",
      "Plan change karne ke liye: sign in karein → account menu → **Manage Subscription** → Polar billing portal mein plan-change option use karein, wahan proration sahi tareeqe se handle hota hai. Ek subscription active ho toh doosri na khareedein. Pehle /pricing par compare kar lein.",
      "Plan change کرنے کے لیے: sign in کریں → account menu → **Manage Subscription** → Polar billing portal میں plan-change option استعمال کریں، وہاں proration صحیح طریقے سے handle ہوتا ہے۔ ایک subscription active ہو تو دوسری نہ خریدیں۔ پہلے /pricing پر compare کر لیں۔"
    );
  }

  // 19c. Invoice / receipt / taxes.
  if (/invoice|receipt|tax|vat|billing\s+(history|record)/.test(q)) {
    return L(
      "Payments are processed by **Polar**, so your receipt/invoice comes from Polar and taxes, if any, are shown by Polar before you confirm checkout. You can also open account menu → **Manage Subscription** for billing records. Missing a receipt? Email support@jevexaai.com with your account email and payment date.",
      "Payment **Polar** process karta hai, is liye receipt/invoice Polar ki taraf se aati hai aur taxes, agar hon, checkout confirm karne se pehle Polar dikhata hai. Billing records ke liye account menu → **Manage Subscription** bhi khol sakte hain. Receipt na mile toh support@jevexaai.com par account email aur payment date bhejein.",
      "Payment **Polar** process کرتا ہے، اس لیے receipt/invoice Polar کی طرف سے آتی ہے اور taxes، اگر ہوں، checkout confirm کرنے سے پہلے Polar دکھاتا ہے۔ Billing records کے لیے account menu → **Manage Subscription** بھی کھول سکتے ہیں۔ Receipt نہ ملے تو support@jevexaai.com پر account email اور payment date بھیجیں۔"
    );
  }

  // 19d. Delete account / export data.
  if (/delete\s+(my\s+)?account|account\s+delete|export\s+(my\s+)?data|data\s+export|account\s+band\s+kar/.test(q)) {
    return L(
      "Email support@jevexaai.com from your account email asking for data export or account deletion. Deletion is purged within 30 days except minimal billing/legal records. Never send your password or one-time code with the request.",
      "Apne account email se support@jevexaai.com par data export ya account deletion ki request bhejein. Deletion 30 din ke andar purge ho jati hai, sirf minimal billing/legal records rehte hain. Request ke saath password ya one-time code kabhi na bhejein.",
      "اپنے account email سے support@jevexaai.com پر data export یا account deletion کی request بھیجیں۔ Deletion 30 دن کے اندر purge ہو جاتی ہے، صرف minimal billing/legal records رہتے ہیں۔ Request کے ساتھ password یا one-time code کبھی نہ بھیجیں۔"
    );
  }

  // 20. Greeting.
  if (/^(hi|hello|hey|aoa|salam|assalam|good\s+(morning|afternoon|evening))\b[!.?\s]*$/i.test(raw)) {
    return L(
      "Hello! Welcome to JEVEXA Support. Ask me about plans (/pricing), credits, the 10 AI tools, or account help — or tap **Contact Human Support** to reach Maaz directly.",
      "Assalam-o-Alaikum! JEVEXA Support mein khush amdeed. Plans (/pricing), credits, 10 AI tools ya account madad ke baare mein poochein — ya **Contact Human Support** se Maaz se direct rabta karein.",
      "السلام علیکم! JEVEXA Support میں خوش آمدید۔ Plans (/pricing)، credits، 10 AI tools یا account مدد کے بارے میں پوچھیں — یا **Contact Human Support** سے معاذ سے direct رابطہ کریں۔"
    );
  }

  return null;
}
