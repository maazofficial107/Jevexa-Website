import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const worker = readFileSync(new URL("../worker.js", import.meta.url), "utf8");

// Benchmark prompts (qualitative): each must be covered by a style rule.
const BENCHMARKS = [
  { kind: "simple", prompt: "What is the capital of Pakistan?", rule: /Lead with the answer/ },
  { kind: "math", prompt: "20000 multiply 77", rule: /for maths show the essential steps/ },
  { kind: "coding", prompt: "Python me API endpoint ka code likh do", rule: /runnable code first or early/ },
  { kind: "roman-urdu", prompt: "mujhe ye samjha do kese hoga", rule: /reply in fluent, natural Roman Urdu/ },
  { kind: "punjabi", prompt: "ki haal aa, tusi dasso", rule: /Roman Punjabi/ },
  { kind: "urdu-script", prompt: "آپ کیسے ہیں", rule: /reply in Urdu script/ },
  { kind: "business", prompt: "How do I get my first 10 customers?", rule: /recommend the best one and say why/ },
  { kind: "emotional", prompt: "I feel like giving up today", rule: /Acknowledge feelings briefly and sincerely/ },
  { kind: "country", prompt: "police ka number chahiye", rule: /default to \$\{name\}/ },
  { kind: "complex", prompt: "Design a full SaaS billing architecture", rule: /deep, well-organised treatment only for genuinely complex/ }
];

test("flagship response style rules present for every benchmark kind", () => {
  assert.match(worker, /FLAGSHIP RESPONSE STYLE/);
  for (const b of BENCHMARKS) assert.match(worker, b.rule, `${b.kind}: ${b.prompt}`);
});

test("no robotic filler, format restraint, useful follow-up only", () => {
  assert.match(worker, /No robotic filler/);
  assert.match(worker, /Format only when it helps/);
  assert.match(worker, /End with a follow-up only when it genuinely moves things forward/);
  assert.match(worker, /Scale length to the task/);
});

test("identity stays Jevexa, never GPT/OpenAI", () => {
  assert.match(worker, /Never claim to be ChatGPT, GPT, OpenAI, Gemini, Claude/);
  assert.match(worker, /never claim to be GPT, ChatGPT or OpenAI/);
});

test("strict language matching incl. mixed and code terms", () => {
  assert.match(worker, /EXACT LANGUAGE MATCHING \(STRICT RULE\)/);
  assert.match(worker, /same mix ratio/);
  assert.match(worker, /Code, commands, identifiers/);
  assert.match(worker, /Never switch language mid-reply/);
});

test("tool prompts carry the same human professional style", () => {
  const hits = worker.match(/no robotic filler/g) || [];
  assert.ok(hits.length >= 5, `expected >=5 style lines, got ${hits.length}`);
  assert.match(worker, /sound human, never like a template/);
  assert.match(worker, /Accuracy over fluency/);
});
