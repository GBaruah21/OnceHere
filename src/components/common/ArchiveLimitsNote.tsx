import React from 'react';
import { PLATFORM_CONFIG } from '../../config/platform';

/**
 * A small, quiet reference for what one archive can hold. It is collapsed by
 * default so it stays out of the way, and it carries no running counts: it is
 * a fact about the product, not a limit meter.
 */
export const ArchiveLimitsNote: React.FC<{ className?: string; tone?: 'dark' | 'light' }> = ({
  className = '',
  tone = 'dark'
}) => {
  const limits = PLATFORM_CONFIG.limits;
  const summaryClass = tone === 'light'
    ? 'text-stone-600 hover:text-stone-900'
    : 'text-neutral-400 hover:text-neutral-200';
  const bodyClass = tone === 'light' ? 'text-stone-600' : 'text-neutral-400';

  const rows = [
    ['Photos', `${limits.maxArchivePhotos} per archive, across every section`],
    ['Media Vault and Journey', `${limits.maxVaultJourneyVideos} videos together, split however you like`],
    ['Memory Notes', `${limits.maxWallVideos} videos of their own`],
    ['Videos in all', `${limits.maxArchiveVideos} at most`]
  ];

  return (
    <details className={`group ${className}`}>
      <summary className={`cursor-pointer list-none text-[11px] underline underline-offset-4 decoration-dotted transition-colors ${summaryClass}`}>
        What an archive can hold
      </summary>
      <dl className={`mt-2 space-y-1 text-[11px] leading-relaxed ${bodyClass}`}>
        {rows.map(([label, value]) => (
          <div key={label} className="flex flex-wrap gap-x-1.5">
            <dt className="font-semibold">{label}:</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
};
