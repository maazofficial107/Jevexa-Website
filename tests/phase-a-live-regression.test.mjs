// Live guest regression scenarios from 2026-12-31 14:40 PKT (r150).
// Root cause of live failures: asset-version collision (two teams shipped
// r150) + immutable caching served pre-fix bundles to the live test, while
// source+bundles on remote main already contained the fixes. These tests
// pin the guest-path behaviours so a stale-bundle or code regression is
// caught; the asset bump in this round busts the cache.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  composedSocialText, countSocialChars, buildLocalSocialDraft,
  buildCalendarEntry, isDuplicateCalendarEntry
} from '../social-copy.mjs';

const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const ocr = readFileSync(new URL('../ocr.js', import.meta.url), 'utf8');
const social = readFileSync(new URL('../social.js', import.meta.url), 'utf8');

test('OCR limit disclosure present in workspace UI', () => {
  assert.match(index, /up to 3\.5 MB for Vision OCR/);
  assert.match(index, /Vision OCR daily limits: Free 3/);
});

test('OCR attach-only cost-confirm present in guest path', () => {
  assert.match(ocr, /nothing extracted or charged yet/);
});

test('composed character count includes hashtags', () => {
  const body = 'A'.repeat(145);
  const composed = composedSocialText(body, ['#JEVEXA', '#Tools']);
  assert.ok(countSocialChars(composed, 'facebook') > 145);
  assert.ok(composed.includes('#JEVEXA'));
});

test('Roman Urdu topic produces Roman Urdu draft, not English wrapper hashtags', () => {
  const draft = buildLocalSocialDraft(
    'meri dukaan ke liye sale post', 'twitter', 'casual', 'engagement', '');
  const text = JSON.stringify(draft).toLowerCase();
  assert.ok(!text.includes('#meri'), 'hashtags must not echo topic words');
  assert.ok(!text.includes('#liye'));
  assert.equal(draft.language, 'roman_urdu');
});

test('calendar duplicate entry is detected (double-click guard)', () => {
  const entry = buildCalendarEntry({
    platform: 'facebook', body: 'Hello', hashtags: ['#JEVEXA'],
    scheduledFor: '2027-01-01'
  });
  assert.equal(isDuplicateCalendarEntry([entry], entry), true);
});

test('calendar entry keeps hashtags', () => {
  const entry = buildCalendarEntry({
    platform: 'facebook', body: 'Hello', hashtags: ['#JEVEXA'],
    scheduledFor: '2027-01-01'
  });
  assert.ok(JSON.stringify(entry).includes('#JEVEXA'));
});

test('sample inertness + draft autosave hooks present', () => {
  assert.match(social, /is_sample/);
  assert.match(social, /saveDraft/);
});
