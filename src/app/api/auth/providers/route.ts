// @ts-nocheck
/**
 * GET /api/auth/providers
 *
 * Public endpoint that returns which auth providers are configured.
 * Used by client UI to show/hide OAuth buttons.
 *
 * Note: Only returns provider NAMES, never secrets.
 *
 * 2026-12-04 — FORME COMPATIBLE NEXTAUTH (bug bloquant).
 * Cette route masquait celle de NextAuth et renvoyait `{ providers: string[],
 * magicLink }`. Or le client next-auth/react (v4.24.14) verifie, AVANT de lancer
 * le flux OAuth :
 *
 *   providers = await getProviders();              // GET /api/auth/providers
 *   if (!provider || !(provider in providers)) {
 *     window.location.href = `${baseUrl}/signin?${callbackUrl}`;   // -> /connexion -> 404
 *     return;
 *   }
 *
 * Avec un tableau, `'google' in { providers: [...], magicLink }` vaut FAUX : le
 * clic sur « Google » n'a jamais demarre le flux OAuth (aucun POST
 * /api/auth/signin/google dans les logs) et finissait sur la page de connexion
 * par defaut, elle-meme en 404 (pages.signIn = '/connexion', sans langue).
 *
 * On renvoie donc la forme attendue par NextAuth — un objet indexe par id de
 * provider — plus le flag `magicLink` lu par OAuthButtons.
 */
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

type ProviderInfo = { id: string; name: string; type: 'credentials' | 'oauth' };

export async function GET() {
  const providers: Record<string, ProviderInfo> = {
    credentials: { id: 'credentials', name: 'Email et mot de passe', type: 'credentials' },
  };

  if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
    providers.google = { id: 'google', name: 'Google', type: 'oauth' };
  }
  if (process.env.FACEBOOK_CLIENT_ID && process.env.FACEBOOK_CLIENT_SECRET) {
    providers.facebook = { id: 'facebook', name: 'Facebook', type: 'oauth' };
  }
  if (process.env.APPLE_ID && process.env.APPLE_SECRET) {
    providers.apple = { id: 'apple', name: 'Apple', type: 'oauth' };
  }

  // `magicLink` est un flag pour l'UI, pas un provider : next-auth ne le
  // consultera jamais (il ne lance un flux que pour un id de provider connu).
  return NextResponse.json({ ...providers, magicLink: true });
}
