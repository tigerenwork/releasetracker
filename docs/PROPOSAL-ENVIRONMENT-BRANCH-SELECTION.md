# Design Proposal
## Single Release Across Test, UAT, and Production with Environment-Based Jenkins Branches

### Version: 1.0
### Date: 2026-12-23
### Status: Superseded
### Superseded by: `docs/TSD-ENVIRONMENT-BRANCH-SELECTION.md`
### Related: `docs/TSD-STEP-COLLECTION-SCOPING.md`, `docs/FSD-CUSTOMER-COLLECTIONS.md`, `docs/FSD-AGENT-EXECUTION.md`

The superseding TSD adopts separate Test/UAT and Production releases to reduce
the risk of accidental production execution.

---

## 1. Overview

Today, deploying one logical release to test, UAT, and production requires three
separate releases because Jenkins jobs take different branches per environment:

- Production customers: `origin/main`
- UAT customers: `release/uat`
- Test customers: `develop`

This proposal makes it possible to use **one release** containing test, UAT, and
production customers, while each Jenkins step deploys the branch configured for
that customer's environment.

The recommended model separates two concerns:

- **Customer collections** decide **which services/steps apply** to a customer.
  This reuses the step collection scoping already implemented in
  `docs/TSD-STEP-COLLECTION-SCOPING.md`.
- **Customer environment** decides **which branch Jenkins deploys** and which
  execution wave the customer belongs to.

Branch selection should be configured as an environment map on one Jenkins step
template per service, rather than duplicating three fixed-branch steps per
service.

Example outcome in one release:

- One Aldebaran Jenkins deploy row: scoped to Aldebaran collections; uses
  `origin/main` for production, `release/uat` for UAT, and `develop` for test.
- One Synapse Jenkins deploy row: scoped to OpenCode/Synapse collections; uses
  the corresponding branch per environment.
- One Agent Jenkins deploy row: scoped to Agent/OpenCode collections; uses the
  corresponding branch per environment.

A test customer with all three services receives three eligible steps. A
production Aldebaran-only customer receives only the Aldebaran step and deploys
`origin/main`.

---

## 2. Goals

- Manage test, UAT, and production deployments from one release record.
- Resolve the Jenkins branch from a target's environment without duplicating
  template steps per environment.
- Keep collection-based service scoping and environment-based branch selection
  orthogonal and composable.
- Use identical branch-resolution rules for manual Jenkins deploys and auto-run.
- Prevent production deployment from starting before test and UAT complete.
- Show the effective branch and its source before execution.
- Preserve existing fixed-branch step templates and single-environment release
  behavior.

## 3. Non-Goals (for the initial version)

- Automatically inferring environment from collection names.
- Replacing customer collections with environment collections.
- Supporting multiple environments within a single customer namespace record.
- Changing release notes generation or Git promotion/merge behavior. This
  proposal selects which branch Jenkins builds; it does not merge branches.

---

## 4. Current State and Gaps

### 4.1 Customers have no structured environment

`customers` in `src/lib/db/schema.ts` has `clusterId`, `namespace`, `name`, and
metadata, but no environment field. In practice, a customer row already
represents a target namespace/deployment (for example, the `测试环境` row with
namespace `test`), so environment naturally belongs on that record.

Environment should not be stored on the cluster: one cluster such as
`volcengine` can host test, UAT, and production namespaces.

### 4.2 Jenkins template config supports only one fixed branch

`StepExecutionConfig.jenkins` in `src/lib/db/schema.ts` currently supports only:

```ts
jenkins?: {
  service?: string;
  branch?: string;
};
```

### 4.3 Manual and auto-run resolve branches differently

- Auto-run resolves `jenkinsBranch` in
  `src/lib/services/auto-runner.ts` as:
  customer `stepOverrides.jenkinsBranch` → template `jenkins.branch` →
  last deployed branch.
- The manual `JenkinsExecutor` (`src/components/executors/jenkins-executor.tsx`)
  initializes from last deployed branch → Jenkins job default → first choice,
  and does not read the template's configured branch.

