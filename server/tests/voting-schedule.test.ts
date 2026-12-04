/** Wording voters see when they open their link before voting starts. No database needed. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notOpenMessage } from '../src/modules/voting/voting.service';

const now = new Date('2026-11-14T10:00:00Z');

test('before the scheduled start, the message says when voting opens, in the organisation’s time zone', () => {
  const msg = notOpenMessage({ status: 'DRAFT', startTime: new Date('2026-11-20T08:00:00Z') }, 'Africa/Lagos', now);
  assert.match(msg, /^Voting has not opened yet\./);
  assert.match(msg, /20 November 2026/);
  assert.match(msg, /09:00/); // 08:00 UTC is 09:00 in Lagos
  assert.match(msg, /West Africa Standard Time/);
});

test('another organisation’s time zone gives its own local time (not Nigeria’s)', () => {
  const msg = notOpenMessage({ status: 'DRAFT', startTime: new Date('2026-11-20T08:00:00Z') }, 'America/New_York', now);
  assert.match(msg, /03:00/); // 08:00 UTC is 03:00 in New York in November
  assert.match(msg, /Eastern Standard Time/);
  assert.doesNotMatch(msg, /Nigeria|Lagos|West Africa/);
});

test('paused, closed or unscheduled elections keep the general message', () => {
  for (const e of [
    { status: 'PAUSED', startTime: new Date('2026-11-20T08:00:00Z') },
    { status: 'CLOSED', startTime: new Date('2026-11-01T08:00:00Z') },
    { status: 'DRAFT', startTime: null },
    { status: 'DRAFT', startTime: new Date('2026-11-13T08:00:00Z') },
  ]) {
    assert.equal(notOpenMessage(e, 'Africa/Lagos', now), 'Voting is not currently open for this election.');
  }
});
