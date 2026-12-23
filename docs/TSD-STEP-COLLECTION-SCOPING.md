# Technical Specification Document
## Step Template Customer-Collection Scoping

### Version: 1.0
### Date: 2026-12-23
### Status: Implemented
### Related: `docs/FSD-CUSTOMER-COLLECTIONS.md`, `docs/TSD-CUSTOMER-COLLECTIONS.md`, `docs/FSD-AGENT-EXECUTION.md`

---

## 1. Overview

Allow a release template step to be scoped to zero, one, or multiple customer
collections. A release can therefore contain Aldebaran, Synapse, Agent, and
shared steps while each enrolled customer only executes the steps applicable to
its service collections.

Release enrollment and step eligibility are separate decisions:

1. Activation or Add Customer determines the customers enrolled in the release.
2. Template collection associations determine step eligibility for each enrolled
   customer.
3. Every template is instantiated for every enrolled customer so ineligible
   combinations remain visible as disabled matrix cells.
4. Auto-run, manual execution, progress, and bulk actions operate only on
   eligible steps.

Multiple collections on one step use **OR/union semantics**: membership in any
selected collection makes the step eligible. A template with no collection
associations applies to all enrolled customers.

---

## 2. Goals

- Support one release containing steps for multiple service groups.
- Allow multiple customer collections to be selected on a template step.
- Support shared steps that apply to every enrolled customer.
- Preserve the existing release customer picker and individual enrollment
  fine-tuning.
- Display ineligible steps as greyed-out and disabled rather than hiding them.
- Exclude ineligible steps from auto-run, manual execution, progress, and
  start-over.
- Enforce eligibility on the server as well as in the browser.
- Preserve stable eligibility for active and archived releases when reusable
  collection membership is edited later.
- Preserve all existing execution records and customer-step overrides.

## 3. Non-Goals

- AND semantics across multiple collections.
- Per-customer overrides of template collection scope.
- Live re-evaluation of existing releases after collection membership changes.
- A new execution status for inapplicable steps.
- Changes to the extension or local agent execution protocols.
- Changes to activation collection-chip replace/union behavior.

---

## 4. Current Architecture and Constraints

### 4.1 Collections

`customer_collections` and `collection_customers` define reusable customer sets.
Collections are currently used only by the release activation and add-customer
pickers, which resolve them to plain customer ID arrays.

Relevant files:

- `src/lib/actions/customer-collections.ts`
- `src/components/customers/customer-multi-picker.tsx`
- `src/components/releases/activate-release-dialog.tsx`
- `src/components/releases/add-customer-dialog.tsx`

Collection deletion is a soft delete through `customer_collections.isActive`.

### 4.2 Customer-step creation

`activateRelease()` and `addCustomersToRelease()` currently copy every template
to every target customer in `src/lib/actions/releases.ts`.
`addStepTemplate()` and the `addToTemplate` branch of `addCustomStep()` propagate
new templates to every enrolled customer.

The new implementation must centralize eligibility calculation across all four
creation paths.

### 4.3 Matrix and enrollment

The release detail page currently derives enrolled customers from the grouped
customer-step matrix. `addCustomersToRelease()` also detects existing enrollment
through `customer_steps`.

With scoped steps, `release_customers` must become the authoritative enrollment
source. A customer remains enrolled even when no template is eligible or when a
release has no templates.

### 4.4 Execution

Auto-run obtains all steps through `getCustomerRunPlan()` and processes runnable
statuses sequentially. Manual execution starts in browser executors. Bash and
SQL call the browser agent before saving execution history; Jenkins triggers a
build before recording the deploy.

Eligibility therefore requires all of the following:

- Filtering when constructing run plans.
- A server-side preflight immediately before starting agent/Jenkins execution.
- Guards on customer-step state mutations.

A post-execution history write is too late to act as the execution safeguard.

---

## 5. Design Decisions

