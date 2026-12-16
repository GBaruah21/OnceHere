import React from 'react';
import { Images, Film, NotebookPen, Users, FileImage } from 'lucide-react';
import { PLATFORM_CONFIG } from '../../config/platform';

/**
 * What one archive can hold, written for the person making the archive: the
 * everyday things first, then the file sizes. Reference information only, no
 * running counts, and never shown on an archive page a visitor is browsing.
 */
export const ArchiveLimitsPanel: React.FC<{ className?: string; tone?: 'dark' | 'light' }> = ({
  className = '',
  tone = 'dark'
}) => {
  const limits = PLATFORM_CONFIG.limits;
  const isLight = tone === 'light';

  const groups: Array<{
    title: string;
    rows: Array<{ icon: React.ComponentType<{ className?: string }>; label: string; value: string; note: string }>;
  }> = [
    {
      title: 'What you add',
      rows: [
        {
          icon: Images,
          label: 'Photos, Media Vault and Journey',
          value: `${limits.maxArchivePhotos} in the whole archive`,
          note: 'One total for the archive, not per section. Photos visitors attach to Memory Wall notes count towards this same 125.'
        },
        {
          icon: Film,
          label: 'Videos, Media Vault and Journey',
          value: `${limits.maxVaultJourneyVideos} together`,
          note: 'One shared number for both, so you decide how many go in each. There is no fixed split.'
        }
      ]
    },
    {
      title: 'What visitors leave on the Memory Wall',
      rows: [
        {
          icon: NotebookPen,
          label: 'Written notes',
          value: 'no limit',
          note: 'Anyone opening the archive can leave a note, no account needed. Each note is up to 500 characters.'
        },
        {
          icon: FileImage,
          label: 'Notes that carry a photo',
          value: `${limits.maxWallImageAttachments}`,
          note: 'Their photos are counted in the archive photo total above, so leave room for them.'
        },
        {
          icon: Film,
          label: 'Notes that carry a video',
          value: `${limits.maxWallVideos}`,
          note: 'Also counted in the archive video total below.'
        }
      ]
    },
    {
      title: 'Totals for the whole archive',
      rows: [
        {
          icon: Film,
          label: 'Videos in total',
          value: `${limits.maxArchiveVideos}`,
          note: 'Yours and the wall together, every section counted.'
        },
        {
          icon: Users,
          label: 'Yearbook portraits',
          value: `${limits.maxMemberPortraits}`,
          note: 'Portraits are counted on their own, so a big batch never eats the photo total.'
        }
      ]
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
      <div className={`mb-3 flex items-center gap-2 text-[10px] font-mono uppercase tracking-[0.16em] ${isLight ? 'text-stone-500' : 'text-amber-300/80'}`}>
        <span className={`h-1.5 w-1.5 rounded-full ${isLight ? 'bg-amber-700' : 'bg-amber-400'}`} />
        <span>What an archive can hold</span>
      </div>

      <div className="space-y-3.5">
        {groups.map((group) => (
          <div key={group.title}>
            <div className={`mb-1.5 text-[10px] font-semibold uppercase tracking-wider ${isLight ? 'text-stone-500' : 'text-neutral-500'}`}>
              {group.title}
            </div>
            <div className="space-y-2">
              {group.rows.map((row) => (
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
                    </div>
                    <p className={`mt-0.5 text-[10px] leading-snug ${isLight ? 'text-stone-500' : 'text-neutral-500'}`}>{row.note}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
