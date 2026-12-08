import json
import sys

d = json.load(open(sys.argv[1]))
if not d.get('success'):
    print('  ERREUR API :', str(d.get('errors'))[:200])
    raise SystemExit(1)
r = d['result']
print('  migrations (exposees par l API) :', json.dumps(r.get('migrations')))
binds = r.get('bindings') or []
do = [b for b in binds if b.get('type') == 'durable_object_namespace']
for b in do:
    print('  binding DO :', b.get('name'), '->', b.get('class_name'), '| namespace', b.get('namespace_id'))
names = [b.get('name') for b in do]
ok = 'NEXT_CACHE_DO_QUEUE' in names
print('  binding NEXT_CACHE_DO_QUEUE :', 'OK' if ok else 'MANQUANT')
raise SystemExit(0 if ok else 1)
