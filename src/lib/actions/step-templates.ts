'use server';

import { db } from '@/lib/db';
import { stepTemplates, customerSteps, releases, releaseCustomers, type StepCategory, type StepType, type StepExecutionConfig } from '@/lib/db/schema';
import { eq, and } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { instantiateTemplatesForCustomers } from '@/lib/actions/releases';
import {
  recalculateTemplateEligibility,
  replaceTemplateCollectionAssociations,
  validateCollectionIds,
} from '@/lib/services/step-eligibility';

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

export async function addStepTemplate(data: StepTemplateInput) {
  const collectionIds = await validateCollectionIds(data.collectionIds ?? []);
  const templateData = { ...data };
  delete templateData.collectionIds;
  const [template] = await db.insert(stepTemplates).values(templateData).returning();
  await replaceTemplateCollectionAssociations(template.id, collectionIds);

  // If the release is active, propagate new step to all enrolled customers
  const release = await db.query.releases.findFirst({
    where: eq(releases.id, data.releaseId),
    columns: { status: true },
  });

  if (release?.status === 'active') {
    const enrolled = await db.query.releaseCustomers.findMany({
      where: eq(releaseCustomers.releaseId, data.releaseId),
    });

    await instantiateTemplatesForCustomers(
      data.releaseId,
      [template],
      enrolled.map((row) => row.customerId)
    );
  }

  revalidatePath(`/releases/${data.releaseId}/steps`);
  revalidatePath(`/releases/${data.releaseId}`);
  return template;
}

export async function updateStepTemplate(id: number, data: Partial<StepTemplateInput>) {
  const template = await db.query.stepTemplates.findFirst({
    where: eq(stepTemplates.id, id),
  });
  
  if (!template) throw new Error('Step template not found');
  
  const normalizedCollectionIds = data.collectionIds === undefined
    ? undefined
    : await validateCollectionIds(data.collectionIds);
  const templateData = { ...data };
  delete templateData.collectionIds;
  const [updated] = Object.keys(templateData).length > 0
    ? await db
        .update(stepTemplates)
        .set(templateData)
        .where(eq(stepTemplates.id, id))
        .returning()
    : [template];

  let scopeSummary: { eligible: number; ineligible: number } | null = null;
  if (normalizedCollectionIds !== undefined) {
    await replaceTemplateCollectionAssociations(id, normalizedCollectionIds);
    scopeSummary = await recalculateTemplateEligibility(id);
  }
  
  // Update pending customer steps
  if (data.content) {
    await db.update(customerSteps)
      .set({ content: data.content })
      .where(and(
        eq(customerSteps.templateId, id),
        eq(customerSteps.status, 'pending'),
        eq(customerSteps.isOverridden, false)
      ));
  }
  
  if (data.name) {
    await db.update(customerSteps)
      .set({ name: data.name })
      .where(and(
        eq(customerSteps.templateId, id),
        eq(customerSteps.status, 'pending'),
        eq(customerSteps.isOverridden, false)
      ));
  }
  
  revalidatePath(`/releases/${template.releaseId}/steps`);
  revalidatePath(`/releases/${template.releaseId}`);
  return { ...updated, scopeSummary };
}

export async function deleteStepTemplate(id: number) {
  const template = await db.query.stepTemplates.findFirst({
    where: eq(stepTemplates.id, id),
  });
  
  if (!template) return;
  
  // Delete associated customer steps that haven't been executed
  await db.delete(customerSteps)
    .where(and(
      eq(customerSteps.templateId, id),
      eq(customerSteps.status, 'pending')
    ));
  
  await db.delete(stepTemplates).where(eq(stepTemplates.id, id));
  revalidatePath(`/releases/${template.releaseId}/steps`);
  revalidatePath(`/releases/${template.releaseId}`);
}

export async function reorderSteps(
  releaseId: number, 
  category: StepCategory,
  orderedIds: number[]
) {
  // Two-phase update to avoid unique constraint violations
  // Phase 1: Move all steps to temporary high values (offset by 10000)
  for (let i = 0; i < orderedIds.length; i++) {
    await db.update(stepTemplates)
      .set({ orderIndex: i + 10000 })
      .where(eq(stepTemplates.id, orderedIds[i]));
    
    // Also update customer steps
    await db.update(customerSteps)
      .set({ orderIndex: i + 10000 })
      .where(and(
        eq(customerSteps.templateId, orderedIds[i]),
        eq(customerSteps.category, category)
      ));
  }
  
  // Phase 2: Move to final positions
  for (let i = 0; i < orderedIds.length; i++) {
    await db.update(stepTemplates)
      .set({ orderIndex: i })
      .where(eq(stepTemplates.id, orderedIds[i]));
    
    // Also update customer steps
    await db.update(customerSteps)
      .set({ orderIndex: i })
      .where(and(
        eq(customerSteps.templateId, orderedIds[i]),
        eq(customerSteps.category, category)
      ));
  }
  
  revalidatePath(`/releases/${releaseId}/steps`);
  revalidatePath(`/releases/${releaseId}`);
}

export async function getStepTemplatesByRelease(releaseId: number) {
  return db.query.stepTemplates.findMany({
    where: eq(stepTemplates.releaseId, releaseId),
    orderBy: [stepTemplates.category, stepTemplates.orderIndex],
    with: { collectionScopes: { with: { collection: true } } },
  });
}

export async function getStepTemplatesByCategory(releaseId: number, category: StepCategory) {
  return db.query.stepTemplates.findMany({
    where: and(
      eq(stepTemplates.releaseId, releaseId),
      eq(stepTemplates.category, category)
    ),
    orderBy: stepTemplates.orderIndex,
  });
}

export async function getNextOrderIndex(releaseId: number, category: StepCategory) {
  const templates = await db.query.stepTemplates.findMany({
    where: and(
      eq(stepTemplates.releaseId, releaseId),
      eq(stepTemplates.category, category)
    ),
  });
  
  const maxOrder = templates.length > 0 
    ? Math.max(...templates.map(t => t.orderIndex))
    : -1;
  
  return maxOrder + 1;
}
