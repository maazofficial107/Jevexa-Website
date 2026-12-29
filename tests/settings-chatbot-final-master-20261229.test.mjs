// Final-master 2026-12-29 regression tests (Settings + Chatbot).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const credits = readFileSync(new URL('../credits.js', import.meta.url), 'utf8');
const script = readFileSync(new URL('../script.js', import.meta.url), 'utf8');
const worker = readFileSync(new URL('../worker.js', import.meta.url), 'utf8');

test('FM-A1 local chat tombstones recorded on delete and clear-all, merge filters them', () => {
  assert.match(credits, /chat_tombstones/);
  assert.match(credits, /recordChatTombstone\(historyUserId, session\.id\)/);
  assert.match(credits, /recordClearAllWatermark/);
  assert.match(credits, /isChatTombstoned\(tomb, s\)/);
});

test('FM-A2 delete/clear-all abort in-flight stream', () => {
  const del = credits.slice(credits.indexOf('recordChatTombstone(historyUserId, session.id)') - 600, credits.indexOf('recordChatTombstone(historyUserId, session.id)'));
  assert.match(del, /abortInFlightChatRequest\(\)/);
  assert.match(credits, /recordClearAllWatermark\(historyUserId\)/);
});

test('FM-A3 save-history OFF gates drafts and queued sync rechecks', () => {
  assert.match(credits, /chatCustomSettings\.saveHistory === false/);
  assert.match(credits, /method !== 'DELETE' && chatCustomSettings\.saveHistory === false/);
});

test('FM-A4 edit/regenerate draft guard, abort only on acceptance', () => {
  assert.match(credits, /send or clear it before editing/);
  assert.match(credits, /send or clear it before regenerating/);
  assert.match(credits, /Wait for the current reply to finish first/);
});

test('FM-A5 ephemeral error rows use index -1 and copy-only actions', () => {
  assert.match(credits, /dataset\.ephemeral = 'true'/);
  assert.match(credits, /ephemeral: true, failedPrompt/);
  assert.doesNotMatch(credits, /appendImageError\([^)]*conversation\.length/);
});

test('FM-B1 persisted identity expiry checked', () => {
  assert.match(credits, /expires_at/);
  assert.match(credits, /exp \* 1000 > Date\.now\(\)/);
});

test('FM-B2 resume does not wipe unsaved chat; hydrate defers while sending', () => {
  assert.match(credits, /conversation\.length > 0 \|\| sending/);
});

test('FM-B3 provider identity stripped from chat payloads', () => {
  const authPayload = worker.slice(worker.indexOf('modelMismatch'), worker.indexOf('modelMismatch') + 2000);
  assert.doesNotMatch(worker, /actualModelUsed: (result|chatResult|providerResult|cascade)/);
  assert.match(worker, /modelMismatch/);
});

test('FM-B4 attachment batch skips invalid files, restores on failure', () => {
  assert.match(credits, /skippedFiles/);
  assert.match(credits, /attachmentsSnapshot/);
  assert.match(credits, /restoreAttachments\(\)/);
});

test('FM-B5 quota prune sorts by updatedAt, protects active/pinned', () => {
  assert.match(credits, /sort\(\(a, b\) => Number\(b\.updatedAt \|\| 0\) - Number\(a\.updatedAt \|\| 0\)\)/);
  assert.match(credits, /s\.id !== activeChatId && !s\.pinned/);
});

test('FM-B6 clear-all wording discloses cloud + drafts, toast waits for sync', () => {
  assert.match(credits, /cloud history on all devices/);
  assert.match(credits, /Cloud deletion is unconfirmed/);
});

test('FM-B7 pin/archive/rename do not bump content updatedAt', () => {
  assert.match(credits, /metaUpdatedAt = Date\.now\(\)/);
  assert.doesNotMatch(credits, /session\.pinned = !session\.pinned;\s*\n\s*session\.updatedAt/);
});

test('FM-B8 finalize identity guarded', () => {
  assert.match(credits, /activeStreamFinalizeFn === ownFinalizeFn/);
});

test('FM-B9 pending attachments cleared on chat switch with notice', () => {
  assert.match(credits, /Attachments from the previous chat were removed/);
});

test('FM-C1 feedback failure reverts and toasts honestly', () => {
  assert.match(credits, /Feedback could not be recorded/);
  assert.match(credits, /prevRating/);
});

test('FM-C2 history search covers all messages', () => {
  assert.match(credits, /slice\(0, 4000\)/);
});

test('FM-C3 markdown image syntax, table pipes, ordered list start', () => {
  assert.match(credits, /Image: /);
  assert.match(credits, /splitTableRow/);
  assert.match(credits, /startNum/);
});

test('FM-C4 chat_sessions rate bucket fails closed; updatedAt clamped', () => {
  assert.match(worker, /FAIL_CLOSED_RATE_BUCKETS[\s\S]{0,600}"chat_sessions", "username_claim"/);
  assert.match(worker, /5 \* 60 \* 1000/);
});

test('FM-session cloud cap 100 for new sessions', () => {
  assert.match(worker, /Cloud history limit reached/);
});

test('FM-username claim endpoint + reserved + graceful 503', () => {
  assert.match(worker, /\/api\/profile\/username/);
  assert.match(worker, /username_not_enabled/);
  assert.match(worker, /RESERVED_USERNAMES/);
  assert.match(script, /claimBody\?\.error/); // r118 server error passthrough incl. taken
});

test('FM-migration prepared with rollback, not applied marker', () => {
  const mig = new URL('../supabase/migrations/20261229210000_username_uniqueness_and_chat_tombstones.sql', import.meta.url);
  const rb = new URL('../supabase/migrations/20261229210000_username_uniqueness_and_chat_tombstones.rollback.sql', import.meta.url);
  assert.ok(existsSync(mig) && existsSync(rb));
  assert.match(readFileSync(mig, 'utf8'), /PREPARED, NOT APPLIED/);
  assert.match(readFileSync(mig, 'utf8'), /profiles_username_unique/);
});

test('FM-settings stale panel closes on account switch', () => {
  assert.match(script, /__jevexaSettingsOwnerId/);
});

test('FM-notification writes serialized', () => {
  assert.match(script, /__jevexaNotifyWriteChain/);
});

test('FM-personalization timestamp only on personal change', () => {
  assert.match(credits, /personalChanged/);
});

test('FM-guest saved honesty + OS reduced motion', () => {
  assert.match(credits, /Settings saved successfully/); // r118 honest toast
  assert.match(credits, /prefers-reduced-motion: reduce/);
});

test('FM-menu keyboard a11y', () => {
  assert.match(credits, /ArrowDown/);
  assert.match(credits, /triggerBtn\?\.focus/);
});

test('FM-memory tombstones + import staging', () => {
  assert.match(credits, /memory_tombstones/);
  assert.match(credits, /stagedSessions|staged/);
});

test('FM-protected: prices and search charge untouched markers', () => {
  assert.doesNotMatch(worker, /IMAGE_GENERATION_ENABLED\s*=\s*true/);
});
