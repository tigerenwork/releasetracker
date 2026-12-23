'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle, Circle, SkipForward, RotateCcw, FileText, Loader2, XCircle, Play, MinusCircle } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { StepDetailPanel } from '@/components/steps/step-detail-panel';
import { AddCustomStepDialog } from '@/components/steps/add-custom-step-dialog';
import type { ScopeCollectionOption } from '@/components/steps/collection-scope-select';
import { RUN_CUSTOMER_EVENT } from '@/components/releases/auto-run-controls';
import {
  CUSTOMER_STEPS_PATCHED_EVENT,
  StartOverCustomerButton,
} from '@/components/releases/start-over-customer-button';
import type { CustomerEnvironment, ReleaseEnvironmentScope } from '@/lib/db/schema';
import { customerEnvironmentLabel } from '@/lib/services/release-environment';
import { jenkinsBranchSourceLabel } from '@/lib/services/jenkins-target';
import { updateReleaseCustomerEnvironment } from '@/lib/actions/releases';

interface ReleaseMatrixClientProps {
  stepsByCluster: any;
  category: 'deploy' | 'verify';
  releaseId: number;
  collectionOptions?: ScopeCollectionOption[];
  environmentScope?: ReleaseEnvironmentScope | null;
  // Archived releases render the matrix for viewing status/results only
  readOnly?: boolean;
}

function getDeployStatus(customerSteps: any[]): { done: number; total: number } {
  const deploySteps = customerSteps.filter((s: any) => s.category === 'deploy' && s.isEligible !== false);
  const done = deploySteps.filter((s: any) => s.status === 'done' || s.status === 'skipped').length;
  return { done, total: deploySteps.length };
}

const statusIcons = {
  pending: <Circle className="w-5 h-5 text-slate-300" />,
  running: <Loader2 className="w-5 h-5 text-blue-500 animate-spin" />,
  done: <CheckCircle className="w-5 h-5 text-green-500" />,
  failed: <XCircle className="w-5 h-5 text-red-500" />,
  skipped: <SkipForward className="w-5 h-5 text-amber-500" />,
  reverted: <RotateCcw className="w-5 h-5 text-red-500" />,
};

