'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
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
import { Settings2, Loader2, Trash2, ChevronLeft, Plus, GitCompareArrows } from 'lucide-react';
import {
  agentBridge,
  supportsConfigEdit,
  CONFIG_EDIT_MIN_VERSION,
  type ConfigMapRef,
  type ConfigPatch,
  type ExecutionContext,
} from '@/lib/services/agent-bridge';
import { appFromPodName } from '@/lib/grafana';
import { formatRelativeTime } from '@/components/pods/pod-utils';
import {
  recordConfigMapEdit,
  getLastConfigMapEdit,
} from '@/lib/actions/config-map-edits';
import { beforeValuesFromData } from '@/lib/configmap-content';
import {
  applyPatch,
  compareConfig,
  diffConfig,
  findConflicts,
  maskValue,
  tenantTokens,
} from '@/lib/config-compare';
import { ConfigMapHistoryPanel } from '@/components/pods/config-map-history-panel';
import { ConfigCompareView } from '@/components/pods/config-compare-view';
import {
  ConfigReferencePicker,
  readReferenceData,
  type CompareTenant,
  type ConfigReference,
} from '@/components/pods/config-reference-picker';

interface ConfigEditorDialogProps {
  kubeContext?: string;
  namespace: string;
  podName: string;
  onSaved?: () => void;
}

type LastEdit = {
  deploymentName: string | null;
  rolloutRestart: boolean;
  editedAt: string;
  setKeys: number;
  deletedKeys: number;
};

type Phase = 'describe' | 'list' | 'editor' | 'pick-reference' | 'compare';

/** A key someone else changed on the cluster while it was being edited here */
type Conflict = { key: string; current: string | undefined };

// ConfigMap data keys — the agent enforces the same allowlist
const KEY_RE = /^[-._a-zA-Z0-9]+$/;

function ErrorBanner({ message }: { message: string }) {
  return <div className="p-3 bg-red-50 text-red-600 rounded-md text-sm">{message}</div>;
}

/**
 * View/edit the ConfigMaps consumed by a pod's Deployment.
 * Disabled when the connected agent is older than CONFIG_EDIT_MIN_VERSION.
 */
