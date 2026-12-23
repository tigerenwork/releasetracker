'use client';

import { useState } from 'react';
import { Play, Archive, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ActivateReleaseDialog } from './activate-release-dialog';
import { AddCustomerDialog } from './add-customer-dialog';
import { activateRelease, addCustomersToRelease, classifyLegacyReleaseEnvironment } from '@/lib/actions/releases';
import type { CollectionOption, CustomerWithCluster } from '@/components/customers/customer-multi-picker';
import type { ReleaseEnvironmentScope } from '@/lib/db/schema';
import { useRouter } from 'next/navigation';

interface ReleaseActionsProps {
  releaseId: number;
  releaseName: string;
  releaseStatus: string;
  environmentScope?: ReleaseEnvironmentScope | null;
  allCustomers: CustomerWithCluster[];
  collections?: CollectionOption[];
  // Customers already in the release (for active releases)
  existingCustomerIds?: number[];
}

export function ReleaseActions({ 
  releaseId, 
  releaseName,
  releaseStatus,
  environmentScope,
  allCustomers,
  collections,
  existingCustomerIds = []
}: ReleaseActionsProps) {
  const router = useRouter();
  const [isActivateDialogOpen, setIsActivateDialogOpen] = useState(false);
  const [isAddCustomerDialogOpen, setIsAddCustomerDialogOpen] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const [isReactivating, setIsReactivating] = useState(false);
  const [classificationScope, setClassificationScope] = useState<ReleaseEnvironmentScope>('test_uat');
  const [isClassifying, setIsClassifying] = useState(false);

  const handleActivate = async (customerIds: number[]) => {
    await activateRelease(releaseId, customerIds);
    router.refresh();
  };

  const handleArchive = async () => {
    if (!confirm('Are you sure you want to archive this release?')) return;
    
    setIsArchiving(true);
    try {
      const { archiveRelease } = await import('@/lib/actions/releases');
      await archiveRelease(releaseId);
      router.refresh();
    } catch (error) {
      console.error('Failed to archive release:', error);
    } finally {
      setIsArchiving(false);
    }
  };

  const handleReactivate = async () => {
    if (!confirm('Reactivate this release? Its steps and deploy status will become editable again.')) return;

    setIsReactivating(true);
    try {
      const { reactivateRelease } = await import('@/lib/actions/releases');
      await reactivateRelease(releaseId);
      router.refresh();
    } catch (error) {
      console.error('Failed to reactivate release:', error);
    } finally {
      setIsReactivating(false);
    }
  };

  const handleAddCustomers = async (customerIds: number[]) => {
    await addCustomersToRelease(releaseId, customerIds);
    router.refresh();
  };

  const handleClassify = async () => {
    if (!confirm(`Classify this legacy release as ${classificationScope === 'production' ? 'Production' : 'Test/UAT'} and snapshot every enrolled customer's environment?`)) return;
    setIsClassifying(true);
    try {
      await classifyLegacyReleaseEnvironment(releaseId, classificationScope);
      router.refresh();
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Failed to classify release');
    } finally {
      setIsClassifying(false);
    }
  };

  const classificationControls = !environmentScope ? (
    <div className="flex items-center gap-1">
      <select
        aria-label="Legacy release environment scope"
        className="h-8 rounded-md border bg-white px-2 text-sm"
        value={classificationScope}
        onChange={(event) => setClassificationScope(event.target.value as ReleaseEnvironmentScope)}
      >
        <option value="test_uat">Test/UAT</option>
        <option value="production">Production</option>
      </select>
      <Button variant="outline" size="sm" onClick={handleClassify} disabled={isClassifying}>
        {isClassifying ? 'Classifying...' : 'Classify Legacy'}
      </Button>
    </div>
  ) : null;

  // Calculate available customers (not already in release)
  const availableCustomers = allCustomers.filter(
    c => !existingCustomerIds.includes(c.id)
  );

  if (releaseStatus === 'draft') {
    return (
      <>
        {classificationControls}
        <Button size="sm" onClick={() => setIsActivateDialogOpen(true)}>
          <Play className="w-4 h-4 mr-2" />
          Activate
        </Button>

        <ActivateReleaseDialog
          releaseId={releaseId}
          releaseName={releaseName}
          customers={allCustomers}
          collections={collections}
          environmentScope={environmentScope}
          isOpen={isActivateDialogOpen}
          onClose={() => setIsActivateDialogOpen(false)}
          onActivate={handleActivate}
        />
      </>
    );
  }

  if (releaseStatus === 'active') {
    return (
      <>
        {classificationControls}
        <Button 
          variant="outline" 
          size="sm" 
          onClick={handleArchive}
          disabled={isArchiving}
        >
          <Archive className="w-4 h-4 mr-2" />
          {isArchiving ? 'Archiving...' : 'Archive'}
        </Button>

        {availableCustomers.length > 0 && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setIsAddCustomerDialogOpen(true)}
          >
            + Add Customer
          </Button>
        )}

        <AddCustomerDialog
          releaseId={releaseId}
          releaseName={releaseName}
          availableCustomers={availableCustomers}
          collections={collections}
          environmentScope={environmentScope}
          isOpen={isAddCustomerDialogOpen}
          onClose={() => setIsAddCustomerDialogOpen(false)}
          onAdd={handleAddCustomers}
        />
      </>
    );
  }

  if (releaseStatus === 'archived') {
    return (
      <>
        {classificationControls}
        <Button
          variant="outline"
          size="sm"
          onClick={handleReactivate}
          disabled={isReactivating}
        >
          <RotateCcw className="w-4 h-4 mr-2" />
          {isReactivating ? 'Reactivating...' : 'Reactivate'}
        </Button>
      </>
    );
  }

  return null;
}
