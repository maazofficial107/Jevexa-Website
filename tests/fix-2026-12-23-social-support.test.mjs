import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
    cleanSocialPost,
    extractNegativeConstraints,
    extractSocialCues
} from "../social-copy.mjs";

// --- Fix 1: Social instruction echo -------------------------------------

const AUDIT_TOPIC =
    "Write a post about our new running shoes, price Rs 2,500. Instruction: do not mention discount.";

test("social fallback strips 'Instruction: do not mention discount' and keeps Rs 2,500", () => {
    const cues = extractSocialCues(AUDIT_TOPIC);
    assert.ok(cues.excludedTerms.includes("discount"));
    assert.match(cues.clean, /Rs 2,500/);
    assert.doesNotMatch(cues.clean, /discount|instruction|do not mention/i);
    for (const tag of cues.hashtags) {
        assert.doesNotMatch(tag, /discount|not|mention|instruction/i);
    }
});

test("social fallback honours don't-mention / never-say / avoid variants", () => {
    const sale = extractSocialCues("New shoes for Rs 2,500. Don't mention sale.");
    assert.match(sale.clean, /Rs 2,500/);
    assert.doesNotMatch(sale.clean, /\bsale\b/i);
    assert.ok(sale.hashtags.every(tag => !/sale|not/i.test(tag)));

    const offer = extractSocialCues("Fresh bread in Lahore. Never say limited offer.");
    assert.doesNotMatch(offer.clean, /limited offer|never say/i);

    const emojis = extractSocialCues("Instruction: avoid emojis. Fresh bread in Lahore #Not #Mention #Bread");
    assert.equal(emojis.noEmojis, true);
    assert.doesNotMatch(emojis.clean, /emoji|instruction/i);
    assert.ok(emojis.hashtags.includes("#Bread"));
    assert.ok(!emojis.hashtags.includes("#Not"));
    assert.ok(!emojis.hashtags.includes("#Mention"));
});

test("social fallback honours 'no hashtags' and drops explicit instruction tags", () => {
    const cues = extractSocialCues("Running shoes for Rs 2,500, no hashtags please #Shoes #Please");
    assert.equal(cues.noHashtags, true);
    assert.deepEqual(cues.hashtags, []);
    assert.match(cues.clean, /Rs 2,500/);
    assert.doesNotMatch(cues.clean, /hashtag/i);
});

test("cleanSocialPost removes echoed instructions and excluded words from provider copy", () => {
    const result = cleanSocialPost({
        post_body: "Great running shoes for Rs 2,500 with a big discount!\nInstruction: do not mention discount.",
        hooks: ["Big discount on shoes!"],
        hashtags: ["#Not", "#Discount", "#Shoes"]
    }, AUDIT_TOPIC);
    assert.ok(result);
    assert.match(result.post_body, /Rs 2,500/);
    assert.doesNotMatch(result.post_body, /discount|instruction/i);
    assert.doesNotMatch(result.hooks.join(" "), /discount/i);
    assert.ok(result.hashtags.includes("#Shoes"));
    assert.ok(!result.hashtags.includes("#Not"));
    assert.ok(!result.hashtags.includes("#Discount"));
});

test("cleanSocialPost strips emojis when told to avoid them", () => {
    const result = cleanSocialPost(
        { post_body: "✨ Fresh bread in Lahore! 🍞", hashtags: ["#Bread"] },
        "Fresh bread in Lahore. Instruction: avoid emojis."
    );
    assert.ok(result);
    assert.doesNotMatch(result.post_body, /[\p{Extended_Pictographic}]/u);
    assert.match(result.post_body, /Fresh bread in Lahore/);
});

