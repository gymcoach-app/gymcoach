'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { TriangleAlert } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { toast } from 'sonner';
import { countRefusedLegacySets, discardRefusedLegacySets } from '@/lib/sync';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';

// Sets the sync gave up sending for this account (issue #496): queued on this
// device before rows recorded their owner, and refused by the server (404) to
// this account LEGACY_REFUSAL_CAP times. Either their workout was deleted, or
// they belong to another account of this device, which still sends them when
// it signs in. The app cannot tell which, so it asks: keep them, or discard
// them. Nothing is deleted without that answer.
//
// Only the number is shown, never the sets themselves: they may be someone
// else's (issue #490).
//
// Silent when there is nothing to decide, which is the case for almost
// everybody.
export function UnsentSetsNotice({ userId }: { userId: string | null }) {
  const t = useTranslations('common.offline');
  const [discarding, setDiscarding] = useState(false);

  const count = useLiveQuery(
    async () => {
      if (!userId) return 0;
      try {
        return await countRefusedLegacySets(userId);
      } catch {
        return 0;
      }
    },
    [userId],
    0,
  );

  if (!userId || count === 0) return null;

  async function handleDiscard() {
    if (!userId) return;
    setDiscarding(true);
    try {
      await discardRefusedLegacySets(userId);
    } catch {
      toast.error(t('unsentDiscardError'));
    } finally {
      setDiscarding(false);
    }
  }

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1.5 px-2 text-xs text-amber-600 hover:text-amber-600 dark:text-amber-400 dark:hover:text-amber-400"
          aria-label={t('unsentTitle')}
        >
          <TriangleAlert className="size-3.5" />
          <span>{count}</span>
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('unsentTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{t('unsentDescription', { count })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={discarding}>{t('unsentKeep')}</AlertDialogCancel>
          <AlertDialogAction
            onClick={handleDiscard}
            disabled={discarding}
            className="bg-rose-600 text-white hover:bg-rose-700"
          >
            {t('unsentDiscard')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
