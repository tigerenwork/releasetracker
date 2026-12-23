'use server';

import { db } from '@/lib/db';
import { 
  releases, 
  stepTemplates, 
  customerSteps, 
  customers,
  releaseCustomers,
  type ReleaseType,
  type ReleaseEnvironmentScope,
  type CustomerEnvironment,
  type Customer,
  type StepTemplate,
} from '@/lib/db/schema';
import { eq, and, desc, inArray } from 'drizzle-orm';
import {
  calculateEligibilityMap,
  eligibilityPairKey,
  replaceTemplateCollectionAssociations,
} from '@/lib/services/step-eligibility';
import { revalidatePath } from 'next/cache';
import {
  customerEnvironmentLabel,
  isEnvironmentAllowed,
  isReleaseEnvironmentScope,
} from '@/lib/services/release-environment';

export type ReleaseInput = {
  name: string;
  type: ReleaseType;
  environmentScope?: ReleaseEnvironmentScope;
  versionNumber?: string;
  releaseDate?: Date;
  description?: string;
};

export async function instantiateTemplatesForCustomers(
  releaseId: number,
  templates: StepTemplate[],
  customerIds: number[]
) {
  const uniqueCustomerIds = Array.from(new Set(customerIds));
  if (templates.length === 0 || uniqueCustomerIds.length === 0) return;

  const eligibility = await calculateEligibilityMap(
    templates.map((template) => template.id),
    uniqueCustomerIds
  );
  const rows = templates.flatMap((template) =>
    uniqueCustomerIds.map((customerId) => ({
      releaseId,
      customerId,
      templateId: template.id,
      name: template.name,
      category: template.category,
      type: template.type,
      content: template.content,
      orderIndex: template.orderIndex,
      status: 'pending' as const,
      isCustom: false,
      isOverridden: false,
      isEligible: eligibility.get(eligibilityPairKey(template.id, customerId)) ?? true,
    }))
  );
  await db.insert(customerSteps).values(rows);
}

function validateReleaseScope(scope: unknown): asserts scope is ReleaseEnvironmentScope {
  if (!isReleaseEnvironmentScope(scope)) {
    throw new Error('Select Test/UAT or Production for the release environment scope.');
  }
}

function validateCustomersForScope(scope: ReleaseEnvironmentScope | null, targetCustomers: Customer[]) {
  if (!scope) return;
  const incompatible = targetCustomers.filter((customer) => !isEnvironmentAllowed(scope, customer.environment));
  if (incompatible.length > 0) {
    const details = incompatible
      .map((customer) => `${customer.name} (${customer.namespace}: ${customerEnvironmentLabel(customer.environment)})`)
      .join(', ');
    throw new Error(`Customers do not match the ${scope === 'production' ? 'Production' : 'Test/UAT'} release scope: ${details}`);
  }
}

function validateRequestedCustomers(requestedIds: number[] | undefined, targetCustomers: Customer[]) {
  if (!requestedIds) return;
  const requested = new Set(requestedIds);
  const loaded = new Set(targetCustomers.map((customer) => customer.id));
  const missing = Array.from(requested).filter((id) => !loaded.has(id));
  if (missing.length > 0) {
    throw new Error(`Some selected customers are missing or inactive: ${missing.join(', ')}`);
  }
}

function validateTemplateBranchMaps(templates: StepTemplate[], scope: ReleaseEnvironmentScope | null) {
  if (!scope) return;
  const required = scope === 'production'
    ? (['production'] as const)
    : (['test', 'uat'] as const);
  for (const template of templates) {
    const branchMap = template.executionConfig?.jenkins?.branchByEnvironment;
    if (template.type !== 'jenkins' || branchMap === undefined) continue;
    const missing = required.filter((environment) => !branchMap[environment]?.trim());
    if (missing.length > 0) {
      throw new Error(`Jenkins step "${template.name}" is missing ${missing.join(' and ').toUpperCase()} environment branch configuration.`);
    }
  }
}

export async function createRelease(data: ReleaseInput) {
  validateReleaseScope(data.environmentScope);
  const [release] = await db.insert(releases).values({
    ...data,
    releaseDate: data.releaseDate || null,
    status: 'draft',
  }).returning();
  revalidatePath('/releases');
  return release;
}

export async function updateRelease(id: number, data: Partial<ReleaseInput>) {
  if (data.environmentScope !== undefined) {
    validateReleaseScope(data.environmentScope);
    const current = await db.query.releases.findFirst({ where: eq(releases.id, id) });
    if (!current) throw new Error('Release not found');
    if (current.environmentScope !== data.environmentScope) {
      const enrolled = await db.query.releaseCustomers.findFirst({
        where: eq(releaseCustomers.releaseId, id),
        columns: { customerId: true },
      });
      if (enrolled) {
        throw new Error('Environment scope cannot change after customers are enrolled. Create a new scoped release instead.');
      }
    }
  }
  const [release] = await db
    .update(releases)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(releases.id, id))
    .returning();
  revalidatePath('/releases');
  revalidatePath(`/releases/${id}`);
  return release;
}

