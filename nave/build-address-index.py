"""Build using osmium GeoJSONSeq exports of OSM features and municipal relations."""
import json, sys, re, math, unicodedata
def features(path):
    with open(path) as f:
        for line in f:
            row=json.loads(line.strip().lstrip('\x1e'))
            if row.get('geometry'): yield row['properties'], row['geometry']
def norm(s):
    return re.sub(r'[^a-z0-9]+',' ',unicodedata.normalize('NFKD',s).encode('ascii','ignore').decode().lower()).strip()
def ring_has(x,y,ring):
    return sum((ay>y)!=(by>y) and x < ax+(bx-ax)*(y-ay)/(by-ay)
               for (ax,ay),(bx,by) in zip(ring,ring[1:]))%2
def poly_has(p,poly):
    return ring_has(*p,poly[0]) and not any(ring_has(*p,r) for r in poly[1:])
def polygons(g):
    return g['coordinates'] if g['type']=='MultiPolygon' else [g['coordinates']] if g['type']=='Polygon' else []
def approx_m(a,b):
    return math.hypot((a[0]-b[0])*101000,(a[1]-b[1])*111000)
def point(g):
    if g['type']=='Point': return g['coordinates']
    if g['type']=='LineString': return g['coordinates'][len(g['coordinates'])//2]
    for poly in polygons(g):
        ring=poly[0]; x=sum(p[0] for p in ring[:-1])/(len(ring)-1); y=sum(p[1] for p in ring[:-1])/(len(ring)-1)
        if poly_has([x,y],poly): return [x,y]
    return None
bounds={}
for prop,g in features(sys.argv[2]):
    if prop.get('admin_level')=='8' and prop.get('name') in ('Toledo','Ouro Verde do Oeste'):
        bounds.setdefault(prop['name'],[]).extend(polygons(g))
assert len(bounds)==2 and all(bounds.values()), bounds.keys()
def area(p):
    for name,polys in bounds.items():
        if any(poly_has(p,poly) for poly in polys): return name
roads={}; addresses=set(); places=set()
eligible={'hospital','clinic','doctors','school','bus_station','townhall','pharmacy','community_centre','police','fire_station','theatre','university','college','dentist'}
for prop,g in features(sys.argv[1]):
    road=prop.get('addr:street','').strip()
    num=prop.get('addr:housenumber','').strip()
    name=prop.get('name','').strip()
    isroad=bool(prop.get('highway') and name and g['type']=='LineString')
    isplace=bool(name and (prop.get('amenity') in eligible or prop.get('shop') in ('supermarket','wholesale') or prop.get('healthcare') in ('hospital','clinic')))
    if not (isroad or (road and num) or isplace): continue
    p=point(g)
    if not p: continue
    city=area(p)
    if not city: continue
    if city=='Toledo' and (norm(prop.get('addr:place',''))=='novo sobradinho' or norm(prop.get('addr:suburb',''))=='novo sobradinho' or approx_m(p,[-53.7595031,-24.6248959])<700):
        # Streets near the mapped village center browse under the district; full address still names Toledo.
        city='Novo Sobradinho, Toledo'
    sub=prop.get('addr:suburb','').strip()[:75]
    lat,lng=round(p[1],6),round(p[0],6)
    if isroad or road:
        rname=name if isroad else road
        k=(norm(rname),city)
        roads[k]=min(roads.get(k,rname),rname)
    if road and g['type'] != 'LineString' and re.fullmatch(r'\d{1,6}[A-Za-z]?',num):
        addresses.add((road,num.upper(),sub,city,lat,lng,int(g['type']=='Point')))
    if isplace and g['type']!='LineString':
        places.add((name,road,num.upper(),sub,city,lat,lng,int(g['type']=='Point' and bool(road and num))))
obj={'streets':sorted((name,k[1]) for k,name in roads.items()),'addresses':sorted(addresses),'places':sorted(places)}
with open(sys.argv[3],'w') as f:
    json.dump(obj,f,ensure_ascii=False,separators=(',',':'))
print({k:len(v) for k,v in obj.items()})
