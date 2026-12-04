import { cn } from '../lib/cn';
import { Icon } from './ui/Icon';

/**
 * Neutral platform mark. The platform is not any one organisation's brand: organisation logos and names
 * are shown from the organisation's own profile (admin workspace now; voter screens in Phase 12c).
 */
export function BrandMark({ className, size = 36, logoUrl }: { className?: string; size?: number; logoUrl?: string | null }) {
  if (logoUrl) {
    return <img src={logoUrl} width={size} height={size} alt="" aria-hidden="true" draggable={false} className={cn('rounded-full shrink-0 select-none object-cover', className)} />;
  }
  return (
    <span aria-hidden="true" style={{ width: size, height: size }} className={cn('rounded-full shrink-0 bg-primary text-on-primary flex items-center justify-center', className)}>
      <Icon name="how_to_vote" size={Math.round(size * 0.5)} />
    </span>
  );
}

/** Wordmark: serif name + mono descriptor. */
export function Brand({ name = 'Elections', subtitle = 'Election Portal', inverse, className, markSize = 36, logoUrl }: { name?: string; subtitle?: string; inverse?: boolean; className?: string; markSize?: number; logoUrl?: string | null }) {
  return (
    <span className={cn('inline-flex items-center gap-3 min-w-0', className)}>
      <BrandMark size={markSize} logoUrl={logoUrl} className={inverse ? 'ring-2 ring-white/25' : undefined} />
      <span className="leading-none min-w-0">
        <span className={cn('block font-serif text-[1.3rem] font-semibold tracking-[-0.02em] truncate', inverse ? 'text-on-primary' : 'text-on-background')}>{name}</span>
        <span className={cn('block mt-1 font-mono text-[0.625rem] uppercase tracking-[0.14em]', inverse ? 'text-on-primary/60' : 'text-secondary')}>{subtitle}</span>
      </span>
    </span>
  );
}