Both paths must use a shared resolver so manual and automatic runs cannot
silently select different branches.

### 4.4 Auto-run does not enforce ordering across environments

`runCustomerSteps` runs steps sequentially per customer, but
`runCustomerPool` runs customers concurrently with a configurable concurrency
(default 2, up to 10). One customer's failure or pause does not block the others.

If test, UAT, and production customers are enrolled in one release, clicking
Run all today could start production before test or UAT has completed.

### 4.5 Missing Jenkins branch parameters fail silently

In `triggerJenkinsBuild` (`src/lib/jenkins/browser.ts`), if Jenkins does not
expose a matching branch parameter, the branch parameter is omitted from
`buildParams` and the job builds with its default branch.

When a branch was explicitly resolved from an environment rule, silently
building the job default is unsafe and must instead produce an error.

### 4.6 Per-customer branch overrides can accidentally pin branches

`SaveDefaultTargetButton` in `src/components/steps/step-detail-panel.tsx` saves
the last deployed `branch` into `stepOverrides.jenkinsBranch`. Because customer
overrides take precedence, saving a default target after a manual test deploy
could permanently pin that customer to `develop`, overriding environment rules.

---

## 5. Recommended Design

### 5.1 Add `environment` to customers

Add a column `customers.environment` (SQLite text column, Drizzle enum/type) with
supported values:

- `test`
- `uat`
- `production`

Behavior and migration:

- Default to `'production'` and make it `NOT NULL` after migration so existing
  customers and releases preserve current behavior.
- Add an Environment selector to the customer create/edit form.
- Backfill obvious test/UAT namespaces or names only through a reviewed mapping;
  do not silently guess production versus UAT from ambiguous names.
- Display an environment badge next to customer names in release matrices and
  customer pickers, and allow filtering by environment.

A customer has exactly one environment for its target namespace. This avoids
the ambiguity of overlapping collections.

### 5.2 Extend Jenkins execution config with per-environment branches

Extend `StepExecutionConfig.jenkins`:

```ts
jenkins?: {
  service?: string;
  /** Fallback branch when no environment rule matches. */
  branch?: string;
  branchByEnvironment?: {
    production?: string;
    uat?: string;
    test?: string;
  };
};
```

Example for the Aldebaran deploy template:

```json
{
  "jenkins": {
    "service": "aldebaran",
    "branch": "origin/main",
    "branchByEnvironment": {
      "production": "origin/main",
      "uat": "release/uat",
      "test": "develop"
    }
  }
}
```

Configuration UX:

- In Manage Deploy Steps and the template Edit Step dialog, keep `Service` and
  `Default branch`, and add three optional branch inputs: `Production branch`,
  `UAT branch`, and `Test branch`.
- Helper text: leave an environment branch blank to use the default branch.
- Store exact Jenkins branch parameter values. Jenkins git parameters may
  expect `origin/main` or `main` depending on job configuration; do not strip or
  prepend `origin/` silently.
- Existing custom steps (`isCustom = true`, `templateId = null`) remain
  customer-specific and use their fixed/customer override branch.

Collection scopes continue to determine step eligibility. Branch mapping only
runs for an eligible customer step; it does not make an ineligible step
executable.

### 5.3 Use one shared branch resolver

Add a pure shared helper (for example in
`src/lib/services/jenkins-branch.ts` or a shared module imported by both client
and server-safe action code) that resolves the branch and its source:

```ts
type JenkinsBranchSource =
  | 'explicit'
  | 'customer-override'
  | 'environment-rule'
  | 'template-default'
  | 'last-deploy';

resolveJenkinsBranch(input: {
  environment: 'test' | 'uat' | 'production';
  jenkinsConfig?: { branch?: string; branchByEnvironment?: Record<string, string | undefined> };
  customerOverrideBranch?: string | null;
  explicitBranch?: string | null;
  lastDeployedBranch?: string | null;
}): { branch: string; source: JenkinsBranchSource } | null
```

