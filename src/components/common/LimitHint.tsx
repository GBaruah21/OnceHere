import React from 'react';
import { PLATFORM_CONFIG } from '../../config/platform';

/**
 * A calm, informational line that tells a creator how much room is left.
 * It sits next to the place uploads happen and reads as guidance, never as a
 * warning: no red, no banner, no exclamation marks. Creator surfaces only.
 */
export interface LimitHintProps {
  /** What this section already holds, e.g. "Media Vault 3 photos · 2 videos". */
  sectionLabel?: string;
  /** One plain sentence about how this section's allowance works. */
  note?: string;
  archivePhotos: number;
  archiveVideos: number;
  className?: string;
}

const Meter: React.FC<{ label: string; used: number; total: number }> = ({ label, used, total }) => {
  const percent = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] leading-none">
      <span className="opacity-70">{label}</span>
      <span className="font-semibold tabular-nums">
        {used} <span className="font-normal opacity-50">of {total}</span>
      </span>
      <span className="h-1 w-8 overflow-hidden rounded-full bg-white/10" aria-hidden="true">
        <span className="block h-full rounded-full bg-amber-300/70" style={{ width: `${percent}%` }} />
      </span>
    </span>
  );
};

export const LimitHint: React.FC<LimitHintProps> = ({
  sectionLabel,
  note,
  archivePhotos,
  archiveVideos,
  className = ''
}) => {
  const limits = PLATFORM_CONFIG.limits;
  const detail = [sectionLabel, note].filter(Boolean).join(' · ');

  return (
    <div className={`flex flex-wrap items-center gap-x-2 gap-y-1.5 ${className}`} aria-live="polite">
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <Meter label="Photos" used={archivePhotos} total={limits.maxArchivePhotos} />
        <Meter label="Videos" used={archiveVideos} total={limits.maxArchiveVideos} />
      </span>
      {detail && <span className="text-[11px] leading-relaxed opacity-60">{detail}</span>}
    </div>
  );
};

export function countPhrase(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}