export async function activateRelease(id: number, customerIds?: number[]) {
  const release = await db.query.releases.findFirst({
    where: eq(releases.id, id),
    with: { templates: true },
  });
  
  if (!release) throw new Error('Release not found');
  if (release.status !== 'draft') throw new Error('Release is not in draft status');
  validateTemplateBranchMaps(release.templates, release.environmentScope);
  
  // If customerIds not provided, use all active customers (backward compatible)
  const targetCustomers = customerIds 
    ? await db.query.customers.findMany({
        where: and(
          eq(customers.isActive, true),
          inArray(customers.id, customerIds)
        ),
      })
    : await db.query.customers.findMany({
        where: and(
          eq(customers.isActive, true),
          release.environmentScope
            ? inArray(customers.environment, release.environmentScope === 'production' ? ['production'] : ['test', 'uat'])
            : undefined
        ),
      });

  validateRequestedCustomers(customerIds, targetCustomers);
  validateCustomersForScope(release.environmentScope, targetCustomers);
  
  await instantiateTemplatesForCustomers(
    id,
    release.templates,
    targetCustomers.map((customer) => customer.id)
  );

  // Record enrollment in release_customers join table
  const enrollmentRows = targetCustomers.map(customer => ({
    releaseId: id,
    customerId: customer.id,
    environment: release.environmentScope ? customer.environment as CustomerEnvironment : null,
  }));
  if (enrollmentRows.length > 0) {
    await db.insert(releaseCustomers).values(enrollmentRows).onConflictDoNothing();
  }
  
  await db.update(releases)
    .set({ status: 'active', updatedAt: new Date() })
    .where(eq(releases.id, id));
  
  revalidatePath('/releases');
  revalidatePath(`/releases/${id}`);
}

export async function addCustomersToRelease(releaseId: number, customerIds: number[]) {
  const release = await db.query.releases.findFirst({
    where: eq(releases.id, releaseId),
    with: { templates: true },
  });
  
  if (!release) throw new Error('Release not found');
  if (release.status !== 'active') throw new Error('Release must be active to add customers');
  
  const existingEnrollments = await db.query.releaseCustomers.findMany({
    where: eq(releaseCustomers.releaseId, releaseId),
    columns: { customerId: true },
  });
  const existingCustomerIds = new Set(existingEnrollments.map((row) => row.customerId));
  
  // Filter out customers already in the release
  const newCustomerIds = customerIds.filter(id => !existingCustomerIds.has(id));
  
  if (newCustomerIds.length === 0) {
    throw new Error('All selected customers are already in this release');
  }
  
  // Get the new customers
  const newCustomers = await db.query.customers.findMany({
    where: and(
      eq(customers.isActive, true),
      inArray(customers.id, newCustomerIds)
    ),
  });

  validateRequestedCustomers(newCustomerIds, newCustomers);
  validateCustomersForScope(release.environmentScope, newCustomers);
  
  await instantiateTemplatesForCustomers(
    releaseId,
    release.templates,
    newCustomers.map((customer) => customer.id)
  );

  // Record enrollment in release_customers join table
  const enrollmentRows = newCustomers.map(customer => ({
    releaseId: releaseId,
    customerId: customer.id,
    environment: release.environmentScope ? customer.environment as CustomerEnvironment : null,
  }));
  if (enrollmentRows.length > 0) {
    await db.insert(releaseCustomers).values(enrollmentRows).onConflictDoNothing();
  }
  
  revalidatePath(`/releases/${releaseId}`);
}

export async function archiveRelease(id: number) {
  await db.update(releases)
    .set({ status: 'archived', updatedAt: new Date() })
    .where(eq(releases.id, id));
  revalidatePath('/releases');
  revalidatePath(`/releases/${id}`);
}

// Reactivate is a plain status flip back to 'active' — per-customer steps and
// execution results are preserved by archiving, so nothing needs re-copying.
export async function reactivateRelease(id: number) {
  const release = await db.query.releases.findFirst({
    where: eq(releases.id, id),
  });
  if (!release) throw new Error('Release not found');
  if (release.status !== 'archived') {
    throw new Error('Only archived releases can be reactivated');
  }
  await db.update(releases)
    .set({ status: 'active', updatedAt: new Date() })
    .where(eq(releases.id, id));
  revalidatePath('/releases');
  revalidatePath(`/releases/${id}`);
}

export async function deleteRelease(id: number) {
  await db.delete(releases).where(eq(releases.id, id));
  revalidatePath('/releases');
}

export async function listReleases() {
  return db.query.releases.findMany({
    orderBy: desc(releases.createdAt),
  });
}

export async function getReleaseById(id: number) {
  return db.query.releases.findFirst({
    where: eq(releases.id, id),
    with: {
      templates: {
        orderBy: [stepTemplates.category, stepTemplates.orderIndex],
        with: {
          collectionScopes: {
            with: { collection: true },
          },
        },
      },
    },
  });
}

export async function getActiveReleases() {
  return db.query.releases.findMany({
    where: eq(releases.status, 'active'),
    orderBy: desc(releases.createdAt),
  });
}

