/**
 * Key-level comparison of two tenants' ConfigMap data.
 *
 * "Reference" is the read-only tenant being compared against; "target" is the
 * tenant being edited. Pure functions, usable from client components.
 * Assertions: npx tsx scripts/verify-config-compare.ts
 */

export type ConfigData = Record<string, string>;

export interface ConfigDiffPatch {
  set: Record<string, string>;
  delete: string[];
}

/** Strings that identify a tenant inside config values */
export interface TenantTokens {
  namespace: string;
  /** hostname of the tenant's website, when known */
  host?: string;
}

export type CompareState = 'missing' | 'different' | 'extra' | 'tenant-specific' | 'same';

export interface CompareRow {
  key: string;
  /** undefined = not set; '' = set but empty */
  reference?: string;
  target?: string;
  state: CompareState;
  whitespaceOnly: boolean;
  /** Why the reference value must not be copied without a look; empty = safe */
  reviewReasons: string[];
  /** The target's value contains the reference tenant's namespace or host */
  mentionsReference: boolean;
}

const has = (data: ConfigData, key: string) => Object.prototype.hasOwnProperty.call(data, key);

// ==================== Draft / patch helpers ====================

/** Diff pristine vs edited data into a patch */
export function diffConfig(pristine: ConfigData, values: ConfigData): ConfigDiffPatch {
  const set: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (!has(pristine, key) || pristine[key] !== value) set[key] = value;
  }
  return { set, delete: Object.keys(pristine).filter((key) => !has(values, key)) };
}

export function applyPatch(data: ConfigData, patch: ConfigDiffPatch): ConfigData {
  const next = { ...data, ...patch.set };
  for (const key of patch.delete) delete next[key];
  return next;
}

/**
 * Keys in the patch that changed on the cluster since `pristine` was read.
 * A key that already holds the value we want is not a conflict.
 */
export function findConflicts(
  pristine: ConfigData,
  fresh: ConfigData,
  patch: ConfigDiffPatch
): string[] {
  const valueOf = (data: ConfigData, key: string) => (has(data, key) ? data[key] : undefined);
  const wanted = applyPatch(fresh, patch);
  return [...Object.keys(patch.set), ...patch.delete]
    .filter(
      (key) =>
        valueOf(fresh, key) !== valueOf(pristine, key) &&
        valueOf(fresh, key) !== valueOf(wanted, key)
    )
    .sort();
}

// ==================== Tenant tokens ====================