| ID | Decision |
|----|----------|
| D1 | A template can reference multiple collections through a join table. |
| D2 | Multiple selected collections use OR/union semantics. |
| D3 | No collection associations means the template applies to all enrolled customers. |
| D4 | Every template is copied to every enrolled customer, including ineligible combinations. |
| D5 | Calculated eligibility is stored on `customer_steps.is_eligible`. |
| D6 | Eligibility is snapshotted at activation, customer enrollment, template propagation, and explicit template-scope edits. |
| D7 | Editing reusable collection membership does not alter existing releases. |
| D8 | Customer-specific custom steps are always eligible. |
| D9 | Ineligible is an applicability flag, not an execution status; existing statuses remain unchanged. |
| D10 | Ineligible steps are excluded from progress and runnable counts. |
| D11 | `release_customers` is the authoritative release-enrollment source. |
| D12 | Existing rows migrate as unscoped and eligible, preserving current behavior. |

---

## 6. Data Model

### 6.1 New `step_template_collections` table

```sql
CREATE TABLE step_template_collections (
  template_id INTEGER NOT NULL,
  collection_id INTEGER NOT NULL,
  PRIMARY KEY (template_id, collection_id),
  FOREIGN KEY (template_id)
    REFERENCES step_templates(id) ON DELETE CASCADE,
  FOREIGN KEY (collection_id)
    REFERENCES customer_collections(id) ON DELETE RESTRICT
);

CREATE INDEX idx_step_template_collections_collection
  ON step_template_collections(collection_id);
```

Purpose:

- Represents the reusable collection scope of a template.
- Prevents duplicate template/collection associations through the composite
  primary key.
- Removes associations automatically when a template is deleted.
- Uses the existing soft-delete lifecycle for collections.

The primary key supports lookup by template. The secondary index supports lookup
by collection and eligibility recalculation queries.

### 6.2 New `customer_steps.is_eligible` column

```sql
is_eligible INTEGER NOT NULL DEFAULT 1
```

Drizzle definition:

```ts
isEligible: integer('is_eligible', { mode: 'boolean' })
  .notNull()
  .default(true),
```

Purpose:

- Stores the eligibility snapshot for a specific release/customer/template.
- Allows efficient run-plan and statistics filtering.
- Preserves the information needed to render disabled cells after template
  deletion.
- Keeps active and archived releases stable when collection membership changes.

This flag is independent of `status`. An ineligible row normally remains
`pending`; it is not automatically changed to `skipped`.

### 6.3 Drizzle relations and types

Add:

- `stepTemplatesRelations.collectionScopes`:
  `many(stepTemplateCollections)`.
- `customerCollectionsRelations.stepTemplates`:
  `many(stepTemplateCollections)`.
- `stepTemplateCollectionsRelations.template`:
  `one(stepTemplates)`.
- `stepTemplateCollectionsRelations.collection`:
  `one(customerCollections)`.
- `StepTemplateCollection` and `NewStepTemplateCollection` inferred types.

The existing `customerStepsRelations.template` relation remains the source of
collection names and scope metadata for matrix display. `isEligible` remains on
the customer step even if `templateId` later becomes null.

---

## 7. Eligibility Semantics

### 7.1 Formula

For template `T` and enrolled customer `C`:

```text
scopeIds = active collection IDs associated with T

if T has no collection associations:
    eligible = true
else if scopeIds is empty:
    eligible = false
else:
    eligible = C belongs to at least one collection in scopeIds
```

An association to an inactive collection does not match. Other active
associations on the same template continue to match normally.

### 7.2 Examples

| Template | Associations | Customer membership | Eligible |
|----------|--------------|---------------------|----------|
| Deploy Aldebaran | Aldebaran生产 | Aldebaran生产 | Yes |
| Deploy Aldebaran | Aldebaran生产 | OpenCode生产 | No |
| Deploy Synapse | OpenCode生产 | OpenCode生产 | Yes |
| Shared SQL migration | None | Any | Yes |
| Integrated verification | Aldebaran生产, OpenCode生产 | Either collection | Yes |
| Integrated verification | Aldebaran生产, OpenCode生产 | Both collections | Yes, one customer-step row only |
| Scoped step | Aldebaran生产 | Neither collection | No |

