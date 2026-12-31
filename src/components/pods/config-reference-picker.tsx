'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, Loader2, Search } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { listCustomers } from '@/lib/actions/customers';
import type { CustomerEnvironmentState } from '@/lib/db/schema';
import type { ConfigData } from '@/lib/config-compare';
import { appFromPodName } from '@/lib/grafana';
import {
  agentBridge,
  type ConfigMapRef,
  type ExecutionContext,
} from '@/lib/services/agent-bridge';
import { customerEnvironmentLabel } from '@/lib/services/release-environment';

export interface CompareTenant {
  /** null when the namespace isn't registered as a customer */
  id: number | null;
  name: string;
  namespace: string;
  clusterName: string;
  environment: CustomerEnvironmentState | null;
  websiteUrl: string | null;
}

/** A tenant's ConfigMap as read from the cluster; never persisted */
export interface ConfigReference {
  tenant: CompareTenant;
  deploymentName: string;
  configMapName: string;
  data: ConfigData;
}

const contextFor = (tenant: CompareTenant): ExecutionContext => ({
  customerId: tenant.id ?? 0,
  namespace: tenant.namespace,
  podSelector: '',
  kubeContext: tenant.clusterName,
  stepId: 0,
  releaseId: 0,
});

const messageOf = (err: unknown, fallback: string) =>
  err instanceof Error && err.message ? err.message : fallback;

/** Read a reference ConfigMap. Throws rather than returning partial data. */
export async function readReferenceData(
  tenant: CompareTenant,
  configMapName: string
): Promise<ConfigData> {
  if (!agentBridge) throw new Error('Agent extension not available');
  const res = await agentBridge.configGet(contextFor(tenant), configMapName);
  if (!res.success) throw new Error(res.error?.message || 'Failed to read ConfigMap');
  if (res.config?.truncated) {
    throw new Error(`${configMapName} is too large to compare (over 1 MiB)`);
  }
  return res.config?.data ?? {};
}

// ==================== Last-used reference, per service ====================

const storageKey = (deploymentName: string) => `rt-config-compare:${deploymentName}`;

function lastReferenceId(deploymentName: string): number | null {
  try {
    return Number(localStorage.getItem(storageKey(deploymentName))) || null;
  } catch {
    return null;
  }
}

function rememberReference(deploymentName: string, tenantId: number | null) {
  if (tenantId === null) return;
  try {
    localStorage.setItem(storageKey(deploymentName), String(tenantId));
  } catch {
    // Storage unavailable — only the ordering hint is lost
  }
}

// ==================== Picker ====================

type Step =
  | { name: 'tenant' }
  | { name: 'loading'; tenant: CompareTenant; message: string }
  | { name: 'service'; tenant: CompareTenant; services: string[]; reason?: string }
  | {
      name: 'configmap';
      tenant: CompareTenant;
      deploymentName: string;
      configMaps: ConfigMapRef[];
      reason?: string;
    }
  | { name: 'error'; tenant: CompareTenant; message: string; retry: () => void };

interface ConfigReferencePickerProps {
  kubeContext: string;
  namespace: string;
  deploymentName: string;
  configMapName: string;
  /** Start at this tenant's service list instead of the tenant list */
  chooseServiceOf?: CompareTenant;
  onPicked: (reference: ConfigReference, target: CompareTenant) => void;
  onCancel: () => void;
}

/**
 * Choose the tenant to compare against, then find the same Deployment and
 * ConfigMap there. Asks only when there is no unambiguous match.
 */
