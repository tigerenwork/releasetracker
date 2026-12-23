# Technical Specification Document
## Environment-Aware Jenkins Branches with Separate Test/UAT and Production Releases

### Version: 1.0
### Date: 2026-12-23
### Status: Implemented
### Related: `docs/PROPOSAL-ENVIRONMENT-BRANCH-SELECTION.md`, `docs/TSD-STEP-COLLECTION-SCOPING.md`, `docs/FSD-CUSTOMER-COLLECTIONS.md`, `docs/FSD-AGENT-EXECUTION.md`

---

## 1. Overview

Use customer environment metadata to simplify Jenkins branch selection while
keeping production isolated from non-production release execution.

The release model is:

- **Test/UAT release** (`environmentScope = 'test_uat'`): contains only test and
  UAT targets. Jenkins steps resolve `develop` for test and `release/uat` for
  UAT through an environment branch map.
- **Production release** (`environmentScope = 'production'`): contains only
  production targets. Jenkins steps normally use the fixed `origin/main` branch,
  or an explicitly configured production environment branch.

Test/UAT and production remain separate release records with independent
activation, customer enrollment, progress, release dates, and archiving. There
is no automatic Run all path from a non-production release into production.

Customer collections retain their existing responsibility: multi-select
collection scopes determine which service steps apply to each enrolled customer.
Environment determines release admissibility and the Jenkins branch for an
applicable step.

Example:

```text
20261223-Regular-Test-UAT
  Aldebaran deploy  -> test: develop, uat: release/uat
  Synapse deploy    -> test: develop, uat: release/uat
  Agent deploy      -> test: develop, uat: release/uat
  Customers         -> test/uat only

20261223-Regular-Production
  Aldebaran deploy  -> origin/main
  Synapse deploy    -> origin/main
  Agent deploy      -> origin/main
  Customers         -> production only
```

---

## 2. Goals

- Add a structured environment to every customer target.
- Allow test and UAT customers to share one non-production release while using
  different Jenkins branches.
- Enforce a hard enrollment boundary between Test/UAT and Production releases.
- Preserve multi-select collection scoping and its existing OR/union semantics.
- Use consistent, service-aware branch resolution for manual and automatic
  Jenkins execution.
- Snapshot environment at release enrollment so later customer edits cannot
  silently change an active release.
- Fail closed when an environment branch map is incomplete or Jenkins cannot
  accept the requested branch.
- Preserve existing fixed-branch and branchless Jenkins job behavior.
- Display environment, effective branch, and branch source before execution.

## 3. Non-Goals for the Initial Implementation

- Combining production and non-production customers in one release.
- Automatic promotion or execution from a Test/UAT release into a Production
  release.
- Automatic Git merge or branch promotion; this feature only selects the branch
  sent to Jenkins.
- Custom environment codes such as `staging`.
- Multiple environments for one customer namespace record.
- Persisted cross-release wave orchestration.
- Environment scoping for non-Jenkins steps. This is a follow-up if test-only or
  UAT-only scripts cannot safely run in both non-production environments.

---

## 4. Current State and Constraints

### 4.1 Customer and release model

`customers` has no environment field. A customer row represents a target
namespace in a cluster, so environment belongs to the customer rather than the
cluster.

`releases` has `type`, `status`, and `releaseDate`, but no environment scope.
`release_customers` is the authoritative enrollment table and currently stores
only release ID, customer ID, and enrollment time.

### 4.2 Collection eligibility

Step templates support multiple customer collections with OR/union semantics.
Eligibility is snapshotted on `customer_steps.is_eligible`. Run plans exclude
ineligible steps and manual execution checks eligibility before invoking an
external system.

Environment scoping must compose with this flag; it must not replace or
recalculate collection eligibility.

### 4.3 Jenkins configuration and execution

`StepExecutionConfig.jenkins` currently contains only `service` and `branch`.
Auto-run resolves:

```text
customer override -> template branch -> last deployed branch
```

The manual executor restores the last service and branch, then falls back to the
Jenkins default or first branch choice. It does not currently consume the
template branch configuration.

