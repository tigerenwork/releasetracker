import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import {
  collectionCustomers,
  customerCollections,
  customerSteps,
  stepTemplateCollections,
} from '@/lib/db/schema';

export interface EligibilityContext {
  scopes: Map<number, Set<number>>;
  activeCollectionIds: Set<number>;
  memberships: Set<string>;
}

export function eligibilityPairKey(templateId: number, customerId: number): string {
  return `${templateId}:${customerId}`;
}

function membershipKey(collectionId: number, customerId: number): string {
  return `${collectionId}:${customerId}`;
}

export function calculateIsEligible(
  templateId: number,
  customerId: number,
  context: EligibilityContext
): boolean {
  const scopeIds = context.scopes.get(templateId);
  if (!scopeIds || scopeIds.size === 0) return true;

  for (const collectionId of scopeIds) {
    if (
      context.activeCollectionIds.has(collectionId) &&
      context.memberships.has(membershipKey(collectionId, customerId))
    ) {
      return true;
    }
  }
  return false;
}

export async function validateCollectionIds(collectionIds?: number[]): Promise<number[]> {
  if (collectionIds === undefined) return [];
  if (!Array.isArray(collectionIds)) throw new Error('collectionIds must be an array');

  const unique = Array.from(new Set(collectionIds));
  if (unique.some((id) => !Number.isInteger(id) || id <= 0)) {
    throw new Error('collectionIds must contain positive integers');
  }
  if (unique.length === 0) return [];

  const active = await db.query.customerCollections.findMany({
    where: and(
      inArray(customerCollections.id, unique),
      eq(customerCollections.isActive, true)
    ),
    columns: { id: true },
  });
  const activeIds = new Set(active.map((c) => c.id));
  if (activeIds.size !== unique.length) {
    throw new Error('One or more selected collections do not exist or are inactive');
  }
  return unique.sort((a, b) => a - b);
}

export async function replaceTemplateCollectionAssociations(
  templateId: number,
  collectionIds: number[]
): Promise<void> {
  await db.delete(stepTemplateCollections).where(eq(stepTemplateCollections.templateId, templateId));
  if (collectionIds.length > 0) {
    await db.insert(stepTemplateCollections).values(
      collectionIds.map((collectionId) => ({ templateId, collectionId }))
    );
  }
}

export async function loadEligibilityContext(input: {
  templateIds: number[];
  customerIds: number[];
}): Promise<EligibilityContext> {
  const templateIds = Array.from(new Set(input.templateIds));
  const customerIds = Array.from(new Set(input.customerIds));
  const scopes = new Map<number, Set<number>>();
  const activeCollectionIds = new Set<number>();
  const memberships = new Set<string>();

  if (templateIds.length === 0) return { scopes, activeCollectionIds, memberships };

  const associations = await db.query.stepTemplateCollections.findMany({
    where: inArray(stepTemplateCollections.templateId, templateIds),
  });
  const referencedCollectionIds = new Set<number>();
  for (const row of associations) {
    let ids = scopes.get(row.templateId);
    if (!ids) {
      ids = new Set();
      scopes.set(row.templateId, ids);
    }
    ids.add(row.collectionId);
    referencedCollectionIds.add(row.collectionId);
  }

  const collectionIds = Array.from(referencedCollectionIds);
  if (collectionIds.length > 0) {
    const activeCollections = await db.query.customerCollections.findMany({
      where: and(
        inArray(customerCollections.id, collectionIds),
        eq(customerCollections.isActive, true)
      ),
      columns: { id: true },
    });
    for (const collection of activeCollections) activeCollectionIds.add(collection.id);
  }

  if (activeCollectionIds.size > 0 && customerIds.length > 0) {
    const rows = await db.query.collectionCustomers.findMany({
      where: and(
        inArray(collectionCustomers.collectionId, Array.from(activeCollectionIds)),
        inArray(collectionCustomers.customerId, customerIds)
      ),
      columns: { collectionId: true, customerId: true },
    });
    for (const row of rows) memberships.add(membershipKey(row.collectionId, row.customerId));
  }

  return { scopes, activeCollectionIds, memberships };
}

export async function calculateEligibilityMap(
  templateIds: number[],
  customerIds: number[]
): Promise<Map<string, boolean>> {
  const context = await loadEligibilityContext({ templateIds, customerIds });
  const result = new Map<string, boolean>();
  for (const templateId of templateIds) {
    for (const customerId of customerIds) {
      result.set(
        eligibilityPairKey(templateId, customerId),
        calculateIsEligible(templateId, customerId, context)
      );
    }
  }
  return result;
}

export async function recalculateTemplateEligibility(
  templateId: number
): Promise<{ eligible: number; ineligible: number }> {
  const rows = await db.query.customerSteps.findMany({
    where: eq(customerSteps.templateId, templateId),
    columns: { id: true, customerId: true, isEligible: true },
  });
  if (rows.length === 0) return { eligible: 0, ineligible: 0 };

  const context = await loadEligibilityContext({
    templateIds: [templateId],
    customerIds: rows.map((row) => row.customerId),
  });

  let eligible = 0;
  let ineligible = 0;
  for (const row of rows) {
    const next = calculateIsEligible(templateId, row.customerId, context);
    if (next) eligible++;
    else ineligible++;
    if (row.isEligible !== next) {
      await db.update(customerSteps)
        .set({ isEligible: next, updatedAt: new Date() })
        .where(eq(customerSteps.id, row.id));
    }
  }

  return { eligible, ineligible };
}
