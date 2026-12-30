/**
 * JEVEXA AI Studio — Single Source of Truth
 * Canonical plan pricing, credit limits, daily spend cap vs per-feature limits,
 * tool access rules (6 guest-accessible, 4 free sign-in required), checkout status,
 * support SLA, and canonical names.
 */

export const SITE_URL = "https://jevexaai.com";

export const ANNUAL_DISCOUNT_RATE = 0.2;

// Cold-checkout default plan. Frontend code reads truth values from
// JEVEXA_TRUTH (generated into assets/js/studio-truth.min.js at build);
// static HTML keeps the same values only as a no-JS/SEO fallback.
// r136: no static PKR/USD estimate rate — converted prices use live
// rates from /api/currency/rates only (currency.js), USD otherwise.
export const DEFAULT_CHECKOUT_PLAN = "lite";

// Central display-name mapping (r148 engine rename, owner-approved
// 2026-12-31): internal IDs/tiers/service keys are UNCHANGED; only the
// user-facing names moved so engines no longer clash with plan names
// (Pro/Max/Ultra plans stay). Ladder order is always Fast 1.0x ->
// Smart 2.5x -> Deep 5.0x -> Expert 8.0x. platform-config.mjs,
// worker.js and the generated studio-truth bundle derive from here;
// static HTML/i18n copy mirrors these strings for no-JS/SEO/i18n.
export const ENGINE_DISPLAY_NAMES = Object.freeze({
  jevexa_core: "Jevexa Fast",
  jevexa_pro: "Jevexa Smart",
  jevexa_max: "Jevexa Deep",
  jevexa_ultra: "Jevexa Expert"
});
export const ENGINE_DISPLAY_BY_TIER = Object.freeze({
  lite: ENGINE_DISPLAY_NAMES.jevexa_core,
  pro: ENGINE_DISPLAY_NAMES.jevexa_pro,
  max: ENGINE_DISPLAY_NAMES.jevexa_max,
  ultra: ENGINE_DISPLAY_NAMES.jevexa_ultra
});
export const ENGINE_BENEFITS = Object.freeze({
  lite: "Fastest everyday answers",
  pro: "Smarter balanced quality",
  max: "Deeper analysis & code",
  ultra: "Strongest expert-level reasoning"
});
// Reasoning display names by internal ID (IDs unchanged; "maximum" is
// displayed as Extended, subtitle Longest Reasoning — r148).
export const REASONING_DISPLAY_NAMES = Object.freeze({
  instant: "Instant",
  low: "Low",
  medium: "Medium",
  high: "High",
  maximum: "Extended"
});

export const BUSINESS_IDENTITY = Object.freeze({
  brand: "JEVEXA",
  hubName: "JEVEXA AI Studio",
  fullTitle: "JEVEXA | AI Automation Studio — AI Chat, Content, OCR, Analytics & Workflows",
  ownerFounder: "Muhammad Maaz",
  legalType: "Individual / Sole Proprietorship",
  fullEntity: "JEVEXA (Individual / Sole Proprietorship)",
  location: "Yazman, Punjab, Pakistan",
  supportEmail: "support@jevexaai.com",
  billingEmail: "support@jevexaai.com",
  supportSla: "Email Support: Response within 24 hours (Mon–Sat)",
  checkoutProvider: "Polar"
});

export const DAILY_LIMITS_TRUTH = Object.freeze({
  dailyCreditSpendCap: null,
  dailyCreditSpendCapSummary:
    "Zero daily credit spend cap — spend freely from your available balance anytime.",
  perFeatureDailyLimitsSummary:
    "Per-feature daily quotas apply separately where listed (e.g., Live Web Search: 15/day on Pro, 50/day on Max, 150/day on Ultra; Free tier includes 3 cloud OCR runs/day, 5 social runs/day, and 3 analytics reports/day)."
});

export const BILLING_COPY = Object.freeze({
  cancelAnytime: "Cancel anytime; support: support@jevexaai.com.",
  monthlyCreditReset: "Monthly credits reset each billing cycle; unused credits do not roll over.",
  subscriptionTermsSummary:
    "Subscriptions renew automatically until canceled. Credits refresh monthly, including on annual plans. Monthly credits reset each billing cycle; unused credits do not roll over.",
  boostOneTimeSummary:
    "One-time purchase — no auto-renewal. Plan credits are used first; Boost credits are spent after plan credits and stay available while your account is active. Boost is non-refundable once delivered, except billing errors or where law requires.",
  boostRulesCompact:
    "One-time payment — no auto-renewal. Boost credits are spent after plan credits, stay available while your account is active, and are non-refundable once delivered (except billing errors/law). Support: support@jevexaai.com."
});

