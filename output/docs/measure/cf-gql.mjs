// Helper GraphQL Cloudflare — usage: node cf-gql.mjs '<query>' | node cf-gql.mjs @file.graphql
const fs = await import('node:fs');
const raw = process.argv[2];
if (!raw) { console.error('usage: node cf-gql.mjs <query|@file>'); process.exit(1); }
const query = raw.startsWith('@') ? fs.readFileSync(raw.slice(1), 'utf8') : raw;

const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`,
  },
  body: JSON.stringify({ query }),
});
const j = await res.json();
if (j.errors) {
  console.error('GRAPHQL ERRORS:', JSON.stringify(j.errors, null, 2));
  process.exit(1);
}
console.log(JSON.stringify(j.data, null, 2));
