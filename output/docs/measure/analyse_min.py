import json, collections

d = json.load(open('/workspace/min2.json'))
g = d['viewer']['accounts'][0]['kvOperationsAdaptiveGroups']
P = collections.defaultdict(int)
for x in g:
    if x['dimensions']['actionType'] == 'list' and x['dimensions']['namespaceId'].startswith('b06e8c86'):
        P[x['dimensions']['datetime'][:16]] += x['sum']['requests']

print('minute              list(prod)')
for m in sorted(P):
    print('%-20s%8d' % (m, P[m]))

avant = sum(v for m, v in P.items() if m < '2026-12-01T14:52')
apres = sum(v for m, v in P.items() if m >= '2026-12-01T14:52')
print()
print('AVANT deploiement (14:40-14:52) : %s list' % format(avant, ','))
print('APRES deploiement (14:52-15:20) : %s list' % format(apres, ','))
if avant:
    print('REDUCTION : %.2f %%' % (100 * (1 - apres / avant)))
