import { useToast } from '@/components/toast/ToastContext';
import { remove, undoRemove } from '@/lib/api/stages';

export function useStageDeletion() {
  const toast = useToast();

  return async function deleteStage(
    stage: { id: string; championshipId: string; seasonId: string },
    grouped: boolean,
    refresh: () => Promise<unknown>,
  ) {
    const undoId = await remove(stage, grouped);
    toast.success('Этап удалён', undoId ? {
      label: 'Отменить удаление',
      run: () => void restore(undoId),
    } : undefined);

    async function restore(id: string) {
      try {
        await undoRemove(stage.championshipId, stage.seasonId, id);
        await refresh();
        toast.success('Этап восстановлен');
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Не удалось восстановить этап');
      }
    }
  };
}
