// Verification du format v2 (agregation par minute) dans un namespace KV donne.
// usage: node verify-metric-v2.mjs <namespaceId> <label>
const ACC = '59cffdeaadf3809cc3d2039c43f836e0';
const NS = process.argv[2];
const LABEL = process.argv[3] || NS.slice(0, 8);
const H = { Authorization: 'Bearer ' + process.env.CLOUDFLARE_API_TOKEN };
const BUCKET_MS = 10 * 60 * 1000;
const now = Date.now();
const buckets = [];
for (let i = 0; i < 3; i++) buckets.push(String(Math.floor((now - i * BUCKET_MS) / BUCKET_MS)).padStart(10, '0'));

let legacy = 0, v2 = 0;
const samples = [];
for (const b of buckets) {
  const u = 'https://api.cloudflare.com/client/v4/accounts/' + ACC + '/storage/kv/namespaces/' + NS + '/keys?prefix=metric:' + b + ':&limit=1000';
  const j = await (await fetch(u, { headers: H })).json();
  const keys = (j.result || []).map(k => k.name);
  for (const k of keys) {
    const parts = k.split(':');
    if (parts.length >= 5) legacy++; else { v2++; if (samples.length < 3) samples.push(k); }
  }
}
console.log('[' + LABEL + '] fenetre 30 min : legacy(1 requete=1 cle)=' + legacy + '  v2(agregat/min)=' + v2);
if (samples.length) {
  const u = 'https://api.cloudflare.com/client/v4/accounts/' + ACC + '/storage/kv/namespaces/' + NS + '/values/' + encodeURIComponent(samples[0]);
  const raw = await (await fetch(u, { headers: H })).text();
  let o; try { o = JSON.parse(raw); } catch { o = raw; }
  console.log('[' + LABEL + '] exemple cle =', samples[0]);
  console.log('[' + LABEL + '] valeur =', JSON.stringify(o).slice(0, 600));
}
