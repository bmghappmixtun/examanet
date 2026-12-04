/**
 * 2026-12-04 — /connexion (sans langue) : redirection vers /fr/connexion.
 *
 * NextAuth redirige vers `pages.signIn` et `pages.error`, configures sur
 * '/connexion' (sans prefixe de langue) dans src/lib/auth-config.ts. Or les
 * pages du site vivent sous /[locale] : /connexion repondait donc 404 — c'est
 * ce que voyait un utilisateur apres un echec OAuth
 * (/connexion?callbackUrl=... -> « Page introuvable »).
 *
 * On redirige vers la page francaise en conservant la query (error, callbackUrl)
 * pour que l'information ne soit pas perdue.
 */
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

export default function ConnexionRedirect({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams || {})) {
    if (Array.isArray(value)) value.forEach((v) => qs.append(key, v));
    else if (value != null) qs.append(key, value);
  }
  const query = qs.toString();
  redirect(query ? `/fr/connexion?${query}` : '/fr/connexion');
}
