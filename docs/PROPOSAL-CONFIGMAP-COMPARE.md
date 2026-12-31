# Design Proposal
## Compare a Service's Env Between Tenants

### Version: 1.0
### Date: 2026-12-31
### Status: Phase 1 implemented; phases 2 and 3 not started
### Related: `docs/TSD-POD-CONFIG-EDIT.md`, `docs/TSD-CONFIGMAP-HISTORY.md`

---

## 1. Problem

The Config dialog shows one ConfigMap of one tenant. When a new tenant is deployed, or one
tenant misbehaves, the question is "what does this tenant have that differs from a tenant that
works?" Answering it today means opening one tenant, remembering values, closing the dialog,
opening the other tenant, and repeating this per key.

### Goals

1. See two tenants' env for the same service side by side, aligned by key.
2. Make **missing keys** the first thing you see.
3. Fix the target without leaving the comparison.
4. Never make it easy to copy one tenant's database or credentials into another.

### Non-goals (phase 1)

- Comparing Secrets, inline Deployment `env`, or image versions (see §8).
- Comparing more than two tenants at once (see §8).
- Editing the reference tenant.
- Saved baselines or drift alerts.

---

## 2. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Compare is a **mode of the existing Config dialog**, not a new page | You are already on the target service when you need it, and it avoids another stacked dialog. |
| D2 | **Reference on the left, read-only. Target on the right, editable.** The target is always the service you opened. | Changes flow in one direction, so you cannot save to the wrong tenant. |
| D3 | Copying a key only **stages** it in the editor's existing draft (`values`) | Reuses the current Save, confirm, restart and history flow. There is no second write path. |
| D4 | Rows are aligned **by key**, not by text line | ConfigMap keys have no meaningful order, so a line diff would show false changes. Text diff is used only inside a value. |
| D5 | Expected per-tenant differences get their **own group** | Otherwise namespaces and domains bury the real problems. They are never reported as "same". |
| D6 | There is **no "copy all"**. Bulk staging covers missing keys only, and skips flagged ones | See §5. |
| D7 | No agent, extension or database change | `configDescribe` and `configGet` already accept any cluster and namespace. Agent ≥ 1.4.0 is enough. |

---

## 3. User flow

1. Open Config on the target service and select a ConfigMap, as today.
2. Click **Compare with…** in the editor header.
3. Pick a reference tenant from a searchable list.
4. The app finds the same Deployment and ConfigMap in that tenant and shows the diff.
5. Review, and stage fixes with **→** or by typing in the target cell.
6. Click **Save changes**. The existing confirm dialog, restart checkbox and history apply.

**Back to editor** keeps staged changes, because both modes share one draft.

### 3.1 Reference picker

- Lists active tenants except the target, searchable by name, namespace or cluster.
- Shows cluster and environment badges.
- Order: last reference used for this service, then same environment, then the rest. The last
  choice is kept in `localStorage`.
- Tenants in other clusters are allowed.

### 3.2 Finding the matching config

| Step | Rule | If it fails |
|---|---|---|
| Deployment | Same name as the target Deployment | List that tenant's services (`getPods` + `appFromPodName`) and let the user pick |
| ConfigMap | Same name; otherwise the only one, if each side has exactly one | Let the user pick from the reference's ConfigMaps |

The header always shows which Deployment and ConfigMap were matched, and both can be changed.

---

## 4. Compare view

The dialog widens from `max-w-2xl` to about `max-w-6xl`. The header and toolbar stay fixed while
rows scroll.