`triggerJenkinsBuild` silently omits the branch when Jenkins exposes no matching
branch parameter. This is acceptable for a job with no requested branch, but not
when a template, environment rule, or customer override explicitly requests one.

### 4.4 Auto-run

Auto-run is browser-driven. Customer status and cancellation state are held in
memory, steps run sequentially per customer, and a bounded pool runs customers
concurrently. The initial design therefore uses environment filters and optional
Test -> UAT sequencing inside the non-production release only. Production safety
comes from release separation and server-validated enrollment, not from a
browser-resident production gate.

---

## 5. Design Decisions

| ID | Decision |
|----|----------|
| D1 | Customer targets have `test`, `uat`, or `production` environment metadata. |
| D2 | Existing customers may temporarily have internal `unassigned` state until reviewed. |
| D3 | New releases require scope `test_uat` or `production`. |
| D4 | Existing releases have null scope and remain in legacy compatibility mode until explicitly classified. |
| D5 | Enrollment stores an environment snapshot on `release_customers`. |
| D6 | Test/UAT releases admit only test/UAT snapshots; Production releases admit only production snapshots. |
| D7 | Collections continue to determine service-step eligibility using multi-select OR/union semantics. |
| D8 | One Jenkins template per service can contain a strict `branchByEnvironment` map. |
| D9 | When a branch map exists, a missing applicable environment entry is an error; the generic default branch is not used as a fallback. |
| D10 | Manual and automatic runs share service-aware branch resolution and strict Jenkins preflight. |
| D11 | Saving a default Jenkins target saves the service only; branch pinning is a separate explicit action. |
| D12 | Test -> UAT sequencing is optional non-production orchestration; no automated production wave exists. |
| D13 | Execution audit records actual service, branch, environment snapshot, release scope, and branch source. |

---

## 6. Data Model

### 6.1 Customer environment

Add to `customers`:

```sql
environment TEXT NOT NULL DEFAULT 'unassigned'
```

TypeScript types:

```ts
export type CustomerEnvironment = 'test' | 'uat' | 'production';
export type CustomerEnvironmentState = CustomerEnvironment | 'unassigned';
```

Drizzle uses a text enum containing all four storage states. The customer form
only allows the three real environments; `unassigned` is a migration/review
state, not a normal selectable value.

Behavior:

- New customers require an explicit real environment.
- Existing customers migrate as `unassigned`.
- A reviewed backfill may update known test, UAT, and production targets.
- Ambiguous targets remain `unassigned` until an operator classifies them.
- Unassigned customers can remain in legacy fixed-branch releases, but cannot be
  enrolled into a new environment-scoped release.

Add an index on `customers(environment)` if environment-filtered customer lists
require it.

### 6.2 Release environment scope

Add to `releases`:

```sql
environment_scope TEXT NULL
```

Type:

```ts
export type ReleaseEnvironmentScope = 'test_uat' | 'production';
```

Storage semantics:

| Stored value | Meaning |
|--------------|---------|
| `test_uat` | New non-production release; test and UAT enrollment only. |
| `production` | New production release; production enrollment only. |
| `NULL` | Existing legacy release; current behavior until explicitly classified. |

New release creation requires a non-null scope. The form may default to
`test_uat` as the safer option, but the value is always submitted explicitly.

Direct scope editing is disabled after customers are enrolled. Legacy release
classification uses the dedicated validation/backfill flow in Section 8.

### 6.3 Enrollment environment snapshot

Add to `release_customers`:

```sql
environment TEXT NULL
```

The column stores `test`, `uat`, or `production` for newly classified enrollment.
Existing enrollment rows migrate as NULL.

At activation or Add Customer:

```text
release_customers.environment = customers.environment
```

The snapshot is used by:

- Release matrix badges and filters.
- Auto-run plan construction.
- Jenkins branch resolution.
- Manual execution preflight.
- Execution audit.

Add an index on `release_customers(release_id, environment)` for wave and filter
queries.

No environment column is added to `customer_steps`; all steps for one enrollment
share the same environment snapshot.

### 6.4 Jenkins execution configuration