export function ConfigReferencePicker({
  kubeContext,
  namespace,
  deploymentName,
  configMapName,
  chooseServiceOf,
  onPicked,
  onCancel,
}: ConfigReferencePickerProps) {
  const [tenants, setTenants] = useState<CompareTenant[] | null>(null);
  const [tenantsError, setTenantsError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [step, setStep] = useState<Step>(
    chooseServiceOf
      ? { name: 'loading', tenant: chooseServiceOf, message: 'Loading services…' }
      : { name: 'tenant' }
  );
  // Bumped on every navigation so a slow earlier request can't win
  const request = useRef(0);

  const isTarget = (t: CompareTenant) =>
    t.clusterName === kubeContext && t.namespace === namespace;

  const target: CompareTenant = tenants?.find(isTarget) ?? {
    id: null,
    name: namespace,
    namespace,
    clusterName: kubeContext,
    environment: null,
    websiteUrl: null,
  };

  useEffect(() => {
    let cancelled = false;
    listCustomers()
      .then((rows) => {
        if (cancelled) return;
        setTenants(
          rows.map((c) => ({
            id: c.id,
            name: c.name,
            namespace: c.namespace,
            clusterName: c.cluster.name,
            environment: c.environment,
            websiteUrl: c.websiteUrl,
          }))
        );
      })
      .catch((err) => {
        if (!cancelled) setTenantsError(messageOf(err, 'Failed to load tenants'));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const backToTenants = () => {
    request.current++;
    setStep({ name: 'tenant' });
  };

  const loadServices = async (tenant: CompareTenant, reason?: string) => {
    if (!agentBridge) return;
    const id = ++request.current;
    setStep({ name: 'loading', tenant, message: 'Loading services…' });
    try {
      const res = await agentBridge.getPods(contextFor(tenant));
      if (id !== request.current) return;
      if (!res.success) throw new Error(res.error?.message || 'Failed to list services');
      const services = [
        ...new Set((res.pods?.items ?? []).map((pod) => appFromPodName(pod.name))),
      ].sort();
      setStep({ name: 'service', tenant, services, reason });
    } catch (err) {
      if (id !== request.current) return;
      setStep({
        name: 'error',
        tenant,
        message: messageOf(err, 'Failed to list services'),
        retry: () => void loadServices(tenant, reason),
      });
    }
  };

  const pickConfigMap = async (tenant: CompareTenant, deployment: string, name: string) => {
    const id = ++request.current;
    setStep({ name: 'loading', tenant, message: `Reading ${name}…` });
    try {
      const data = await readReferenceData(tenant, name);
      if (id !== request.current) return;
      rememberReference(deploymentName, tenant.id);
      onPicked({ tenant, deploymentName: deployment, configMapName: name, data }, target);
    } catch (err) {
      if (id !== request.current) return;
      setStep({
        name: 'error',
        tenant,
        message: messageOf(err, 'Failed to read ConfigMap'),
        retry: () => void pickConfigMap(tenant, deployment, name),
      });
    }
  };

  /** `manual`: the user is choosing by hand, so don't match the name for them */
  const pickService = async (tenant: CompareTenant, deployment: string, manual: boolean) => {
    if (!agentBridge) return;
    const id = ++request.current;
    setStep({ name: 'loading', tenant, message: `Looking for ${deployment}…` });
    try {
      // The target's own ConfigMap count decides whether "the only one" is a safe match
      const [res, own] = await Promise.all([
        agentBridge.configDescribe(contextFor(tenant), deployment),
        agentBridge.configDescribe(contextFor(target), deploymentName).catch(() => null),
      ]);
      if (id !== request.current) return;
      if (!res.success) throw new Error(res.error?.message || 'Failed to describe deployment');
      if (res.config?.supported === false) {
        await loadServices(tenant, `${tenant.name} has no Deployment named ${deployment}.`);
        return;
      }
      const configMaps = res.config?.configMaps ?? [];
      if (configMaps.length === 0) {
        await loadServices(tenant, `${deployment} in ${tenant.name} does not use any ConfigMaps.`);
        return;
      }
      const sameName = configMaps.find((cm) => cm.name === configMapName);
      const onlyOne =
        configMaps.length === 1 && (manual || own?.config?.configMaps?.length === 1)
          ? configMaps[0]
          : undefined;
      const match = manual ? onlyOne : (sameName ?? onlyOne);
      if (match) {
        await pickConfigMap(tenant, deployment, match.name);
        return;
      }
      setStep({
        name: 'configmap',
        tenant,
        deploymentName: deployment,
        configMaps,
        reason: manual ? undefined : `${tenant.name} has no ConfigMap named ${configMapName}.`,
      });
    } catch (err) {
      if (id !== request.current) return;
      setStep({
        name: 'error',
        tenant,
        message: messageOf(err, 'Failed to describe deployment'),
        retry: () => void pickService(tenant, deployment, manual),
      });
    }
  };

  // Entered through "change service": go straight to that tenant's services
  const initialTenant = useRef(chooseServiceOf);
  useEffect(() => {
    const tenant = initialTenant.current;
    const requestRef = request;
    if (tenant) void Promise.resolve().then(() => loadServices(tenant));
    return () => {
      // Ignore responses that arrive after the picker is closed
      requestRef.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const lastId = useMemo(() => lastReferenceId(deploymentName), [deploymentName]);
  const candidates = useMemo(() => {
    if (!tenants) return [];
    const targetEnvironment = tenants.find(
      (t) => t.clusterName === kubeContext && t.namespace === namespace
    )?.environment;
    const q = query.trim().toLowerCase();
    const rank = (t: CompareTenant) =>
      t.id === lastId ? 0 : targetEnvironment && t.environment === targetEnvironment ? 1 : 2;
    return tenants
      .filter((t) => !(t.clusterName === kubeContext && t.namespace === namespace))
      .filter(
        (t) => !q || [t.name, t.namespace, t.clusterName].some((s) => s.toLowerCase().includes(q))
      )
      .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  }, [tenants, query, lastId, kubeContext, namespace]);

  const optionClass =
    'w-full flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-left hover:bg-slate-50';

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex items-center gap-2">
        <Button
          variant="ghost"
          size="sm"
          onClick={step.name === 'tenant' ? onCancel : backToTenants}
        >
          <ChevronLeft className="h-4 w-4" />
          {step.name === 'tenant' ? 'Back' : 'All tenants'}
        </Button>
        <span className="text-sm text-slate-600">
          {step.name === 'tenant' ? (
            <>
              Compare <span className="font-mono text-xs">{namespace}</span> with…
            </>
          ) : (
            step.tenant.name
          )}
        </span>
      </div>

      {step.name === 'tenant' && (
        <>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search tenant, namespace or cluster"
              aria-label="Search tenants"
              className="pl-9"
            />
          </div>
          {tenantsError && (
            <div className="rounded-md bg-red-50 p-3 text-sm text-red-600">{tenantsError}</div>
          )}
          {!tenants && !tenantsError && <LoadingLine message="Loading tenants…" />}
          {tenants && candidates.length === 0 && (
            <p className="py-4 text-center text-sm text-slate-500">
              {query ? 'No matching tenants.' : 'There are no other tenants to compare with.'}
            </p>
          )}
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto">
            {candidates.map((t) => (
              <button
                key={t.id}
                type="button"
                className={optionClass}
                onClick={() => void pickService(t, deploymentName, false)}
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{t.name}</span>
                  <span className="block truncate font-mono text-xs text-slate-500">
                    {t.clusterName} / {t.namespace}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  {t.id === lastId && (
                    <Badge variant="outline" className="text-[10px]">
                      Last used
                    </Badge>
                  )}
                  <Badge variant="secondary" className="text-[10px]">
                    {customerEnvironmentLabel(t.environment)}
                  </Badge>
                </span>
              </button>
            ))}
          </div>
        </>
      )}

      {step.name === 'loading' && <LoadingLine message={step.message} />}

      {step.name === 'error' && (
        <div className="flex items-start justify-between gap-3 rounded-md bg-red-50 p-3 text-sm text-red-600">
          <span className="min-w-0 break-words">{step.message}</span>
          <Button variant="outline" size="sm" onClick={step.retry}>
            Retry
          </Button>
        </div>
      )}

      {step.name === 'service' && (
        <>
          {step.reason && (
            <div className="rounded-md bg-amber-50 p-3 text-sm text-amber-700">{step.reason}</div>
          )}
          <p className="text-sm text-slate-600">
            {step.services.length > 0
              ? 'Choose the service to compare with:'
              : 'No running services found in this namespace.'}
          </p>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto">
            {step.services.map((service) => (
              <button
                key={service}
                type="button"
                className={optionClass}
                onClick={() => void pickService(step.tenant, service, true)}
              >
                <span className="break-all font-mono text-xs">{service}</span>
              </button>
            ))}
          </div>
        </>
      )}

      {step.name === 'configmap' && (
        <>
          {step.reason && (
            <div className="rounded-md bg-amber-50 p-3 text-sm text-amber-700">{step.reason}</div>
          )}
          <p className="text-sm text-slate-600">
            Choose the ConfigMap to compare with{' '}
            <span className="font-mono text-xs">{configMapName}</span>:
          </p>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto">
            {step.configMaps.map((cm) => (
              <button
                key={cm.name}
                type="button"
                className={optionClass}
                onClick={() => void pickConfigMap(step.tenant, step.deploymentName, cm.name)}
              >
                <span className="break-all font-mono text-xs">{cm.name}</span>
                <span className="flex shrink-0 items-center gap-1">
                  {cm.consumedAs.map((c) => (
                    <Badge key={c} variant="secondary" className="text-[10px]">
                      {c}
                    </Badge>
                  ))}
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function LoadingLine({ message }: { message: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-6 text-sm text-slate-500">
      <Loader2 className="h-4 w-4 animate-spin" />
      {message}
    </div>
  );
}