### 7.3 Empty-scope distinction

Two states are intentionally different:

- **No association rows**: unscoped; eligible for everyone.
- **Association rows whose collections are all inactive**: scoped; eligible for
  nobody during recalculation.

Clearing all selected collections in the editor produces the first state only
when the user explicitly chooses **All enrolled customers**.

### 7.4 Custom steps

A customer-specific custom step has a single known customer and no reusable
scope. It is inserted with `isEligible = true` and `templateId = null`.

When **Add to template** is selected:

- The dialog accepts `collectionIds`.
- The template associations are created.
- Eligibility is calculated independently for every enrolled customer.
- The originating customer can receive an ineligible row if its collection
  membership does not match the selected scope.

---

## 8. Eligibility Calculation Service

Add a shared server-side module, for example:

```text
src/lib/services/step-eligibility.ts
```

It must not be a `'use server'` module if it exports synchronous pure helpers.

Suggested responsibilities:

```ts
type TemplateScope = {
  templateId: number;
  collectionIds: Set<number>;
};

calculateIsEligible(input: {
  templateId: number;
  customerId: number;
  scopes: Map<number, TemplateScope>;
  activeCollectionIds: Set<number>;
  memberships: Set<string>; // `${collectionId}:${customerId}`
}): boolean;

loadEligibilityContext(input: {
  templateIds: number[];
  customerIds: number[];
}): Promise<EligibilityContext>;

recalculateTemplateEligibility(
  templateId: number
): Promise<{ eligible: number; ineligible: number }>;

assertCustomerStepEligible(stepId: number): Promise<void>;
```

`assertCustomerStepEligible()` may live in `customer-steps.ts` if exporting it
from a service creates an undesirable dependency direction. All entry points
must use the same rule implementation.

### 8.1 Bulk loading

Eligibility calculation must avoid one query per template/customer pair:

1. Load associations for all required template IDs with `inArray`.
2. Load the referenced collections and their active flags.
3. Load `collection_customers` rows for the referenced collection IDs and target
   customer IDs.
4. Build sets/maps in memory.
5. Calculate each row with the shared pure helper.

Unscoped templates require no membership lookup.

### 8.2 Snapshot recalculation

`recalculateTemplateEligibility(templateId)`:

1. Loads the template's current associations.
2. Loads every customer step with that `templateId`.
3. Calculates eligibility for each `customerId`.
4. Updates rows whose `isEligible` value changed.
5. Returns counts for UI feedback and revalidation.

Execution status, notes, content overrides, checklist state, and execution
history are preserved.

---

## 9. Lifecycle Behavior

### 9.1 Release activation

`activateRelease(releaseId, customerIds)`:

1. Validate release status and resolve active target customers.
2. Load all templates and eligibility context in bulk.
3. Create one customer-step row per customer/template pair.
4. Set `isEligible` from current collection associations and membership.
5. Insert `release_customers` enrollment rows.
6. Mark the release active.

Enrollment is independent of eligibility. A customer with zero eligible steps
is still enrolled.

The enrollment, customer-step creation, and release status update should be
committed atomically so a partial activation cannot leave mismatched state.

### 9.2 Add customers to an active release

`addCustomersToRelease()`:

1. Read existing enrollment from `release_customers`.
2. Filter requested IDs against that enrollment set.
3. Resolve active new customers.
4. Instantiate every current template for each new customer with calculated
   eligibility.
5. Insert enrollment rows atomically with the steps.

### 9.3 Add a template to an active release

`addStepTemplate()`:

1. Insert the template.
2. Insert validated collection associations.
3. Read all enrolled customers from `release_customers`.
4. Instantiate the template for every enrolled customer with calculated
   eligibility.