Extend `StepExecutionConfig.jenkins`:

```ts
jenkins?: {
  service?: string;
  branch?: string;
  branchByEnvironment?: Partial<Record<CustomerEnvironment, string>>;
};
```

Example Test/UAT template:

```json
{
  "jenkins": {
    "service": "aldebaran",
    "branchByEnvironment": {
      "test": "develop",
      "uat": "release/uat"
    }
  }
}
```

Example Production template:

```json
{
  "jenkins": {
    "service": "aldebaran",
    "branch": "origin/main"
  }
}
```

Branch strings are trimmed at configuration save time. Empty entries are omitted.
If every map entry is empty, `branchByEnvironment` itself is omitted. If at least
one entry is present, the map is considered enabled and missing applicable
entries fail resolution.

Jenkins branch values are preserved exactly. The application does not add or
remove `origin/`.

---

## 7. Environment and Collection Semantics

The two mechanisms answer different questions:

```text
Collection scope: Does this service/template apply to this customer?
Environment:      Is this target allowed in the release, and which branch applies?
```

For a new scoped release, a step is executable only when all conditions hold:

```text
release is active
AND customer is enrolled
AND release_customers.environment is allowed by releases.environment_scope
AND customer_steps.is_eligible = true
```

Allowed environment matrix:

| Release scope | test | uat | production | unassigned/NULL |
|---------------|------|-----|------------|-----------------|
| `test_uat` | Allowed | Allowed | Rejected | Rejected |
| `production` | Rejected | Rejected | Allowed | Rejected |
| Legacy NULL | Existing behavior | Existing behavior | Existing behavior | Existing fixed-branch behavior |

A legacy release cannot use an environment branch map until it has been
classified and its enrollment snapshots have been populated. Fixed-branch and
branchless steps continue to work in legacy mode.

Multiple collections on a step still mean membership in any selected collection.
Environment does not add another collection, change collection membership, or
create duplicate customer-step rows.

---

## 8. Release and Customer Lifecycle

### 8.1 Create and edit customers

Extend `CustomerInput`, customer create/edit forms, and actions with a required
`environment` value for normal saves.

When an existing unassigned customer is edited, the operator must classify it
before saving. The form displays a clear Test/UAT/Production selector.

Changing `customers.environment`:

- Affects future release enrollment.
- Does not update existing `release_customers.environment` rows.
- Does not rewrite release status, step status, or execution history.
- May display a “current customer environment differs from release snapshot”
  indicator on affected active releases.

### 8.2 Create releases

Extend `ReleaseInput` and the release form with `environmentScope`.

- New releases must select `test_uat` or `production`.
- Release cards and detail pages display a `Test/UAT` or `Production` badge.
- Release type (`release`, `hotfix`, `onboarding`) remains independent from
  environment scope.

### 8.3 Activate and add customers

Both `activateRelease()` and `addCustomersToRelease()` must validate the complete
customer set before performing any writes.

For a scoped release:

1. Load the release and all requested active customers.
2. Reject missing, inactive, unassigned, or disallowed customers with a message
   listing customer name, namespace, and environment.
3. Instantiate template rows using the existing collection-eligibility logic.
4. Insert `release_customers` rows with the environment snapshot.

The customer picker filters or disables incompatible targets, but server actions
remain authoritative. UI filtering alone is insufficient.

For legacy releases, activation and enrollment preserve current behavior and
write NULL snapshots until the release is classified.

### 8.4 Correct an enrollment environment

An explicit release-enrollment correction action may change a snapshot when the
original classification was wrong:

```ts
updateReleaseCustomerEnvironment(
  releaseId: number,
  customerId: number,
  environment: CustomerEnvironment
)
```

The action must:

- Verify that the new environment is allowed by the release scope.
- Show/return the resulting Jenkins branch changes for confirmation in the UI.
- Update only the enrollment snapshot.
- Preserve customer-step status and execution history.
- Record the correction in release/customer audit metadata or notes.

Customer edit alone never performs this action implicitly.

### 8.5 Archive, reactivate, and clone