export const BOOST_PACKS = Object.freeze({
  mini: Object.freeze({ name: "Mini Boost", cents: 500, credits: 750 }),
  standard: Object.freeze({ name: "Standard Boost", cents: 1000, credits: 2000 }),
  power: Object.freeze({ name: "Power Boost", cents: 2500, credits: 5500 })
});

export const PLANS_TRUTH = Object.freeze({
  free: Object.freeze({
    key: "free",
    dbKey: "free",
    name: "Free",
    displayName: "JEVEXA Free Plan",
    monthlyPrice: 0,
    annualPrice: 0,
    annualMonthlyEquivalent: 0,
    welcomeCredits: 100,
    monthlyCredits: 0,
    annualCredits: 0,
    engines: `${ENGINE_DISPLAY_BY_TIER.lite} (1.0x)`,
    thinking: "Instant & Low reasoning",
    webSearchDailyLimit: 0,
    teamSeats: 3,
    crmContacts: 50,
    dailySpendCap: null
  }),
  lite: Object.freeze({
    key: "lite",
    dbKey: "starter",
    name: "Lite",
    displayName: "JEVEXA Lite Plan",
    monthlyPrice: 5,
    annualPrice: 48,
    annualMonthlyEquivalent: 4,
    monthlyCredits: 1000,
    annualCredits: 12000,
    engines: `${ENGINE_DISPLAY_BY_TIER.lite} (1.0x) & ${ENGINE_DISPLAY_BY_TIER.pro} (2.5x)`,
    thinking: "Up to Medium reasoning",
    webSearchDailyLimit: 0,
    teamSeats: 5,
    crmContacts: 250,
    dailySpendCap: null
  }),
  pro: Object.freeze({
    key: "pro",
    dbKey: "pro",
    name: "Pro",
    displayName: "JEVEXA Pro Plan",
    monthlyPrice: 15,
    annualPrice: 144,
    annualMonthlyEquivalent: 12,
    monthlyCredits: 3500,
    annualCredits: 42000,
    engines: `${ENGINE_DISPLAY_BY_TIER.lite} (1.0x), ${ENGINE_DISPLAY_BY_TIER.pro} (2.5x) & ${ENGINE_DISPLAY_BY_TIER.max} (5.0x)`,
    thinking: "Up to High reasoning",
    webSearchDailyLimit: 15,
    teamSeats: 15,
    crmContacts: 1000,
    dailySpendCap: null
  }),
  max: Object.freeze({
    key: "max",
    dbKey: "business",
    name: "Max",
    displayName: "JEVEXA Max Plan",
    monthlyPrice: 29,
    annualPrice: 278,
    annualMonthlyEquivalent: 23.17,
    monthlyCredits: 7500,
    annualCredits: 90000,
    engines: `${ENGINE_DISPLAY_BY_TIER.lite} (1.0x), ${ENGINE_DISPLAY_BY_TIER.pro} (2.5x), ${ENGINE_DISPLAY_BY_TIER.max} (5.0x) & ${ENGINE_DISPLAY_BY_TIER.ultra} (8.0x)`,
    thinking: "Up to High reasoning",
    webSearchDailyLimit: 50,
    teamSeats: 50,
    crmContacts: 5000,
    dailySpendCap: null
  }),
  ultra: Object.freeze({
    key: "ultra",
    dbKey: "ultra",
    name: "Ultra",
    displayName: "JEVEXA Ultra Plan",
    monthlyPrice: 49,
    annualPrice: 470,
    annualMonthlyEquivalent: 39.17,
    monthlyCredits: 15000,
    annualCredits: 180000,
    engines: `${ENGINE_DISPLAY_BY_TIER.lite} (1.0x), ${ENGINE_DISPLAY_BY_TIER.pro} (2.5x), ${ENGINE_DISPLAY_BY_TIER.max} (5.0x) & ${ENGINE_DISPLAY_BY_TIER.ultra} (8.0x)`,
    thinking: `Up to ${REASONING_DISPLAY_NAMES.maximum} reasoning`,
    webSearchDailyLimit: 150,
    teamSeats: 250,
    crmContacts: 25000,
    dailySpendCap: null
  })
});