```
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ aldebaran config · Compare                                                         ✕ │
│ ‹ Back to editor                                                                     │
│                                                                                      │
│ REFERENCE (read-only)                        TARGET (editable)                       │
│ [Tenant A ▾]  volcengine · Production        Tenant B  up-pharma · Production        │
│ aldebaran / aldebaran-env                    aldebaran / aldebaran-env               │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ [Differences 12] [Missing 3] [Different 5] [Only in target 1] [Tenant-specific 3]     │
│ [Same 84] [All 96]            🔍 Filter keys or values      [👁 Reveal]  [⟳ Reload]   │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ ▾ MISSING IN TARGET (3)                                    [Stage 2 missing keys →]  │
│   BASE_API_TODO_ENABLED     true                       →   — not set —               │
│   BASE_API_TODO_BATCH_SIZE  10                         →   — not set —               │
│   CELERY_DB_URL   ⚠ review  mysql://••••@tenant-a/…    →   — not set —               │
│                                                                                      │
│ ▾ DIFFERENT (5)                                                                      │
│   BASE_API_TODO_TIMEOUT     180                        →   60                        │
│   BILLABLE_MODULE_KEYS      …,account_profile,         →   …,account_profile         │
│                             [+account_visit_guide]                                   │
│   ARK_API_KEY     🔒        ••••••••                   →   ••••••••   differs         │
│                                                                                      │
│ ▾ ONLY IN TARGET (1)                                                                 │
│   LEGACY_SYNC_ENABLED       — not set —                    true                 🗑   │
│                                                                                      │
│ ▸ TENANT-SPECIFIC (3)       differ only by namespace or domain                       │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ Compares this ConfigMap only. Inline env and Secrets are not included.               │
│ 2 staged changes to Tenant B                             [Discard]  [Save changes]   │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

### 4.1 Row states

| State | Rule | Shown by default |
|---|---|---|
| Missing in target | Key exists only in the reference | Yes, first |
| Different | Both exist, values differ | Yes |
| Only in target | Key exists only in the target | Yes |
| Tenant-specific | Values match once tenant tokens are normalized (§4.2) | Collapsed, with count |
| Same | Values are exactly equal | Hidden, with count |

- An **empty string counts as set**, shown as `(empty)`. It is not the same as missing.
- Whitespace-only differences are labelled **whitespace only**, with spaces and newlines made
  visible. These are nearly impossible to spot by eye.
- A staged row **stays in its original group** with a "staged" marker and an undo button. Rows
  do not jump around while you work.
- State is always shown by label as well as color.
- A **Mentions {reference}** filter appears when a target value contains the reference tenant's
  namespace or domain. This catches values left over from cloning a tenant, which can be equal on
  both sides and so would otherwise be hidden under Same.

### 4.2 Tenant-specific values

For each side, replace that tenant's `namespace` and `websiteUrl` hostname with placeholders. If
the results match, the row is tenant-specific:

```
https://tenant-a.example.com/api  →  https://{host}/api  ┐
https://tenant-b.example.com/api  →  https://{host}/api  ┘ tenant-specific
```

Tokens match only at word boundaries, since namespaces such as `test` or `olm` are short. The
original values are always what is displayed and copied.

### 4.3 Diff inside a value

| Value | Method |
|---|---|
| Comma-separated list | Added and removed items, plus an "order only" label when just the order changed |
| Multi-line | Line diff |
| Other | Highlight the changed middle, after trimming the common prefix and suffix |

These are small enough to write as pure functions, so no diff library is needed.

---

## 5. Safety

The main risk is not a failed save. It is a successful one: staging a missing `*_DB_URL` from
tenant A could point tenant B at **tenant A's database**.

**Flagged keys.** A reference value is marked **⚠ review** when any of these is true:

- it contains the reference tenant's namespace or hostname;
- the key looks like a credential, such as `*_SECRET*`, `*_PASSWORD`, `*_TOKEN`, `*_API_KEY` or
  `*_ACCESS_KEY*`;
- it is a URL with embedded credentials, or a datastore setting (`DB_HOST`, `MYSQL_DATABASE`) or
  URL. Bare service names such as `redis://redis:6379` are not flagged: they resolve inside each
  tenant's own namespace.

Flagged keys are skipped by bulk staging. Staging one individually shows the reason and opens the
target cell for editing, unless that would reveal a masked credential. If the value contains a
tenant token, the row offers "Use Tenant B's namespace/domain". Flagged values still unchanged at
save time are listed again in the confirm dialog.

