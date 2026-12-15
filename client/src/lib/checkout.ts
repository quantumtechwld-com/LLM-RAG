/**
 * Validate and normalize the app's public checkout route before exposing it as
 * a user-clickable link. This route performs the server-side redirect to the
 * configured payment provider; the client never redirects automatically.
 */
export function getSafeCheckoutHref(
  checkoutUrl: string | undefined,
  tenant: string,
  currentOrigin: string = window.location.origin,
): string | null {
  if (!checkoutUrl?.trim() || !tenant) return null

  let appOrigin: URL
  let checkout: URL
  try {
    appOrigin = new URL(currentOrigin)
    if (checkoutUrl.startsWith('/')) {
      checkout = new URL(checkoutUrl, appOrigin)
    } else {
      checkout = new URL(checkoutUrl)
    }
  } catch {
    return null
  }

  if (
    checkout.origin !== appOrigin.origin ||
    checkout.username ||
    checkout.password ||
    checkout.search ||
    checkout.hash ||
    checkout.pathname.endsWith('/')
  ) {
    return null
  }

  const isLoopbackHost = (hostname: string): boolean =>
    hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
  const secureProtocol =
    checkout.protocol === 'https:' ||
    (checkout.protocol === 'http:' && isLoopbackHost(checkout.hostname) && isLoopbackHost(appOrigin.hostname))
  if (!secureProtocol) return null

  let segments: string[]
  try {
    segments = checkout.pathname.split('/').filter(Boolean).map(decodeURIComponent)
  } catch {
    return null
  }
  if (
    segments.length !== 4 ||
    segments[0] !== 'payments' ||
    segments[1] !== tenant ||
    segments[2] !== 'checkout' ||
    !segments[3] ||
    !/^[2-9A-HJKMNP-Z]{1,32}$/.test(segments[3]) ||
    segments.some((segment) => segment.includes('/') || segment === '.' || segment === '..')
  ) {
    return null
  }

  return new URL(
    `/payments/${encodeURIComponent(tenant)}/checkout/${segments[3]}`,
    appOrigin,
  ).href
}
