'use server';

import { db } from '@/lib/db';
import { 
  customerSteps,
  customers,
  customerExecutionConfigs,
  releaseCustomers,
  releases,
  stepTemplates,
  stepExecutions,
  type StepCategory, 
  type StepType 
} from '@/lib/db/schema';
import { eq, and, asc, desc, inArray } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { instantiateTemplatesForCustomers } from '@/lib/actions/releases';
import {
  replaceTemplateCollectionAssociations,
  validateCollectionIds,
} from '@/lib/services/step-eligibility';
import { isEnvironmentAllowed } from '@/lib/services/release-environment';
import { resolveJenkinsTarget } from '@/lib/services/jenkins-target';

const templateScopeRelation = {
  with: { collectionScopes: { with: { collection: true } } },
} as const;

async function getStepOrThrow(stepId: number) {
  const step = await db.query.customerSteps.findFirst({
    where: eq(customerSteps.id, stepId),
  });
  if (!step) throw new Error('Step not found');
  return step;
}

async function assertEligibleForNewAction(stepId: number) {
  const step = await getStepOrThrow(stepId);
  if (!step.isEligible) throw new Error('This step is not eligible for the customer in the selected collections.');
  const release = await db.query.releases.findFirst({ where: eq(releases.id, step.releaseId) });
  if (!release) throw new Error('Release not found');
  if (release.environmentScope) {
    const enrollment = await db.query.releaseCustomers.findFirst({
      where: and(
        eq(releaseCustomers.releaseId, step.releaseId),
        eq(releaseCustomers.customerId, step.customerId)
      ),
    });
    if (!enrollment || !isEnvironmentAllowed(release.environmentScope, enrollment.environment)) {
      throw new Error('This customer environment is not valid for the release environment scope.');
    }
  }
  return step;
}

export async function assertCustomerStepEligible(stepId: number) {
  await assertEligibleForNewAction(stepId);
}

export type CustomStepInput = {
  name: string;
  category: StepCategory;
  type: StepType;
  content: string;
  orderIndex: number;
  addToTemplate?: boolean;
  collectionIds?: number[];
};

export async function getCustomerSteps(releaseId: number, customerId: number) {
  return db.query.customerSteps.findMany({
    where: and(
      eq(customerSteps.releaseId, releaseId),
      eq(customerSteps.customerId, customerId)
    ),
    orderBy: [customerSteps.category, asc(customerSteps.orderIndex)],
    with: { template: templateScopeRelation },
  });
}

export async function overrideStepContent(stepId: number, newContent: string) {
  await assertEligibleForNewAction(stepId);
  const [step] = await db
    .update(customerSteps)
    .set({ 
      content: newContent, 
      isOverridden: true,
      checklistState: null,
      updatedAt: new Date()
    })
    .where(eq(customerSteps.id, stepId))
    .returning();
  revalidatePath(`/releases/${step.releaseId}`);
  return step;
}

export async function addCustomStep(
  releaseId: number,
  customerId: number,
  data: CustomStepInput
) {
  const { addToTemplate, collectionIds, ...stepData } = data;

  if (addToTemplate) {
    const normalizedIds = await validateCollectionIds(collectionIds ?? []);
    const [template] = await db.insert(stepTemplates).values({
      ...stepData,
      releaseId,
      description: null,
    }).returning();
    await replaceTemplateCollectionAssociations(template.id, normalizedIds);

    const enrolled = await db.query.releaseCustomers.findMany({
      where: eq(releaseCustomers.releaseId, releaseId),
      columns: { customerId: true },
    });
    await instantiateTemplatesForCustomers(
      releaseId,
      [template],
      enrolled.map((row) => row.customerId)
    );

    const [step] = await db.query.customerSteps.findMany({
      where: and(
        eq(customerSteps.releaseId, releaseId),
        eq(customerSteps.customerId, customerId),
        eq(customerSteps.templateId, template.id)
      ),
    });

    revalidatePath(`/releases/${releaseId}`);
    return step;
  }

  if (collectionIds && collectionIds.length > 0) {
    throw new Error('Collection scope is only available when adding a step to the template');
  }

  const [step] = await db.insert(customerSteps).values({
    ...stepData,
    releaseId,
    customerId,
    templateId: null,
    status: 'pending',
    isCustom: true,
    isOverridden: false,
    isEligible: true,
  }).returning();
  revalidatePath(`/releases/${releaseId}`);
  return step;
}

