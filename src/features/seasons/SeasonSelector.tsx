import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronDown, Plus } from 'lucide-react';
import type { Season } from '@/types';

interface Props {
  seasons: Season[];
  seasonId: string;
  onChange: (seasonId: string) => void;
  onCreate?: () => Promise<boolean>;
  creating?: boolean;
}

export function SeasonSelector({ seasons, seasonId, onChange, onCreate, creating }: Props) {
  const [open, setOpen] = useState(false);
  const current = seasons.find((s) => s.id === seasonId);

  async function handleCreate() {
    if (await onCreate?.()) setOpen(false);
  }

  return (
    <div className="relative">
      <button
        onClick={() => setOpen(!open)}
        className="flex items-center gap-2 px-3 py-1.5 text-xs uppercase tracking-badge rounded glass-subtle hover:border-lime-primary/40 transition"
      >
        <span className="text-text-secondary">Сезон:</span>
        <span className="font-bold text-text-primary">{current?.name ?? '—'}</span>
        <ChevronDown size={12} className={`text-text-secondary transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />}
      <AnimatePresence>
      {open && (
          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95 }}
            transition={{ type: 'spring', stiffness: 500, damping: 45 }}
            style={{ transformOrigin: 'top right' }}
            className="absolute right-0 top-full mt-1 z-50 min-w-[180px] glass rounded border border-ink-border shadow-lg">
            {seasons.map((s) => (
              <button
                key={s.id}
                onClick={() => { onChange(s.id); setOpen(false); }}
                className={[
                  'w-full text-left px-3 py-2 text-sm transition flex items-center justify-between',
                  s.id === seasonId
                    ? 'text-lime-primary bg-lime-primary/10'
                    : 'text-text-secondary hover:text-text-primary hover:bg-ink-elevated',
                ].join(' ')}
              >
                <span>{s.name}</span>
                <span className="flex items-center gap-2">
                  {s.isActive && <span className="text-3xs uppercase tracking-badge text-lime-muted">активный</span>}
                  {s.finishedAt !== null && <span className="text-3xs uppercase tracking-badge text-text-muted">завершён</span>}
                </span>
              </button>
            ))}
            {onCreate && (
              <button
                onClick={handleCreate}
                disabled={creating}
                className="w-full text-left px-3 py-2 text-sm text-lime-primary hover:bg-lime-primary/10 transition flex items-center gap-2 border-t border-ink-border"
              >
                <Plus size={12} />
                {creating ? 'Создание...' : 'Новый сезон'}
              </button>
            )}
          </motion.div>
      )}
      </AnimatePresence>
    </div>
  );
}