For **auto-run**, precedence is:

1. One-off explicit run override, if supplied.
2. Customer per-step override `stepOverrides[...].jenkinsBranch` (explicit
   exception pinning).
3. `branchByEnvironment[customer.environment]`.
4. Template fallback `jenkins.branch`.
5. Last deployed branch for that customer step (legacy fallback only).

For **manual Jenkins deploy**:

- When a service is selected or changed, initialize the branch using:
  customer override → environment rule → template default → last deployed
  branch → Jenkins job default / first branch choice.
- Once the user edits the branch manually, keep their selection until they
  change service or click a reset-to-environment-default action.
- Display the effective branch and source badge, e.g.:
  - `develop · test environment rule`
  - `origin/main · template default`
  - `release/uat · customer override`
- If a customer override differs from the environment rule, show a warning so
  the pin is intentional.

Change `SaveDefaultTargetButton` for Jenkins so it saves only `jenkinsService`
by default. Saving `jenkinsBranch` into a persistent customer override must be a
separate explicit action labeled clearly as pinning a branch for that customer.

`RunPlan.customer` returned by `getCustomerRunPlan` already includes the
customer row, so `customer.environment` is available to the auto-runner without
an extra query once the column exists.

### 5.4 Add environment waves and promotion gates to auto-run

Auto-run should offer two modes:

1. **Selected environment / custom selection** — run only test, only UAT, only
   production, or explicitly selected customers. Single-customer runs remain
   unchanged.
2. **Run all environments (staged)** — run environment waves in order:

```text
Test wave → gate → UAT wave → gate → Production wave
```

Within a wave, reuse `runCustomerPool` and the configured customer concurrency.
Between waves, enforce a gate:

- Proceed automatically to the next wave only when every selected customer in
  the current wave finished without failure or unresolved pause.
- On failure or pause, stop before the next environment and show:
  **Retry failed**, **Resume**, **Continue anyway** (with confirmation), and
  **Stop**.
- Cancellation stops scheduling further waves immediately.

This preserves existing behavior for releases whose customers all share one
environment, while preventing a combined release from deploying production in
parallel with test.

### 5.5 Preflight validation and audit

Before triggering a Jenkins build (both auto-run and manual deploy):

- A non-empty target branch must be resolved.
- Fetch job parameters via the existing `getDeployParams` path and confirm a
  branch parameter exists (configured `branchParam` or `/branch/i` match). If a
  branch was explicitly resolved and no branch parameter exists, fail with a
  clear error instead of omitting the parameter.
- When Jenkins exposes branch choices (including values from git parameter
  lookup), verify the resolved branch is in `choices`. Fail preflight with the
  available branch list (truncated) on mismatch. If Jenkins exposes no choices,
  pass the configured string through.
- Pass the resolved branch into `triggerJenkinsBuild`.

Audit:

- Continue persisting actual `service`, `branch`, and `buildParams` via
  `recordJenkinsDeploy` into `step_executions`.
- Include the resolved environment and branch source in the auto-run step log or
  execution request metadata for traceability.

### 5.6 Matrix UX

- Group or filter matrix customer columns by `Test / UAT / Production`, with
  environment badges next to customer names.
- On Jenkins cells, show a small secondary line with the resolved branch (for
  example `origin/main` or `develop`) and highlight cells where a customer
  override replaces the environment rule.
- Progress summaries and the Auto-run customer list can be filtered by
  environment so operators can verify each wave independently.

### 5.7 Optional follow-up: environment scope on step templates

Some non-Jenkins steps may also apply only to specific environments (for
example, test-only smoke scripts or production-only ConfigMap steps).

As a follow-up, add multi-select `environments` to step templates using the same
snapshot semantics as collection scoping:

- Empty environments = all environments.
- Non-empty = customer `environment` must be in the selected set.
- Combined eligibility = collection match **AND** environment match, evaluated
  and snapshotted at activation, customer addition, propagation, and explicit
  scope edits.