export async function toggleChecklistItem(stepId: number, index: number, checked: boolean) {
  const step = await assertEligibleForNewAction(stepId);

  const current = new Set(step.checklistState ?? []);
  if (checked) {
    current.add(index);
  } else {
    current.delete(index);
  }
  const checklistState = [...current].sort((a, b) => a - b);

  const [updated] = await db
    .update(customerSteps)
    .set({ checklistState, updatedAt: new Date() })
    .where(eq(customerSteps.id, stepId))
    .returning();
  revalidatePath(`/releases/${step.releaseId}`);
  return updated;
}

export async function markStepDone(stepId: number, notes?: string) {
  const existing = await getStepOrThrow(stepId);
  if (!existing.isEligible && existing.status !== 'running') {
    throw new Error('This step is not eligible for the customer in the selected collections.');
  }
  const [step] = await db
    .update(customerSteps)
    .set({ 
      status: 'done',
      executedAt: new Date(),
      notes: notes || null,
      updatedAt: new Date()
    })
    .where(eq(customerSteps.id, stepId))
    .returning();
  revalidatePath(`/releases/${step.releaseId}`);
  return step;
}

export async function markStepRunning(stepId: number) {
  await assertEligibleForNewAction(stepId);
  const [step] = await db
    .update(customerSteps)
    .set({ 
      status: 'running',
      updatedAt: new Date()
    })
    .where(eq(customerSteps.id, stepId))
    .returning();
  revalidatePath(`/releases/${step.releaseId}`);
  return step;
}

export async function markStepFailed(stepId: number, notes?: string) {
  const existing = await getStepOrThrow(stepId);
  if (!existing.isEligible && existing.status !== 'running') {
    throw new Error('This step is not eligible for the customer in the selected collections.');
  }
  const [step] = await db
    .update(customerSteps)
    .set({ 
      status: 'failed',
      executedAt: new Date(),
      notes: notes || null,
      updatedAt: new Date()
    })
    .where(eq(customerSteps.id, stepId))
    .returning();
  revalidatePath(`/releases/${step.releaseId}`);
  return step;
}

export async function markStepReverted(stepId: number, reason?: string) {
  await assertEligibleForNewAction(stepId);
  const [step] = await db
    .update(customerSteps)
    .set({ 
      status: 'reverted',
      notes: reason || null,
      updatedAt: new Date()
    })
    .where(eq(customerSteps.id, stepId))
    .returning();
  revalidatePath(`/releases/${step.releaseId}`);
  return step;
}

/** Reset a tenant's done (and optionally skipped) steps across deploy + verify so Play can re-run them. */
export async function startOverCustomerSteps(
  releaseId: number,
  customerId: number,
  options?: { includeSkipped?: boolean }
) {
  const includeSkipped = options?.includeSkipped ?? true;

  const steps = await db.query.customerSteps.findMany({
    where: and(
      eq(customerSteps.releaseId, releaseId),
      eq(customerSteps.customerId, customerId),
      eq(customerSteps.isEligible, true)
    ),
  });

  if (steps.some((s) => s.status === 'running')) {
    throw new Error('Cannot start over while a step is still running');
  }

  const resettable = steps.filter(
    (s) => s.status === 'done' || (includeSkipped && s.status === 'skipped')
  );

  if (resettable.length === 0) {
    return { revertedIds: [] as number[], deployCount: 0, verifyCount: 0 };
  }

  const revertedIds = resettable.map((s) => s.id);
  await db
    .update(customerSteps)
    .set({ status: 'reverted', updatedAt: new Date() })
    .where(inArray(customerSteps.id, revertedIds));

  revalidatePath(`/releases/${releaseId}`);

  return {
    revertedIds,
    deployCount: resettable.filter((s) => s.category === 'deploy').length,
    verifyCount: resettable.filter((s) => s.category === 'verify').length,
  };
}

export async function skipStep(stepId: number, reason: string) {
  await assertEligibleForNewAction(stepId);
  const [step] = await db
    .update(customerSteps)
    .set({ 
      status: 'skipped',
      skipReason: reason,
      updatedAt: new Date()
    })
    .where(eq(customerSteps.id, stepId))
    .returning();
  revalidatePath(`/releases/${step.releaseId}`);
  return step;
}

export async function bulkMarkDone(stepIds: number[]) {
  for (const id of stepIds) {
    await markStepDone(id);
  }
}

