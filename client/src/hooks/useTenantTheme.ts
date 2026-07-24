import { useEffect } from 'react'

/**
 * useTenantTheme — injects tenant primaryColor into Shadcn CSS variables
 *
 * Shadcn/UI v4 uses --primary (oklch by default) for all primary-colored
 * components (Button default variant, ring, focus states, etc.).
 *
 * By overriding --primary on :root at runtime, ALL Shadcn components
 * automatically pick up the tenant's brand color with zero extra code.
 *
 * CSS custom properties accept any valid CSS color format. Hex values
 * work correctly with Tailwind v4 opacity modifiers (bg-primary/80) via
 * CSS color-mix() which handles cross-format color operations natively.
 *
 * Usage:
 *   useTenantTheme(config?.ui.primaryColor)
 *
 * @param primaryColor  Hex color string from tenant config (e.g. "#005b99")
 *                      or undefined while config is loading
 */
export function useTenantTheme(primaryColor: string | undefined): void {
  useEffect(() => {
    if (!primaryColor) return

    const root = document.documentElement

    // Override Shadcn's CSS variables with tenant color
    root.style.setProperty('--primary', primaryColor)
    root.style.setProperty('--ring', primaryColor)

    // Foreground: all current tenant colors are dark → white text works for all
    // If a future tenant uses a light primary, this should return black (#000)
    root.style.setProperty('--primary-foreground', 'oklch(1 0 0)')

    // Cleanup on unmount (e.g. navigating between tenants in same session)
    return () => {
      root.style.removeProperty('--primary')
      root.style.removeProperty('--ring')
      root.style.removeProperty('--primary-foreground')
    }
  }, [primaryColor])
}