Archive and reactivate preserve scope, enrollment snapshots, steps, and history.

Clone copies templates, collection associations, and execution configuration.
The clone dialog allows selecting the target environment scope and defaults to
the source scope. It does not copy enrollment or execution results.

A Test/UAT template cloned into a Production release must be given a production
branch map entry or a fixed default branch before activation/execution. Template
validation reports this configuration error before Jenkins is called.

---

## 9. Legacy Release Classification

Existing releases and enrollment rows migrate without environment assignments.
An explicit `Classify release environment` action opts a legacy release into the
new behavior.

```ts
classifyLegacyReleaseEnvironment(
  releaseId: number,
  scope: ReleaseEnvironmentScope
)
```

Classification is atomic from the operator's perspective:

1. Load every enrolled customer and its reviewed current environment.
2. Return all unassigned or scope-incompatible customers without changing data.
3. Require the operator to correct customer metadata. If a target is genuinely
   incompatible, leave the release legacy or create a correctly scoped release;
   classification does not implicitly remove enrollment.
4. When every enrollment is valid, set `releases.environment_scope` and copy each
   customer environment into its enrollment snapshot.
5. Revalidate before committing if customer metadata changed during classification.

Archived releases may remain legacy indefinitely. They can be classified for
reporting, but classification does not reactivate them or permit new execution.

---

## 10. Shared Jenkins Target and Branch Resolution

### 10.1 Shared execution context

Add a shared, pure module such as `src/lib/services/jenkins-target.ts` for target
normalization and branch resolution. Browser Jenkins API calls remain in
`src/lib/jenkins/browser.ts`.

Resolution input includes:

```ts
interface JenkinsResolutionInput {
  releaseScope: ReleaseEnvironmentScope | null;
  environment: CustomerEnvironment | null;
  jenkinsConfig?: StepExecutionConfig['jenkins'];
  customerOverride?: {
    jenkinsService?: string;
    jenkinsBranch?: string;
  };
  explicitService?: string;
  explicitBranch?: string;
  lastDeployment?: {
    service?: string | null;
    branch?: string | null;
  } | null;
  jenkinsDefaultBranch?: string | null;
  jenkinsBranchChoices?: string[] | null;
}
```

Branch source values:

```ts
type JenkinsBranchSource =
  | 'explicit'
  | 'customer-override'
  | 'environment-rule'
  | 'template-default'
  | 'last-deploy'
  | 'jenkins-default'
  | 'jenkins-choice'
  | 'none';
```

Resolution returns either a validated candidate or a structured configuration
error. It does not silently substitute another branch after an environment-map
error.

### 10.2 Service resolution

Service precedence is:

```text
explicit run service
-> customer override service
-> template service
-> last deployed service
```

Last deployed branch is eligible as a fallback only when the last deployment
service exactly matches the resolved service. A branch from another Jenkins job
must be ignored.

### 10.3 Branch precedence

For both execution paths:

1. One-off explicit branch, when supplied.
2. Customer per-step `jenkinsBranch` override.
3. If `branchByEnvironment` exists, its exact entry for the enrollment
   environment.
4. If no branch map exists, template `jenkins.branch`.
5. If no branch map exists, matching-service last deployed branch.
6. Jenkins job default, after job parameters are loaded.
7. For manual execution only, the first Jenkins branch choice to preserve the
   existing UI fallback.
8. No branch parameter value (`source = 'none'`).

Environment-map strictness:

- A branch map with no valid enrollment environment returns
  `ENVIRONMENT_REQUIRED`.
- A branch map in a legacy release returns `RELEASE_SCOPE_REQUIRED`.
- A branch map with no entry for the applicable environment returns
  `ENVIRONMENT_BRANCH_MISSING`.
- These errors do not fall through to template default, last deployment, or
  Jenkins default.
- Explicit and customer-override branches are intentional pins and may take
  precedence over the map; the UI displays a warning when they differ.

### 10.4 Manual initialization and edits

The manual executor receives or loads a context containing release scope,
enrollment environment, template execution configuration, and customer override.

When the selected service changes:

