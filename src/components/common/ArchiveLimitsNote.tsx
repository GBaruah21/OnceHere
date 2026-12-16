import React from 'react';
import { Images, Film, NotebookPen, Users, FileImage, FileVideo, HardDrive } from 'lucide-react';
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
      title: 'What you can add',
      rows: [
        {
          icon: Images,
          label: 'Photos',
          value: `${limits.maxArchivePhotos} in total`,
          note: 'The total for the whole archive, not per section. Photos in Media Vault, Journey and Memory Notes all count towards the same 125.'
        },
        {
          icon: Film,
          label: 'Videos in Media Vault and Journey',
          value: `${limits.maxVaultJourneyVideos} together`,
          note: 'One shared number for both, so you decide how many go in each.'
        },
        {
          icon: NotebookPen,
          label: 'Videos in Memory Notes',
          value: `${limits.maxWallVideos} more`,
          note: 'Separate from the 30 above, so the two do not compete.'
        },
        {
          icon: Film,
          label: 'Videos altogether',
          value: `${limits.maxArchiveVideos} in total`,
          note: 'The most one archive can hold, every section counted.'
        },
        {
          icon: NotebookPen,
          label: 'Memory Wall notes with a photo',
          value: `${limits.maxWallImageAttachments}`,
          note: 'Up to 25 notes can carry a photo of their own. Text-only notes have no limit.'
        },
        {
          icon: Users,
          label: 'Yearbook portraits',
          value: `${limits.maxMemberPortraits}`,
          note: 'Portraits live in the Yearbook and do not count towards your 125 photos.'
        }
      ]
    },
    {
      title: 'File sizes',
      rows: [
        {
          icon: FileImage,
          label: 'Each photo',
          value: `up to ${limits.maxImageSizeMB} MB`,
          note: 'Anything bigger is resized for you before it uploads.'
        },
        {
          icon: FileVideo,
          label: 'Each video',
          value: `up to ${limits.maxVideoSizeMB} MB`,
          note: 'Long clips are fine as long as the file stays under this.'
        },
        {
          icon: HardDrive,
          label: 'One archive',
          value: `up to ${limits.maxMediaStorageMBPerArchive} MB`,
          note: 'All photos and videos in the archive added together.'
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
