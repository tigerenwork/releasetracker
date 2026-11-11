'use client';

import { useMemo, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { RUN_CUSTOMER_EVENT } from '@/components/releases/auto-run-controls';
import { startOverCustomerSteps } from '@/lib/actions/customer-steps';

/** Both Deploy and Verify matrices listen so a tenant start-over updates the whole page. */
export const CUSTOMER_STEPS_PATCHED_EVENT = 'rt-customer-steps-patched';

type CustomerStepLike = {
  id: number;
  status: string;
  category: 'deploy' | 'verify' | string;
};

interface StartOverCustomerButtonProps {
  releaseId: number;
  customerId: number;
  customerName: string;
  steps: CustomerStepLike[];
  onComplete: () => void;
}

export function StartOverCustomerButton({
  releaseId,
  customerId,
  customerName,
  steps,
  onComplete,
}: StartOverCustomerButtonProps) {
  const [open, setOpen] = useState(false);
  const [includeSkipped, setIncludeSkipped] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasRunning = steps.some((s) => s.status === 'running');
  const doneDeploy = steps.filter((s) => s.category === 'deploy' && s.status === 'done').length;
  const doneVerify = steps.filter((s) => s.category === 'verify' && s.status === 'done').length;
  const skippedDeploy = steps.filter((s) => s.category === 'deploy' && s.status === 'skipped').length;
  const skippedVerify = steps.filter((s) => s.category === 'verify' && s.status === 'skipped').length;
  const skippedTotal = skippedDeploy + skippedVerify;

  const preview = useMemo(() => {
    const deploy = doneDeploy + (includeSkipped ? skippedDeploy : 0);
    const verify = doneVerify + (includeSkipped ? skippedVerify : 0);
    return { deploy, verify, total: deploy + verify };
  }, [doneDeploy, doneVerify, includeSkipped, skippedDeploy, skippedVerify]);

  const canStartOver = !hasRunning && (doneDeploy + doneVerify + skippedTotal) > 0;

  const handleConfirm = async (andRun: boolean) => {
    if (preview.total === 0 || isSubmitting) return;
    setIsSubmitting(true);
    setError(null);
    try {
      const result = await startOverCustomerSteps(releaseId, customerId, { includeSkipped });
      if (result.revertedIds.length > 0) {
        window.dispatchEvent(
          new CustomEvent(CUSTOMER_STEPS_PATCHED_EVENT, {
            detail: { stepIds: result.revertedIds, patch: { status: 'reverted' } },
          })
        );
      }
      setOpen(false);
      onComplete();
      if (andRun) {
        window.dispatchEvent(
          new CustomEvent(RUN_CUSTOMER_EVENT, {
            detail: { customerId },
          })
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start over');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        className="h-7 w-7"
        title={
          hasRunning
            ? 'Wait for the current run to finish'
            : canStartOver
            ? `Start over for ${customerName} (reset deploy + verify)`
            : 'Nothing to reset for this tenant'
        }
        disabled={!canStartOver}
        onClick={(e) => {
          e.stopPropagation();
          setIncludeSkipped(true);
          setError(null);
          setOpen(true);
        }}
      >
        <RotateCcw className="w-3.5 h-3.5" />
      </Button>

      <AlertDialog open={open} onOpenChange={(next) => !isSubmitting && setOpen(next)}>
        <AlertDialogContent onClick={(e) => e.stopPropagation()}>
          <AlertDialogHeader>
            <AlertDialogTitle>Start over for {customerName}?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-sm text-muted-foreground">
                <p>
                  This resets completed steps for this tenant across{' '}
                  <span className="font-medium text-foreground">deploy and verify</span> so Play can
                  run them again. Step notes are kept. This does not redeploy by itself.
                </p>
                <p>
                  Will reset{' '}
                  <span className="font-medium text-foreground">{preview.deploy} deploy</span>
                  {' + '}
                  <span className="font-medium text-foreground">{preview.verify} verify</span>
                  {' '}
                  step{preview.total === 1 ? '' : 's'}.
                </p>
                {skippedTotal > 0 && (
                  <div className="flex items-center gap-2 pt-1">
                    <Checkbox
                      id={`start-over-skipped-${customerId}`}
                      checked={includeSkipped}
                      onCheckedChange={(checked) => setIncludeSkipped(checked === true)}
                      disabled={isSubmitting}
                    />
                    <Label
                      htmlFor={`start-over-skipped-${customerId}`}
                      className="text-sm font-normal cursor-pointer"
                    >
                      Also reset {skippedTotal} skipped step{skippedTotal === 1 ? '' : 's'}
                    </Label>
                  </div>
                )}
                {error && <p className="text-sm text-red-600">{error}</p>}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="sm:justify-between gap-2">
            <AlertDialogCancel disabled={isSubmitting}>Cancel</AlertDialogCancel>
            <div className="flex flex-col-reverse sm:flex-row gap-2">
              <Button
                variant="outline"
                disabled={isSubmitting || preview.total === 0}
                onClick={() => handleConfirm(false)}
              >
                {isSubmitting ? 'Starting over…' : 'Start over'}
              </Button>
              <AlertDialogAction
                disabled={isSubmitting || preview.total === 0}
                onClick={(e) => {
                  e.preventDefault();
                  void handleConfirm(true);
                }}
              >
                {isSubmitting ? 'Starting over…' : 'Start over & run'}
              </AlertDialogAction>
            </div>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
