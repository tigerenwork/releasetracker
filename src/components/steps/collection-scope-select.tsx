'use client';

import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export interface ScopeCollectionOption {
  id: number;
  name: string;
  customerIds: number[];
  customerCount: number;
  isActive?: boolean | null;
}

interface CollectionScopeSelectProps {
  collections: ScopeCollectionOption[];
  value: number[];
  onChange: (collectionIds: number[]) => void;
}

export function CollectionScopeSelect({ collections, value, onChange }: CollectionScopeSelectProps) {
  const [search, setSearch] = useState('');
  const selected = new Set(value);
  const selectedCollections = value.map((id) => collections.find((collection) => collection.id === id));
  const hasInactiveSelection = selectedCollections.some((collection) => collection?.isActive === false);

  const visibleCollections = useMemo(() => {
    const query = search.trim().toLowerCase();
    return collections.filter((collection) => !query || collection.name.toLowerCase().includes(query));
  }, [collections, search]);

  const matchedCustomerCount = useMemo(() => {
    const selectedIds = new Set(value);
    const ids = new Set<number>();
    for (const collection of collections) {
      if (selectedIds.has(collection.id) && collection.isActive !== false) {
        for (const customerId of collection.customerIds) ids.add(customerId);
      }
    }
    return ids.size;
  }, [collections, value]);

  const toggleCollection = (collectionId: number, checked: boolean) => {
    const next = new Set(value);
    if (checked) next.add(collectionId);
    else next.delete(collectionId);
    onChange(Array.from(next).sort((a, b) => a - b));
  };

  return (
    <div className="space-y-3 rounded-md border bg-slate-50 p-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <Label>Customer collections</Label>
          <p className="mt-1 text-xs text-slate-500">
            Multiple collections use OR: customers in any selected collection receive this step.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant={value.length === 0 ? 'default' : 'outline'}
          onClick={() => onChange([])}
        >
          All enrolled customers
        </Button>
      </div>

      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map((id, index) => {
            const collection = selectedCollections[index];
            return (
              <Badge key={id} variant="secondary" className="gap-1 pr-1">
                {collection?.name ?? `Collection #${id}`}
                <button
                  type="button"
                  className="ml-1 rounded px-1 text-xs hover:bg-slate-200"
                  onClick={() => toggleCollection(id, false)}
                  aria-label={`Remove ${collection?.name ?? id}`}
                >
                  ×
                </button>
              </Badge>
            );
          })}
        </div>
      )}

      {collections.length > 0 && (
        <Input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search collections..."
          className="bg-white"
        />
      )}

      <div className="max-h-44 space-y-2 overflow-auto rounded border bg-white p-2">
        {visibleCollections.length === 0 ? (
          <p className="py-2 text-center text-xs text-slate-400">No matching active collections.</p>
        ) : (
          visibleCollections.map((collection) => {
            const id = `scope-collection-${collection.id}`;
            return (
              <div key={collection.id} className="flex items-center gap-2">
                <Checkbox
                  id={id}
                  checked={selected.has(collection.id)}
                  onCheckedChange={(checked) => toggleCollection(collection.id, checked === true)}
                />
                <Label htmlFor={id} className="flex-1 cursor-pointer font-normal">
                  {collection.name}
                  <span className="ml-1 text-xs text-slate-400">
                    ({collection.customerCount} {collection.customerCount === 1 ? 'customer' : 'customers'})
                  </span>
                  {collection.isActive === false && (
                    <span className="ml-1 text-xs text-amber-600">(inactive — remove or replace)</span>
                  )}
                </Label>
              </div>
            );
          })
        )}
      </div>

      <p className="text-xs text-slate-500">
        {value.length === 0
          ? 'Applies to every customer enrolled in this release.'
          : `Currently matches ${matchedCustomerCount} active ${matchedCustomerCount === 1 ? 'customer' : 'customers'}.`}
      </p>
      {hasInactiveSelection && (
        <p className="text-xs text-amber-700">
          Remove inactive collections before saving a new scope.
        </p>
      )}
    </div>
  );
}
