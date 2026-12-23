'use client';

import { useState, useMemo } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  CustomerMultiPicker,
  type CustomerWithCluster,
  type CollectionOption,
} from '@/components/customers/customer-multi-picker';
import type { ReleaseEnvironmentScope } from '@/lib/db/schema';
import { isEnvironmentAllowed } from '@/lib/services/release-environment';

interface ActivateReleaseDialogProps {
  releaseId: number;
  releaseName: string;
  customers: CustomerWithCluster[];
  collections?: CollectionOption[];
  environmentScope?: ReleaseEnvironmentScope | null;
  isOpen: boolean;
  onClose: () => void;
  onActivate: (customerIds: number[]) => Promise<void>;
}

export function ActivateReleaseDialog({
  releaseName,
  customers,
  collections,
  environmentScope,
  isOpen,
  onClose,
  onActivate
}: ActivateReleaseDialogProps) {
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Initialize all customers as selected when dialog opens
  useMemo(() => {
    if (isOpen) {
      setError(null);
      setSelectedIds(new Set(customers
        .filter((customer) => !environmentScope || isEnvironmentAllowed(environmentScope, customer.environment))
        .map(c => c.id)));
    }
  }, [isOpen, customers, environmentScope]);

  const handleActivate = async () => {
    if (selectedIds.size === 0) return;
    if (environmentScope === 'production' && !confirm(`Activate this Production release with ${selectedIds.size} production customers? Verify the selected customer list before continuing.`)) return;

    setIsLoading(true);
    try {
      await onActivate(Array.from(selectedIds));
      onClose();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Failed to activate release');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[80vh] flex flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>Activate Release: {releaseName}</DialogTitle>
        </DialogHeader>

        <CustomerMultiPicker
          customers={customers}
          selectedIds={selectedIds}
          onChange={setSelectedIds}
          collections={collections}
          environmentScope={environmentScope}
        />
        {error && <p className="text-sm text-red-600">{error}</p>}

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isLoading}>
            Cancel
          </Button>
          <Button
            onClick={handleActivate}
            disabled={selectedIds.size === 0 || isLoading}
          >
            {isLoading ? 'Activating...' : `Activate (${selectedIds.size})`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
