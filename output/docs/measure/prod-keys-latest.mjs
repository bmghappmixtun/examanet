const ACC='59cffdeaadf3809cc3d2039c43f836e0', NS='b06e8c86184c45b690594f5fd7aa524f';
const H={Authorization:'Bearer '+process.env.CLOUDFLARE_API_TOKEN};
const BUCKET_MS=10*60*1000;
const now=Date.now();
const all=[];
for(let off=0;off<3;off++){
  const b=String(Math.floor((now-off*BUCKET_MS)/BUCKET_MS)).padStart(10,'0');
  const j=await (await fetch('https://api.cloudflare.com/client/v4/accounts/'+ACC+'/storage/kv/namespaces/'+NS+'/keys?prefix=metric:'+b+':&limit=1000',{headers:H})).json();
  for(const k of (j.result||[]).map(x=>x.name)) all.push(k);
}
const cls=k=>{ const p=k.split(':'); return {n:p.length, ts:parseInt(p[2],10)}; };
all.sort((a,b)=>cls(a).ts-cls(b).ts);
const cut=Date.parse('2026-12-01T16:12:13Z');
let legacyBefore=0, v2After=0, legacyAfter=0, other=0;
for(const k of all){ const c=cls(k); const isV2=c.n===4;
  if(c.ts<cut){ if(!isV2) legacyBefore++; }
  else { if(isV2) v2After++; else legacyAfter++; } }
console.log('total cles', all.length, '| legacy avant deploiement', legacyBefore, '| v2 apres', v2After, '| legacy apres', legacyAfter);
console.log('\n--- 8 dernieres cles ---');
for(const k of all.slice(-8)){
  const c=cls(k);
  const v=await (await fetch('https://api.cloudflare.com/client/v4/accounts/'+ACC+'/storage/kv/namespaces/'+NS+'/values/'+encodeURIComponent(k),{headers:H})).text();
  console.log(new Date(c.ts).toISOString(), c.n===4?'V2 ':'LEG', k.slice(0,70));
  console.log('    ', v.slice(0,200));
}