- Resolve the initial branch using the shared precedence.
- Display the branch source, for example `develop · test environment rule`.
- Warn when a customer pin differs from the environment rule.

After the user edits the branch, that explicit selection remains until the
service changes or the user chooses **Reset to environment default**.

### 10.5 Default-target saving

For Jenkins, **Save as default target** saves only `jenkinsService` by default.
It no longer copies the last branch into `stepOverrides.jenkinsBranch`.

A separate **Pin branch for this customer** action is required to create or
update a persistent branch override. Removing a pin restores normal shared
resolution.

---

## 11. Jenkins Preflight and Execution

Before either manual or automatic execution:

1. Assert customer-step eligibility and release/enrollment environment validity.
2. Resolve the service and branch candidate.
3. Load Jenkins job parameters through `getDeployParams` or an equivalent shared
   preparation path.
4. Finalize resolution using the Jenkins default/choices when needed.
5. Validate and trigger with the exact resolved branch.

Validation rules:

| Situation | Required behavior |
|-----------|-------------------|
| No branch requested and Jenkins has no branch parameter | Allow; send no branch parameter. |
| No configured branch and Jenkins exposes a default | Use and record the Jenkins default. |
| Explicit/environment/template/override/last-deploy branch requested, but no branch parameter exists | Fail before triggering. |
| Jenkins exposes choices and resolved branch is absent | Fail for both manual and auto-run; show a truncated choice list. |
| Jenkins exposes no choices | Pass the configured string through unchanged. |
| Empty resolved branch from an enabled environment map | Fail as configuration error. |

The initial implementation does not provide a “run anyway” branch-choice bypass.
The operator can select or enter a valid branch explicitly.

Refactor `triggerJenkinsBuild` so strict validation occurs in the shared trigger
path, not only in a UI caller. This prevents future callers from accidentally
reintroducing silent branch omission.

Manual preflight errors are displayed in the executor without creating an
execution record. During auto-run, environment-resolution and Jenkins preflight
errors mark the customer step `failed` with a concise reason and stop that
customer's run; no Jenkins build is triggered. Other customers in the current
non-production wave follow the existing pool policy.

---

## 12. Auto-Run and Manual Execution

### 12.1 Run plans

Extend `getCustomerRunPlan()` to return:

- Release environment scope.
- Enrollment environment snapshot.
- Customer and cluster information.
- Eligible steps and template execution configuration.
- Customer execution overrides.

The environment used by the runner is the enrollment snapshot, not a fresh
unscoped customer read.

Immediately before external execution, the existing eligibility guard is extended
to validate release scope against the enrollment snapshot. Ineligible or
environment-mismatched steps fail before Jenkins/agent invocation.

### 12.2 Environment-filtered runs

Test/UAT releases offer:

- Run Test customers.
- Run UAT customers.
- Run selected customers.
- Optionally run Test then UAT with a confirmation between waves.

Production releases contain production customers only, so existing Run all and
single-customer controls operate within that production boundary.

### 12.3 Optional Test -> UAT sequencing

Within a Test/UAT release, staged Run all uses:

```text
Test wave -> operator confirmation -> UAT wave
```

Each wave reuses the bounded customer pool. Failed or paused Test customers block
automatic advancement to UAT. The operator may retry/resolve them or explicitly
continue to UAT.

This sequencing is non-production convenience orchestration. Manual UAT execution
and UAT-only runs remain available; there is no persisted global UAT gate in the
initial implementation. Refreshing the browser may discard the staged-run UI
state, but cannot cross into production because production is another release.

### 12.4 Production handoff

Production deployment starts only through the independent Production release.
The operator reviews the Test/UAT release, then creates, clones, or activates the
Production release and confirms its production customer list.

A future `promotedFromReleaseId` link can improve traceability, but no automatic
cross-release execution dependency is introduced initially.

---

## 13. User Interface

### 13.1 Customer and release forms

- Customer form: required Environment selector and environment badge in customer
  lists.
- Release form: required Environment Scope selector for new releases.
- Release cards/detail: `Test/UAT`, `Production`, or `Legacy` badge.
- Production activation confirmation explicitly states the number of production
  customers and their effective Jenkins branches.

