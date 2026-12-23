'use server';

import { db } from '@/lib/db';
import { 
  releases, 
  stepTemplates, 
  customerSteps, 
  customers,
  releaseCustomers,
  type ReleaseType,
  type ReleaseStatus,
  type StepTemplate,
} from '@/lib/db/schema';
import { eq, and, desc, inArray } from 'drizzle-orm';
import {
  calculateEligibilityMap,
  eligibilityPairKey,
  replaceTemplateCollectionAssociations,
} from '@/lib/services/step-eligibility';
import { revalidatePath } from 'next/cache';

export type ReleaseInput = {
  name: string;
  type: ReleaseType;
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

export async function createRelease(data: ReleaseInput) {
  const [release] = await db.insert(releases).values({
    ...data,
    releaseDate: data.releaseDate || null,
    status: 'draft',
  }).returning();
  revalidatePath('/releases');
  return release;
}

export async function updateRelease(id: number, data: Partial<ReleaseInput>) {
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
  
  // If customerIds not provided, use all active customers (backward compatible)
  const targetCustomers = customerIds 
    ? await db.query.customers.findMany({
        where: and(
          eq(customers.isActive, true),
          inArray(customers.id, customerIds)
        ),
      })
    : await db.query.customers.findMany({
        where: eq(customers.isActive, true),
      });
  
  await instantiateTemplatesForCustomers(
    id,
    release.templates,
    targetCustomers.map((customer) => customer.id)
  );

  // Record enrollment in release_customers join table
  const enrollmentRows = targetCustomers.map(customer => ({
    releaseId: id,
    customerId: customer.id,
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
  
  await instantiateTemplatesForCustomers(
    releaseId,
    release.templates,
    newCustomers.map((customer) => customer.id)
  );

  // Record enrollment in release_customers join table
  const enrollmentRows = newCustomers.map(customer => ({
    releaseId: releaseId,
    customerId: customer.id,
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

export async function cloneRelease(id: number, newName: string) {
  const original = await db.query.releases.findFirst({
    where: eq(releases.id, id),
    with: {
      templates: {
        with: { collectionScopes: true },
      },
    },
  });
  
  if (!original) throw new Error('Release not found');
  
  // Create new release
  const [newRelease] = await db.insert(releases).values({
    name: newName,
    type: original.type,
    status: 'draft',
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
