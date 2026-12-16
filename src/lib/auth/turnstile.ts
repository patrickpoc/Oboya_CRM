import "server-only";

/**
 * Cloudflare Turnstile on email+password sign-in. The secret lives only in the
 * Supabase dashboard (Attack Protection); the site key is public and reaches
 * the client forms as a prop.
 */
export function getTurnstileConfig(
  env: Record<string, string | undefined> = process.env
): { enabled: boolean; siteKey: string | null } {
  const flag = env.TURNSTILE_ENABLED?.trim().toLowerCase();
  const siteKey = env.TURNSTILE_SITE_KEY?.trim();
  if ((flag === "true" || flag === "1") && siteKey) return { enabled: true, siteKey };
  return { enabled: false, siteKey: null };
}