export function tenantTokens(tenant: {
  namespace: string;
  websiteUrl?: string | null;
}): TenantTokens {
  let host: string | undefined;
  if (tenant.websiteUrl) {
    try {
      host = new URL(tenant.websiteUrl).hostname || undefined;
    } catch {
      // Not a URL — fall back to the namespace only
    }
  }
  return { namespace: tenant.namespace, host };
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Namespaces can be short ("test", "olm"), so only match whole words
const namespaceRe = (namespace: string) =>
  new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(namespace)}(?![A-Za-z0-9])`, 'g');

// "a.com" must not match inside "a.com.cn"; "api.a.com" is still tenant a
const hostRe = (host: string) =>
  new RegExp(`(?<![A-Za-z0-9-])${escapeRegExp(host)}(?![A-Za-z0-9-]|\\.[A-Za-z0-9])`, 'gi');

function replaceTokens(value: string, tokens: TenantTokens, to: TenantTokens): string {
  let next = value;
  // Host first: it often contains the namespace
  if (tokens.host && to.host) {
    const host = to.host;
    next = next.replace(hostRe(tokens.host), () => host);
  }
  if (tokens.namespace) next = next.replace(namespaceRe(tokens.namespace), () => to.namespace);
  return next;
}

// NUL and uppercase can't occur in a namespace or hostname
const PLACEHOLDERS: TenantTokens = { namespace: '\u0000N\u0000', host: '\u0000H\u0000' };

const normalizeTokens = (value: string, tokens: TenantTokens) =>
  replaceTokens(value, tokens, PLACEHOLDERS);

/** Rewrite one tenant's namespace/host in a value to another tenant's */
export function substituteTenant(value: string, from: TenantTokens, to: TenantTokens): string {
  // Go through placeholders so text inserted for the host isn't rewritten again
  const usable: TenantTokens = { namespace: from.namespace, host: to.host ? from.host : undefined };
  return normalizeTokens(value, usable)
    .split(PLACEHOLDERS.host!)
    .join(to.host ?? '')
    .split(PLACEHOLDERS.namespace)
    .join(to.namespace);
}

/** Does the value name `tenant`, in a way that tells it apart from `other`? */
function mentionsTenant(value: string, tenant: TenantTokens, other: TenantTokens): boolean {
  if (tenant.host && tenant.host !== other.host && hostRe(tenant.host).test(value)) return true;
  return (
    !!tenant.namespace &&
    tenant.namespace !== other.namespace &&
    namespaceRe(tenant.namespace).test(value)
  );
}

// ==================== Sensitive values ====================

const SENSITIVE_KEY_RE =
  /SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_?KEY|ACCESS_?KEY|API_?KEY|(^|[-_.])(PWD|TOKEN|KEY|DSN)$/i;
// password=..., "api_key": "..." inside JSON, JDBC URLs, connection strings
const INLINE_SECRET_RE = /(password|passwd|pwd|secret|api_?key|access_?key|token)["']?\s*[:=]\s*["']?[^\s"',}]/i;
const URL_CREDENTIALS_RE = /(:\/\/)[^/\s@]*:[^/\s@]*@/g;

const MASK = '••••••••';

/** Hide credentials. Returns the value unchanged when there is nothing to hide. */
export function maskValue(key: string, value: string): string {
  if (!value) return value;
  if (SENSITIVE_KEY_RE.test(key) || INLINE_SECRET_RE.test(value)) return MASK;
  return value.replace(URL_CREDENTIALS_RE, '$1••••@');
}

const DB_KEY_RE =
  /(^|[-_.])(DB|DATABASE|MYSQL|MARIADB|TIDB|PG|POSTGRES|POSTGRESQL|MONGO|MONGODB|CLICKHOUSE)[-_.]([A-Z0-9]+[-_.])*(HOST|URL|URI|NAME|USER|USERNAME|DATABASE|SCHEMA)$/i;
const DATASTORE_URL_RE =
  /^(?:jdbc:)?(?:mysql|mariadb|tidb|postgres|postgresql|mongodb|redis|rediss|amqp|amqps|clickhouse|mssql|sqlserver)(?:\+\w+)?:\/\/(?:[^/@\s]*@)?([^/?\s]*)/i;

/**
 * A datastore URL pointing outside the namespace. A bare service name such as
 * redis://redis:6379 resolves within each tenant's own namespace, so copying
 * it is safe.
 */
function isExternalDatastoreUrl(value: string): boolean {
  const match = DATASTORE_URL_RE.exec(value.trim());
  return !!match && match[1].split(',').some((host) => /[.[]/.test(host));
}

function getReviewReasons(
  key: string,
  value: string,
  reference: TenantTokens,
  target: TenantTokens
): string[] {
  if (!value) return [];
  const reasons: string[] = [];
  if (mentionsTenant(value, reference, target)) {
    reasons.push('Contains the reference tenant’s namespace or domain');
  }
  if (DB_KEY_RE.test(key) || isExternalDatastoreUrl(value)) {
    reasons.push('Points to a database or other datastore');
  }
  if (maskValue(key, value) !== value) reasons.push('Looks like a credential');
  return reasons;
}

// ==================== Comparison ====================

const stripWhitespace = (value: string) => value.replace(/\s+/g, '');

/**
 * Compare two tenants' data, one row per key, sorted by key.
 * `draftKeys` adds rows for keys that so far exist only in the unsaved draft.
 */
export function compareConfig(
  reference: ConfigData,
  target: ConfigData,
  tokens: { reference: TenantTokens; target: TenantTokens },
  draftKeys: string[] = []
): CompareRow[] {
  const keys = new Set([...Object.keys(reference), ...Object.keys(target), ...draftKeys]);

  return [...keys].sort().map((key) => {
    const ref = has(reference, key) ? reference[key] : undefined;
    const tgt = has(target, key) ? target[key] : undefined;

    let state: CompareState;
    if (ref === undefined) state = 'extra';
    else if (tgt === undefined) state = 'missing';
    else if (ref === tgt) state = 'same';
    else if (
      normalizeTokens(ref, tokens.reference) === normalizeTokens(tgt, tokens.target)
    ) {
      state = 'tenant-specific';
    } else state = 'different';

    return {
      key,
      reference: ref,
      target: tgt,
      state,
      whitespaceOnly:
        state === 'different' && stripWhitespace(ref ?? '') === stripWhitespace(tgt ?? ''),
      reviewReasons:
        ref === undefined ? [] : getReviewReasons(key, ref, tokens.reference, tokens.target),
      mentionsReference:
        tgt !== undefined &&
        // Ignore the target's own tokens: tenant "test-2" also contains "test"
        mentionsTenant(normalizeTokens(tgt, tokens.target), tokens.reference, tokens.target),
    };
  });
}

// ==================== Diff inside a value ====================

export interface ValueSegment {
  text: string;
  changed: boolean;
}

export interface ValueDiff {
  reference: ValueSegment[];
  target: ValueSegment[];
  /** Comma-separated lists holding the same items in a different order */
  orderOnly: boolean;
}

// Above this many cells a line diff is too slow to run while rendering
const MAX_LCS_CELLS = 1_000_000;

/** Split a comma-separated list, or null when the text isn't one */
function splitList(value: string): string[] | null {
  if (/^\s*[[{]/.test(value)) return null;
  const items = value.split(',');
  // Newlines are tolerated (a stray one is worth showing), prose is not
  if (items.some((item) => /[^\S\r\n]/.test(item.trim()))) return null;
  if ((value.match(/\n/g)?.length ?? 0) >= items.length) return null;
  return items;
}

function markMissing(items: string[], other: string[]): ValueSegment[] {
  const remaining = new Map<string, number>();
  for (const item of other) {
    remaining.set(item.trim(), (remaining.get(item.trim()) ?? 0) + 1);
  }
  return items.map((item, i) => {
    const count = remaining.get(item.trim()) ?? 0;
    if (count > 0) remaining.set(item.trim(), count - 1);
    return { text: i < items.length - 1 ? `${item},` : item, changed: count === 0 };
  });
}

function diffLines(a: string[], b: string[]): { a: boolean[]; b: boolean[] } {
  const width = b.length + 1;
  const lcs = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i * width + j] =
        a[i] === b[j]
          ? lcs[(i + 1) * width + j + 1] + 1
          : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
    }
  }
  const changedA = a.map(() => true);
  const changedB = b.map(() => true);
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      changedA[i++] = false;
      changedB[j++] = false;
    } else if (lcs[(i + 1) * width + j] >= lcs[i * width + j + 1]) i++;
    else j++;
  }
  return { a: changedA, b: changedB };
}

/** Highlight what is left after trimming the common start and end */
function diffMiddle(reference: string, target: string): ValueDiff {
  const a = Array.from(reference);
  const b = Array.from(target);
  const max = Math.min(a.length, b.length);
  let start = 0;
  while (start < max && a[start] === b[start]) start++;
  let end = 0;
  while (end < max - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;

  const segments = (chars: string[]): ValueSegment[] =>
    [
      { text: chars.slice(0, start).join(''), changed: false },
      { text: chars.slice(start, chars.length - end).join(''), changed: true },
      { text: chars.slice(chars.length - end).join(''), changed: false },
    ].filter((segment) => segment.text);

  return { reference: segments(a), target: segments(b), orderOnly: false };
}

export function diffValue(reference: string, target: string): ValueDiff {
  if (reference === target) {
    const same = reference ? [{ text: reference, changed: false }] : [];
    return { reference: same, target: same, orderOnly: false };
  }

  if (reference.includes(',') || target.includes(',')) {
    const a = splitList(reference);
    const b = splitList(target);
    if (a && b) {
      const segments = { reference: markMissing(a, b), target: markMissing(b, a) };
      const noItemChanges = ![...segments.reference, ...segments.target].some((s) => s.changed);
      const sameOrder = a.every((item, i) => item.trim() === b[i]?.trim());
      // Same items in the same order means only spacing differs: show where
      if (!noItemChanges || !sameOrder) return { ...segments, orderOnly: noItemChanges };
    }
  }

  if (reference.includes('\n') || target.includes('\n')) {
    const a = reference.split(/(?<=\n)/);
    const b = target.split(/(?<=\n)/);
    if (a.length * b.length <= MAX_LCS_CELLS) {
      const changed = diffLines(a, b);
      return {
        reference: a.map((text, i) => ({ text, changed: changed.a[i] })),
        target: b.map((text, i) => ({ text, changed: changed.b[i] })),
        orderOnly: false,
      };
    }
  }

  return diffMiddle(reference, target);
}