export function ConfigEditorDialog({ kubeContext, namespace, podName, onSaved }: ConfigEditorDialogProps) {
  // agentBridge only exists in the browser; defer the check until after mount
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>('describe');
  const [error, setError] = useState<string | null>(null);

  // describe result
  const deploymentName = useMemo(() => appFromPodName(podName), [podName]);
  const [supported, setSupported] = useState<boolean | null>(null);
  const [unsupportedReason, setUnsupportedReason] = useState<string | null>(null);
  const [configMaps, setConfigMaps] = useState<ConfigMapRef[]>([]);

  // editor state
  const [selected, setSelected] = useState<ConfigMapRef | null>(null);
  const [loadingKeys, setLoadingKeys] = useState(false);
  const [pristine, setPristine] = useState<Record<string, string> | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [truncated, setTruncated] = useState(false);
  const [lastEdit, setLastEdit] = useState<LastEdit | null>(null);
  const [newKey, setNewKey] = useState('');
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);
  // Bumped whenever the ConfigMap being shown changes, so late reads are dropped
  const loadSeq = useRef(0);

  // compare state — kept while switching between editor and compare
  const [reference, setReference] = useState<ConfigReference | null>(null);
  const [targetTenant, setTargetTenant] = useState<CompareTenant | null>(null);
  const [chooseServiceOf, setChooseServiceOf] = useState<CompareTenant | undefined>();
  const [reloading, setReloading] = useState(false);
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [discardAction, setDiscardAction] = useState<'close' | 'list' | null>(null);
  // Refreshing the pod list unmounts this dialog, so it waits until closing
  const refreshOnClose = useRef(false);

  // save flow
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rolloutRestart, setRolloutRestart] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  // Diff pristine vs edited keys → { set, delete }
  const diff = useMemo(
    (): ConfigPatch => (pristine ? diffConfig(pristine, values) : { set: {}, delete: [] }),
    [pristine, values]
  );

  // Staged keys still holding a risky value copied from the reference tenant
  const copiedForReview = useMemo(() => {
    if (!reference || !targetTenant || !pristine) return [];
    return compareConfig(reference.data, pristine, {
      reference: tenantTokens(reference.tenant),
      target: tenantTokens(targetTenant),
    })
      .filter((row) => row.reviewReasons.length > 0 && diff.set[row.key] === row.reference)
      .map((row) => row.key);
  }, [reference, targetTenant, pristine, diff]);

  if (!mounted) return null;

  const version = agentBridge?.getStatus().version;
  const agentSupported = !!agentBridge?.isAvailable() && supportsConfigEdit(version);

  const bridgeContext = (): ExecutionContext => ({
    customerId: 0,
    namespace,
    podSelector: '',
    podName,
    kubeContext,
    stepId: 0,
    releaseId: 0,
  });

  const clearCompare = () => {
    setReference(null);
    setTargetTenant(null);
    setChooseServiceOf(undefined);
    setConflicts([]);
  };

  const reset = () => {
    loadSeq.current++;
    clearCompare();
    setReloading(false);
    setDiscardAction(null);
    setPhase('describe');
    setError(null);
    setSupported(null);
    setUnsupportedReason(null);
    setConfigMaps([]);
    setSelected(null);
    setPristine(null);
    setValues({});
    setTruncated(false);
    setLastEdit(null);
    setNewKey('');
    setConfirmOpen(false);
    setSaving(false);
    setSaveMessage(null);
  };

  const describe = async () => {
    if (!agentBridge) return;
    reset();
    try {
      const res = await agentBridge.configDescribe(bridgeContext(), deploymentName);
      if (!res.success) {
        setError(res.error?.message || 'Failed to describe deployment');
        return;
      }
      const cfg = res.config;
      if (cfg?.supported === false) {
        setSupported(false);
        setUnsupportedReason(cfg.unsupportedReason || null);
      } else {
        setSupported(true);
        setConfigMaps(cfg?.configMaps ?? []);
      }
      setPhase('list');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to describe deployment');
    }
  };

  const closeDialog = () => {
    setOpen(false);
    reset();
    if (refreshOnClose.current) {
      refreshOnClose.current = false;
      onSaved?.();
    }
  };

  const handleOpenChange = (next: boolean) => {
    if (!next && saving) return;
    if (!next && hasChanges) {
      setDiscardAction('close');
      return;
    }
    if (!next) {
      closeDialog();
      return;
    }
    setOpen(true);
    describe();
  };

  const showList = () => {
    loadSeq.current++;
    clearCompare();
    setPhase('list');
    setSelected(null);
    setPristine(null);
    setValues({});
    setError(null);
    setSaveMessage(null);
  };

  const discardChanges = () => {
    const action = discardAction;
    setDiscardAction(null);
    if (action === 'list') {
      showList();
    } else {
      closeDialog();
    }
  };

  const selectConfigMap = async (cm: ConfigMapRef) => {
    if (!agentBridge) return;
    const seq = ++loadSeq.current;
    clearCompare();
    setSelected(cm);
    setPhase('editor');
    setLoadingKeys(true);
    setError(null);
    setSaveMessage(null);
    setLastEdit(null);
    setPristine(null);
    setValues({});
    setTruncated(false);

    try {
      const res = await agentBridge.configGet(bridgeContext(), cm.name);
      if (seq !== loadSeq.current) return;
      if (!res.success) {
        setError(res.error?.message || 'Failed to read ConfigMap');
        return;
      }
      const data = res.config?.data ?? {};
      setPristine(data);
      setValues({ ...data });
      setTruncated(!!res.config?.truncated);
    } catch (err) {
      if (seq !== loadSeq.current) return;
      setError(err instanceof Error ? err.message : 'Failed to read ConfigMap');
    } finally {
      if (seq === loadSeq.current) setLoadingKeys(false);
    }

    // Last-edit record is best-effort context, not required for editing
    try {
      const edit = await getLastConfigMapEdit(kubeContext ?? '', namespace, cm.name);
      if (seq === loadSeq.current) setLastEdit(edit);
    } catch {
      // ignore — the editor still works without it
    }
  };

  const changedKeys = Object.keys(diff.set).sort();
  const deletedKeys = [...diff.delete].sort();
  const hasChanges = changedKeys.length > 0 || deletedKeys.length > 0;

  const addKey = () => {
    const key = newKey.trim();
    if (!key || !KEY_RE.test(key) || key in values) return;
    setValues((prev) => ({ ...prev, [key]: '' }));
    setNewKey('');
  };

  /** Read the target's current data. Throws rather than returning partial data. */
  const readTarget = async (name: string) => {
    if (!agentBridge) throw new Error('Agent extension not available');
    const res = await agentBridge.configGet(bridgeContext(), name);
    if (!res.success) throw new Error(res.error?.message || 'Failed to read ConfigMap');
    if (res.config?.truncated) throw new Error('ConfigMap is now too large to edit (over 1 MiB)');
    return res.config?.data ?? {};
  };

  /** Adopt newer cluster data while keeping the unsaved edits on top of it */
  const rebase = (fresh: Record<string, string>, patch: ConfigPatch) => {
    setPristine(fresh);
    setValues(applyPatch(fresh, patch));
  };

  const toConflicts = (keys: string[], fresh: Record<string, string>): Conflict[] =>
    keys.map((key) => ({ key, current: key in fresh ? fresh[key] : undefined }));

  const reloadComparison = async () => {
    if (!selected || !pristine || !reference) return;
    const seq = loadSeq.current;
    const current = reference;
    setReloading(true);
    setError(null);
    setSaveMessage(null);
    try {
      const [fresh, data] = await Promise.all([
        readTarget(selected.name),
        readReferenceData(current.tenant, current.configMapName),
      ]);
      if (seq !== loadSeq.current) return;
      setConflicts(toConflicts(findConflicts(pristine, fresh, diff), fresh));
      rebase(fresh, diff);
      setReference({ ...current, data });
    } catch (err) {
      if (seq !== loadSeq.current) return;
      setError(err instanceof Error ? err.message : 'Failed to reload');
    } finally {
      if (seq === loadSeq.current) setReloading(false);
    }
  };

  const openPicker = (serviceOf?: CompareTenant) => {
    setChooseServiceOf(serviceOf);
    setError(null);
    setSaveMessage(null);
    setPhase('pick-reference');
  };

  const openConfirm = () => {
    // envFrom/volume consumers don't see the change until pods are recreated
    setRolloutRestart(
      !!selected?.consumedAs.some((c) => c === 'envFrom' || c === 'volume')
    );
    setConfirmOpen(true);
  };

  const handleSave = async () => {
    if (!agentBridge || !selected || !pristine || !hasChanges) return;
    setSaving(true);
    setError(null);
    setSaveMessage(null);
    setConflicts([]);

    try {
      // The dialog may have been open for a while: don't overwrite a key that
      // someone else changed in the meantime
      const fresh = await readTarget(selected.name);
      const conflictKeys = findConflicts(pristine, fresh, diff);
      if (conflictKeys.length > 0) {
        setConflicts(toConflicts(conflictKeys, fresh));
        rebase(fresh, diff);
        setConfirmOpen(false);
        return;
      }

      const applyRes = await agentBridge.configApply(bridgeContext(), selected.name, diff);
      if (!applyRes.success) {
        setError(applyRes.error?.message || 'Failed to apply ConfigMap changes');
        return;
      }

      let restarted = false;
      if (rolloutRestart) {
        const restartRes = await agentBridge.rolloutRestart(bridgeContext(), deploymentName);
        if (!restartRes.success) {
          // The edit is already applied — surface the restart failure without
          // presenting the whole save as failed
          setError(
            `Changes saved, but rollout restart failed: ${
              restartRes.error?.message || 'unknown error'
            }`
          );
        } else {
          restarted = true;
        }
      }

      // Persist last-edit + audit history — non-blocking: the edit is already applied
      try {
        await recordConfigMapEdit({
          kubeContext: kubeContext ?? '',
          namespace,
          configMapName: selected.name,
          deploymentName,
          patch: diff,
          before: beforeValuesFromData(fresh, diff),
          rolloutRestart: restarted,
          source: 'pods-ui',
        });
      } catch (persistErr) {
        console.error('Failed to record ConfigMap edit:', persistErr);
      }

      const now = new Date().toISOString();
      setLastEdit({
        deploymentName,
        rolloutRestart: restarted,
        editedAt: now,
        setKeys: changedKeys.length,
        deletedKeys: deletedKeys.length,
      });
      setHistoryRefreshKey((k) => k + 1);
      setSaveMessage(
        `Saved ${changedKeys.length} key${changedKeys.length === 1 ? '' : 's'}` +
          (deletedKeys.length > 0
            ? `, deleted ${deletedKeys.length} key${deletedKeys.length === 1 ? '' : 's'}`
            : '') +
          (restarted ? ` — rollout restart of ${deploymentName} triggered` : '')
      );
      // The applied state becomes the new pristine copy for further edits
      const saved = applyPatch(fresh, diff);
      setPristine(saved);
      setValues({ ...saved });
      setConfirmOpen(false);
      refreshOnClose.current = true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to apply ConfigMap changes');
    } finally {
      setSaving(false);
    }
  };

  const readOnly = truncated;
  const comparing = phase === 'compare' && !!reference && !!targetTenant && !!pristine;

  const conflictBanner = conflicts.length > 0 && (
    <div className="space-y-1 rounded-md bg-amber-50 p-3 text-sm text-amber-800">
      <p>
        {conflicts.length === 1 ? 'A key you edited was' : 'Keys you edited were'} changed on the
        cluster after you opened this ConfigMap. Your edits are kept but not saved. Check them,
        then save again to overwrite.
      </p>
      <ul className="space-y-0.5">
        {conflicts.map(({ key, current }) => (
          <li key={key} className="break-all font-mono text-xs">
            {key}: {current === undefined ? 'deleted' : `now ${maskValue(key, current) || '(empty)'}`}
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          title={
            agentSupported
              ? 'View/edit deployment config (ConfigMaps)'
              : `Config edit requires agent >= ${CONFIG_EDIT_MIN_VERSION}`
          }
          disabled={!agentSupported}
          onClick={(e) => e.stopPropagation()}
        >
          <Settings2 className="h-4 w-4" />
        </Button>
      </DialogTrigger>
      <DialogContent
        className={
          phase === 'compare'
            ? 'flex h-[90vh] w-[96vw] flex-col gap-3 overflow-hidden sm:max-w-[96vw] 2xl:max-w-[90rem]'
            : phase === 'pick-reference'
              ? 'flex max-h-[85vh] w-[92vw] flex-col overflow-hidden sm:max-w-2xl'
              : 'sm:max-w-2xl w-[92vw] max-h-[85vh] overflow-y-auto'
        }
        onClick={(e) => e.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle className="font-mono text-sm break-all">
            {deploymentName}{' '}
            <span className="text-slate-400 font-normal">
              {phase === 'compare' || phase === 'pick-reference' ? 'config compare' : 'config'}
            </span>
          </DialogTitle>
          <DialogDescription className={phase === 'compare' ? 'sr-only' : undefined}>
            ConfigMaps consumed by this Deployment in namespace{' '}
            <span className="font-mono">{namespace}</span>
          </DialogDescription>
        </DialogHeader>

        {phase === 'describe' && !error && (
          <div className="flex items-center gap-2 text-sm text-slate-500 py-6 justify-center">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading ConfigMaps…
          </div>
        )}

        {error && <ErrorBanner message={error} />}

        {phase === 'list' && supported === false && (
          <div className="p-3 bg-amber-50 text-amber-700 rounded-md text-sm">
            Config edit not supported for this workload
            {unsupportedReason ? `: ${unsupportedReason}` : ''}
          </div>
        )}

        {phase === 'list' && supported && (
          <div className="space-y-2">
            {configMaps.length === 0 && (
              <p className="text-sm text-slate-500 py-4 text-center">
                This Deployment does not reference any ConfigMaps.
              </p>
            )}
            {configMaps.map((cm) => (
              <button
                key={cm.name}
                type="button"
                className="w-full flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-left hover:bg-slate-50"
                onClick={() => selectConfigMap(cm)}
              >
                <span className="font-mono text-xs break-all">{cm.name}</span>
                <span className="flex items-center gap-1 shrink-0">
                  {cm.consumedAs.map((c) => (
                    <Badge key={c} variant="secondary" className="text-[10px]">
                      {c}
                    </Badge>
                  ))}
                </span>
              </button>
            ))}
          </div>
        )}

        {phase === 'pick-reference' && selected && (
          <ConfigReferencePicker
            kubeContext={kubeContext ?? ''}
            namespace={namespace}
            deploymentName={deploymentName}
            configMapName={selected.name}
            chooseServiceOf={chooseServiceOf}
            onPicked={(picked, target) => {
              setReference(picked);
              setTargetTenant(target);
              setPhase('compare');
            }}
            onCancel={() => setPhase(reference ? 'compare' : 'editor')}
          />
        )}

        {comparing && selected && (
          <>
            {conflictBanner}
            {saveMessage && (
              <div className="p-3 bg-emerald-50 text-emerald-700 rounded-md text-sm">
                {saveMessage}
              </div>
            )}
            <ConfigCompareView
              // A different reference starts with fresh filters and hidden secrets
              key={`${reference.tenant.id}/${reference.deploymentName}/${reference.configMapName}`}
              reference={reference}
              target={targetTenant}
              deploymentName={deploymentName}
              configMapName={selected.name}
              pristine={pristine}
              values={values}
              onValuesChange={setValues}
              onBack={() => setPhase('editor')}
              onChangeTenant={() => openPicker()}
              onChangeService={() => openPicker(reference.tenant)}
              onReload={reloadComparison}
              reloading={reloading}
            />
            <div className="flex items-center gap-3">
              <p className="min-w-0 flex-1 text-xs text-slate-500">
                Compares this ConfigMap only. Env set inline on the Deployment, from Secrets, or
                from other ConfigMaps is not included.
              </p>
              {hasChanges && (
                <>
                  <span className="text-sm text-slate-700">
                    {changedKeys.length + deletedKeys.length} staged for {targetTenant.name}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setValues({ ...pristine });
                      setConflicts([]);
                    }}
                  >
                    Discard
                  </Button>
                </>
              )}
              <Button size="sm" onClick={openConfirm} disabled={!hasChanges || saving || reloading}>
                Save changes
              </Button>
            </div>
          </>
        )}

        {phase === 'editor' && selected && (
          <div className="space-y-3 min-w-0">
            <div className="flex items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => (hasChanges ? setDiscardAction('list') : showList())}
              >
                <ChevronLeft className="h-4 w-4" />
                All ConfigMaps
              </Button>
              <span className="font-mono text-xs break-all">{selected.name}</span>
              <span className="flex items-center gap-1">
                {selected.consumedAs.map((c) => (
                  <Badge key={c} variant="secondary" className="text-[10px]">
                    {c}
                  </Badge>
                ))}
              </span>
              <Button
                variant="outline"
                size="sm"
                className="ml-auto"
                disabled={!pristine || truncated}
                title={truncated ? 'This ConfigMap is too large to compare' : undefined}
                onClick={() => {
                  if (reference) setPhase('compare');
                  else openPicker();
                }}
              >
                <GitCompareArrows className="h-4 w-4" />
                {reference ? `Compare with ${reference.tenant.name}` : 'Compare with…'}
              </Button>
            </div>

            {conflictBanner}

            {lastEdit && (
              <p className="text-xs text-slate-500">
                Last edited {formatRelativeTime(lastEdit.editedAt)} — {lastEdit.setKeys} key
                {lastEdit.setKeys === 1 ? '' : 's'} changed
                {lastEdit.deletedKeys > 0
                  ? `, ${lastEdit.deletedKeys} key${lastEdit.deletedKeys === 1 ? '' : 's'} deleted`
                  : ''}
                {lastEdit.rolloutRestart ? ', rollout restarted' : ''}
              </p>
            )}

            <ConfigMapHistoryPanel
              kubeContext={kubeContext ?? ''}
              namespace={namespace}
              configMapName={selected.name}
              refreshKey={historyRefreshKey}
            />

            {truncated && (
              <div className="p-3 bg-amber-50 text-amber-700 rounded-md text-sm">
                This ConfigMap is too large to display in full (truncated). Editing is disabled
                to avoid silent data loss.
              </div>
            )}

            {saveMessage && (
              <div className="p-3 bg-emerald-50 text-emerald-700 rounded-md text-sm">
                {saveMessage}
              </div>
            )}

            {loadingKeys ? (
              <div className="flex items-center gap-2 text-sm text-slate-500 py-6 justify-center">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading keys…
              </div>
            ) : (
              pristine && (
                <>
                  <div className="space-y-3">
                    {Object.keys(values)
                      .sort()
                      .map((key) => (
                        <div key={key} className="flex items-start gap-2">
                          <span
                            className="w-44 shrink-0 pt-2 font-mono text-xs break-all"
                            title={key}
                          >
                            {key}
                          </span>
                          <Textarea
                            value={values[key]}
                            onChange={(e) =>
                              setValues((prev) => ({ ...prev, [key]: e.target.value }))
                            }
                            className="font-mono text-xs min-h-9 flex-1"
                            disabled={readOnly}
                            spellCheck={false}
                          />
                          {!readOnly && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 shrink-0 text-red-600 hover:text-red-700"
                              title={`Delete key ${key}`}
                              onClick={() =>
                                setValues((prev) => {
                                  const next = { ...prev };
                                  delete next[key];
                                  return next;
                                })
                              }
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          )}
                        </div>
                      ))}
                  </div>

                  {!readOnly && (
                    <div className="flex items-center gap-2">
                      <Input
                        value={newKey}
                        onChange={(e) => setNewKey(e.target.value)}
                        placeholder="new-key"
                        className="font-mono text-xs w-44"
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addKey();
                          }
                        }}
                      />
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={addKey}
                        disabled={
                          !newKey.trim() || !KEY_RE.test(newKey.trim()) || newKey.trim() in values
                        }
                      >
                        <Plus className="h-4 w-4" />
                        Add key
                      </Button>
                    </div>
                  )}

                  {!readOnly && (
                    <div className="flex justify-end">
                      <Button onClick={openConfirm} disabled={!hasChanges || saving}>
                        {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Save changes'}
                      </Button>
                    </div>
                  )}
                </>
              )
            )}
          </div>
        )}
      </DialogContent>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent onClick={(e) => e.stopPropagation()}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Apply changes to <span className="font-mono">{selected?.name}</span>?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 break-words">
                <p>
                  Target: {targetTenant && <strong>{targetTenant.name} — </strong>}
                  <span className="font-mono">
                    {kubeContext || 'current context'} / {namespace}
                  </span>
                </p>
                <p>
                  {changedKeys.length} key{changedKeys.length === 1 ? '' : 's'} changed
                  {changedKeys.length > 0 && (
                    <span className="font-mono"> ({changedKeys.join(', ')})</span>
                  )}
                  {deletedKeys.length > 0 && (
                    <>
                      {' '}
                      — {deletedKeys.length} key{deletedKeys.length === 1 ? '' : 's'} deleted
                      <span className="font-mono"> ({deletedKeys.join(', ')})</span>
                    </>
                  )}
                  .
                </p>
                <p>
                  Changes apply per key. If someone else has changed one of these keys since you
                  opened it, nothing is saved. This changes the live cluster.
                </p>
                {copiedForReview.length > 0 && reference && (
                  <p className="rounded-md bg-amber-50 p-2 text-amber-800">
                    Copied unchanged from {reference.tenant.name}, and may point to its data or use
                    its credentials:{' '}
                    <span className="break-all font-mono">{copiedForReview.join(', ')}</span>
                  </p>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <Checkbox
              checked={rolloutRestart}
              onCheckedChange={(checked) => setRolloutRestart(checked === true)}
            />
            Rollout restart deployment <span className="font-mono">{deploymentName}</span>{' '}
            (only this Deployment)
          </label>
          {error && <ErrorBanner message={error} />}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                // Keep the dialog open while the async save runs
                e.preventDefault();
                handleSave();
              }}
              disabled={saving}
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Apply'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={discardAction !== null}
        onOpenChange={(next) => !next && setDiscardAction(null)}
      >
        <AlertDialogContent onClick={(e) => e.stopPropagation()}>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>
              {changedKeys.length + deletedKeys.length} change
              {changedKeys.length + deletedKeys.length === 1 ? ' has' : 's have'} not been saved to
              the cluster.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction onClick={discardChanges}>Discard</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}
