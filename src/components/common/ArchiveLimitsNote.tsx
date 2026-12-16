import React from 'react';
import { Images, Film, NotebookPen, Layers } from 'lucide-react';
import { PLATFORM_CONFIG } from '../../config/platform';

/**
 * What one archive can hold, as a small designed panel rather than a list of
 * sentences. It is reference information for anyone who goes looking for it:
 * no running counts, no per-user numbers, and it never appears on an archive
 * page a visitor is browsing.
 */
export const ArchiveLimitsPanel: React.FC<{ className?: string; tone?: 'dark' | 'light' }> = ({
  className = '',
  tone = 'dark'
}) => {
  const limits = PLATFORM_CONFIG.limits;
  const isLight = tone === 'light';

  const rows = [
    {
      icon: Images,
      label: 'Photos',
      value: `${limits.maxArchivePhotos}`,
      unit: 'in total',
      note: 'One total for the whole archive: Media Vault, Journey and Memory Notes combined. Not per section.'
    },
    {
      icon: Film,
      label: 'Media Vault + Journey',
      value: `${limits.maxVaultJourneyVideos}`,
      unit: 'videos',
      note: 'Shared between those two sections, split however you like.'
    },
    {
      icon: NotebookPen,
      label: 'Memory Notes',
      value: `${limits.maxWallVideos}`,
      unit: 'videos',
      note: 'Their own allowance, on top of the shared one.'
    },
    {
      icon: Layers,
      label: 'Videos in total',
      value: `${limits.maxArchiveVideos}`,
      unit: 'across the archive',
      note: 'The most videos one archive can hold, all sections counted.'
    }
  ];

  return (
    <div
      className={`rounded-2xl border p-3 sm:p-4 ${
        isLight
          ? 'border-stone-300 bg-stone-100 text-stone-800'
          : 'border-amber-400/20 bg-neutral-900/90 text-neutral-200'
      } ${className}`}
      role="group"
      aria-label="What an archive can hold"
    >
      <div className={`mb-2.5 flex items-center gap-2 text-[10px] font-mono uppercase tracking-[0.16em] ${isLight ? 'text-stone-500' : 'text-amber-300/80'}`}>
        <span className={`h-1.5 w-1.5 rounded-full ${isLight ? 'bg-amber-700' : 'bg-amber-400'}`} />
        <span>What an archive can hold</span>
      </div>

      <div className="space-y-2">
        {rows.map((row) => (
          <div key={row.label} className="flex items-start gap-2.5">
            <span
              className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${
                isLight ? 'bg-amber-100 text-amber-800' : 'bg-amber-400/10 text-amber-300'
              }`}
              aria-hidden="true"
            >
              <row.icon className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-1.5">
                <span className="text-[12px] font-semibold leading-tight">{row.label}</span>
                <span className={`text-[12px] font-mono tabular-nums ${isLight ? 'text-amber-800' : 'text-amber-300'}`}>
                  {row.value}
                </span>
                <span className={`text-[10px] ${isLight ? 'text-stone-500' : 'text-neutral-400'}`}>{row.unit}</span>
              </div>
              <p className={`mt-0.5 text-[10px] leading-snug ${isLight ? 'text-stone-500' : 'text-neutral-500'}`}>{row.note}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