Draft releases only store the template and associations; customer-step rows are
created during activation.

### 9.4 Edit template scope

`updateStepTemplate()` distinguishes:

- `collectionIds === undefined`: leave associations and eligibility untouched.
- `collectionIds === []`: clear associations; template becomes unscoped.
- `collectionIds.length > 0`: replace associations and recalculate eligibility.

Association replacement and eligibility recalculation must be atomic. Content
and name propagation continue to affect only pending, non-overridden steps;
scope recalculation applies to all customer steps because it controls current
applicability, including display of historical rows.

A scope edit returns the eligible/ineligible counts so the UI can report the
result.

### 9.5 Clone, archive, and reactivate

- `cloneRelease()` copies templates and all template/collection associations.
- The clone starts without customer steps and calculates fresh eligibility at
  activation.
- Archiving preserves associations, customer steps, and eligibility.
- Reactivation is only a status change; it does not recalculate eligibility.
- Template deletion retains the current behavior: pending customer steps are
  deleted, executed rows remain, and their stored `isEligible` value remains
  available for display.

---

## 10. Server Action and API Contracts

### 10.1 Template input

```ts
export type StepTemplateInput = {
  releaseId: number;
  name: string;
  category: StepCategory;
  type: StepType;
  content: string;
  orderIndex: number;
  description?: string;
  executionConfig?: StepExecutionConfig | null;
  collectionIds?: number[];
};
```

Rules:

- Creation treats omitted `collectionIds` as `[]` for backward compatibility.
- Update treats omitted `collectionIds` as no scope change.
- IDs are deduplicated before persistence.
- Every submitted ID must reference an active collection.
- Invalid, unknown, or inactive submitted IDs reject the scope edit.
- Associations created earlier can later become inactive through the collection
  soft-delete flow; those are handled by the recalculation rules rather than
  being silently converted to an unscoped template.

### 10.2 HTTP routes

Update:

- `POST /api/steps` in `src/app/api/steps/route.ts` to pass `collectionIds`.
- `PUT /api/steps/[id]` already forwards the request body; validation and update
  semantics belong in `updateStepTemplate()`.
- `GET /api/releases/[id]` must include each template's `collectionIds` and
  enough collection metadata for the editor to render names and member counts.

### 10.3 Custom-step input

```ts
export type CustomStepInput = {
  // existing fields...
  addToTemplate?: boolean;
  collectionIds?: number[];
};
```

A non-empty `collectionIds` value is valid only when `addToTemplate` is true.

---

## 11. Execution Enforcement

### 11.1 Auto-run plan

`getCustomerRunPlan(releaseId, customerId)` filters customer steps with:

```ts
eq(customerSteps.isEligible, true)
```

It returns only eligible steps, ordered deploy then verify as today.
Consequences:

- Ineligible text/checklist steps cannot pause auto-run.
- `runnableCount()` counts eligible steps only.
- A customer with no eligible steps produces an empty plan and is not queued.
- Resume and retry re-fetch the plan and use the latest stored eligibility.

`runCustomerSteps()` also calls the shared eligibility preflight immediately
before starting each step. This protects a plan fetched before a concurrent
scope edit.

### 11.2 Manual execution

The detail panel does not render execution controls for an ineligible step.
Each manual executor must additionally call the server preflight immediately
before its external side effect:

- Bash before `agentBridge.executeScript`.
- SQL before schema detection or script execution that changes external state.
- ConfigMap before `configApply` or rollout restart.
- Jenkins before `triggerJenkinsBuild`.
- Any REST/script executor before its agent request.

Saving execution output after an already-started run remains allowed so the run
can settle and retain its audit trail.

### 11.3 Customer-step mutations

The following operations reject ineligible steps when initiating a new action:

