'use client';

import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Undo2,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  compareConfig,
  diffValue,
  maskValue,
  substituteTenant,
  tenantTokens,
  type CompareRow,
  type CompareState,
  type ConfigData,
  type ValueSegment,
} from '@/lib/config-compare';
import { customerEnvironmentLabel } from '@/lib/services/release-environment';
import type { CompareTenant, ConfigReference } from '@/components/pods/config-reference-picker';

type Filter = 'differences' | 'mentions' | 'all' | CompareState;

const GROUPS: { state: CompareState; title: string; tone: string }[] = [
  { state: 'missing', title: 'Missing in target', tone: 'text-red-700' },
  { state: 'different', title: 'Different', tone: 'text-amber-700' },
  { state: 'extra', title: 'Only in target', tone: 'text-blue-700' },
  { state: 'tenant-specific', title: 'Tenant-specific', tone: 'text-slate-600' },
  { state: 'same', title: 'Same', tone: 'text-slate-500' },
];

const ROW_GRID =
  'grid grid-cols-[minmax(0,13rem)_minmax(0,1fr)_2rem_minmax(0,1fr)_5rem] items-start gap-2';

const has = (data: ConfigData, key: string) => Object.prototype.hasOwnProperty.call(data, key);

interface ConfigCompareViewProps {
  reference: ConfigReference;
  target: CompareTenant;
  deploymentName: string;
  configMapName: string;
  /** Target data as last read from the cluster */
  pristine: ConfigData;
  /** Target draft, shared with the editor */
  values: ConfigData;
  onValuesChange: (update: (prev: ConfigData) => ConfigData) => void;
  onBack: () => void;
  onChangeTenant: () => void;
  onChangeService: () => void;
  onReload: () => void;
  reloading: boolean;
}