**Masking.** Credential-like values are masked on both sides, with Reveal per row or for all.
The equal/different result remains visible while masked. The current editor shows these values
in plain text; this proposal does not change that.

**Stale data.** Comparing takes longer than a quick edit. Just before applying, re-read the
target ConfigMap. If a key being saved has changed since it was loaded, stop and show the new
value rather than overwriting it. This also applies to saves from the plain editor.

**Confirm dialog.** Name the target tenant, cluster and namespace, not only the ConfigMap.

**Closing.** Ask before discarding staged changes. Today closing the dialog drops them silently.

---

## 6. Implementation

| File | Change |
|---|---|
| `src/lib/config-compare.ts` | **New.** Pure logic: row states, normalization, flags, value diff |
| `src/components/pods/config-compare-view.tsx` | **New.** Toolbar, groups and rows |
| `src/components/pods/config-reference-picker.tsx` | **New.** Tenant search and match fallback |
| `src/components/pods/config-editor-dialog.tsx` | Add the `compare` phase, wide layout, stale check, discard prompt |
| `scripts/verify-config-compare.ts` | **New.** Assertions, following `scripts/verify-expand-timing.ts` |

```ts
type CompareState = 'missing' | 'different' | 'tenant-specific' | 'extra' | 'same';

interface CompareRow {
  key: string;
  reference?: string;   // undefined = not set; '' = set but empty
  target?: string;
  state: CompareState;
  whitespaceOnly: boolean;
  reviewReasons: string[];    // non-empty = skip in bulk staging
  mentionsReference: boolean; // target value names the reference tenant
}

function compareConfig(
  reference: Record<string, string>,
  target: Record<string, string>,
  tokens: { reference: TenantTokens; target: TenantTokens },
  draftKeys?: string[]        // keys that exist only in the unsaved draft
): CompareRow[];
```

Tenants come from the existing `listCustomers()`; the target is found there by cluster and namespace,
which are unique together. The pod list refresh after a save waits until the dialog closes, because
refreshing unmounts the dialog. Reference values stay in browser
memory and are never stored. Staged keys that are saved enter edit history, as any edit does now.

---

## 7. Edge cases

| Case | Behavior |
|---|---|
| Reference cluster unreachable or access denied | Error in the reference column with Retry. The target draft is untouched |
| Service not deployed in the reference tenant | Offer that tenant's services, or another tenant |
| Either ConfigMap is over 1 MiB (`truncated`) | Do not compare. Partial data would report false missing keys |
| Reference changed while keys are staged | Keep staged changes and recompute the rows |
| No differences | "All N keys match", with the tenant-specific count |
| Save succeeds but restart fails | Existing behavior: the edit is kept and the error shown |

---

## 8. Phases

**Phase 1: two-tenant compare.** Everything above.

**Phase 2: effective env.** A container's env also comes from inline `env`, Secrets, and other
ConfigMaps. A key can therefore look missing here while being set elsewhere. Phase 2 extends the
agent's `describe` to return all sources, with Secret key **names** only. This needs an agent
release.

**Phase 3: check against many tenants.** A key-by-tenant matrix for onboarding: "this key is set
in 9 of 10 tenants, but not here." This separates a real gap from one tenant's customization,
which a two-way compare cannot do. It reuses `config-compare.ts`.

---

## 9. Acceptance criteria (phase 1)

1. From an open ConfigMap, a comparison with another tenant takes one button and one selection.
2. Keys missing in the target are listed first, with a count.
3. Tenants in different clusters can be compared.
4. Values that differ only by namespace or domain are grouped separately.
5. Bulk staging never includes a flagged key.
6. Nothing is written to the cluster before Save is confirmed, and the reference is never written.
7. Saved changes appear in the target's edit history with old and new values.
8. A target key changed by someone else since loading is not silently overwritten.

---

## 10. Open questions

1. **Are inline `env` or Secrets used for these services?** If so, phase 2 is
   the next priority, because "missing" is unreliable without it. The view states this limit.
2. **Is there one tenant you treat as the standard?** If so, it can be the default reference. For
   now, the last reference used for a service is listed first.
