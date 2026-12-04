/** How typed receipt numbers are cleaned up before lookup. No database needed. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeReference } from '../src/modules/voting/voting.service';
import { generateVoteReferenceNumber } from '../src/lib/voteReference';
import { defaultReceiptPrefix, readElectionSettings } from '../src/lib/electionSettings';

test('a whole receipt is recognised however it is typed', () => {
  for (const typed of ['IDA-7KQ4-M2XP-9HTA', 'ida-7kq4-m2xp-9hta', 'IDA 7KQ4 M2XP 9HTA', 'IDA7KQ4M2XP9HTA', ' ida_7kq4.m2xp-9hta ']) {
    assert.equal(normalizeReference(typed), 'IDA-7KQ4-M2XP-9HTA', typed);
  }
});

test('partial input is kept as typed (upper-cased, spaces removed) for searching', () => {
  assert.equal(normalizeReference('7kq4-m2xp'), '7KQ4-M2XP');
  assert.equal(normalizeReference('Ada Okoro'), 'ADAOKORO');
});

test('receipts use the election’s own prefix, and any prefix round-trips through lookup', () => {
  for (const prefix of ['HSS', 'VOTE', 'ALPSPN', 'IDA']) {
    const ref = generateVoteReferenceNumber(prefix);
    assert.match(ref, new RegExp(`^${prefix}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$`));
    assert.equal(normalizeReference(ref.toLowerCase().replace(/-/g, ' ')), ref);
  }
});

test('default receipt prefix comes from the organisation name; settings fall back safely', () => {
  assert.equal(defaultReceiptPrefix('Hillside Secondary School'), 'HSS');
  assert.equal(defaultReceiptPrefix('Igarra Development Association'), 'IDA');
  assert.equal(defaultReceiptPrefix('Club'), 'CLUB');
  assert.equal(defaultReceiptPrefix('St. Mark’s Church of Lagos'), 'SMSCOL');
  const s = readElectionSettings({ receiptPrefix: 'bad prefix!', voterIdLabel: 'Student ID', junk: 1 });
  assert.equal(s.receiptPrefix, 'VOTE', 'an invalid stored value falls back to the default');
  assert.equal(s.voterIdLabel, 'Student ID');
  assert.equal(s.voterGroupLabel, null);
  assert.ok(!('junk' in s));
});
