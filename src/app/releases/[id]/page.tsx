import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, Edit } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { getReleaseById, getReleaseEnrollments } from '@/lib/actions/releases';
import { getReleaseStepsGroupedByCluster, getStepStats } from '@/lib/actions/customer-steps';
import { listCustomers } from '@/lib/actions/customers';
import { listCollections } from '@/lib/actions/customer-collections';
import { ReleaseMatrixClient } from '@/components/releases/release-matrix-client';
import { ReleaseActions } from '@/components/releases/release-actions';
import { ReleaseDescription } from '@/components/releases/release-description';
import { AutoRunControls } from '@/components/releases/auto-run-controls';
import { isEnvironmentAllowed, releaseEnvironmentScopeLabel } from '@/lib/services/release-environment';

interface ReleaseDetailPageProps {
  params: Promise<{
    id: string;
  }>;
}

const typeColors: Record<string, string> = {
  onboarding: 'bg-purple-100 text-purple-800',
  release: 'bg-blue-100 text-blue-800',
  hotfix: 'bg-red-100 text-red-800',
};

const statusColors: Record<string, string> = {
  draft: 'bg-slate-100 text-slate-800',
  active: 'bg-green-100 text-green-800',
  archived: 'bg-gray-100 text-gray-800',
};

function getTypeColor(type: string) {
  return typeColors[type] || 'bg-slate-100 text-slate-800';
}

function getStatusColor(status: string) {
  return statusColors[status] || 'bg-slate-100 text-slate-800';
}

export const dynamic = 'force-dynamic';