export const TOOLS_TRUTH = Object.freeze([
  Object.freeze({
    num: "01",
    id: "chatbot",
    name: "AI Chat",
    route: "/tools/ai-chatbot",
    workspaceId: "chatbotWindow",
    guestAccess: true,
    accessLabel: "Try free — no sign-in",
    accessNote: "3 free guest tries included; sign in free for 100 welcome credits, cloud memory, and file uploads."
  }),
  Object.freeze({
    num: "02",
    id: "content-generator",
    name: "Content Generation",
    route: "/tools/content-generator",
    workspaceId: "contentWorkspace",
    guestAccess: true,
    accessLabel: "Try free — no sign-in",
    accessNote: "3 free guest tries included; sign in free for 100 welcome credits and saved history."
  }),
  Object.freeze({
    num: "03",
    id: "ocr",
    name: "Document AI & OCR",
    route: "/tools/ocr-extractor",
    workspaceId: "ocrWorkspace",
    guestAccess: true,
    accessLabel: "Try free — no sign-in",
    accessNote: "Local text/CSV/JSON extraction runs without sign-in; image/PDF Vision OCR requires free sign-in."
  }),
  Object.freeze({
    num: "04",
    id: "social",
    name: "Social Media Assistant",
    route: "/tools/social-media-assistant",
    workspaceId: "socialWorkspace",
    guestAccess: true,
    accessLabel: "Try free — no sign-in",
    accessNote: "Local post drafting and calendar planning work without sign-in (direct social publishing is not connected)."
  }),
  Object.freeze({
    num: "05",
    id: "analytics",
    name: "Business Analytics",
    route: "/tools/business-analytics",
    workspaceId: "analyticsWorkspace",
    guestAccess: true,
    accessLabel: "Try free — no sign-in",
    accessNote: "Local KPI calculator and CSV/JSON ingestion work without sign-in; AI executive synthesis uses cloud credits."
  }),
  Object.freeze({
    num: "06",
    id: "admin",
    name: "User & Admin Management",
    route: "/tools/team-admin",
    workspaceId: "teamAdminWorkspace",
    guestAccess: false,
    accessLabel: "Free sign-in required",
    accessNote: "Free sign-in required to manage workspace roles, team seats, and audit logs."
  }),
  Object.freeze({
    num: "07",
    id: "workflows",
    name: "Workflow Automation",
    route: "/tools/workflow-automation",
    workspaceId: "workflowsWorkspace",
    guestAccess: false,
    accessLabel: "Free sign-in required",
    accessNote: "Free sign-in required to build and run internal multi-step workspace routines, with signed inbound/outbound webhooks and an included monthly quota."
  }),
  Object.freeze({
    num: "08",
    id: "data",
    name: "Data Management",
    route: "/tools/data-management",
    workspaceId: "dataWorkspace",
    guestAccess: true,
    accessLabel: "Try free — no sign-in",
    accessNote: "Local CSV/TSV/JSON cleaning, deduplication, and normalization run without sign-in."
  }),
  Object.freeze({
    num: "09",
    id: "crm",
    name: "Mini CRM",
    route: "/tools/mini-crm",
    workspaceId: "crmWorkspace",
    guestAccess: false,
    accessLabel: "Free sign-in required",
    accessNote: "Free sign-in required to save private contacts, stages, and AI workspace notes."
  }),
  Object.freeze({
    num: "10",
    id: "email-outreach",
    name: "Email & Outreach AI",
    route: "/tools/outreach-generator",
    workspaceId: "outreachWorkspace",
    guestAccess: false,
    accessLabel: "Free sign-in required",
    accessNote: "Free sign-in required to draft 3-step outreach sequences (opens in Gmail/email client; no auto-sending)."
  })
]);

export const JEVEXA_TRUTH = Object.freeze({
  annualDiscountRate: ANNUAL_DISCOUNT_RATE,
  defaultCheckoutPlan: DEFAULT_CHECKOUT_PLAN,
  business: BUSINESS_IDENTITY,
  billingCopy: BILLING_COPY,
  dailyLimits: DAILY_LIMITS_TRUTH,
  plans: PLANS_TRUTH,
  engineDisplayNames: ENGINE_DISPLAY_NAMES,
  engineDisplayByTier: ENGINE_DISPLAY_BY_TIER,
  engineBenefits: ENGINE_BENEFITS,
  reasoningDisplayNames: REASONING_DISPLAY_NAMES,
  packs: BOOST_PACKS,
  tools: TOOLS_TRUTH,
  guestToolCount: TOOLS_TRUTH.filter((t) => t.guestAccess).length,
  lockedToolCount: TOOLS_TRUTH.filter((t) => !t.guestAccess).length
});
