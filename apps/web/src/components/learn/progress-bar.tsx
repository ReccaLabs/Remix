import { cn } from '@remix/ui';

/** How much of a video was watched. The minutes are always written next to it. */
export function ProgressBar({
  percent,
  label,
  className,
}: {
  percent: number;
  label: string;
  className?: string;
}) {
  return (
    <span
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      className={cn('bg-line block h-1 overflow-hidden rounded-full', className)}
    >
      <span className="bg-brand block h-full rounded-full" style={{ width: `${percent}%` }} />
    </span>
  );
}
