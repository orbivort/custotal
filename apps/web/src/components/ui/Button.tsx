import type { ButtonHTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'subtle';
type Size = 'sm' | 'md';

const variantCls: Record<Variant, string> = {
  primary: 'bg-forest text-paper hover:bg-forest-dark active:bg-forest-dark',
  secondary: 'bg-cream text-ink border border-line-strong hover:bg-fill active:bg-fill-strong',
  ghost: 'text-ink-muted hover:text-ink hover:bg-fill active:bg-fill-strong',
  danger: 'bg-danger text-cream hover:bg-danger/90 active:bg-danger/90',
  subtle: 'text-forest hover:bg-forest/10 active:bg-forest/15',
};

// Padding alone leaves a button around 30–38px tall, under the touch minimum
// for a primary action. The coarse-pointer floor is applied as a height, not as
// extra padding, so desktop density and icon alignment stay exactly as they
// were. Dense clusters of icon buttons do not use this component — those get
// `.tap-target`, which widens the hit area without changing the visual size.
const sizeCls: Record<Size, string> = {
  sm: 'text-13 px-2.5 py-1.5 touch:min-h-11',
  md: 'text-sm px-4 py-2 touch:min-h-11',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
}

export function Button({ variant = 'primary', size = 'md', className, ...props }: ButtonProps) {
  return (
    <button
      className={cn(
        'inline-flex items-center justify-center gap-1.5 rounded-md font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed',
        sizeCls[size],
        variantCls[variant],
        className,
      )}
      {...props}
    />
  );
}
