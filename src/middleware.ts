import createMiddleware from 'next-intl/middleware';
import { type NextRequest, NextResponse } from 'next/server';
import { routing } from '@/i18n/routing';
import { getCanonicalRedirectUrl } from '@/lib/canonical-host';

/**
 * Next-intl middleware.
 *
 * Responsibilities:
 * - Detect locale from URL prefix, cookie, or Accept-Language
 * - Redirect bare URLs (e.g. /matieres) to /fr/matieres (default locale)
 * - Strip /ar/* to locale-internal routing (handled by [locale] segment)
 * - Set NEXT_LOCALE cookie for persistence (only on redirect)
 *
 * PERF 2026-09-02 (Step 6): For URLs that ALREADY have a locale prefix
 * (e.g. /fr/ressources, /ar/niveaux), the cookie is redundant (the URL
 * is canonical). We strip Set-Cookie from the response so CF can cache
 * the page at the edge.
 *
 * The matcher excludes:
 * - /api/* (API routes don't need locale)
 * - /_next/* (Next.js internals)
 * - Files with extensions (favicon.ico, robots.txt, etc.)
 * - /admin, /enseignant, /profil, /connexion, /mon-compte, etc. (NOT localized - admin & auth pages stay FR only)
 */
const intlMiddleware = createMiddleware(routing);

const LOCALE_PREFIXES = routing.locales.map((l) => `/${l}/`);

export default async function middleware(request: NextRequest) {
  // 2026-12-31 : garde-fou "path mal encode" (/%c0, /%ff, /%e0%80, /%c3%28,
  // /foo%bar) qui renvoyaient 500.
  //
  // Symptome : HTTP 500 sur toute route dynamique. Deux points de rupture,
  // tous deux dans le decode du pathname :
  //   1) next-intl (createMiddleware) decode le pathname ;
  //   2) sinon le route matching de Next decode le param [locale] ->
  //      DecodeError -> renderError(null) -> statut reecrit a 500.
  // Le middleware s'execute bien (la redirection canonique www -> apex a lieu),
  // mais l'erreur remonte ensuite en 500.
  //
  // Correctif : on normalise ICI. Si le pathname n'est pas decodable, on
  // renvoie 400 (requete malformee) au lieu de laisser remonter une 500.
  // 400 et non 404 : l'URL est invalide, pas la ressource.
  try {
    decodeURIComponent(request.nextUrl.pathname);
  } catch {
    return new NextResponse('Malformed URL', {
      status: 400,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }

  // 2026-12-06 : www.examanet.com -> examanet.com (hote canonique).
  //
  // Le site est servi sur les deux hotes (meme worker, meme contenu). Or le
  // redirect_uri Google est epingle sur l'apex : un flux Google demarre sur
  // www posait son cookie d'etat (__Secure-next-auth.state) avec le scope
  // 'www' uniquement, et le callback (qui revient sur l'apex) ne le recevait
  // pas -> « State cookie was missing. » => le bouton Google echouait sur
  // www (erreur interne, prouvee le 05/12).
  //
  // Rediriger AVANT tout le reste garantit que la page de connexion est
  // servie sur l'apex : le clic sur « Google » poste alors /api/auth/signin
  // sur l'apex, le cookie d'etat est pose sur l'apex, et le callback
  // (apex) le retrouve. Redirection 308 : methode et corps preserves.
  const canonicalUrl = getCanonicalRedirectUrl({
    protocol: request.nextUrl.protocol,
    hostname: request.nextUrl.hostname,
    pathname: request.nextUrl.pathname,
    search: request.nextUrl.search,
  });
  if (canonicalUrl) {
    return NextResponse.redirect(canonicalUrl, 308);
  }

  const response = await intlMiddleware(request);

  // PERF 2026-09-02: If the URL already has a locale prefix, the Set-Cookie
  // header is redundant (the URL itself is the source of truth for locale).
  // CF won't cache responses with Set-Cookie, so we strip it.
  const path = request.nextUrl.pathname;
  const hasLocalePrefix = LOCALE_PREFIXES.some((p) => path.startsWith(p)) || path === '/fr' || path === '/ar';

  if (hasLocalePrefix) {
    // Delete the Set-Cookie header so the response can be cached
    response.headers.delete('set-cookie');
  }

  return response;
}

export const config = {
  matcher: [
    // Match all pathnames EXCEPT:
    // - /api/*, /_next/* (internals)
    // - Files with extensions (favicon.ico, robots.txt, etc.)
    // - Admin/auth pages that are NOT localized
    '/((?!api|_next|admin|enseignant|connexion|inscription|en-attente|messages|verifier|invitation|mon-compte|mot-de-passe-oublie|privacy|politique-confidentialite|profil|.*\\..*).*)',
  ],
};
