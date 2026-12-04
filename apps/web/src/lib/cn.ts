import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// The app's numeric type scale (text-9 … text-30) is custom, so teach
// tailwind-merge to treat those classes as font-size utilities; otherwise
// they would be misclassified as text colors and wrongly deduplicated.
//
// This list is the second half of the scale declared in src/index.css under
// "8. TYPE" — a step added there must be added here too, or `cn('text-13',
// 'text-14')` keeps both classes (one read as a size, one as a colour).
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [
        { text: ['9', '10', '11', '12', '13', '14', '15', '16', '17', '19', '22', '26', '30'] },
      ],
    },
  },
});

/**
 * Merge conditional class names and resolve Tailwind conflicts so that
 * later values (usually the caller's overrides) win over base styles.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
