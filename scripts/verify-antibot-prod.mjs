/**
 * 2026-11-29 — Vérification non-régression des règles anti-bot en prod.
 *
 * Contrôle 5 profils pour chaque règle :
 *   1. FARM      : UA Chrome spoofé + `Accept: star-slash-star` → doit être arrêté (403)
 *   2. NAVIGATEUR: vrai Chrome (Accept navigateur + sec-fetch-*) → 200
 *   3. CRAWLER   : GPTBot / bingbot / Googlebot mobile → 200 (SEO intouchable)
 *   4. MONITORING: UptimeRobot / Checkly / Examanet-UptimeCheck → 200
 *   5. OUTILLAGE: curl (UA curl, Accept star-slash-star) → 200 (notre propre sonde)
 *
 * + pages réelles via Playwright (navigation complète, 0 erreur JS, 0 challenge)
 * + test du caractère « auto-guérissant » du `challenge` : un vrai navigateur
 *   qui se présente comme le farm doit RÉUSSIR à passer le défi (le farm, lui,
 *   n'exécute pas de JS et échoue).
 *
 * Usage : node scripts/verify-antibot-prod.mjs
 */

import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');

const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36';
const CHROMIUM_PATH = '/root/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome';

const PAGES = ['/fr', '/fr/niveaux', '/fr/ressources', '/fr/matieres', '/fr/professeurs', '/fr/concours-9eme-tunisie', '/ar', '/fr/statut', '/fr/recherche'];

let pass = 0;
let fail = 0;
function check(label, ok, detail) {
  console.log(`  ${ok ? '✅' : '❌'} ${label}${detail ? ` — ${detail}` : ''}`);
  ok ? pass++ : fail++;
}

function curl(headers, ua, url) {
  return new Promise((resolve) => {
    const args = ['-sS', '-o', '/dev/null', '-w', '%{http_code}|%header{cf-mitigated}', ...(ua ? ['-A', ua] : []), ...headers, url || 'https://examanet.com/robots.txt'];
    execFile('curl', args, (err, stdout) => {
      if (err) return resolve({ status: 'ERR', mitigated: '' });
      const [status, mitigated] = String(stdout).trim().split('|');
      resolve({ status: Number(status), mitigated: mitigated || '' });
    });
  });
}