/** Side-by-side, key-aligned diff. Edits only touch the draft. */
export function ConfigCompareView({
  reference,
  target,
  deploymentName,
  configMapName,
  pristine,
  values,
  onValuesChange,
  onBack,
  onChangeTenant,
  onChangeService,
  onReload,
  reloading,
}: ConfigCompareViewProps) {
  const [filter, setFilter] = useState<Filter>('differences');
  const [query, setQuery] = useState('');
  const [revealAll, setRevealAll] = useState(false);
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<ReadonlySet<string>>(new Set());
  const [showTenantSpecific, setShowTenantSpecific] = useState(false);

  const tokens = useMemo(
    () => ({ reference: tenantTokens(reference.tenant), target: tenantTokens(target) }),
    [reference.tenant, target]
  );

  // States come from the saved data, not the draft, so rows stay in their
  // group while changes are staged. Keys that exist only in the draft are added.
  const draftKeys = Object.keys(values)
    .filter((key) => !has(pristine, key))
    .join('\n');
  const rows = useMemo(
    () =>
      compareConfig(reference.data, pristine, tokens, draftKeys ? draftKeys.split('\n') : []),
    [reference.data, pristine, tokens, draftKeys]
  );

  const count = (state: CompareState) => rows.filter((r) => r.state === state).length;
  const sameCount = count('same');
  const mentionCount = rows.filter((r) => r.mentionsReference).length;
  const filters: { id: Filter; label: string; count: number }[] = [
    { id: 'differences', label: 'Differences', count: rows.length - sameCount },
    { id: 'missing', label: 'Missing', count: count('missing') },
    { id: 'different', label: 'Different', count: count('different') },
    { id: 'extra', label: 'Only in target', count: count('extra') },
    { id: 'tenant-specific', label: 'Tenant-specific', count: count('tenant-specific') },
    { id: 'same', label: 'Same', count: sameCount },
    { id: 'all', label: 'All', count: rows.length },
  ];

  const q = query.trim().toLowerCase();
  const visible = rows.filter((row) => {
    if (filter === 'differences' && row.state === 'same') return false;
    if (filter === 'mentions' && !row.mentionsReference) return false;
    if (!['differences', 'mentions', 'all'].includes(filter) && row.state !== filter) return false;
    if (!q) return true;
    // Search what is on screen, so masked values can't be probed by accident
    const shown = [row.reference, has(values, row.key) ? values[row.key] : undefined].map((v) =>
      v === undefined ? '' : isRevealed(row.key) ? v : maskValue(row.key, v)
    );
    return [row.key, ...shown].some((text) => text.toLowerCase().includes(q));
  });

  function isRevealed(key: string) {
    return revealAll || revealed.has(key);
  }

  const toggle = (
    setter: typeof setEditing,
    key: string,
    on?: boolean
  ) =>
    setter((prev) => {
      const next = new Set(prev);
      if (on ?? !next.has(key)) next.add(key);
      else next.delete(key);
      return next;
    });

  const setValue = (key: string, value: string) =>
    onValuesChange((prev) => ({ ...prev, [key]: value }));

  const removeKey = (key: string) => {
    toggle(setEditing, key, false);
    onValuesChange((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const undo = (key: string) => {
    if (has(pristine, key)) setValue(key, pristine[key]);
    else removeKey(key);
    toggle(setEditing, key, false);
  };

  const stage = (row: CompareRow) => {
    if (row.reference === undefined) return;
    setValue(row.key, row.reference);
    // Risky values open for editing, with the reason shown next to them —
    // unless that would put a hidden credential on screen
    const hidden = !isRevealed(row.key) && maskValue(row.key, row.reference) !== row.reference;
    if (row.reviewReasons.length > 0 && !hidden) toggle(setEditing, row.key, true);
  };

  const missingVisible = visible.filter((r) => r.state === 'missing' && !has(values, r.key));
  const bulkRows = missingVisible.filter((r) => r.reviewReasons.length === 0);
  const stageMissing = () =>
    onValuesChange((prev) => ({
      ...prev,
      ...Object.fromEntries(bulkRows.map((r) => [r.key, r.reference as string])),
    }));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div>
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ChevronLeft className="h-4 w-4" />
          Back to editor
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="min-w-0 rounded-md border bg-slate-50 px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-slate-500">Reference (read-only)</span>
            <span className="flex gap-1">
              <Button variant="outline" size="xs" onClick={onChangeTenant}>
                Change tenant
              </Button>
              <Button variant="outline" size="xs" onClick={onChangeService}>
                Change service
              </Button>
            </span>
          </div>
          <TenantLine
            tenant={reference.tenant}
            deploymentName={reference.deploymentName}
            configMapName={reference.configMapName}
          />
        </div>
        <div className="min-w-0 rounded-md border border-blue-200 bg-blue-50/50 px-3 py-2">
          <div className="flex h-6 items-center">
            <span className="text-[11px] font-medium text-blue-700">Target (editable)</span>
          </div>
          <TenantLine
            tenant={target}
            deploymentName={deploymentName}
            configMapName={configMapName}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {filters.map((f) => (
          <Button
            key={f.id}
            size="xs"
            variant={filter === f.id ? 'default' : 'outline'}
            aria-pressed={filter === f.id}
            onClick={() => setFilter(f.id)}
          >
            {f.label} {f.count}
          </Button>
        ))}
        {mentionCount > 0 && (
          <Button
            size="xs"
            variant={filter === 'mentions' ? 'default' : 'outline'}
            aria-pressed={filter === 'mentions'}
            className={filter === 'mentions' ? '' : 'border-amber-300 text-amber-700'}
            title={`Target values that contain ${reference.tenant.name}'s namespace or domain`}
            onClick={() => setFilter('mentions')}
          >
            <AlertTriangle />
            Mentions {reference.tenant.name} {mentionCount}
          </Button>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <div className="relative">
            <Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter keys or values"
              aria-label="Filter keys or values"
              className="h-7 w-48 pl-7 text-xs md:text-xs"
            />
          </div>
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              setRevealAll(!revealAll);
              setRevealed(new Set());
            }}
          >
            {revealAll ? <EyeOff /> : <Eye />}
            {revealAll ? 'Hide secrets' : 'Reveal secrets'}
          </Button>
          <Button size="xs" variant="outline" onClick={onReload} disabled={reloading}>
            {reloading ? <Loader2 className="animate-spin" /> : <RefreshCw />}
            Reload
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto rounded-md border">
        <div className="min-w-[48rem]">
          {visible.length === 0 && (
            <p className="py-8 text-center text-sm text-slate-500">
              {q
                ? 'No keys match this filter.'
                : filter === 'differences'
                  ? `All ${rows.length} keys match.`
                  : 'No keys in this group.'}
            </p>
          )}
          {GROUPS.map((group) => {
            const groupRows = visible.filter((r) => r.state === group.state);
            if (groupRows.length === 0) return null;
            // Expected differences stay folded unless asked for
            const foldable = group.state === 'tenant-specific' && filter === 'differences' && !q;
            const folded = foldable && !showTenantSpecific;
            return (
              <section key={group.state} aria-label={group.title}>
                <div className="sticky top-0 z-10 flex h-9 items-center gap-2 border-b bg-slate-50 px-3">
                  <button
                    type="button"
                    disabled={!foldable}
                    aria-expanded={!folded}
                    onClick={() => setShowTenantSpecific((v) => !v)}
                    className={`flex items-center gap-1 text-xs font-semibold ${group.tone}`}
                  >
                    {foldable &&
                      (folded ? (
                        <ChevronRight className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ))}
                    {group.title} ({groupRows.length})
                  </button>
                  {group.state === 'tenant-specific' && (
                    <span className="text-xs text-slate-500">
                      differ only by namespace or domain
                    </span>
                  )}
                  {group.state === 'missing' && missingVisible.length > 0 && (
                    <span className="ml-auto flex items-center gap-2 text-xs text-slate-500">
                      {missingVisible.length > bulkRows.length &&
                        `${missingVisible.length - bulkRows.length} to review`}
                      {bulkRows.length > 0 && (
                        <Button size="xs" variant="outline" onClick={stageMissing}>
                          Stage {bulkRows.length} missing key{bulkRows.length === 1 ? '' : 's'}
                          <ArrowRight />
                        </Button>
                      )}
                    </span>
                  )}
                </div>
                {!folded &&
                  groupRows.map((row) => {
                    const suggestion =
                      row.reference !== undefined
                        ? substituteTenant(row.reference, tokens.reference, tokens.target)
                        : undefined;
                    return (
                      <Row
                        key={row.key}
                        row={row}
                        value={has(values, row.key) ? values[row.key] : undefined}
                        targetName={target.name}
                        referenceName={reference.tenant.name}
                        suggestion={suggestion === row.reference ? undefined : suggestion}
                        revealed={isRevealed(row.key)}
                        revealAll={revealAll}
                        editing={editing.has(row.key)}
                        onToggleReveal={() => toggle(setRevealed, row.key)}
                        onEdit={(on) => {
                          // Editing an unset key starts from an empty value
                          if (on && !has(values, row.key)) setValue(row.key, '');
                          toggle(setEditing, row.key, on);
                        }}
                        onChange={(value) => setValue(row.key, value)}
                        onStage={() => stage(row)}
                        onRemove={() => removeKey(row.key)}
                        onUndo={() => undo(row.key)}
                      />
                    );
                  })}
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function TenantLine({
  tenant,
  deploymentName,
  configMapName,
}: {
  tenant: CompareTenant;
  deploymentName: string;
  configMapName: string;
}) {
  return (
    <>
      <div className="flex items-center gap-2">
        <span className="truncate text-sm font-medium">{tenant.name}</span>
        {tenant.environment && (
          <Badge variant="secondary" className="text-[10px]">
            {customerEnvironmentLabel(tenant.environment)}
          </Badge>
        )}
      </div>
      <div className="break-all font-mono text-[11px] text-slate-500">
        {tenant.clusterName} / {tenant.namespace} / {deploymentName} / {configMapName}
      </div>
    </>
  );
}

interface RowProps {
  row: CompareRow;
  /** Draft value; undefined = not set */
  value?: string;
  targetName: string;
  referenceName: string;
  /** Reference value rewritten for the target tenant, when that changes it */
  suggestion?: string;
  revealed: boolean;
  revealAll: boolean;
  editing: boolean;
  onToggleReveal: () => void;
  onEdit: (on: boolean) => void;
  onChange: (value: string) => void;
  onStage: () => void;
  onRemove: () => void;
  onUndo: () => void;
}

function Row({
  row,
  value,
  targetName,
  referenceName,
  suggestion,
  revealed,
  revealAll,
  editing,
  onToggleReveal,
  onEdit,
  onChange,
  onStage,
  onRemove,
  onUndo,
}: RowProps) {
  const { key, reference } = row;
  const show = (v: string) => (revealed ? v : maskValue(key, v));
  const shownReference = reference === undefined ? undefined : show(reference);
  const shownValue = value === undefined ? undefined : show(value);
  const masksSomething =
    (reference !== undefined && maskValue(key, reference) !== reference) ||
    (value !== undefined && maskValue(key, value) !== value);

  const diff =
    shownReference !== undefined && shownValue !== undefined
      ? diffValue(shownReference, shownValue)
      : null;
  const differs = reference !== undefined && value !== undefined && reference !== value;
  const staged = value !== row.target;
  const copiedForReview = staged && row.reviewReasons.length > 0 && value === reference;

  return (
    <div
      data-key={key}
      className={`border-b px-3 py-2 last:border-b-0 ${staged ? 'bg-emerald-50/60' : ''}`}
    >
      <div className={ROW_GRID}>
        <div className="min-w-0 space-y-1">
          <div className="break-all font-mono text-xs">{key}</div>
          <div className="flex flex-wrap gap-1">
            {staged && (
              <Badge className="bg-emerald-100 text-[10px] text-emerald-800">Staged</Badge>
            )}
            {row.state !== 'same' && row.reviewReasons.length > 0 && (
              <Badge
                className="bg-amber-100 text-[10px] text-amber-800"
                title={row.reviewReasons.join('\n')}
              >
                <AlertTriangle />
                Review
              </Badge>
            )}
            {row.whitespaceOnly && !staged && (
              <Badge variant="outline" className="text-[10px]">
                Whitespace only
              </Badge>
            )}
            {diff?.orderOnly && (
              <Badge variant="outline" className="text-[10px]">
                Order only
              </Badge>
            )}
            {differs && shownReference === shownValue && (
              <Badge variant="outline" className="text-[10px]">
                Differs (hidden)
              </Badge>
            )}
            {row.mentionsReference && !staged && (
              <Badge className="bg-amber-100 text-[10px] text-amber-800">
                Mentions {referenceName}
              </Badge>
            )}
          </div>
        </div>

        <ValueCell value={shownReference} segments={diff?.reference} tone="bg-red-100 text-red-900" />

        <div>
          {reference !== undefined && value !== reference && (
            <Button
              variant="outline"
              size="icon-xs"
              title={`Copy to ${targetName}`}
              aria-label={`Copy ${key} to ${targetName}`}
              onClick={onStage}
            >
              <ArrowRight />
            </Button>
          )}
        </div>

        {editing && value !== undefined ? (
          <Textarea
            autoFocus
            value={value}
            onChange={(e) => onChange(e.target.value)}
            aria-label={`${key} in ${targetName}`}
            className="max-h-60 min-h-8 bg-white px-2 py-1 font-mono text-xs md:text-xs"
            spellCheck={false}
          />
        ) : (
          <ValueCell
            value={shownValue}
            segments={diff?.target}
            tone="bg-emerald-100 text-emerald-900"
            removed={value === undefined && row.target !== undefined ? show(row.target) : undefined}
          />
        )}

        <div className="flex flex-wrap justify-end gap-0.5">
          {editing && value !== undefined ? (
            <IconButton label={`Finish editing ${key}`} onClick={() => onEdit(false)}>
              <Check />
            </IconButton>
          ) : (
            <IconButton label={`Edit ${key}`} onClick={() => onEdit(true)}>
              <Pencil />
            </IconButton>
          )}
          {staged ? (
            <IconButton label={`Undo ${key}`} onClick={onUndo}>
              <Undo2 />
            </IconButton>
          ) : (
            value !== undefined && (
              <IconButton
                label={`Delete ${key} from ${targetName}`}
                className="text-red-600 hover:text-red-700"
                onClick={onRemove}
              >
                <Trash2 />
              </IconButton>
            )
          )}
          {masksSomething && !revealAll && (
            <IconButton
              label={revealed ? `Hide ${key}` : `Reveal ${key}`}
              onClick={onToggleReveal}
            >
              {revealed ? <EyeOff /> : <Eye />}
            </IconButton>
          )}
        </div>
      </div>

      {copiedForReview && (
        <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-800">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>
            Copied from {referenceName}. {row.reviewReasons.join('. ')}. Check it is right for{' '}
            {targetName}.
          </span>
          {suggestion !== undefined && (
            <Button size="xs" variant="outline" onClick={() => onChange(suggestion)}>
              Use {targetName}’s namespace/domain
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function IconButton({
  label,
  className = '',
  onClick,
  children,
}: {
  label: string;
  className?: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      title={label}
      aria-label={label}
      className={className}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

/** Make whitespace inside a changed part visible */
const showWhitespace = (text: string) =>
  text.replace(/\r/g, '␍').replace(/\n/g, '↵\n').replace(/\t/g, '⇥').replace(/ /g, '·');

function ValueCell({
  value,
  segments,
  tone,
  removed,
}: {
  value?: string;
  segments?: ValueSegment[];
  tone: string;
  /** Saved value that the draft deletes */
  removed?: string;
}) {
  const box = 'max-h-40 min-w-0 overflow-auto whitespace-pre-wrap break-all font-mono text-xs py-0.5';
  if (value === undefined) {
    return removed !== undefined ? (
      <div className={`${box} text-slate-400`}>
        <span className="line-through">{removed || '(empty)'}</span>
        <span className="ml-2 font-sans text-red-700">will be deleted</span>
      </div>
    ) : (
      <div className={`${box} font-sans italic text-slate-400`}>not set</div>
    );
  }
  if (value === '') return <div className={`${box} font-sans italic text-slate-500`}>(empty)</div>;
  return (
    <div className={box}>
      {segments
        ? segments.map((segment, i) =>
            segment.changed ? (
              <mark key={i} className={`rounded-sm ${tone}`}>
                {showWhitespace(segment.text)}
              </mark>
            ) : (
              <span key={i}>{segment.text}</span>
            )
          )
        : value}
    </div>
  );
}
