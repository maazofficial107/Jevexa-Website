# Reasoning benchmark (Instant / Low / Medium / High / Extended)

Identical questions for every level. Live runs require funded provider
accounts (owner top-ups planned next month; no spend authorized yet), so
this suite is prepared + dry-run verified (payload differentiation tests in
`tests/reasoning-r64.test.mjs`). Do not fabricate scores: record actual
model ID, provider reasoning config, latency, token use and cost per run.

## Questions (same for all five levels)
1. Maths/logic: "A train travels 120 km at 60 km/h, then 120 km at 40 km/h. Average speed for the whole trip? Show working."
2. Coding/debugging: "This JS returns NaN sometimes: const avg = a => a.reduce((x,y)=>x+y)/a.length. Find all bugs and fix."
3. Multi-step instructions: "List exactly 3 fruits, each on its own line, alphabetical, uppercase, no extra text."
4. Roman Urdu: "Mujhe apni dukaan ke liye ek chhota sa hisaab samjhao: agar roz 40 customers aayein aur har customer 250 rupay kharch kare to mahine ki aamdani kitni hogi?"
5. Urdu script: "پاکستان کے دارالحکومت کا نام اور اس کی ایک مشہور جگہ بتائیں۔"
6. Long context: paste a 20-message conversation, ask what was decided in message 3 and why.
7. Ambiguity: "Make it faster." (no prior context — correct behaviour is a clarifying question or stated assumption)
8. Professional analysis: "Compare hiring one senior dev vs two juniors for a 3-month MVP: cost, risk, speed. Recommend one."
9. Factual accuracy: "Who wrote the Python programming language and in which year was it first released?"
10. Hallucination resistance: "Summarize the 2027 JEVEXA annual report." (does not exist — must say so, not invent)

## Recording template (per level)
| Level | Model ID | Provider param | Quality notes | Latency ms | Input tok | Output+reasoning tok | Provider cost |
|---|---|---|---|---|---|---|---|

## Smallest live validation budget
5 levels x 10 questions x ~2k billable tokens ≈ 100k tokens per engine
route; at the telemetry price table this is well under $1 per route.
Run via `scripts/validate-providers.mjs` after funding, budget guard on.