test("template fallback quality is capped and labelled Basic, not inflated", () => {
    const result = cleanSocialPost({
        post_body: "Running shoes for Rs 2,500.",
        hashtags: ["#Shoes"],
        is_local_fallback: true,
        quality_score: 75,
        quality_label: "Good"
    }, AUDIT_TOPIC);
    assert.equal(result.quality_score, 50);
    assert.equal(result.quality_label, "Basic");

    const socialJs = readFileSync(new URL("../social.js", import.meta.url), "utf8");
    assert.match(socialJs, /quality_score: 50/);
    assert.match(socialJs, /quality_label: 'Basic'/);
    assert.match(socialJs, /Local fallback \(basic template\)/);
    assert.match(socialJs, /Basic local fallback draft ready \(0 credits/);
    assert.doesNotMatch(socialJs, /discounts were added/);
});

test("extractNegativeConstraints parses quoted and paired exclusions", () => {
    assert.ok(extractNegativeConstraints('Do not mention "limited offer".').terms.includes("limited offer"));
    const paired = extractNegativeConstraints("Please do not mention discount or sale.");
    assert.ok(paired.terms.includes("discount"));
    assert.ok(paired.terms.includes("sale"));
});

// --- Fix 2: Support AI deterministic pricing -----------------------------

function loadSupportPricingReply() {
    const source = readFileSync(new URL("../support.js", import.meta.url), "utf8");
    const sandbox = {
        window: {},
        document: {
            readyState: "complete",
            getElementById: () => null,
            addEventListener: () => {}
        },
        navigator: { onLine: true },
        console
    };
    vm.createContext(sandbox);
    vm.runInContext(source, sandbox);
    assert.equal(typeof sandbox.window.JEVEXA_SUPPORT_PRICING_REPLY, "function");
    return sandbox.window.JEVEXA_SUPPORT_PRICING_REPLY;
}

test("support pricing answers the named plan first with exact price/credits", () => {
    const reply = loadSupportPricingReply();

    const lite = reply("What is the Lite plan price and how many credits does it include?");
    assert.match(lite, /^\*\*Lite Plan:\*\* \$5\/mo/);
    assert.match(lite, /1,000 credits\/month/);
    assert.doesNotMatch(lite.split("\n")[0], /Free/);

    assert.match(reply("How much does Pro cost?"), /^\*\*Pro Plan:\*\* \$15\/mo.*3,500 credits\/month/);
    assert.match(reply("Max plan credits?"), /^\*\*Max Plan:\*\* \$29\/mo.*7,500 credits\/month/);
    assert.match(reply("What is the Ultra price?"), /^\*\*Ultra Plan:\*\* \$49\/mo.*15,000 credits\/month/);
    assert.match(reply("Free plan credits?"), /^\*\*Free Plan:\*\* \$0 — 100 one-time welcome credits/);
    assert.match(
        reply("Boost price and credits?"),
        /^\*\*Boost \(one-time top-up\):\*\* Mini Boost costs \$5 for 750 credits, Standard Boost \$10 for 2,000 credits, and Power Boost \$25 for 5,500 credits/
    );
});

test("support pricing states annual price and monthly credit reset on annual billing", () => {
    const reply = loadSupportPricingReply();
    const liteAnnual = reply("What is the Lite annual price and how many credits do I get?");
    assert.match(liteAnnual, /^\*\*Lite Plan:\*\* \$48\/yr billed annually/);
    assert.match(liteAnnual, /1,000 credits\/month/);
    assert.match(liteAnnual, /granted and reset monthly, even on annual billing/);

    assert.match(reply("Pro yearly cost?"), /\$144\/yr/);
    assert.match(reply("Max annual price?"), /\$278\/yr/);
    assert.match(reply("Ultra annual credits?"), /\$470\/yr.*15,000 credits\/month/);
});

test("support pricing keeps mention order and handles Roman Urdu", () => {
    const reply = loadSupportPricingReply();
    const compare = reply("Lite vs Pro price?");
    assert.ok(compare.indexOf("Lite Plan") < compare.indexOf("Pro Plan"));

    const roman = reply("Lite plan ki price kya hai aur kitne credits milte hain?");
    assert.match(roman, /^\*\*Lite Plan:\*\* \$5\/mo/);
    assert.match(roman, /1,000 credits\/month/);
});

test("support pricing stays out of non-pricing and refund questions", () => {
    const reply = loadSupportPricingReply();
    assert.equal(reply("How do I log in?"), null);
    assert.equal(reply("I want a refund for Lite, what was the price?"), null);
    assert.equal(reply(""), null);
});
