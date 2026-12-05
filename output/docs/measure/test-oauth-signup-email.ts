/**
 * 2026-12-05 — Test de regression : inscription d'un eleve via le BOUTON
 * GOOGLE doit envoyer UN SEUL email de notification a l'admin, qui dit
 * que le compte est ACTIVE et qu'il a utilise le bouton Google.
 *
 * Le flux complet est rejoue hors Worker :
 *   - base D1 injectee (fake D1 qui repond aux requetes concernees)
 *   - appel Resend intercepte (stub de globalThis.fetch)
 *
 * Ce test échouait AVANT le correctif : la notification etait lancee en
 * fire-and-forget depuis le callback OAuth, donc tuée a la fin de la
 * requete -> 0 email.
 *
 * Lancement : npx tsx output/docs/measure/test-oauth-signup-email.ts
 */
import assert from 'node:assert';

/* ------------------------------------------------------------------ */
/* Stub de l'API Resend                                                */
/* ------------------------------------------------------------------ */
const sentEmails: any[] = [];

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init: any) => {
  const url = typeof input === 'string' ? input : input?.url;
  if (String(url).includes('api.resend.com')) {
    // delai volontaire : si l'appel n'est pas attendu, l'email n'est pas
    // encore parti quand la fonctionUnderTest rend la main.
    await new Promise((r) => setTimeout(r, 30));
    sentEmails.push({
      url: String(url),
      to: init?.body ? JSON.parse(init.body).to : [],
      subject: init?.body ? JSON.parse(init.body).subject : '',
      html: init?.body ? JSON.parse(init.body).html : '',
      from: init?.body ? JSON.parse(init.body).from : '',
    });
    return new Response(JSON.stringify({ id: 'test-email-id' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  throw new Error('fetch non intercepté : ' + url);
}) as any;

process.env.RESEND_API_KEY = process.env.RESEND_API_KEY || 're_test_key';
process.env.EMAIL_FROM = process.env.EMAIL_FROM || 'Examanet <test@examanet.com>';

/* ------------------------------------------------------------------ */
/* Fake D1                                                             */
/* ------------------------------------------------------------------ */
function makeFakeDb() {
  const state: { users: any[]; notifications: any[]; inserts: string[] } = {
    users: [
      { id: 'admin-1', email: 'admin@example.com', role: 'ADMIN', status: 'ACTIVE' },
    ],
    notifications: [],
    inserts: [],
  };

  const db = {
    state,
    prepare(sql: string) {
      const stmt: any = { sql, args: [] as any[] };
      stmt.bind = (...args: any[]) => {
        stmt.args = args;
        return stmt;
      };
      stmt.first = async () => {
        if (/FROM User WHERE email/.test(sql)) {
          return state.users.find((u) => u.email === stmt.args[0]) || null;
        }
        if (/FROM User WHERE id/.test(sql)) {
          return state.users.find((u) => u.id === stmt.args[0]) || null;
        }
        return null;
      };
      stmt.all = async () => {
        if (/role = 'ADMIN'/.test(sql)) {
          return { results: state.users.filter((u) => u.role === 'ADMIN') };
        }
        return { results: [] };
      };
      stmt.run = async () => {
        state.inserts.push(sql.replace(/\s+/g, ' ').trim());
        if (/INSERT INTO User/.test(sql)) {
          state.users.push({
            id: stmt.args[0],
            email: stmt.args[1],
            role: stmt.args[2],
            status: stmt.args[3],
            firstName: stmt.args[5],
            lastName: stmt.args[6],
            oauthProvider: stmt.args[8],
            oauthId: stmt.args[9],
          });
        }
        if (/INSERT INTO Notification/.test(sql)) {
          state.notifications.push({
            type: stmt.args[2],
            title: stmt.args[3],
            body: stmt.args[4],
          });
        }
        return { success: true };
      };
      return stmt;
    },
  };
  return db;
}

/* ------------------------------------------------------------------ */
async function main() {
  const { handleOAuthSignup } = await import('../../../src/lib/oauth-signup');
  const { renderNewStudentEmail } = await import('../../../src/lib/email-templates');
  const { renderWelcomeConfirmedEmail } = await import('../../../src/lib/email');
  const { signupContextFromProvider } = await import('../../../src/lib/admin-notify');

  let failures = 0;
  const check = (label: string, fn: () => void) => {
    try {
      fn();
      console.log('  ✓ ' + label);
    } catch (e: any) {
      failures++;
      console.error('  ✗ ' + label + '\n      ' + (e?.message || e));
    }
  };

  /* ================================================================ */
  console.log('\n[1] Inscription via le bouton Google (nouveau compte)');
  /* ================================================================ */
  sentEmails.length = 0;
  const db = makeFakeDb();
  const waitUntilCalls: Promise<any>[] = [];

  const result = await handleOAuthSignup({
    db,
    user: {
      email: 'Noussa.Bags@gmail.com',
      name: 'Nousayra Brahem',
      image: 'https://lh3.googleusercontent.com/a/avatar',
    },
    account: { provider: 'google', providerAccountId: 'google-oauth-id-123', type: 'oauth' },
    profile: { given_name: 'Nousayra', family_name: 'Brahem' },
    waitUntil: (p: Promise<any>) => {
      waitUntilCalls.push(p);
    },
  });

  const created = db.state.users.find((u) => u.email === 'noussa.bags@gmail.com');

  check('le compte eleve est cree', () => {
    assert.ok(created, 'compte absent');
    assert.strictEqual(created.role, 'STUDENT');
    assert.strictEqual(created.status, 'ACTIVE');
    assert.strictEqual(created.oauthProvider, 'google');
    assert.strictEqual(created.firstName, 'Nousayra');
  });
  check('handleOAuthSignup renvoie created=true et notified=true', () => {
    assert.strictEqual(result.created, true);
    assert.strictEqual(result.notified, true);
  });
  const adminEmail = sentEmails.find((e) => e.to.includes('boutiti.mehdi@gmail.com'));
  const studentEmail = sentEmails.find((e) => e.to.includes('noussa.bags@gmail.com'));

  check('DEUX emails envoyes ET ils sont partis AVANT le retour', () => {
    assert.strictEqual(sentEmails.length, 2, 'emails envoyes : ' + sentEmails.length);
  });
  check('un email a l admin (config + admins en base)', () => {
    assert.ok(adminEmail, 'email admin absent');
    assert.ok(adminEmail.to.includes('admin@example.com'), 'admin base absent');
    assert.ok(adminEmail.subject.includes('bouton Google'), 'objet : ' + adminEmail.subject);
    assert.ok(adminEmail.html.includes('Compte activé'), 'mention activation absente');
    assert.ok(adminEmail.html.includes('Connexion avec Google'), 'mention bouton absente');
  });
  check('un email a l eleve : compte active + bouton Google', () => {
    assert.ok(studentEmail, 'email eleve absent');
    assert.strictEqual(studentEmail.to.length, 1);
    assert.strictEqual(studentEmail.to[0], 'noussa.bags@gmail.com');
    assert.ok(studentEmail.subject.includes('Compte activé'), 'objet : ' + studentEmail.subject);
    assert.ok(studentEmail.html.includes('Compte activé'), 'mention activation absente');
    assert.ok(studentEmail.html.includes('Connexion avec Google'), 'mention bouton absente');
    assert.ok(studentEmail.html.includes('vérifiée par Google'), 'mention verification absente');
  });
  check('la notification in-app a bien ete creee', () => {
    assert.strictEqual(db.state.notifications.length, 1);
    assert.strictEqual(db.state.notifications[0].type, 'new_student_signed_up');
  });
  check('la promesse a ete passee a waitUntil', () => {
    assert.strictEqual(waitUntilCalls.length, 1);
  });

  /* ================================================================ */
  console.log('\n[2] Connexion avec un compte deja existant (anti-doublon)');
  /* ================================================================ */
  sentEmails.length = 0;
  const db2 = makeFakeDb();
  db2.state.users.push({
    id: 'existing-1',
    email: 'contact@zitounawood.com',
    role: 'STUDENT',
    status: 'ACTIVE',
    oauthProvider: 'google',
    oauthId: 'google-oauth-id-999',
  });

  const result2 = await handleOAuthSignup({
    db: db2,
    user: { email: 'contact@zitounawood.com', name: 'Test eleve' },
    account: { provider: 'google', providerAccountId: 'google-oauth-id-999', type: 'oauth' },
    profile: {},
  });

  check('created=false (aucun nouveau compte)', () => {
    assert.strictEqual(result2.created, false);
  });
  check('AUCUN email envoye (un seul par inscription, pas par connexion)', () => {
    assert.strictEqual(sentEmails.length, 0, 'emails envoyes : ' + sentEmails.length);
  });
  check('aucune notification in-app creee', () => {
    assert.strictEqual(db2.state.notifications.length, 0);
  });

  /* ================================================================ */
  console.log('\n[3] Inscription par le formulaire : contenu inchange');
  /* ================================================================ */
  const htmlForm = renderNewStudentEmail(
    'Achour',
    'Morka',
    'achour@example.com',
    '3AS',
    'Lycee',
    'Tunis',
  );
  check("le template sans contexte signup ne mentionne pas le bloc signup", () => {
    assert.ok(!htmlForm.includes('Compte activé'), 'bloc signup present a tort');
  });
  check('le template garde son contenu historique', () => {
    assert.ok(htmlForm.includes('Nouvel élève inscrit'));
    assert.ok(htmlForm.includes('achour@example.com'));
  });

  const htmlStudent = renderWelcomeConfirmedEmail('Nousayra', 'STUDENT');
  check('le template eleve sans contexte signup ne mentionne pas le bouton', () => {
    assert.ok(!htmlStudent.includes('Connexion avec Google'), 'bloc signup present a tort');
    assert.ok(htmlStudent.includes('Compte activé'), 'mention activation absente');
  });

  const htmlStudentGoogle = renderWelcomeConfirmedEmail(
    'Nousayra',
    'STUDENT',
    signupContextFromProvider('google'),
  );
  check('le template eleve avec le bouton Google le mentionne', () => {
    assert.ok(htmlStudentGoogle.includes('Connexion avec Google'), 'bouton absent');
    assert.ok(htmlStudentGoogle.includes('Compte activé'), 'activation absente');
  });

  /* ================================================================ */
  console.log('\n[4] Mapping des fournisseurs');
  /* ================================================================ */
  check('google -> bouton Google / actif', () => {
    const c = signupContextFromProvider('google');
    assert.strictEqual(c.shortLabel, 'bouton Google');
    assert.strictEqual(c.label, 'Connexion avec Google');
    assert.strictEqual(c.activated, true);
  });
  check('facebook -> bouton Facebook', () => {
    assert.strictEqual(signupContextFromProvider('facebook').shortLabel, 'bouton Facebook');
  });
  check('fournisseur inconnu -> degrade proprement', () => {
    assert.strictEqual(signupContextFromProvider('mastodon').activated, true);
  });

  globalThis.fetch = realFetch;

  console.log('\n' + (failures === 0 ? 'TOUT EST VERT ✓' : failures + ' TEST(S) EN ECHEC ✗'));
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
