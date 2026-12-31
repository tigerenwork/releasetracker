/**
 * Assertion script for src/lib/config-compare.ts (no test runner in this
 * project). Run with: npx tsx scripts/verify-config-compare.ts
 */

import assert from 'node:assert/strict';
import {
  applyPatch,
  compareConfig,
  diffConfig,
  diffValue,
  findConflicts,
  maskValue,
  substituteTenant,
  tenantTokens,
  type ConfigData,
} from '../src/lib/config-compare';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok ${passed} — ${name}`);
}

const A = tenantTokens({ namespace: 'tenant-a', websiteUrl: 'https://a.example.com' });
const B = tenantTokens({ namespace: 'tenant-b', websiteUrl: 'https://b.example.com' });
const tokens = { reference: A, target: B };

const row = (key: string, reference?: string, target?: string, t = tokens) => {
  const ref: ConfigData = reference === undefined ? {} : { [key]: reference };
  const tgt: ConfigData = target === undefined ? {} : { [key]: target };
  return compareConfig(ref, tgt, t, [key])[0];
};
const changed = (segments: { text: string; changed: boolean }[]) =>
  segments.filter((s) => s.changed).map((s) => s.text);

// ---- row states ----

test('missing / extra / same / different', () => {
  assert.equal(row('K', '1').state, 'missing');
  assert.equal(row('K', undefined, '1').state, 'extra');
  assert.equal(row('K', '1', '1').state, 'same');
  assert.equal(row('K', '1', '2').state, 'different');
});

test('empty string is set, not missing', () => {
  assert.equal(row('K', '1', '').state, 'different');
  assert.equal(row('K', '', undefined).state, 'missing');
});

test('draft-only key gets a row', () => {
  const rows = compareConfig({}, {}, tokens, ['NEW']);
  assert.deepEqual([rows[0].key, rows[0].state], ['NEW', 'extra']);
});

test('keys named like Object.prototype members are handled', () => {
  assert.equal(compareConfig({ constructor: 'x' }, {}, tokens)[0].state, 'missing');
});

test('whitespace-only difference is labelled', () => {
  assert.equal(row('K', 'a,b', 'a,\nb').whitespaceOnly, true);
  assert.equal(row('K', 'a', 'b').whitespaceOnly, false);
});

// ---- tenant-specific ----

test('values differing only by host or namespace are tenant-specific', () => {
  assert.equal(
    row('U', 'https://a.example.com/x', 'https://b.example.com/x').state,
    'tenant-specific'
  );
  assert.equal(row('S', 'tenant-a-bucket', 'tenant-b-bucket').state, 'tenant-specific');
  assert.equal(
    row('U', 'https://a.example.com/x', 'https://b.example.com/y').state,
    'different'
  );
});

test('short namespaces match whole words only', () => {
  const t = { reference: { namespace: 'test' }, target: { namespace: 'olm' } };
  assert.equal(row('K', 'latest', 'laolm', t).state, 'different');
  assert.equal(row('K', 'test_db', 'olm_db', t).state, 'tenant-specific');
});

test('host does not match inside a longer domain', () => {
  const t = {
    reference: { namespace: 'x', host: 'a.com' },
    target: { namespace: 'y', host: 'b.com' },
  };
  assert.equal(row('K', 'https://a.com.cn', 'https://b.com.cn', t).state, 'different');
});

test('substituteTenant rewrites host and namespace once', () => {
  assert.equal(
    substituteTenant('https://a.example.com/tenant-a?x=1', A, B),
    'https://b.example.com/tenant-b?x=1'
  );
  // The target host contains the reference namespace: must not be rewritten again
  assert.equal(
    substituteTenant('https://x.com/app', { namespace: 'app', host: 'x.com' }, { namespace: 'b', host: 'app.y.com' }),
    'https://app.y.com/b'
  );
  // Unknown target host is left alone rather than blanked
  assert.equal(
    substituteTenant('https://a.example.com', A, { namespace: 'tenant-b' }),
    'https://a.example.com'
  );
});

test('target still pointing at the reference tenant is reported even when equal', () => {
  const leaked = row('U', 'https://a.example.com', 'https://a.example.com');
  assert.equal(leaked.state, 'same');
  assert.equal(leaked.mentionsReference, true);
  assert.equal(row('U', 'x', 'https://b.example.com').mentionsReference, false);
});

test("target's own longer namespace is not a mention of the reference", () => {
  const t = { reference: { namespace: 'test' }, target: { namespace: 'test-2' } };
  assert.equal(row('K', 'test', 'test-2', t).mentionsReference, false);
  assert.equal(row('K', 'test', 'test', t).mentionsReference, true);
});

test('same namespace in two clusters is not a distinguishing token', () => {
  const t = { reference: { namespace: 'app' }, target: { namespace: 'app' } };
  const r = row('K', 'app-x', 'app-x', t);
  assert.equal(r.mentionsReference, false);
  assert.deepEqual(r.reviewReasons, []);
});

// ---- review flags ----

test('risky reference values are flagged', () => {
  for (const [key, value] of [
    ['DB_URL', 'mysql://u:p@10.0.0.1:4000/app'],
    ['STORE', 'mongodb://m1.internal,m2.internal/app'],
    ['DB_HOST', '10.0.0.1'],
    ['MYSQL_DATABASE', 'app'],
    ['DATABASE_URL', 'file.db'],
    ['ARK_API_KEY', 'abc'],
    ['BEDROCK_SECRET_ACCESS_KEY', 'abc'],
    ['BEDROCK_ACCESS_KEY_ID', 'abc'],
    ['AUTH_TOKEN', 'abc'],
    ['CALLBACK', 'https://a.example.com/cb'],
    ['OPTIONS', '{"password":"x"}'],
  ]) {
    assert.ok(row(key, value).reviewReasons.length > 0, key);
  }
});

test('ordinary values are not flagged', () => {
  for (const [key, value] of [
    ['CELERY_BROKER_URL', 'redis://redis:6379/1'],
    ['BACKEND_SERVICE', 'http://backend:8000'],
    ['BASE_API_TODO_ENABLED', 'true'],
    ['MAX_TOKENS', '4096'],
    ['LLM_OPTIONS', '{"max_tokens": 4096}'],
    ['CHARGING_BILLABLE_AI_MODULE_KEYS', 'a,b'],
    ['ARK_API_KEY', ''],
  ]) {
    assert.deepEqual(row(key, value).reviewReasons, [], key);
  }
});

// ---- masking ----

test('credentials are masked, everything else is untouched', () => {
  assert.ok(!maskValue('ARK_API_KEY', 'abc123').includes('abc'));
  assert.equal(maskValue('X', 'mysql://root:pw@db.host/app'), 'mysql://••••@db.host/app');
  assert.ok(!maskValue('X', 'jdbc:mysql://h/app?password=pw1').includes('pw1'));
  assert.equal(maskValue('ARK_API_KEY', ''), '');
  assert.equal(maskValue('BACKEND', 'http://backend:8000'), 'http://backend:8000');
});

// ---- value diff ----

test('segments always rebuild the original values', () => {
  const pairs: [string, string][] = [
    ['a,b,c', 'c,b'],
    ['a, b', 'a,b'],
    ['l1\nl2\nl3', 'l1\nX\nl3\n'],
    ['http://x:1/a', 'http://x:2/a'],
    ['', 'abc'],
    ['aa', 'aaa'],
    ['😀1', '😁1'],
    ['{"a":1,"b":2}', '{"a":1,"b":3}'],
  ];
  for (const [a, b] of pairs) {
    const d = diffValue(a, b);
    assert.equal(d.reference.map((s) => s.text).join(''), a);
    assert.equal(d.target.map((s) => s.text).join(''), b);
    if (!d.orderOnly) {
      assert.ok(changed([...d.reference, ...d.target]).length > 0, `${a} vs ${b}`);
    }
  }
});

test('list diff marks items regardless of order', () => {
  const d = diffValue('a,b,c', 'c,a');
  assert.deepEqual(changed(d.reference), ['b,']);
  assert.deepEqual(changed(d.target), []);
  assert.equal(diffValue('a,b', 'b,a').orderOnly, true);
});

test('stray newline inside a list item is pinpointed', () => {
  const d = diffValue('x,opportunity,y', 'x,oppo\nrtunity,y');
  assert.deepEqual(changed(d.target), ['oppo\nrtunity,']);
});

test('line diff keeps unchanged lines', () => {
  const d = diffValue('a\nb\nc', 'a\nc');
  assert.deepEqual(changed(d.reference), ['b\n']);
  assert.deepEqual(changed(d.target), []);
});

// ---- patches ----

test('diffConfig and applyPatch round-trip', () => {
  const pristine = { a: '1', b: '2' };
  const values = { a: '9', c: '3' };
  const patch = diffConfig(pristine, values);
  assert.deepEqual(patch, { set: { a: '9', c: '3' }, delete: ['b'] });
  assert.deepEqual(applyPatch(pristine, patch), values);
});

test('findConflicts reports only edited keys changed by someone else', () => {
  const pristine = { a: '1', b: '2', c: '3' };
  const patch = { set: { a: '9', n: 'new' }, delete: ['b'] };
  assert.deepEqual(findConflicts(pristine, pristine, patch), []);
  assert.deepEqual(findConflicts(pristine, { a: '1', b: '2', c: 'X' }, patch), []);
  assert.deepEqual(findConflicts(pristine, { a: '5', b: '7', c: '3', n: 'z' }, patch), ['a', 'b', 'n']);
  // Already what we want
  assert.deepEqual(findConflicts(pristine, { a: '9', c: '3', n: 'new' }, patch), []);
  // Deleted by someone else while we edited it
  assert.deepEqual(findConflicts(pristine, { b: '2', c: '3' }, patch), ['a']);
});

console.log(`\nAll ${passed} tests passed`);