export async function getReleaseEnrollments(releaseId: number) {
  return db.query.releaseCustomers.findMany({
    where: eq(releaseCustomers.releaseId, releaseId),
    with: {
      customer: {
        with: { cluster: true },
      },
    },
  });
}

export async function classifyLegacyReleaseEnvironment(
  releaseId: number,
  scope: ReleaseEnvironmentScope
) {
  validateReleaseScope(scope);
  const release = await db.query.releases.findFirst({
    where: eq(releases.id, releaseId),
    with: { enrolledCustomers: { with: { customer: true } } },
  });
  if (!release) throw new Error('Release not found');
  if (release.environmentScope) throw new Error('This release already has an environment scope.');

  const enrolledCustomers = release.enrolledCustomers.map((row) => row.customer);
  validateCustomersForScope(scope, enrolledCustomers);

  for (const enrollment of release.enrolledCustomers) {
    await db.update(releaseCustomers)
      .set({ environment: enrollment.customer.environment as CustomerEnvironment })
      .where(and(
        eq(releaseCustomers.releaseId, releaseId),
        eq(releaseCustomers.customerId, enrollment.customerId)
      ));
  }
  const [updated] = await db.update(releases)
    .set({ environmentScope: scope, updatedAt: new Date() })
    .where(eq(releases.id, releaseId))
    .returning();
  revalidatePath('/releases');
  revalidatePath(`/releases/${releaseId}`);
  return updated;
}

export async function updateReleaseCustomerEnvironment(
  releaseId: number,
  customerId: number,
  environment: CustomerEnvironment
) {
  const release = await db.query.releases.findFirst({ where: eq(releases.id, releaseId) });
  if (!release) throw new Error('Release not found');
  if (!release.environmentScope) throw new Error('Classify the legacy release before changing enrollment environments.');
  if (!isEnvironmentAllowed(release.environmentScope, environment)) {
    throw new Error(`The selected environment is not allowed in this ${release.environmentScope === 'production' ? 'Production' : 'Test/UAT'} release.`);
  }
  const enrollment = await db.query.releaseCustomers.findFirst({
    where: and(eq(releaseCustomers.releaseId, releaseId), eq(releaseCustomers.customerId, customerId)),
  });
  if (!enrollment) throw new Error('Customer is not enrolled in this release');
  if (enrollment.environment === environment) return enrollment;

  const corrections = Array.isArray(release.metadata?.environmentCorrections)
    ? release.metadata.environmentCorrections
    : [];
  const [updated] = await db.update(releaseCustomers)
    .set({ environment })
    .where(and(eq(releaseCustomers.releaseId, releaseId), eq(releaseCustomers.customerId, customerId)))
    .returning();
  await db.update(releases)
    .set({
      metadata: {
        ...release.metadata,
        environmentCorrections: [
          ...corrections,
          { customerId, from: enrollment.environment, to: environment, changedAt: new Date().toISOString() },
        ],
      },
      updatedAt: new Date(),
    })
    .where(eq(releases.id, releaseId));
  revalidatePath(`/releases/${releaseId}`);
  return updated;
}

export async function cloneRelease(
  id: number,
  newName: string,
  environmentScope?: ReleaseEnvironmentScope
) {
  const original = await db.query.releases.findFirst({
    where: eq(releases.id, id),
    with: {
      templates: {
        with: { collectionScopes: true },
      },
    },
  });
  
  if (!original) throw new Error('Release not found');
  const targetScope = environmentScope ?? original.environmentScope;
  validateReleaseScope(targetScope);
  
  // Create new release
  const [newRelease] = await db.insert(releases).values({
    name: newName,
    type: original.type,
    status: 'draft',
    environmentScope: targetScope,
    versionNumber: original.versionNumber,
    description: `Cloned from: ${original.name}\n\n${original.description || ''}`,
  }).returning();
  
  for (const t of original.templates) {
    const [cloned] = await db.insert(stepTemplates).values({
      releaseId: newRelease.id,
      name: t.name,
      category: t.category,
      type: t.type,
      content: t.content,
      orderIndex: t.orderIndex,
      description: t.description,
      executionConfig: t.executionConfig,
    }).returning();
    await replaceTemplateCollectionAssociations(
      cloned.id,
      t.collectionScopes.map((scope) => scope.collectionId)
    );
  }
  
  revalidatePath('/releases');
  return newRelease;
}

export async function getReleaseStats() {
  const allReleases = await db.query.releases.findMany();
  const activeReleases = allReleases.filter(r => r.status === 'active');
  
  // Count total customer steps by status
  const allSteps = (await db.query.customerSteps.findMany()).filter((step) => step.isEligible);
  const pendingSteps = allSteps.filter(s => s.status === 'pending').length;
  const doneSteps = allSteps.filter(s => s.status === 'done').length;
  const skippedSteps = allSteps.filter(s => s.status === 'skipped').length;

  return {
    totalReleases: allReleases.length,
    activeReleases: activeReleases.length,
    pendingSteps,
    doneSteps,
    skippedSteps,
  };
}
