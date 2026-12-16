import React from 'react';
import { motion } from 'motion/react';
import { Images, Film, NotebookPen, Layers } from 'lucide-react';
import { PLATFORM_CONFIG } from '../../config/platform';

/**
 * Plain-language view of what one archive can hold. It is a guide for anyone
 * browsing the site, not a counter and not a restriction notice: no running
 * totals, no per-user numbers.
 */
export const LimitsSection: React.FC = () => {
  const limits = PLATFORM_CONFIG.limits;

  const items = [
    {
      icon: Images,
      value: limits.maxArchivePhotos,
      unit: 'photos',
      title: 'Photos',
      note: 'Across Media Vault, Journey and Memory Notes.'
    },
    {
      icon: Film,
      value: limits.maxVaultJourneyVideos,
      unit: 'videos',
      title: 'Media Vault and Journey',
      note: 'Shared between the two, split however you like.'
    },
    {
      icon: NotebookPen,
      value: limits.maxWallVideos,
      unit: 'videos',
      title: 'Memory Notes',
      note: 'Their own allowance, separate from the rest.'
    },
    {
      icon: Layers,
      value: limits.maxArchiveVideos,
      unit: 'videos',
      title: 'Everything together',
      note: 'The most videos one archive can hold.'
    }
  ];

  return (
    <section id="what-fits" className="py-20 sm:py-24 bg-neutral-950 border-t border-white/5 relative overflow-hidden">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="max-w-2xl mx-auto text-center mb-10 sm:mb-14">
          <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/5 border border-white/10 text-[11px] font-mono uppercase tracking-[0.18em] text-neutral-400">
            Room to keep everything
          </span>
          <h2 className="mt-5 text-3xl sm:text-4xl lg:text-5xl font-serif font-bold text-white leading-tight">
            What fits in one archive
          </h2>
          <p className="mt-4 text-sm sm:text-base text-neutral-400 leading-relaxed">
            Every archive gets the same generous room. No plans, no upgrades, nothing to buy later.
          </p>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5">
          {items.map((item, index) => (
            <motion.div
              key={item.title}
              initial={{ opacity: 0, y: 18 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: '-60px' }}
              transition={{ duration: 0.45, delay: index * 0.06 }}
              className="rounded-2xl sm:rounded-3xl bg-white/[0.03] border border-white/10 p-4 sm:p-6 flex flex-col gap-2 h-full"
            >
              <item.icon className="w-5 h-5 text-amber-300/80" aria-hidden="true" />
              <div className="text-sm font-semibold text-white">{item.title}</div>
              <div className="flex items-baseline gap-1.5">
                <span className="text-3xl sm:text-4xl font-serif font-bold text-white tabular-nums">{item.value}</span>
                <span className="text-xs sm:text-sm text-neutral-400">{item.unit}</span>
              </div>
              <p className="text-[11px] sm:text-xs text-neutral-400 leading-relaxed">{item.note}</p>
            </motion.div>
          ))}
        </div>

        <p className="mt-8 text-center text-[11px] sm:text-xs text-neutral-500">
          Photos stay sharp: every photo is shown as a light preview and opens full size only when someone taps it.
        </p>
      </div>
    </section>
  );
};
