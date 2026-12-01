// app/(app)/draw/[tournamentId]/overlay/page.tsx
"use client";

import { use } from 'react';
import { GroupDrawBroadcast } from '@/components/groups/GroupDrawBroadcast';

/** Public broadcast of the group draw: an OBS / vMix Browser Source at 1920x1080. */
export default function GroupDrawOverlayPage({ params }: { params: Promise<{ tournamentId: string }> }) {
  const { tournamentId } = use(params);
  return <GroupDrawBroadcast tournamentId={tournamentId} />;
}
