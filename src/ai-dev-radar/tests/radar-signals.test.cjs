const assert = require('node:assert/strict');
const { test } = require('node:test');
const { compareStableVersions } = require('../../../dist/ai-dev-radar/signals/stable-version');
const { evaluateVersions } = require('../../../dist/ai-dev-radar/signals/version-signal');

const hour = 3_600_000;
const now = new Date('2027-01-31T00:00:00Z');
const version = (ageHours, regressionReports) => ({
  version: '1.0.0', publishedAt: new Date(now.getTime() - ageHours * hour), bugReports: 0, regressionReports,
});
const signals = (...versions) => evaluateVersions(versions, now).map(({ code }) => code);
const earlier = (...reports) => reports.map((count, index) => version(200 + index * 48, count));

test('recent and quickly replaced versions are reported before any report count', () => {
  assert.equal(signals(version(47, 100), ...earlier(1, 1, 1))[0], 'too_early');
  assert.deepEqual(signals(version(50, 0), version(74, 100), ...earlier(1, 1, 1)).slice(0, 2), ['no_unusual_signal', 'superseded_quickly']);
  assert.equal(signals(version(50, 0), version(75, 0), ...earlier(1, 1, 1))[1], 'no_unusual_signal');
});

test('elevated reports need at least five reports and twice the median', () => {
  const latest = reports => version(100, reports);
  assert.equal(signals(latest(4), ...earlier(0, 0, 0))[0], 'no_unusual_signal');
  assert.equal(signals(latest(5), ...earlier(0, 0, 0))[0], 'elevated_reports');
  assert.equal(signals(latest(9), ...earlier(5, 5, 5, 1, 9))[0], 'no_unusual_signal');
  assert.equal(signals(latest(10), ...earlier(5, 5, 5, 1, 9))[0], 'elevated_reports');
  assert.equal(signals(latest(10), ...earlier(5, 5, 5, 5, 5, 90, 90, 90))[0], 'elevated_reports', 'more than five versions were compared');
});

test('missing data is never treated as zero reports', () => {
  assert.equal(signals(version(100, null), ...earlier(1, 1, 1))[0], 'not_enough_data');
  assert.equal(signals(version(100, 50), ...earlier(1, 1))[0], 'not_enough_data');
  assert.equal(signals(version(100, 50), ...earlier(null, null, null, 1, 1))[0], 'not_enough_data');
});

test('stable versions are ordered by number', () => {
  assert.deepEqual(['1.9.0', '1.10.0', '1.9.10', '0.99.0'].sort(compareStableVersions), ['0.99.0', '1.9.0', '1.9.10', '1.10.0']);
});