### 13.2 Customer pickers

Activation and Add Customer pickers:

- Group/filter customers by environment.
- Display environment badges beside name, cluster, and namespace.
- Disable incompatible and unassigned customers for scoped releases.
- Explain why a customer cannot be selected.
- Keep collection-chip selection behavior unchanged, followed by environment
  validation of the resolved customer IDs.

### 13.3 Template editor

For Jenkins steps:

- Keep Service and Default branch.
- Add Test branch, UAT branch, and Production branch inputs.
- Show only relevant environment inputs for a scoped release; legacy releases
  can show all inputs with a classification warning.
- Helper text states that a partially populated map requires every environment
  used by the release.
- Validate required entries before activation and again before execution.

### 13.4 Matrix and detail panel

- Use enrollment environment for badges and Test/UAT grouping/filtering.
- Show the resolved Jenkins branch and source on applicable cells.
- Show configuration errors such as missing UAT branch before Run all.
- Highlight customer branch pins and snapshot/current-environment differences.
- Continue greying out collection-ineligible cells; environment metadata never
  makes an ineligible step executable.

---

## 14. Audit and Execution Records

Extend `recordJenkinsDeploy` input and the JSON stored in
`step_executions.request` with:

```ts
{
  service: string;
  branch: string;
  params: Record<string, string>;
  environment?: CustomerEnvironment;
  releaseEnvironmentScope?: ReleaseEnvironmentScope;
  branchSource?: JenkinsBranchSource;
}
```

Persist the actual branch sent to Jenkins and the actual `buildParams`. A
branchless build records an empty branch and source `none`.

Auto-run logs and manual execution details use the same values. This makes it
possible to explain why a particular branch was used even after template or
customer configuration changes.

---

## 15. Non-Jenkins Steps and Follow-Up Environment Scope

The initial Test/UAT release assumes every non-Jenkins step is valid in both
environments for every collection-eligible customer.

If some scripts, SQL checks, ConfigMap edits, or manual steps apply to only one
non-production environment, add template environment scope as a follow-up:

- Multi-select `test` and `uat` for Test/UAT releases.
- Empty scope means all environments allowed by the release.
- Non-empty scope requires an exact enrollment-environment match.
- Combined applicability is collection eligibility AND environment eligibility.
- Existing ineligible-cell, run-plan, progress, and execution-guard patterns are
  reused.

Until that follow-up is implemented, operators must keep environment-specific
non-Jenkins steps in separate releases or otherwise ensure they are safe for both
Test and UAT.

---

## 16. File-Level Implementation Plan

### Database and types

- `src/lib/db/schema.ts`
  - Add customer environment, release scope, enrollment snapshot, types, and
    Jenkins branch-map configuration.
- `src/lib/db/index.ts`
  - Update create-table DDL and idempotent SQLite/Turso migrations.
  - Add required indexes without rebuilding existing execution tables.

### Release and customer actions

- `src/lib/actions/customers.ts`
  - Validate and persist customer environment.
- `src/lib/actions/releases.ts`
  - Require scope for new releases.
  - Validate activation/enrollment sets before writes.
  - Persist enrollment snapshots.
  - Support legacy classification, explicit snapshot correction, and scope-aware
    cloning.
- `src/lib/actions/customer-steps.ts`
  - Include release scope and enrollment environment in run plans.
  - Extend execution guards with environment-scope validation.

### Jenkins resolution and execution

- `src/lib/services/jenkins-target.ts` (new)
  - Pure service/branch resolution and typed resolution errors.
- `src/lib/services/auto-runner.ts`
  - Resolve environment branches from run-plan snapshots.
  - Pass branch source/environment into execution records.
- `src/lib/jenkins/browser.ts`
  - Enforce strict requested-branch validation in the common trigger path.
- `src/lib/actions/jenkins.ts`
  - Load manual step context if exposed through a server action.
  - Persist environment, release scope, and branch source in execution history.
