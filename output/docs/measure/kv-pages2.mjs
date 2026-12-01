const ACC='59cffdeaadf3809cc3d2039c43f836e0';
const ns=process.argv[2]; const MAX=Number(process.argv[3]||300);
const H={Authorization:`Bearer ${process.env.CLOUDFLARE_API_TOKEN}`};
let cursor='', pages=0, live=0, t0=Date.now();
while(pages<MAX){
  const u=new URL(`https://api.cloudflare.com/client/v4/accounts/${ACC}/storage/kv/namespaces/${ns}/keys`);
  u.searchParams.set('list','true'); u.searchParams.set('limit','1000');
  if(cursor) u.searchParams.set('cursor',cursor);
  const r=await fetch(u,{headers:H}); const j=await r.json();
  const keys=Array.isArray(j.result)?j.result:(j.result?.keys||[]);
  const ri=j.result_info||{};
  pages++; live+=keys.length;
  if(pages%50===0) console.error(`  ...${pages} pages, ${live} clés vivantes, ${((Date.now()-t0)/1000).toFixed(1)}s`);
  cursor=ri.cursor||''; if(!cursor){console.error(`FIN après ${pages} pages`);break;}
}
console.log(JSON.stringify({namespace:ns,pages,liveKeysReturned:live,seconds:(Date.now()-t0)/1000,morePagesPending:!!cursor},null,2));
