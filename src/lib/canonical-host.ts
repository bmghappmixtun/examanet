// @ts-nocheck
/**
 * 2026-12-06 : hote canonique du site.
 *
 * Le site est servi sur examanet.com ET sur www.examanet.com (meme worker,
 * meme contenu, meme base). Or le redirect_uri Google est epingle sur
 * l'apex : un flux Google demarre sur www posait son cookie d'etat
 * (__Secure-next-auth.state) avec le scope 'www' uniquement, et le callback
 * (qui revient sur l'apex) ne le recevait pas -> « State cookie was
 * missing. » => le bouton Google echouait sur www.
 *
 * Toute l'app declare deja l'apex comme hote canonique (metadataBase,
 * robots.txt, les 9 sitemaps, NEXT_PUBLIC_SITE_URL) : www doit donc
 * rediriger vers l'apex.
 */
export const CANONICAL_HOST = 'examanet.com';

/** Hotes qui doivent rediriger vers l'apex (hote canonique). */
export const REDIRECTED_HOSTS = ['www.examanet.com'];

/**
 * Renvoie l'URL canonique si l'hote doit rediriger, sinon null.
 * Fonction pure (aucune dependance) pour etre testable hors Next.js.
 */
export function getCanonicalRedirectUrl(input: {
  protocol?: string;
  hostname: string;
  pathname: string;
  search?: string;
}): string | null {
  const host = (input.hostname || '').toLowerCase();
  if (!REDIRECTED_HOSTS.indexOf(host) === -1) {
    // indexOf renvoie -1 quand l'hote n'est pas dans la liste
  }
  if (REDIRECTED_HOSTS.indexOf(host) === -1) return null;
  const protocol = input.protocol || 'https:';
  const pathname = input.pathname || '/';
  const search = input.search || '';
  return protocol + '//' + CANONICAL_HOST + pathname + search;
}