- Mark running.
- Mark done from a non-running state.
- Skip.
- Revert.
- Toggle checklist items.
- Override/reset content through an enabled execution workflow.
- Start over.
- Bulk mark done.

Completion/failure persistence for a step that was already running when its
scope changed is allowed to settle the existing execution. It does not permit a
new execution to start.

Server errors use a stable message such as:

```text
This step is not eligible for the customer in the selected collections.
```

### 11.4 Start over

`startOverCustomerSteps()` filters to eligible rows before calculating running,
resettable, and returned counts. The Start Over dialog receives the same
eligible-only view so its preview matches the server operation.

---

## 12. UI Specification

### 12.1 Template add/edit dialog

Add a **Customer collections** section to
`src/app/releases/[id]/steps/page.tsx`.

Controls:

- **All enrolled customers** option; this is the default for new and existing
  unscoped templates.
- Searchable multi-select of active collections.
- Checkbox selection and removable badges for selected collections.
- Collection member counts where available.
- Helper text: `Multiple collections use OR: customers in any selected
  collection receive this step.`

Behavior:

- Choosing **All enrolled customers** clears specific selections.
- Choosing a specific collection leaves the all-customers mode.
- Saving specific selections submits their IDs as `collectionIds`.
- Saving all-customers mode submits `collectionIds: []`.
- An inactive collection already associated with a template is displayed as
  unavailable and must be removed or replaced before submitting a new scope.
- The template list shows badges for associated collections or an `All
  customers` badge for unscoped steps.

The collection options can reuse `listCollections()` data but require a compact
shape containing `id`, `name`, active member IDs/count, and active status.

### 12.2 Add Custom Step dialog

When **Add to template** is checked, show the same collection multi-select.
Update the explanatory copy to state that collection scope controls which
enrolled customers are eligible.

When the checkbox is clear, no collection selector is shown and the step is
created only for the current customer.

### 12.3 Release matrix

`getReleaseStepsGroupedByCluster()` continues returning all customer steps,
including ineligible rows.

For each row:

- Show associated collection badges from the representative template.
- Show `All customers` when there are no associations.
- Retain the existing union of template rows across customers.

For each ineligible cell:

- Render a muted `MinusCircle` or equivalent not-applicable icon.
- Apply muted cell styling and disable mutation actions.
- Use a tooltip such as `Not eligible: customer is not in Aldebaran生产 or
  OpenCode生产`.
- Allow read-only inspection of content and historical records if the panel is
  opened.
- Do not treat the cell as pending work.

For an eligible cell, retain existing status icons and interactions.

Customer-specific custom steps that exist only for one customer continue to
render blank cells for other customers; those are different from instantiated
but ineligible template cells.

### 12.4 Step detail panel

When `step.isEligible` is false:

- Display an **Not eligible for this customer** badge.
- Display the template collection names and reason.
- Hide agent/Jenkins executors and target-saving controls.
- Disable mark done, skip, revert, checklist changes, and start-over actions.
- Keep content, status, notes, and execution history readable.

### 12.5 Auto-run controls

The release page supplies an eligible runnable count per enrolled customer.

- Customers with zero eligible steps are labeled `No eligible steps`.
- Their per-customer Play button is disabled.
- Run All defaults to customers with at least one eligible step.
- Run totals and executed counts use eligible plans only.
- A scope edit followed by router refresh updates subsequent runs.

### 12.6 Activation/enrollment display

Use a new enrollment query based on `release_customers`, joined to customers
and clusters, for:

- Total Customers.
- Existing customer IDs.
- Add Customer availability.
- Auto-run customer options.

The release matrix remains the source of step cells and eligible counts, not of
enrollment itself.

---

## 13. Progress and Statistics

Update `getStepStats(releaseId)` to filter out `isEligible = false` before
calculating:

- Total.
- Done.
- Skipped.
- Pending.
- Reverted.
- Percentage.

Apply the same rule to global release statistics in `getReleaseStats()` and to
per-customer deploy completion in `ReleaseMatrixClient`.