This is optional for the initial Jenkins branch feature and can be deferred if
all current non-Jenkins steps apply uniformly across environments.

---

## 6. Alternatives Considered

### Option A: Keep three separate releases

- Pros: strong isolation between environments; independent schedules; current
  matrix and auto-run work unchanged.
- Cons: three releases to create, track, and reconcile; branches must still be
  overridden per clone unless branch mapping exists; fragmented release notes
  and status.

Best when test, UAT, and production are intentionally managed as separate
releases on different dates.

### Option B: One release with three fixed-branch Jenkins steps per service

Create three templates per service (e.g. Aldebaran prod `origin/main`, Aldebaran
UAT `release/uat`, Aldebaran test `develop`), each scoped to environment-specific
collections and with a fixed branch.

- Pros: works with almost no new branch-resolution logic; reuses existing
  collection scoping and fixed `jenkins.branch`.
- Cons: triples deploy rows; requires disjoint environment collections; any
  customer belonging to overlapping collections can match multiple branch
  variants; many greyed-out cells; harder to scan.

Workable as a manual workaround today, but not recommended as the primary model.

### Option C: Branch rules keyed by customer collections

Configure rules such as `collectionIds = [ProdCollection]` → `origin/main` on
each Jenkins template instead of adding `customer.environment`.

- Pros: no new customer column; reuses collection picker UI.
- Cons: collections represent product suites and can overlap; requires priority
  or conflict-resolution rules for customers in multiple matching collections;
  mixes service grouping with target environment.

Rejected in favor of explicit `customer.environment` because branch selection is
deterministic per target namespace.

### Option D (recommended): One step per service + customer environment branch map

- Pros: clean matrix (one row per service), composes directly with collection
  scopes, deterministic branch per target, reusable for staged environment
  waves.
- Cons: requires adding customer environment, shared branch resolution, and
  environment wave gating to auto-run.

---

## 7. Rollout Plan

### Phase 1: Environment field and branch resolution

1. Add `customers.environment` schema, DDL/migration, and backfill defaults.
2. Add Environment field to customer form and actions.
3. Extend `StepExecutionConfig.jenkins` with `branchByEnvironment` and add
   template editor inputs.
4. Implement the shared branch resolver and use it in both `auto-runner.ts` and
   `JenkinsExecutor`.
5. Restrict default-target saving to `jenkinsService` unless branch pinning is
   explicitly requested.
6. Enforce strict branch-parameter preflight and surface effective branch plus
   source in the UI.

At this point, single release with per-environment branches works, and users can
run test, UAT, and production via environment-filtered customer selection.

### Phase 2: Environment UX and staged waves

1. Add environment grouping/filtering and resolved-branch preview to the release
   matrix.
2. Add environment Run buttons and staged `Test → UAT → Production` auto-run
   waves with gates.

### Phase 3 (optional): Environment eligibility scope on templates

1. Add template multi-select environment scope intersecting with collection
   scope, if non-Jenkins steps also need environment-specific applicability.

---

## 8. Backward Compatibility

- Existing customers default to `production`.
- Existing templates without `branchByEnvironment` continue to use
  `jenkins.branch` and existing fallback behavior.
- Existing releases and their customer-step eligibility snapshots are
  unchanged.
- Single-environment auto-run behavior is unchanged when no cross-environment
  staging is selected.

---

## 9. Open Decisions

1. Should environment wave gates require manual confirmation between waves by
   default (recommended for prod), or auto-advance when all steps in the prior
   wave succeed with a confirmation toggle?
2. Should `environment` be limited to `test | uat | production`, or allow custom
   environment codes later (e.g. `staging`)? Starting with the three fixed
   values keeps branch-map editing and wave ordering simple.
3. Should strict branch-choice validation be mandatory when Jenkins returns
   choices, or allow an explicit "run anyway" override? Recommended: fail
   auto-run preflight on mismatch; allow manual override only with a warning.
