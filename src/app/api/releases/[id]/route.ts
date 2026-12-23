import { NextRequest, NextResponse } from 'next/server';
import { getReleaseById } from '@/lib/actions/releases';
import { listCollections } from '@/lib/actions/customer-collections';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const releaseId = parseInt(id);
    const [release, collections] = await Promise.all([
      getReleaseById(releaseId),
      listCollections(),
    ]);

    if (!release) {
      return NextResponse.json({ error: 'Release not found' }, { status: 404 });
    }

    return NextResponse.json({
      ...release,
      collections: collections.map((collection) => ({
        id: collection.id,
        name: collection.name,
        isActive: collection.isActive,
        customerIds: collection.members
          .filter((member) => member.customer?.isActive)
          .map((member) => member.customerId),
        customerCount: collection.members.filter((member) => member.customer?.isActive).length,
      })),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Internal server error' },
      { status: 500 }
    );
  }
}
