// @ts-nocheck
/**
 * GET /api/auth/oauth-complete?next=/fr
 *
 * 2026-12-04 — PONT ENTRE NEXTAUTH ET LA SESSION DE L'APPLICATION.
 *
 * L'application authentifie avec son PROPRE systeme (src/lib/auth.ts) :
 * cookie `__Secure-examanet_session` + ligne dans la table `Session`, poses par
 * /api/auth/login (mot de passe). NextAuth, lui, pose son propre cookie
 * (`__Secure-next-auth.session-token`) que l'application ne lit jamais.
 *
 * Consequence constatee le 04/12 : le flux Google allait au bout (callback OK,
 * redirection vers /, aucune erreur) mais le site continuait d'afficher
 * « Connexion / Inscription » — l'utilisateur n'etait pas connecte cote app.
 *
 * Cette route est la callbackUrl du flux OAuth : elle lit la session NextAuth,
 * cree la session de l'application, efface le cookie NextAuth (pour que la
 * deconnexion de l'app soit effective et qu'on ne puisse pas rejouer le pont)
 * puis redirige vers la destination voulue.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { getToken } from 'next-auth/jwt';
import { authOptions } from '@/lib/auth-config';
import { createSession, setSessionCookie } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/** N'autorise qu'un chemin interne (pas d'open redirect). */
function safeNext(value: string | null): string {
  if (!value) return '/fr';
  if (!value.startsWith('/') || value.startsWith('//')) return '/fr';
  return value;
}

export async function GET(req: NextRequest) {
  const next = safeNext(req.nextUrl.searchParams.get('next'));
  const fail = (reason: string) =>
    NextResponse.redirect(new URL(`/fr/connexion?error=${reason}`, req.url));

  // 1) Session NextAuth (API officielle).
  let email: string | undefined;
  try {
    const session: any = await getServerSession(authOptions);
    email = session?.user?.email;
  } catch (e) {
    console.error('[oauth-complete] getServerSession failed:', (e as any)?.message);
  }

  // 2) Repli : decodage direct du cookie JWT de NextAuth. getServerSession n'est
  // utilise nulle part ailleurs dans l'app, donc pas encore eprouve sur
  // OpenNext/Workers ; ce repli ne depend que du cookie et du secret.
  if (!email) {
    try {
      const cookieHeader = req.headers.get('cookie') || '';
      const cookies: Record<string, string> = {};
      for (const part of cookieHeader.split(';')) {
        const i = part.indexOf('=');
        if (i > 0) cookies[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
      }
      const token: any = await getToken({
        req: { cookies, headers: req.headers } as any,
        secret: process.env.NEXTAUTH_SECRET,
      });
      email = token?.email;
    } catch (e) {
      console.error('[oauth-complete] getToken failed:', (e as any)?.message);
    }
  }

  if (!email) return fail('OAuthSession');

  const { getCloudflareContext } = await import('@opennextjs/cloudflare');
  const ctx = await getCloudflareContext({ async: true });
  const db = (ctx as any).env?.DB;
  if (!db) return fail('OAuthDB');

  const user: any = await db
    .prepare('SELECT id, email, role, status FROM User WHERE lower(email) = lower(?) LIMIT 1')
    .bind(email)
    .first();
  if (!user) return fail('OAuthUser');

  // Meme garde que la connexion par mot de passe : un compte non actif ne
  // obtient pas de session (l'admin doit d'abord le valider).
  if (user.status !== 'ACTIVE') {
    return NextResponse.redirect(new URL('/en-attente', req.url));
  }

  const ua = req.headers.get('user-agent') || undefined;
  const ip = req.headers.get('cf-connecting-ip') || undefined;
  const { token, expiresAt } = await createSession(user.id, ua, ip);
  await setSessionCookie(token, expiresAt);

  const res = NextResponse.redirect(new URL(next, req.url));

  // On efface la session NextAuth : la session de l'application devient la
  // seule source de verite, et se deconnecter suffit vraiment.
  const secure = process.env.NODE_ENV === 'production';
  const name = secure
    ? '__Secure-next-auth.session-token'
    : 'next-auth.session-token';
  res.cookies.set(name, '', {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });

  return res;
}
