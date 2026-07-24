import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

/**
 * Merges Tailwind CSS classes with conflict resolution via tailwind-merge.
 * Falls back to simple concatenation (clsx) if tailwind-merge encounters
 * a Tailwind v4 class syntax it cannot parse (known bug in v3.6.0 with
 * complex :not() selectors and ! important suffix).
 */
export function cn(...inputs: ClassValue[]) {
  const joined = clsx(inputs)
  try {
    return twMerge(joined)
  } catch {
    // tailwind-merge v3.6.0 crashes on certain Tailwind v4 class patterns
    // (e.g. active:not-aria-[haspopup]:... and [&>svg]:size-3!)
    // Fall back to clsx output — conflicts resolved by CSS cascade order
    return joined
  }
}
