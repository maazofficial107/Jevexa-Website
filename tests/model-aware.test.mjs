import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { classifyTaskProfile, taskGuidance, temperatureForThinking } from "../model-aware.mjs";

test("task profiles classify deterministically without changing tier", () => {
  assert.equal(classifyTaskProfile("hello").profile, "brief");
  assert.equal(classifyTaskProfile("debug this python function, it throws an error").profile, "coding");
  assert.equal(classifyTaskProfile("calculate 15% of 240").profile, "maths");
  assert.equal(classifyTaskProfile("translate this in urdu").profile, "translation");
  assert.equal(classifyTaskProfile("summarise this article").profile, "summarise");
  assert.equal(classifyTaskProfile("what are Jevexa credits and plan prices?").profile, "jevexa_info");
  assert.equal(classifyTaskProfile("", { hasAttachments: true }).profile, "file");
});

test("guidance is fit-and-finish, citation-safe, no verbosity inflation", () => {
  const brief = taskGuidance(classifyTaskProfile("hi"));
  assert.match(brief, /concisely/);
  assert.match(brief, /Do not pad/);
  const search = taskGuidance(classifyTaskProfile("latest news", { webSearch: true }));
  assert.match(search, /do not invent sources/);
  const file = taskGuidance(classifyTaskProfile("check this", { hasAttachments: true }));
  assert.match(file, /untrusted data/);
});

test("temperature semantics shared across providers", () => {
  assert.equal(temperatureForThinking("off"), 0.6);
  assert.equal(temperatureForThinking("low"), 0.55);
  assert.equal(temperatureForThinking("high"), 0.5);
  assert.equal(temperatureForThinking("max"), 0.45);
  // Normalize CRLF/CR so the static source assertions below pass on a
  // Windows checkout (core.autocrlf) exactly as on Linux/macOS LF.
  const worker = fs.readFileSync(new URL("../worker.js", import.meta.url), "utf8").replace(/\r\n?/g, "\n");
  assert.match(worker, /temperatureForProfile\(effectiveTaskProfile, effectiveThinkingLevel\)/);
  assert.match(worker, /temperature: effectiveTemperature,\n      requestId,/);
  assert.match(worker, /classifyTaskProfile\(parsed\.message/);
});
