'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cloneRelease } from '@/lib/actions/releases';
import type { Release, ReleaseEnvironmentScope } from '@/lib/db/schema';

interface CloneReleaseDialogProps {
  release: Release | null;
  onClose: () => void;
}

export function CloneReleaseDialog({ release, onClose }: CloneReleaseDialogProps) {
  const [name, setName] = useState('');
  const [scope, setScope] = useState<ReleaseEnvironmentScope>('test_uat');
  const [error, setError] = useState<string | null>(null);
  const [isCloning, setIsCloning] = useState(false);

  useEffect(() => {
    if (!release) return;
    setName(`${release.name} (Copy)`);
    setScope(release.environmentScope ?? 'test_uat');
    setError(null);
  }, [release]);

  const handleClone = async () => {
    if (!release || !name.trim()) return;
    setIsCloning(true);
    setError(null);
    try {
      await cloneRelease(release.id, name.trim(), scope);
      onClose();
      window.location.reload();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Failed to clone release');
    } finally {
      setIsCloning(false);
    }
  };

  return (
    <Dialog open={!!release} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Clone Release</DialogTitle>
          <DialogDescription>
            Templates and collection scopes are copied. Customers and execution results are not copied.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="clone-release-name">Release name</Label>
            <Input id="clone-release-name" value={name} onChange={(event) => setName(event.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Environment scope</Label>
            <Select value={scope} onValueChange={(value) => setScope(value as ReleaseEnvironmentScope)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="test_uat">Test/UAT</SelectItem>
                <SelectItem value="production">Production</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-slate-500">
              Update Jenkins branch mappings for the target scope before activation.
            </p>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isCloning}>Cancel</Button>
          <Button onClick={handleClone} disabled={isCloning || !name.trim()}>
            {isCloning ? 'Cloning...' : 'Clone'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