export function ReleaseMatrixClient({
  stepsByCluster,
  category,
  releaseId,
  collectionOptions = [],
  environmentScope,
  readOnly = false,
}: ReleaseMatrixClientProps) {
  const router = useRouter();
  const [selectedStep, setSelectedStep] = useState<any>(null);
  const [selectedTemplate, setSelectedTemplate] = useState<any>(null);
  const [isPanelOpen, setIsPanelOpen] = useState(false);
  const [environmentFilter, setEnvironmentFilter] = useState<CustomerEnvironment | 'all'>('all');
  // Local copy of the steps data so actions update the matrix immediately; a
  // soft router.refresh() then reconciles with the server without unmounting
  // (which is what keeps the horizontal scroll position and the panel open)
  const [stepsData, setStepsData] = useState(stepsByCluster);

  useEffect(() => setStepsData(stepsByCluster), [stepsByCluster]);

  // Keep the open panel's step in sync with optimistic/refreshed data
  useEffect(() => {
    if (!selectedStep) return;
    for (const clusterData of Object.values(stepsData) as any[]) {
      for (const customerData of Object.values(clusterData.customers) as any[]) {
        const found = customerData.steps.find((s: any) => s.id === selectedStep.id);
        if (found) {
          setSelectedStep(found);
          return;
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepsData]);

  // Start-over (and similar bulk patches) are dispatched from either matrix so
  // Deploy + Verify stay in sync without waiting for router.refresh().
  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ stepIds: number[]; patch: Record<string, any> }>).detail;
      if (!detail?.stepIds?.length || !detail.patch) return;
      const idSet = new Set(detail.stepIds);
      setStepsData((prev: any) => {
        const next: any = {};
        for (const [key, clusterData] of Object.entries(prev)) {
          const customers: any = {};
          for (const [cid, customerData] of Object.entries((clusterData as any).customers)) {
            customers[cid] = {
              ...(customerData as any),
              steps: (customerData as any).steps.map((s: any) =>
                idSet.has(s.id) ? { ...s, ...detail.patch } : s
              ),
            };
          }
          next[key] = { ...(clusterData as any), customers };
        }
        return next;
      });
    };
    window.addEventListener(CUSTOMER_STEPS_PATCHED_EVENT, listener);
    return () => window.removeEventListener(CUSTOMER_STEPS_PATCHED_EVENT, listener);
  }, []);

  const clusters = Object.values(stepsData);

  const patchStep = (id: number, patch: Record<string, any>) => {
    setStepsData((prev: any) => {
      const next: any = {};
      for (const [key, clusterData] of Object.entries(prev)) {
        const customers: any = {};
        for (const [cid, customerData] of Object.entries((clusterData as any).customers)) {
          customers[cid] = {
            ...(customerData as any),
            steps: (customerData as any).steps.map((s: any) => (s.id === id ? { ...s, ...patch } : s)),
          };
        }
        next[key] = { ...(clusterData as any), customers };
      }
      return next;
    });
  };

  const removeStep = (id: number) => {
    setStepsData((prev: any) => {
      const next: any = {};
      for (const [key, clusterData] of Object.entries(prev)) {
        const customers: any = {};
        for (const [cid, customerData] of Object.entries((clusterData as any).customers)) {
          customers[cid] = {
            ...(customerData as any),
            steps: (customerData as any).steps.filter((s: any) => s.id !== id),
          };
        }
        next[key] = { ...(clusterData as any), customers };
      }
      return next;
    });
  };

  const handleStepClick = (step: any, template: any = null) => {
    setSelectedStep(step);
    setSelectedTemplate(template);
    setIsPanelOpen(true);
  };

  // Server actions wrapped in async functions. Each applies its change
  // optimistically, then soft-refreshes — no full page reload.
  const markStepDone = async (id: number, notes?: string) => {
    const { markStepDone } = await import('@/lib/actions/customer-steps');
    await markStepDone(id, notes);
    patchStep(id, { status: 'done', ...(notes !== undefined ? { notes } : {}) });
    router.refresh();
  };

  const skipStep = async (id: number, reason: string) => {
    const { skipStep } = await import('@/lib/actions/customer-steps');
    await skipStep(id, reason);
    patchStep(id, { status: 'skipped', skipReason: reason });
    router.refresh();
  };

  const markStepReverted = async (id: number, reason?: string) => {
    const { markStepReverted } = await import('@/lib/actions/customer-steps');
    await markStepReverted(id, reason);
    patchStep(id, { status: 'reverted' });
    router.refresh();
  };

  const overrideStepContent = async (id: number, content: string) => {
    const { overrideStepContent } = await import('@/lib/actions/customer-steps');
    await overrideStepContent(id, content);
    patchStep(id, { content, isOverridden: 1, checklistState: null });
    router.refresh();
  };

  const toggleChecklistItem = async (id: number, index: number, checked: boolean) => {
    const { toggleChecklistItem } = await import('@/lib/actions/customer-steps');
    const updated = await toggleChecklistItem(id, index, checked);
    patchStep(id, { checklistState: updated.checklistState });
    router.refresh();
  };

  const resetToTemplate = async (id: number) => {
    const { resetToTemplate } = await import('@/lib/actions/customer-steps');
    await resetToTemplate(id);
    patchStep(id, { isOverridden: 0, checklistState: null, ...(selectedTemplate ? { content: selectedTemplate.content } : {}) });
    router.refresh();
  };

  const editCustomStep = async (id: number, data: any) => {
    const { editCustomStep } = await import('@/lib/actions/customer-steps');
    await editCustomStep(id, data);
    patchStep(id, { ...data });
    router.refresh();
  };

  const deleteCustomStep = async (id: number) => {
    const { deleteCustomStep } = await import('@/lib/actions/customer-steps');
    await deleteCustomStep(id);
    removeStep(id);
    setIsPanelOpen(false);
    router.refresh();
  };

  const changeEnrollmentEnvironment = async (customerId: number, environment: CustomerEnvironment) => {
    if (!confirm(`Change this release enrollment snapshot to ${customerEnvironmentLabel(environment)}? Existing step status and execution history will be preserved.`)) return;
    try {
      await updateReleaseCustomerEnvironment(releaseId, customerId, environment);
      router.refresh();
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Failed to update enrollment environment');
    }
  };

  if (clusters.length === 0) {
    return (
      <Card>
        <CardContent className="py-8 text-center text-slate-500">
          No customers found. Add customers to see the matrix view.
        </CardContent>
      </Card>
    );
  }

  return (
    <>
      {environmentScope && (
        <div className="flex items-center gap-2 text-sm">
          <span className="text-slate-500">Environment:</span>
          {(environmentScope === 'test_uat'
            ? (['all', 'test', 'uat'] as const)
            : (['all', 'production'] as const)
          ).map((environment) => (
            <Button
              key={environment}
              variant={environmentFilter === environment ? 'default' : 'outline'}
              size="sm"
              onClick={() => setEnvironmentFilter(environment)}
            >
              {environment === 'all' ? 'All' : customerEnvironmentLabel(environment)}
            </Button>
          ))}
        </div>
      )}
      <div className="space-y-6">
        {clusters.map((clusterData: any) => {
          const customers = Object.values(clusterData.customers)
            .filter((customer: any) => environmentFilter === 'all' || customer.enrollmentEnvironment === environmentFilter)
            .sort((a: any, b: any) =>
            (a.customer.namespace || a.customer.name).localeCompare(b.customer.namespace || b.customer.name)
          );
          
          // Get all unique steps for this category, sorted by orderIndex
          const allSteps = new Map();
          customers.forEach((customer: any) => {
            customer.steps
              .filter((s: any) => s.category === category)
              .forEach((step: any) => {
                // Use a combination of name and templateId as key to handle custom steps
                const key = step.templateId ? `template-${step.templateId}` : `custom-${step.id}`;
                if (!allSteps.has(key)) {
                  allSteps.set(key, step);
                }
              });
          });
          
          // Sort by orderIndex (handles decimals for mixed ordering)
          const steps = Array.from(allSteps.values()).sort((a: any, b: any) => a.orderIndex - b.orderIndex);

          if (steps.length === 0) return null;

          return (
            <Card key={clusterData.cluster?.id || 'unknown'}>
              <CardHeader>
                <CardTitle className="text-lg flex items-center gap-2">
                  <span className="w-3 h-3 bg-blue-500 rounded-full"></span>
                  {clusterData.cluster?.name || 'Unknown Cluster'}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="overflow-auto max-h-[75vh]">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b">
                        <th className="text-left py-2 px-3 font-medium text-slate-500 w-48 sticky left-0 top-0 z-30 bg-white after:absolute after:right-0 after:top-0 after:bottom-0 after:w-px after:bg-slate-200">Step</th>
                        {customers.map((customer: any) => (
                          <th key={customer.customer.id} className="text-center py-2 px-3 font-medium text-slate-500 min-w-[140px] sticky top-0 z-20 bg-white">
                            <div>{customer.customer.name}</div>
                            <div className="text-xs text-slate-400 font-normal">{customer.customer.namespace}</div>
                            {customer.enrollmentEnvironment && (
                              <div className="mt-1 flex items-center justify-center gap-1">
                                <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                                  {customerEnvironmentLabel(customer.enrollmentEnvironment)} snapshot
                                </Badge>
                                {!readOnly && environmentScope === 'test_uat' && (
                                  <select
                                    aria-label={`Enrollment environment for ${customer.customer.name}`}
                                    className="h-5 rounded border bg-white text-[10px] font-normal"
                                    value={customer.enrollmentEnvironment}
                                    onClick={(event) => event.stopPropagation()}
                                    onChange={(event) => changeEnrollmentEnvironment(
                                      customer.customer.id,
                                      event.target.value as CustomerEnvironment
                                    )}
                                  >
                                    <option value="test">test</option>
                                    <option value="uat">uat</option>
                                  </select>
                                )}
                              </div>
                            )}
                            {customer.enrollmentEnvironment && customer.customer.environment !== customer.enrollmentEnvironment && (
                              <div className="text-[10px] text-amber-600 font-normal" title="The customer record changed after enrollment; this release continues to use its snapshot.">
                                Current: {customerEnvironmentLabel(customer.customer.environment)}
                              </div>
                            )}
                            {category === 'verify' && (() => {
                              const { done, total } = getDeployStatus(customer.steps);
                              const isFullyDeployed = total > 0 && done === total;
                              const isPartial = total > 0 && done > 0 && done < total;
                              return total > 0 ? (
                                <div className={`mt-1 text-xs font-medium px-2 py-0.5 rounded-full inline-block ${
                                  isFullyDeployed
                                    ? 'bg-green-100 text-green-700'
                                    : isPartial
                                    ? 'bg-amber-100 text-amber-700'
                                    : 'bg-slate-100 text-slate-500'
                                }`}>
                                  {isFullyDeployed ? '✓ Deployed' : `${done}/${total} deployed`}
                                </div>
                              ) : null;
                            })()}
                            <div className="mt-2 flex items-center justify-center gap-1">
                              {!readOnly && (
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-7 w-7"
                                  title={customer.steps.some((step: any) => step.isEligible) ? "Auto-run this customer's steps (deploy + verify)" : 'No eligible steps'}
                                  disabled={!customer.steps.some((step: any) => step.isEligible)}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    window.dispatchEvent(
                                      new CustomEvent(RUN_CUSTOMER_EVENT, {
                                        detail: { customerId: customer.customer.id },
                                      })
                                    );
                                  }}
                                >
                                  <Play className="w-3.5 h-3.5" />
                                </Button>
                              )}
                              {!readOnly && (
                                <StartOverCustomerButton
                                  releaseId={releaseId}
                                  customerId={customer.customer.id}
                                  customerName={customer.customer.name}
                                  steps={customer.steps.filter((step: any) => step.isEligible !== false)}
                                  onComplete={() => router.refresh()}
                                />
                              )}
                              {!readOnly && (
                                <AddCustomStepDialog
                                  releaseId={releaseId}
                                  customerId={customer.customer.id}
                                  customerName={customer.customer.name}
                                  category={category}
                                  existingSteps={steps.map((s: any) => ({ id: s.id, name: s.name, orderIndex: s.orderIndex }))}
                                  collectionOptions={collectionOptions}
                                  onAdd={async (data) => {
                                    const { addCustomStep } = await import('@/lib/actions/customer-steps');
                                    await addCustomStep(releaseId, customer.customer.id, data);
                                    router.refresh();
                                  }}
                                />
                              )}
                            </div>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {steps.map((step: any, stepIndex: number) => (
                        <tr key={step.id} className="border-b hover:bg-slate-50 group">
                          <td className="py-3 px-3 sticky left-0 z-10 bg-white group-hover:bg-slate-50 after:absolute after:right-0 after:top-0 after:bottom-0 after:w-px after:bg-slate-200">
                            <div className="flex items-center gap-2">
                              <span className="text-xs text-slate-400 w-6">{stepIndex + 1}.</span>
                              <div>
                                <p className="font-medium text-sm">{step.name}</p>
                                <div className="flex flex-wrap gap-1 mt-1">
                                  {step.isCustom && (
                                    <Badge variant="outline" className="text-xs bg-purple-50 text-purple-700 border-purple-200">
                                      <FileText className="w-3 h-3 mr-1" />
                                      custom
                                    </Badge>
                                  )}
                                  {step.template?.collectionScopes?.length > 0 ? (
                                    step.template.collectionScopes.map((scope: { collectionId: number; collection?: { name?: string | null } | null }) => (
                                      <Badge key={scope.collectionId} variant="secondary" className="text-[10px] px-1.5 py-0">
                                        {scope.collection?.name ?? `Collection #${scope.collectionId}`}
                                      </Badge>
                                    ))
                                  ) : !step.isCustom ? (
                                    <Badge variant="secondary" className="text-[10px] px-1.5 py-0">All customers</Badge>
                                  ) : null}
                                </div>
                              </div>
                            </div>
                          </td>
                          {customers.map((customer: any) => {
                            // Find the customer step - match by templateId for template steps, or by id for custom steps
                            const customerStep = customer.steps.find(
                              (s: any) => {
                                if (step.templateId) {
                                  return s.templateId === step.templateId && s.category === category;
                                }
                                return s.id === step.id && s.category === category;
                              }
                            );
                            
                            if (!customerStep) return <td key={customer.customer.id} className="py-2 px-3"></td>;

                            const hasNotes = !!customerStep.notes;
                            const isStepOverridden = !!customerStep.isOverridden;
                            const isEligible = customerStep.isEligible !== false;
                            const scopeNames = (customerStep.template?.collectionScopes ?? step.template?.collectionScopes ?? [])
                              .map((scope: { collection?: { name?: string | null } | null }) => scope.collection?.name)
                              .filter(Boolean)
                              .join(' or ');

                            return (
                              <td key={customer.customer.id} className={`p-0 text-center ${isEligible ? '' : 'bg-slate-50/70'}`}>
                                <button
                                  onClick={() => handleStepClick(customerStep, customerStep.template ?? step.template)}
                                  aria-disabled={!isEligible}
                                  className={`w-full h-full min-h-[48px] px-3 py-2 flex items-center justify-center rounded transition-colors ${
                                    isEligible
                                      ? 'cursor-pointer hover:bg-slate-100'
                                      : 'cursor-not-allowed opacity-50 hover:bg-transparent'
                                  }`}
                                  title={!isEligible
                                    ? `Not eligible: customer is not in ${scopeNames || 'the selected collections'}`
                                    : (hasNotes ? customerStep.notes : (isStepOverridden ? 'Content overridden from template' : undefined))}
                                >
                                  <span className="inline-flex flex-col items-center gap-1">
                                    <span className="relative inline-flex hover:scale-110 transition-transform">
                                      {isEligible
                                        ? statusIcons[customerStep.status as keyof typeof statusIcons]
                                        : <MinusCircle className="w-5 h-5 text-slate-400" />}
                                      {hasNotes && (
                                        <span className="absolute -top-1 -right-1 w-2 h-2 bg-orange-400 rounded-full" />
                                      )}
                                      {isStepOverridden && (
                                        <span className="absolute -bottom-1 -right-1 w-2 h-2 bg-amber-500 rounded-full" />
                                      )}
                                    </span>
                                    {isEligible && customerStep.jenkinsPreview && (
                                      <span
                                        className={`max-w-[130px] truncate text-[10px] font-normal ${customerStep.jenkinsPreview.error ? 'text-red-600' : 'text-slate-400'}`}
                                        title={customerStep.jenkinsPreview.error ?? `${customerStep.jenkinsPreview.branch || 'Jenkins default'} · ${jenkinsBranchSourceLabel(customerStep.jenkinsPreview.source)}`}
                                      >
                                        {customerStep.jenkinsPreview.error
                                          ? 'Branch configuration error'
                                          : `${customerStep.jenkinsPreview.branch || 'Jenkins default'} · ${jenkinsBranchSourceLabel(customerStep.jenkinsPreview.source)}`}
                                      </span>
                                    )}
                                  </span>
                                </button>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <StepDetailPanel
        step={selectedStep}
        template={selectedTemplate}
        isOpen={isPanelOpen}
        onClose={() => setIsPanelOpen(false)}
        readOnly={readOnly || selectedStep?.isEligible === false}
        onMarkDone={markStepDone}
        onSkip={skipStep}
        onRevert={markStepReverted}
        onOverride={overrideStepContent}
        onResetToTemplate={resetToTemplate}
        onEditCustom={editCustomStep}
        onDeleteCustom={deleteCustomStep}
        onToggleChecklistItem={toggleChecklistItem}
      />
    </>
  );
}
