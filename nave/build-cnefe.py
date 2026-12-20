"""Create a minimal address-only CNEFE index from official municipal CSV ZIPs."""
import csv, gzip, io, json, re, sys, zipfile, collections, unicodedata, math
from pathlib import Path
def key(s):
    return ' '.join(''.join(c for c in unicodedata.normalize('NFD', s.lower()) if unicodedata.category(c)!='Mn').split())
def nice(s): return ' '.join(w.lower() if i and w in ('DA','DE','DO','DAS','DOS','E') else w.title() for i,w in enumerate(s.strip().split()))
groups=collections.defaultdict(set)
for name in sys.argv[1:]:
    with zipfile.ZipFile(name) as z:
        for r in csv.DictReader(io.TextIOWrapper(z.open(z.namelist()[0]),encoding='utf-8-sig'),delimiter=';'):
            if r['NV_GEO_COORD']!='1' or r['DSC_MODIFICADOR'].strip(): continue
            city={'4127700':'Toledo','4117453':'Ouro Verde do Oeste'}.get(r['COD_MUNICIPIO'])
            if not city: continue
            if city=='Toledo' and r['COD_DISTRITO'] not in ('412770005','412770040'): continue
            if r['COD_DISTRITO']=='412770040': city='Novo Sobradinho, Toledo'
            number=r['NUM_ENDERECO'].strip()
            if not re.fullmatch(r'[1-9][0-9]{0,5}',number):continue
            street=nice(' '.join(r[k] for k in ('NOM_TIPO_SEGLOGR','NOM_TITULO_SEGLOGR','NOM_SEGLOGR')))
            if not street or not r['NOM_SEGLOGR'].strip():continue
            neighborhood=nice(r['DSC_LOCALIDADE'])
            lat,lng=float(r['LATITUDE']),float(r['LONGITUDE'])
            if not (-24.93<=lat<=-24.55 and -54.13<=lng<=-53.53): continue
            groups[(street,number,neighborhood,city)].add((round(lat,6),round(lng,6)))
def dist(a,b): return math.hypot((a[0]-b[0])*111000,(a[1]-b[1])*101000)
idx=collections.defaultdict(list)
conflicts=0
for (street,number,neighborhood,city),points in sorted(groups.items()):
    p=sorted(points)
    if any(dist(a,b)>22 for i,a in enumerate(p) for b in p[i+1:]):
        conflicts+=1
        idx[street].append([number,neighborhood,city,None,None])
    else:
        center=min(p,key=lambda a:sum(dist(a,b) for b in p))
        idx[street].append([number,neighborhood,city,*center])
payload=json.dumps(idx,ensure_ascii=False,separators=(',',':')).encode()
out=gzip.compress(payload,compresslevel=9,mtime=0)
for i in range(0,len(out),65000): Path(f'cnefe-{i//65000:02}.gzpart').write_bytes(out[i:i+65000])
print(len(idx),len(groups)-conflicts,conflicts,len(out),collections.Counter(city for (_,_,_,city),points in groups.items()))
