import json, collections
d = json.load(open('listpost.json'))
g = d['viewer']['accounts'][0]['kvOperationsAdaptiveGroups']
agg = collections.defaultdict(int)
for r in g:
    dim = r['dimensions']
    agg[(dim['datetimeHour'], dim['namespaceId'][:8], dim['actionType'])] += r['sum']['requests']
hours = sorted(set(k[0] for k in agg))
print('APP_CACHE par heure (list / write / read) :')
for h in hours:
    print('  ', h, 'list', agg.get((h,'b06e8c86','list'),0), '| write', agg.get((h,'b06e8c86','write'),0), '| read', agg.get((h,'b06e8c86','read'),0))
print()
for h in hours:
    if h >= '2026-12-01T16':
        l = agg.get((h,'b06e8c86','list'),0)
        w = agg.get((h,'b06e8c86','write'),0)
        print('POST-FIX', h, '| list/h =', l, '->', round(l*720/1e6,2), 'M/mois', '| write/h =', w, '->', round(w*720/1e6,3), 'M/mois')