(async () => {
  console.log('=== 1. Profils de requêtes (curl) ===\n');

  const farm = await curl(['-H', 'accept: */*'], CHROME);
  check('FARM (UA Chrome + Accept */*) est arrêté', farm.status === 403, `HTTP ${farm.status} cf-mitigated=${farm.mitigated || '—'}`);

  const farm2 = await curl(['-H', 'Accept: */*'], 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36');
  check('FARM variante Chrome/158 (Windows) est arrêté', farm2.status === 403, `HTTP ${farm2.status}`);

  const farmSafari = await curl(['-H', 'accept: */*'], 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15');
  check('FARM variante Safari/ est arrêtée', farmSafari.status === 403, `HTTP ${farmSafari.status}`);

  const nav = await curl(['-H', 'accept: text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8', '-H', 'sec-fetch-mode: navigate', '-H', 'sec-fetch-dest: document'], CHROME);
  check('NAVIGATEUR (Accept navigateur) passe', nav.status === 200, `HTTP ${nav.status}`);

  const gpt = await curl(['-H', 'accept: */*'], 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.4; +https://openai.com/gptbot)');
  check('CRAWLER GPTBot (Accept */*) passe', gpt.status === 200, `HTTP ${gpt.status}`);

  const bing = await curl(['-H', 'accept: */*'], 'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)');
  check('CRAWLER bingbot (Accept */*) passe', bing.status === 200, `HTTP ${bing.status}`);

  const gbot = await curl(['-H', 'accept: */*'], 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/41.0.2272.96 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)');
  check('CRAWLER Googlebot mobile (UA Chrome + Accept */*) passe', gbot.status === 200, `HTTP ${gbot.status}`);

  const ur = await curl(['-H', 'accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'], 'Mozilla/5.0 (compatible; UptimeRobot/2.0; http://www.uptimerobot.com/)');
  check('MONITORING UptimeRobot passe', ur.status === 200, `HTTP ${ur.status}`);

  const ck = await curl([], 'Checkly/1.0 (https://www.checklyhq.com)');
  check('MONITORING Checkly passe', ck.status === 200, `HTTP ${ck.status}`);

  const probe = await curl([], 'Examanet-UptimeCheck/1.0');
  check('MONITORING Examanet-UptimeCheck passe', probe.status === 200, `HTTP ${probe.status}`);

  const curlUa = await curl(['-H', 'accept: */*'], 'curl/7.88.1');
  check('OUTILLAGE curl (UA non-navigateur) passe', curlUa.status === 200, `HTTP ${curlUa.status}`);

  const lh = await curl(['-H', 'accept: */*'], 'Lightpanda/1.0');
  check('SCRAPER Lightpanda est bloqué (403)', lh.status === 403, `HTTP ${lh.status}`);

  const mj = await curl(['-H', 'accept: text/html'], 'Mozilla/5.0 (compatible; MJ12bot/v1.4.8; http://mj12bot.com/)');
  check('SCRAPER MJ12bot est bloqué (403)', mj.status === 403, `HTTP ${mj.status}`);

  console.log('\n=== 1b. Sous-ressources d\'un vrai navigateur (régression du 29/11) ===\n');

  // Un chunk JS est demandé par le navigateur avec `Accept: */*` : la règle ne
  // doit PAS le défier (mesuré : c'était le cas avec la 1re version de la règle).
  const chunk = await fetch('https://examanet.com/').then((r) => r.text()).then((h) => (h.match(/\/_next\/static\/[^"']+\.js/) || [])[0]);
  if (chunk) {
    const c1 = await curl(['-H', 'accept: */*', '-H', 'sec-fetch-mode: no-cors', '-H', 'sec-fetch-dest: script'], CHROME, 'https://examanet.com' + chunk);
    check(`chunk JS (Accept */* + sec-fetch-mode) passe`, c1.status === 200, `HTTP ${c1.status} ${chunk.slice(0, 40)}`);
  } else {
    check('chunk JS trouvé dans le HTML', false, 'aucun chunk détecté');
  }

  const rsc = await fetch('https://examanet.com/fr', { headers: { 'RSC': '1' } }).then((r) => r.status);
  check('requête RSC (Next.js) passe', rsc === 200, `HTTP ${rsc}`);

  console.log('\n=== 2. Navigation réelle (Playwright) ===\n');
  const browser = await chromium.launch({ executablePath: CHROMIUM_PATH, args: ['--no-sandbox'] });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errors = [];
  const challenges = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 100)));
  page.on('response', (r) => { if (r.status() === 403 && r.headers()['cf-mitigated']) challenges.push(r.url().slice(0, 80)); });
  page.on('requestfailed', (r) => errors.push('REQ FAIL ' + r.url().slice(0, 60) + ' ' + (r.failure()?.errorText || '')));

  for (const p of PAGES) {
    const resp = await page.goto('https://examanet.com' + p, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch((e) => ({ err: e.message.slice(0, 60) }));
    const status = resp?.status?.() ?? 'ERR';
    const title = (await page.title().catch(() => '')).slice(0, 45);
    check(`page ${p} → ${status}`, status === 200 && !title.includes('Attention Required'), `« ${title} »`);
  }
  check('0 erreur JS / requête échouée', errors.length === 0, errors.slice(0, 3).join(' | '));
  check('0 challenge sur un vrai navigateur', challenges.length === 0, challenges.slice(0, 2).join(' | '));
  await browser.close();

  console.log('\n=== 3. Le challenge est auto-guérissant (vrai navigateur qui imite le farm) ===\n');
  const b2 = await chromium.launch({ executablePath: CHROMIUM_PATH, args: ['--no-sandbox'] });
  const c2 = await b2.newContext({
    userAgent: CHROME,
    extraHTTPHeaders: { accept: '*/*' },
  });
  const p2 = await c2.newPage();
  const resp2 = await p2.goto('https://examanet.com/fr', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch((e) => ({ err: e.message.slice(0, 80) }));
  const st2 = resp2?.status?.() ?? 'ERR';
  const t2 = (await p2.title().catch(() => '')).slice(0, 50);
  check('navigateur avec Accept */* finit par charger la page', st2 === 200, `HTTP ${st2} « ${t2} »`);
  await b2.close();

  console.log(`\n=== RÉSULTAT : ${pass} OK / ${fail} KO ===`);
  process.exit(fail ? 1 : 0);
})();
