import Link from 'next/link';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ReleaseList } from '@/components/releases/release-list';
import { listReleases } from '@/lib/actions/releases';
import { listCustomers } from '@/lib/actions/customers';
import { listCollections } from '@/lib/actions/customer-collections';

// Force dynamic rendering to avoid static generation during build
export const dynamic = 'force-dynamic';

export default async function ReleasesPage() {
  const [releases, allCustomers, collections] = await Promise.all([
    listReleases(),
    listCustomers(),
    listCollections(),
  ]);

  // Collection chips for the activate dialog (active members only)
  const collectionOptions = collections.map((collection) => ({
    id: collection.id,
    name: collection.name,
    customerIds: collection.members
      .filter((m) => m.customer?.isActive)
      .map((m) => m.customerId),
  }));

  const drafts = releases.filter(r => r.status === 'draft');
  const active = releases.filter(r => r.status === 'active');
  const archived = releases.filter(r => r.status === 'archived');

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold text-slate-900">Releases</h1>
          <p className="text-slate-600 mt-1">
            Manage your deployment releases
          </p>
        </div>
        <Link href="/releases/new">
          <Button>
            <Plus className="w-4 h-4 mr-2" />
            Create Release
          </Button>
        </Link>
      </div>

      <Tabs defaultValue="active" className="w-full">
        <TabsList>
          <TabsTrigger value="active">
            Active ({active.length})
          </TabsTrigger>
          <TabsTrigger value="draft">
            Drafts ({drafts.length})
          </TabsTrigger>
          <TabsTrigger value="archived">
            Archived ({archived.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="active" className="mt-6">
          <ReleaseList releases={active} customers={allCustomers} collections={collectionOptions} />
        </TabsContent>

        <TabsContent value="draft" className="mt-6">
          <ReleaseList releases={drafts} customers={allCustomers} collections={collectionOptions} />
        </TabsContent>

        <TabsContent value="archived" className="mt-6">
          <ReleaseList releases={archived} customers={allCustomers} collections={collectionOptions} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
