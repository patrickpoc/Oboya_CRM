/**
 * The address the "open in the CRM" links are built on: the address Atlas called (what the proxy forwarded, else the request itself).
 * NEXT_PUBLIC_SITE_URL is only a fallback: a wrong value there (a domain that does not exist) once put dead links in Atlas.
 */
export function publicSiteUrl(request: Request, url: URL): string {
  const host = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  if (host && /^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(host)) return `${proto === "http" ? "http" : "https"}://${host}`;
  if (url.host && url.protocol.startsWith("http")) return url.origin;
  return (process.env.NEXT_PUBLIC_SITE_URL ?? "").trim();
}