export async function resetToTemplate(stepId: number) {
  await assertEligibleForNewAction(stepId);
  const step = await db.query.customerSteps.findFirst({
    where: eq(customerSteps.id, stepId),
    with: { template: templateScopeRelation },
  });
  
  if (!step?.template) throw new Error('No template found');
  
  const [updated] = await db
    .update(customerSteps)
    .set({ 
      content: step.template.content,
      name: step.template.name,
      isOverridden: false,
      checklistState: null,
      updatedAt: new Date()
    })
    .where(eq(customerSteps.id, stepId))
    .returning();
  revalidatePath(`/releases/${step.releaseId}`);
  return updated;
}

export async function deleteCustomStep(stepId: number) {
  const step = await db.query.customerSteps.findFirst({
    where: eq(customerSteps.id, stepId),
  });
  
  if (!step) return;
  if (!step.isCustom) throw new Error('Cannot delete non-custom steps');
  
  await db.delete(customerSteps).where(eq(customerSteps.id, stepId));
  revalidatePath(`/releases/${step.releaseId}`);
}

export async function editCustomStep(
  stepId: number,
  data: Partial<Omit<CustomStepInput, 'addToTemplate'>>
) {
  const step = await db.query.customerSteps.findFirst({
    where: eq(customerSteps.id, stepId),
  });
  
  if (!step) throw new Error('Step not found');
  if (!step.isCustom) throw new Error('Cannot edit non-custom steps directly; use override instead');
  
  const [updated] = await db
    .update(customerSteps)
    // Content edits can re-order checklist items — drop their checked state
    .set({ ...data, ...(data.content !== undefined ? { checklistState: null } : {}), updatedAt: new Date() })
    .where(eq(customerSteps.id, stepId))
    .returning();
  
  revalidatePath(`/releases/${step.releaseId}`);
  return updated;
}

export async function getStepWithDetails(stepId: number) {
  return db.query.customerSteps.findFirst({
    where: eq(customerSteps.id, stepId),
    with: {
      customer: {
        with: { cluster: true },
      },
      template: templateScopeRelation,
    },
  });
}

export async function getReleaseStepsGroupedByCluster(releaseId: number) {
  const [steps, release, enrollments, executionConfigs, jenkinsExecutions] = await Promise.all([
    db.query.customerSteps.findMany({
      where: eq(customerSteps.releaseId, releaseId),
      with: {
        customer: {
          with: { cluster: true },
        },
        template: templateScopeRelation,
      },
      orderBy: [customerSteps.category, asc(customerSteps.orderIndex)],
    }),
    db.query.releases.findFirst({ where: eq(releases.id, releaseId) }),
    db.query.releaseCustomers.findMany({ where: eq(releaseCustomers.releaseId, releaseId) }),
    db.query.customerExecutionConfigs.findMany(),
    db.query.stepExecutions.findMany({
      where: and(eq(stepExecutions.releaseId, releaseId), eq(stepExecutions.type, 'jenkins')),
      orderBy: desc(stepExecutions.createdAt),
    }),
  ]);

  const enrollmentByCustomer = new Map(enrollments.map((row) => [row.customerId, row.environment]));
  const configByCustomer = new Map(executionConfigs.map((row) => [row.customerId, row]));
  const lastDeployByStep = new Map<number, { service?: string; branch?: string }>();
  for (const execution of jenkinsExecutions) {
    if (lastDeployByStep.has(execution.stepId)) continue;
    const request = (execution.request ?? {}) as { service?: string; branch?: string };
    lastDeployByStep.set(execution.stepId, { service: request.service, branch: request.branch });
  }

  // Group by cluster
  const grouped = steps.reduce((acc, step) => {
    const enrollmentEnvironment = enrollmentByCustomer.get(step.customerId) ?? null;
    const executionConfig = configByCustomer.get(step.customerId);
    let jenkinsPreview: { branch: string; source: string; error?: string } | undefined;
    if (step.type === 'jenkins') {
      try {
        const resolved = resolveJenkinsTarget({
          releaseScope: release?.environmentScope ?? null,
          environment: enrollmentEnvironment,
          jenkinsConfig: step.template?.executionConfig?.jenkins,
          customerOverride: executionConfig?.stepOverrides?.[String(step.templateId ?? step.id)],
          lastDeployment: lastDeployByStep.get(step.id),
          servicePodMap: executionConfig?.jenkinsConfig?.servicePodMap,
        });
        jenkinsPreview = { branch: resolved.branch, source: resolved.source };
      } catch (error) {
        jenkinsPreview = {
          branch: '',
          source: 'none',
          error: error instanceof Error ? error.message : 'Failed to resolve Jenkins branch',
        };
      }
    }
    const matrixStep = { ...step, enrollmentEnvironment, jenkinsPreview };
    const clusterId = step.customer.cluster?.id || 0;
    
    if (!acc[clusterId]) {
      acc[clusterId] = {
        cluster: step.customer.cluster,
        customers: {},
      };
    }
    
    const customerId = step.customer.id;
    if (!acc[clusterId].customers[customerId]) {
      acc[clusterId].customers[customerId] = {
        customer: step.customer,
        enrollmentEnvironment,
        steps: [],
      };
    }
    
    acc[clusterId].customers[customerId].steps.push(matrixStep);
    return acc;
  }, {} as Record<number, {
    cluster: typeof steps[0]['customer']['cluster'];
    customers: Record<number, {
      customer: typeof steps[0]['customer'];
      enrollmentEnvironment: (typeof enrollments)[number]['environment'];
      steps: typeof steps;
    }>;
  }>);

  return grouped;
}