export default async function ReleaseDetailPage({ params }: ReleaseDetailPageProps) {
  const { id } = await params;
  const releaseId = parseInt(id);
  const release = await getReleaseById(releaseId);

  if (!release) {
    notFound();
  }

  // Get steps grouped by cluster (archived releases keep their data; shown read-only)
  const hasMatrix = release.status === 'active' || release.status === 'archived';

  const stepsByCluster = hasMatrix
    ? await getReleaseStepsGroupedByCluster(releaseId)
    : {};

  const stats = hasMatrix
    ? await getStepStats(releaseId)
    : { total: 0, done: 0, skipped: 0, pending: 0, reverted: 0, percentage: 0 };
  const enrollments = hasMatrix ? await getReleaseEnrollments(releaseId) : [];

  const [allCustomers, collections] = await Promise.all([
    listCustomers(),
    listCollections(),
  ]);

  const scopeCompatibleCustomers = release.environmentScope
    ? allCustomers.filter((customer) => isEnvironmentAllowed(release.environmentScope!, customer.environment))
    : allCustomers;

  // Collection chips for the activate / add-customer dialogs (active members only)
  const collectionOptions = collections.map((collection) => ({
    id: collection.id,
    name: collection.name,
    customerIds: collection.members
      .filter((m) => m.customer?.isActive)
      .map((m) => m.customerId),
  }));

  type StepsByCluster = Awaited<ReturnType<typeof getReleaseStepsGroupedByCluster>>;

  const existingCustomerIds = enrollments.map((row) => row.customerId);

  const eligibleCounts = new Map<number, number>();
  if (hasMatrix) {
    for (const clusterData of Object.values(stepsByCluster as StepsByCluster)) {
      for (const customerData of Object.values(clusterData.customers)) {
        eligibleCounts.set(
          customerData.customer.id,
          customerData.steps.filter((step) => step.isEligible).length
        );
      }
    }
  }

  const autoRunCustomers = enrollments.map((row) => ({
    id: row.customer.id,
    name: row.customer.name,
    namespace: row.customer.namespace,
    clusterName: row.customer.cluster?.name ?? null,
    environment: row.environment,
    eligibleStepCount: eligibleCounts.get(row.customerId) ?? 0,
  }));

  const collectionScopeOptions = collectionOptions.map((collection) => ({
    id: collection.id,
    name: collection.name,
    customerIds: collection.customerIds,
    customerCount: collection.customerIds.length,
    isActive: true,
  }));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-4">
          <Link href="/releases">
            <Button variant="outline" size="icon">
              <ArrowLeft className="w-4 h-4" />
            </Button>
          </Link>
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-3xl font-bold text-slate-900">{release.name || 'Untitled Release'}</h1>
              <Badge className={getTypeColor(release.type || '')}>{release.type}</Badge>
              <Badge className={getStatusColor(release.status || '')}>{release.status}</Badge>
              <Badge variant="outline">{releaseEnvironmentScopeLabel(release.environmentScope)}</Badge>
            </div>
            {release.versionNumber && (
              <p className="text-slate-600 mt-1">Version: {release.versionNumber}</p>
            )}
          </div>
        </div>
        <div className="flex gap-2">
          <Link href={`/releases/${releaseId}/edit`}>
            <Button variant="outline" size="sm">
              <Edit className="w-4 h-4 mr-2" />
              Edit
            </Button>
          </Link>
          <ReleaseActions
            releaseId={releaseId}
            releaseName={release.name || 'Untitled Release'}
            releaseStatus={release.status || 'draft'}
            environmentScope={release.environmentScope}
            allCustomers={allCustomers}
            collections={collectionOptions}
            existingCustomerIds={existingCustomerIds}
          />
        </div>
      </div>

      {/* Release Info */}
      <Card>
        <CardContent className="pt-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div>
              <label className="text-sm font-medium text-slate-500">Release Date</label>
              <p className="text-slate-900">
                {release.releaseDate 
                  ? new Date(release.releaseDate).toLocaleDateString() 
                  : 'Not set'}
              </p>
            </div>
            <div>
              <label className="text-sm font-medium text-slate-500">Total Customers</label>
              <p className="text-slate-900">
                {hasMatrix ? existingCustomerIds.length : scopeCompatibleCustomers.length}
                {release.status === 'active' && scopeCompatibleCustomers.length > existingCustomerIds.length && (
                  <span className="text-slate-400 text-sm ml-1">
                    ({scopeCompatibleCustomers.length - existingCustomerIds.length} not in release)
                  </span>
                )}
              </p>
            </div>
            {hasMatrix && (
              <div>
                <label className="text-sm font-medium text-slate-500">Progress</label>
                <div className="flex items-center gap-2">
                  <div className="flex-1 bg-slate-200 rounded-full h-2">
                    <div 
                      className="bg-green-500 h-2 rounded-full transition-all"
                      style={{ width: `${stats.percentage}%` }}
                    />
                  </div>
                  <span className="text-sm font-medium">{stats.percentage}%</span>
                </div>
              </div>
            )}
          </div>
          {release.description && (
            <>
              <Separator className="my-4" />
              <div>
                <label className="text-sm font-medium text-slate-500">Description</label>
                <ReleaseDescription text={release.description} />
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Auto-run controls (active releases only; the page must stay open during a run) */}
      {release.status === 'active' && autoRunCustomers.length > 0 && (
        <AutoRunControls
          releaseId={releaseId}
          customers={autoRunCustomers}
          environmentScope={release.environmentScope}
        />
      )}

      {/* Steps Management (draft and active releases) */}
      {(release.status === 'draft' || release.status === 'active') && (
        <Card>
          <CardHeader>
            <CardTitle>Template Steps</CardTitle>
          </CardHeader>
          <CardContent>
            {release.status === 'active' && (
              <p className="text-sm text-slate-500 mb-4">
                Steps are propagated to all enrolled customers; collection scope controls which steps are eligible.
              </p>
            )}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <h3 className="font-medium mb-3">Deploy Steps ({release.templates.filter(t => t.category === 'deploy').length})</h3>
                <Link href={`/releases/${releaseId}/steps`}>
                  <Button variant="outline" size="sm">
                    Manage Deploy Steps
                  </Button>
                </Link>
              </div>
              <div>
                <h3 className="font-medium mb-3">Verify Steps ({release.templates.filter(t => t.category === 'verify').length})</h3>
                <Link href={`/releases/${releaseId}/steps`}>
                  <Button variant="outline" size="sm">
                    Manage Verify Steps
                  </Button>
                </Link>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Matrix View (active releases; archived shown read-only) */}
      {hasMatrix && (
        <div className="space-y-8">
          <div>
            <h2 className="text-lg font-semibold text-slate-800 mb-3">
              Deploy Steps
              <span className="ml-2 text-sm font-normal text-slate-500">
                ({stats.done + stats.skipped}/{stats.total})
              </span>
            </h2>
            <ReleaseMatrixClient 
              stepsByCluster={stepsByCluster} 
              category="deploy"
              releaseId={releaseId}
              collectionOptions={collectionScopeOptions}
              environmentScope={release.environmentScope}
              readOnly={release.status === 'archived'}
            />
          </div>

          <div>
            <h2 className="text-lg font-semibold text-slate-800 mb-3">Verify Steps</h2>
            <ReleaseMatrixClient 
              stepsByCluster={stepsByCluster} 
              category="verify"
              releaseId={releaseId}
              collectionOptions={collectionScopeOptions}
              environmentScope={release.environmentScope}
              readOnly={release.status === 'archived'}
            />
          </div>
        </div>
      )}
    </div>
  );
}