- `src/components/executors/jenkins-executor.tsx`
  - Use shared resolution, source display, explicit-edit behavior, and preflight.
- `src/components/steps/step-detail-panel.tsx`
  - Stop implicit branch pinning and provide an explicit pin action.

### UI

- `src/components/customers/*`
  - Environment form field, badges, and picker filtering.
- `src/components/releases/release-form.tsx`
  - Environment scope selection.
- `src/components/releases/activate-release-dialog.tsx`
  - Scope-aware customer selection and validation errors.
- `src/components/releases/add-customer-dialog.tsx`
  - Same scope rules for later enrollment.
- `src/components/releases/release-matrix-client.tsx`
  - Enrollment badges, environment filters, and branch preview.
- `src/components/releases/auto-run-controls.tsx`
  - Test/UAT filtering and optional two-wave non-production run.
- `src/app/releases/[id]/steps/page.tsx`
  - Environment branch-map editor and validation.

---

## 17. Edge Cases

| Scenario | Required behavior |
|----------|-------------------|
| Production customer selected for Test/UAT activation | Entire request is rejected before writes; incompatible customers are listed. |
| Test/UAT customer selected for Production activation | Reject before writes. |
| Unassigned customer selected for scoped release | Reject and request classification. |
| Existing legacy release runs fixed-branch step | Preserve current behavior. |
| Legacy release uses environment branch map | Fail with release-classification requirement. |
| Branch map has Test only and UAT customer runs | Fail with missing UAT branch; do not use default/last/Jenkins branch. |
| Every map input is blank | Omit map during save and use normal fixed-branch resolution. |
| Customer environment changes after activation | Existing release snapshot and branch remain unchanged. |
| Enrollment snapshot is explicitly corrected | Validate scope, preserve history, and use new snapshot for later runs. |
| Last deployment belongs to another service | Ignore its branch fallback. |
| Customer branch override differs from environment rule | Use override and display pin warning. |
| Save default target after manual deploy | Save service only; do not pin branch. |
| Jenkins job has no branch parameter and no requested branch | Allow branchless build. |
| Requested branch has no Jenkins parameter | Fail before triggering. |
| Requested branch is absent from Jenkins choices | Fail for manual and auto-run. |
| Collection-ineligible step has valid environment | Remains disabled and excluded from runs. |
| Test wave fails during staged non-production run | Do not automatically start UAT wave. |
| Browser refreshes during staged non-production run | Staged UI state may be lost; no production execution can result. |
| Test/UAT release is cloned as Production | Copy templates but require valid production branch configuration and production enrollment. |
| Archived release is reactivated | Preserve scope and snapshots; revalidate before new execution. |

---

## 18. Verification and Acceptance Criteria

### 18.1 Standard checks

Run on the completed implementation:

```bash
npm run lint
npm run build
```

Verify migrations against a fresh database and a copy of a pre-feature database.
Use an isolated database for development verification; do not manually migrate
the real application database.

### 18.2 Resolver and migration checks

Exercise the shared resolver with representative inputs:

1. Test map resolves `develop`; UAT map resolves `release/uat`.
2. Production fixed branch resolves `origin/main`.
3. Missing applicable map entry returns a typed error.
4. Customer override and explicit branch have the documented precedence.
5. Last branch is used only for the same resolved service.
6. Jenkins default, first manual choice, and branchless behavior are preserved.
7. Existing customers migrate as unassigned and existing releases/enrollments as
   legacy/NULL.
8. Re-running initialization is idempotent and preserves existing statuses,
   collection scopes, overrides, and execution history.

### 18.3 Browser scenarios

1. Create test, UAT, production, and unassigned customers.
2. Create a Test/UAT release and confirm only test/UAT customers can be enrolled.
3. Attempt to include production/unassigned customers through the server action
   and confirm rejection before any enrollment or step creation.
4. Configure Aldebaran, Synapse, and Agent steps with multi-collection scopes and
   Test/UAT branch maps.
5. Verify Test customers resolve `develop`, UAT customers resolve `release/uat`,
   and collection-ineligible cells remain disabled.