export async function getReleaseStepsByCustomer(releaseId: number) {
  const steps = await db.query.customerSteps.findMany({
    where: eq(customerSteps.releaseId, releaseId),
    with: {
      customer: {
        with: { cluster: true },
      },
      template: templateScopeRelation,
    },
    orderBy: [customerSteps.category, asc(customerSteps.orderIndex)],
  });

  const grouped = steps.reduce((acc, step) => {
    const customerId = step.customer.id;
    if (!acc[customerId]) {
      acc[customerId] = {
        customer: step.customer,
        steps: [],
      };
    }
    acc[customerId].steps.push(step);
    return acc;
  }, {} as Record<number, {
    customer: typeof steps[0]['customer'];
    steps: typeof steps;
  }>);

  return grouped;
}

export async function getStepStats(releaseId: number) {
  const allSteps = await db.query.customerSteps.findMany({
    where: and(
      eq(customerSteps.releaseId, releaseId),
      eq(customerSteps.isEligible, true)
    ),
  });

  const total = allSteps.length;
  const done = allSteps.filter(s => s.status === 'done').length;
  const skipped = allSteps.filter(s => s.status === 'skipped').length;
  const pending = allSteps.filter(s => s.status === 'pending').length;
  const reverted = allSteps.filter(s => s.status === 'reverted').length;

  return {
    total,
    done,
    skipped,
    pending,
    reverted,
    percentage: total > 0 ? Math.round(((done + skipped) / total) * 100) : 0,
  };
}

// Everything the auto-runner needs for one customer, in a single fetch:
// the customer (with cluster for kubeContext), ordered steps (deploy before
// verify, each with its template's executionConfig), and the per-customer
// execution config (SQL defaults, jenkins mapping, step target overrides).
export async function getCustomerRunPlan(releaseId: number, customerId: number) {
  const [release, customer, enrollment] = await Promise.all([
    db.query.releases.findFirst({ where: eq(releases.id, releaseId) }),
    db.query.customers.findFirst({
      where: eq(customers.id, customerId),
      with: { cluster: true },
    }),
    db.query.releaseCustomers.findFirst({
      where: and(eq(releaseCustomers.releaseId, releaseId), eq(releaseCustomers.customerId, customerId)),
    }),
  ]);
  if (!release) throw new Error('Release not found');
  if (!customer) throw new Error('Customer not found');
  if (release.environmentScope && (!enrollment || !isEnvironmentAllowed(release.environmentScope, enrollment.environment))) {
    throw new Error('This customer environment is not valid for the release environment scope.');
  }

  const steps = await db.query.customerSteps.findMany({
    where: and(
      eq(customerSteps.releaseId, releaseId),
      eq(customerSteps.customerId, customerId),
      eq(customerSteps.isEligible, true)
    ),
    orderBy: [customerSteps.category, asc(customerSteps.orderIndex)],
    with: { template: templateScopeRelation },
  });

  const executionConfig = await db.query.customerExecutionConfigs.findFirst({
    where: eq(customerExecutionConfigs.customerId, customerId),
  });

  return {
    customer,
    steps,
    executionConfig: executionConfig ?? null,
    releaseEnvironmentScope: release.environmentScope,
    enrollmentEnvironment: enrollment?.environment ?? null,
  };
}
