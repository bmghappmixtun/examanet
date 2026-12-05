// @ts-nocheck
/**
 * 2026-12-05: inscription via un bouton OAuth (Google / Facebook / Apple).
 *
 * Cette logique etait dans authOptions.callbacks.signIn. Elle est extraite
 * ici pour deux raisons :
 *
 * 1. TESTABILITE — la base D1 et le waitUntil sont injectes, ce qui permet de
 *    rejouer le flux complet hors Worker (avec un fetch intercepte) et de
 *    prouver qu'UN SEUL email part, qu'il part bien, et qu'il attend.
 *
 * 2. LISIBILITE — la separation entre « ce que fait le callback » et « ce que
 *    fait l'inscription » evite qu'une erreur de notification soit confondue
 *    avec une erreur de connexion (elle doit JAMAIS bloquer la connexion).
 */
import { notifyAdminsNewStudent, signupContextFromProvider } from './admin-notify';
import { sendWelcomeConfirmedEmail } from './email';

/**
 * Garde-fou de delai : un appel Resend lent ne doit pas faire attendre
 * l'eleve. Au-dela, on laisse la requete se terminer (la promesse continue
 * si waitUntil a ete enregistre).
 */
export const NOTIFY_TIMEOUT_MS = 8000;

async function completesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: any;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  const done = await Promise.race([promise.then(() => true), timeout]);
  clearTimeout(timer);
  return done;
}

export interface OAuthSignupResult {
  /** true si un NOUVEAU compte a ete cree, false si un compte existant a ete lie */
  created: boolean;
  userId: string;
  /** true si la notification admin a ete envoyee avant la fin de la requete */
  notified: boolean;
}

export async function handleOAuthSignup(params: {
  db: any;
  user: any;
  account: any;
  profile: any;
  /** ExecutionContext.waitUntil du Worker (optionnel : dev / tests) */
  waitUntil?: (promise: Promise<any>) => void;
}): Promise<OAuthSignupResult> {
  const { db, user, account, profile, waitUntil } = params;

  const userEmail = user.email.toLowerCase();
  const oauthProvider = account.provider; // 'google', 'facebook', 'apple'
  const oauthId = account.providerAccountId;

  // 1) Compte deja connu : on lui lie l'identite OAuth. PAS de notification
  //    (c'est une connexion, pas une inscription) -> un seul email par
  //    inscription, jamais un par connexion.
  const existing: any = await db
    .prepare(
      'SELECT id, email, role, status, oauthProvider, oauthId FROM User WHERE email = ? LIMIT 1',
    )
    .bind(userEmail)
    .first();

  if (existing) {
    await db
      .prepare(
        'UPDATE User SET oauthProvider = COALESCE(oauthProvider, ?), oauthId = COALESCE(oauthId, ?), emailVerifiedAt = COALESCE(emailVerifiedAt, ?) WHERE id = ?',
      )
      .bind(oauthProvider, oauthId, Date.now(), existing.id)
      .run();
    return { created: false, userId: existing.id, notified: false };
  }

  // 2) Nouveau compte : cree comme ELEVE, actif (l'email est verifie par le
  //    fournisseur, aucune validation par code OTP n'est necessaire).
  const newId = crypto.randomUUID().replace(/-/g, '').slice(0, 25);
  const now = Date.now();
  const firstName = profile?.given_name || (user.name?.split(' ')[0] ?? '');
  const lastName = profile?.family_name || (user.name?.split(' ').slice(1).join(' ') ?? '');
  const avatarUrl = user.image || null;

  await db
    .prepare(
      `INSERT INTO User (
        id, email, role, status, emailVerifiedAt,
        firstName, lastName, avatarUrl,
        oauthProvider, oauthId,
        createdAt, updatedAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      newId,
      userEmail,
      'STUDENT',
      'ACTIVE',
      now,
      firstName,
      lastName,
      avatarUrl,
      oauthProvider,
      oauthId,
      now,
      now,
    )
    .run();

  // 3) Notification admin (in-app + email).
  //
  //    AVANT : appelee en fire-and-forget (sans await). Dans un Worker, la
  //    promesse etait tuee au moment ou la reponse du callback OAuth etait
  //    retournee -> AUCUN email et AUCUNE notification in-app pour les
  //    inscriptions via le bouton Google (constate en prod le 05/12 : un compte
  //    cree via Google, 0 email recu, 0 notification in-app).
  //
  //    MAINTENANT : la promesse est enregistree dans waitUntil (le Worker la
  //    termine apres la reponse) ET attendue, avec un garde-fou de delai pour
  //    qu'un appel Resend lent ne retarde jamais la connexion de l'eleve.
  const signup = signupContextFromProvider(oauthProvider);

  // 3a) Notification ADMIN (in-app + email « nouvel eleve inscrit »).
  const adminPromise = notifyAdminsNewStudent(newId, {
    signup,
    db,
  }).catch((e) => {
    console.error('[oauth] notifyAdminsNewStudent failed:', e);
  });

  // 3b) Notification ELEVE : « votre compte est active ». Un seul email a
  //     l'eleve (il n'en recevait aucun avant) — le meme objet que le
  //     parcours par formulaire (« Compte active — Bienvenue sur Examanet »),
  //     complete par la mention du bouton utilise.
  const studentPromise = sendWelcomeConfirmedEmail(
    userEmail,
    firstName,
    'STUDENT',
    signup,
  ).catch((e) => {
    console.error('[oauth] email eleve (compte active) failed:', e);
  });

  const notifyPromise = Promise.all([adminPromise, studentPromise]).then(() => undefined);

  if (waitUntil) {
    try {
      waitUntil(notifyPromise);
    } catch (e) {
      console.warn('[oauth] waitUntil indisponible pour la notification:', e);
    }
  }

  const completed = await completesWithin(notifyPromise, NOTIFY_TIMEOUT_MS);
  if (!completed) {
    console.warn(
      `[oauth] notification admin non terminee en ${NOTIFY_TIMEOUT_MS} ms — la connexion continue`,
    );
  }

  return { created: true, userId: newId, notified: completed };
}