6. Remove the UAT mapping and confirm both manual and automatic UAT execution
   fail before Jenkins.
7. Run manual and automatic deploys for the same customer and confirm identical
   branch/source resolution and audit metadata.
8. Change the customer's global environment and confirm the active release still
   uses its enrollment snapshot.
9. Correct the snapshot explicitly and confirm only later executions use the new
   environment.
10. Save a default target and confirm only the service is pinned.
11. Verify requested-branch missing-parameter and choice-mismatch failures.
12. Verify a branchless Jenkins job with no requested branch still runs.
13. Run staged Test -> UAT and confirm a Test failure/pause prevents automatic
    UAT advancement.
14. Create a Production release and confirm test/UAT/unassigned customers cannot
    be enrolled or executed.
15. Confirm Production Jenkins steps resolve `origin/main` and Run all includes
    production enrollments only.
16. Clone Test/UAT to Production and verify scope, template configuration,
    collection associations, and production validation.
17. Classify a compatible legacy release and verify atomic snapshot backfill;
    confirm incompatible legacy classification makes no changes.
18. Exercise at least one real eligible Jenkins execution in each applicable
    environment and verify recorded service, branch, build parameters, source,
    and environment.

---

## 19. Rollout Plan

### Phase 1: Safe metadata and release boundaries

1. Add schema and idempotent migrations with legacy defaults.
2. Review/backfill customer environment classifications.
3. Add environment fields to customer and release forms.
4. Add scoped enrollment validation and environment snapshots.
5. Add legacy release classification.

At this point Test/UAT and Production releases have enforced customer boundaries,
while Jenkins branch behavior remains unchanged.

### Phase 2: Shared Jenkins branch selection

1. Add branch-map editor and normalization.
2. Implement shared service/branch resolution.
3. Integrate auto-run and manual execution.
4. Add strict Jenkins preflight and audit metadata.
5. Separate service saving from explicit branch pinning.

### Phase 3: Environment UX

1. Add matrix badges, grouping/filtering, and branch preview.
2. Add Test/UAT run filters and optional staged Test -> UAT execution.
3. Add Production activation summary with customer/branch confirmation.

### Phase 4: Optional follow-ups

- Non-Jenkins template environment scoping.
- `promotedFromReleaseId` and a guided Production-release creation flow from a
  completed UAT release.
- Additional environment codes if a future requirement justifies them.

---

## 20. Compatibility and Safety Invariants

- Existing releases remain legacy until explicitly classified.
- Existing fixed-branch and branchless Jenkins jobs retain their behavior.
- Existing collection-eligibility snapshots and execution history are unchanged.
- New scoped releases never enroll an incompatible or unassigned environment.
- New environment branch maps never fall back to another branch when the
  applicable entry is missing.
- Production execution is reachable only through a Production release or an
  explicitly preserved legacy release workflow.
- Customer environment edits never silently rewrite an active release's target
  environment.
- No browser-side Run all operation can cross from Test/UAT into Production.

---

## 21. Implementation Verification

Verified on the implementation using isolated SQLite databases:

- TypeScript checking and focused ESLint on the changed core/UI files.
- Production build with an isolated fresh database.
- Direct action calls covering scoped activation, rejected enrollment without
  partial writes, environment snapshots and corrections, legacy classification,
  branch-map validation, matrix previews, execution guards, audit records, and
  cloning.
- Migration of a copy of the pre-feature application database, including a
  second idempotent initialization, safe unassigned backfill, and index checks.
- Headless Chrome checks for matrix filters, environment snapshots, branch
  previews, run modes, template branch inputs, release/customer forms, and legacy
  classification controls.
- A real browser auto-run using manual text steps: Test pause blocked UAT by
  default and explicit confirmation advanced to UAT.
- Mocked browser-agent Jenkins transport covering a valid branch, choice
  mismatch, missing branch parameter, and a branchless job.

No real external Jenkins or Kubernetes deployment was executed during
verification. The repository-wide `npm run lint` continues to report pre-existing
issues in agent/extension/CommonJS files and existing explicit-`any`/React hook
violations; focused checks on the changed core files pass.