Eligibility changes can change the denominator without changing execution
history. If a previously completed row becomes ineligible, it no longer counts
toward current release progress; if it becomes eligible again, its existing
status counts again.

---

## 14. Collection Editing and Deletion

Collection membership remains a reusable global definition, while release
eligibility is a snapshot.

Therefore:

- Editing collection membership affects future activations, future customer
  enrollment, newly propagated templates, and explicit scope recalculation.
- It does not modify existing `customer_steps.is_eligible` values.
- Collection name edits can be reflected through the template relation without
  changing eligibility.
- Soft-deleting a collection does not rewrite existing release snapshots.
- During a later explicit recalculation, inactive collections do not match.
- If other active collections remain on a multi-collection step, their union
  still determines eligibility.
- If no active associated collection remains, recalculation marks all rows for
  that template ineligible; it never clears the associations implicitly.

---

## 15. Database Migration

Update both schema declaration and runtime migration paths:

- `src/lib/db/schema.ts`
- `CREATE_TABLES_SQL` in `src/lib/db/index.ts`
- `migrateSqlite()` in `src/lib/db/index.ts`
- `migrateTurso()` in `src/lib/db/index.ts`

Migration sequence:

1. Create `step_template_collections` and its index when absent.
2. Add `customer_steps.is_eligible INTEGER NOT NULL DEFAULT 1` when absent.
3. Leave existing `step_template_collections` empty, making every existing
   template unscoped.
4. Rely on the column default to backfill every existing customer step as
   eligible.
5. Update `CUSTOMER_STEPS_DDL` to include `is_eligible` so any later legacy table
   rebuild retains the column.
6. Update `CUSTOMER_STEPS_COLS` and its corresponding select column list so a
   rebuild copies `is_eligible` rather than dropping or resetting it.

The migration is idempotent and requires no collection-membership backfill.

---

## 16. File-Level Implementation Plan

### Database

- `src/lib/db/schema.ts`
  - Add join table, relations, `isEligible`, and inferred types.
- `src/lib/db/index.ts`
  - Add DDL, indexes, SQLite/Turso migrations, and rebuild-column support.

### Eligibility and release lifecycle

- `src/lib/services/step-eligibility.ts`
  - Add pure rule, bulk context loading, recalculation, and shared errors.
- `src/lib/actions/releases.ts`
  - Use centralized row creation, calculate eligibility, copy associations on
    clone, and use `release_customers` for enrollment.
- `src/lib/actions/step-templates.ts`
  - Accept collection IDs, persist associations, propagate eligible rows, and
    recalculate on scope edits.
- `src/lib/actions/customer-steps.ts`
  - Support scoped template promotion, filter run plans/statistics/start-over,
    and add preflight/mutation guards.
- `src/lib/actions/customer-collections.ts`
  - Provide compact active collection options if the existing list query is too
    heavy for step dialogs.

### API and execution

- `src/app/api/steps/route.ts`
- `src/app/api/steps/[id]/route.ts`
- `src/app/api/releases/[id]/route.ts`
  - Pass and return collection scope data.
- `src/lib/services/auto-runner.ts`
  - Preflight each step before external execution.
- `src/components/executors/*`
  - Preflight manual external execution.

### UI

- `src/app/releases/[id]/steps/page.tsx`
- `src/app/releases/[id]/page.tsx`
- `src/components/steps/add-custom-step-dialog.tsx`
- `src/components/steps/step-detail-panel.tsx`
- `src/components/releases/release-matrix-client.tsx`
- `src/components/releases/auto-run-controls.tsx`
- `src/components/releases/release-actions.tsx`
- `src/components/releases/start-over-customer-button.tsx`

### Documentation

- Update `docs/FSD-CUSTOMER-COLLECTIONS.md`: collections are also a persisted
  step-scope input, not exclusively a client-side selection aid.
- Update `docs/TSD-CUSTOMER-COLLECTIONS.md` with the new relationship.

