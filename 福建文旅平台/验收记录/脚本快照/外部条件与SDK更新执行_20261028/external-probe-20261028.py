import sys,json,datetime as dt,urllib.request,urllib.parse,hashlib
from pathlib import Path
sys.path.insert(0,str(Path('C:/毕业设计/福建文旅平台/tests')));import t39_restore as h
sys.stdout.reconfigure(encoding='utf-8');ROOT=h.ROOT;B=h.bundle
output=ROOT/'验收记录/M6_外部条件_腾讯单次探测_20261028.json'
if output.exists():raise RuntimeError('Today already has a recorded request; do not poll again.')
before=h.main_state();cfg=B.read_json(ROOT/'.local/map.json');key=str(cfg.get('key') or '').strip()
r=dict(at=dt.datetime.now().astimezone().isoformat(),scope='one real Tencent walking availability request, fixed public Fuzhou coordinates; not GPS/device acceptance or a passed business scenario',requestCount=0,keyConfigured=bool(key),complete=False,primaryUsable=False,probeScriptSha256=B.sha(__file__))
try:
 if not key:raise RuntimeError('Map key is not configured')
 query=urllib.parse.urlencode(dict(key=key,**{'from':'26.0745,119.2965','to':'26.0827,119.2964'}));r['requestCount']=1
 with urllib.request.urlopen('https://apis.map.qq.com/ws/direction/v1/walking/?'+query,timeout=12) as response:
  data=json.load(response);r.update(httpStatus=response.status,upstreamStatus=data.get('status'),routeCount=len(data.get('result',{}).get('routes',[])),upstreamMessage=str(data.get('message','')).replace(key,'[redacted]'))
 r['primaryUsable']=r['httpStatus']==200 and r['upstreamStatus']==0 and r['routeCount']>0;r['complete']=True
except Exception as e:r['failureType']=type(e).__name__
finally:
 r['mainUnchanged']=before==h.main_state();r['finishedAt']=dt.datetime.now().astimezone().isoformat();output.write_bytes(json.dumps(r,ensure_ascii=False,indent=2).encode('utf-8'));print(json.dumps({k:r.get(k) for k in ['complete','requestCount','httpStatus','upstreamStatus','routeCount','primaryUsable','mainUnchanged','failureType']},ensure_ascii=False))
sys.exit(0 if r['complete'] and r['mainUnchanged'] else 1)