---

## 17. Edge Cases

| Scenario | Required behavior |
|----------|-------------------|
| Customer belongs to multiple selected collections | One eligible customer-step row; no duplication. |
| Customer belongs to no selected collection | Row exists with `isEligible = false`; cell is disabled. |
| Template has no collections | Every enrolled customer is eligible. |
| Customer has zero eligible steps | Customer remains enrolled; auto-run is disabled for that customer. |
| Release has no templates | Selected customers still become enrolled. |
| New scoped template added to active release | Rows are created for all enrolled customers with calculated eligibility. |
| Scope changed from selected collections to all customers | Associations are cleared and all rows become eligible. |
| Scope changed from all customers to selected collections | Associations are inserted and rows are recalculated. |
| Completed step becomes ineligible | Status/history remain; current progress excludes it and new actions are blocked. |
| Ineligible completed step becomes eligible | Existing status/history are reused; no automatic reset. |
| Collection membership changes after activation | Existing release eligibility remains unchanged. |
| One of several collections is inactive during recalculation | Remaining active collections still match. |
| All associated collections are inactive | Recalculation makes all rows ineligible. |
| Template is cloned | Associations are copied; eligibility is recalculated at clone activation. |
| Archived release is reactivated | Stored eligibility is preserved. |
| Ineligible text/checklist step in auto-run | It is absent from the plan and cannot pause the run. |
| Direct server-action invocation for ineligible step | New execution/state actions are rejected. |

---

## 18. Verification and Acceptance Criteria

### 18.1 Standard checks

Run on the completed implementation:

```bash
npm run lint
npm run build
```

The build runs the existing migration prebuild step. Verify migration behavior
against both a pre-feature database copy and a fresh database.

### 18.2 Browser scenarios

Use one Aldebaran-only customer, one OpenCode-only customer, one test customer
in both collections, and one customer in neither collection.

1. Create a draft containing:
   - Aldebaran deploy scoped to Aldebaran生产.
   - Synapse deploy scoped to OpenCode生产.
   - Agent deploy scoped to OpenCode生产.
   - Shared SQL migration with no collections.
   - Integrated verification scoped to both collections.
2. Activate with all four customers.
3. Confirm every customer has every template row and correct eligibility.
4. Confirm greyed cells cannot execute or change status.
5. Run auto-run for each customer and confirm only eligible steps run, in order.
6. Confirm ineligible manual steps do not pause auto-run.
7. Confirm release and per-customer progress exclude ineligible rows.
8. Add another customer to the active release and verify the same calculation.
9. Add a new scoped template to the active release and verify propagation.
10. Edit a template from one collection to multiple collections and verify union
    behavior and count updates.
11. Edit a template to **All enrolled customers** and verify all rows become
    eligible.
12. Start over and confirm only eligible completed/skipped rows are reset.
13. Clone the release and verify collection associations are preserved.
14. Change collection membership and confirm the existing release snapshot is
    stable.
15. Archive and reactivate; confirm eligibility and execution history remain.
16. Exercise at least one real eligible agent/Jenkins execution and confirm the
    preflight does not interfere with normal execution or history persistence.

### 18.3 Migration acceptance

- Existing templates have no associations and behave as all-customer steps.
- Existing customer steps have `is_eligible = true`.
- Existing statuses, overrides, checklist state, and execution history are
  unchanged.
- Re-running initialization does not fail or duplicate associations/indexes.
- A legacy customer-step table rebuild preserves `is_eligible`.

---

## 19. Rollout and Compatibility

- Old step-creation clients that omit `collectionIds` create unscoped steps.
- Old step-update clients that omit `collectionIds` leave scope untouched.
- Existing releases retain their current all-eligible behavior after migration.
- The extension and agent require no deployment coordination because eligibility
  is enforced by the web application before invoking their existing APIs.
- No live-membership recalculation job is introduced during rollout.
