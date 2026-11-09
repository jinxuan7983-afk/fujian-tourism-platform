import datetime as dt,hashlib,json,time,urllib.request,zipfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];manifest='https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json'
with urllib.request.urlopen(manifest,timeout=30) as response: raw=response.read()
data=json.loads(raw);stable=data['channels']['Stable'];url=next(x['url'] for x in stable['downloads']['chrome'] if x['platform']=='win64')
assert url.startswith('https://storage.googleapis.com/chrome-for-testing-public/')
target=ROOT/'.local/toolchains'/('chrome-for-testing-'+stable['version']);target.mkdir(parents=True,exist_ok=True)
(target/'official-manifest.json').write_bytes(raw);package=target/'chrome-win64.zip'
if not (target/'chrome-win64/chrome.exe').exists():
 print(json.dumps(dict(version=stable['version'],source=url,phase='downloading')),flush=True)
 with urllib.request.urlopen(url,timeout=30) as response,package.open('xb') as stream:
  total=0;last=time.monotonic()
  while chunk:=response.read(1024*1024):
   stream.write(chunk);total+=len(chunk)
   if time.monotonic()-last>5:print(json.dumps(dict(downloadedMiB=round(total/1048576,1))),flush=True);last=time.monotonic()
 with zipfile.ZipFile(package) as archive:
  for info in archive.infolist():
   resolved=(target/info.filename).resolve();assert resolved.is_relative_to(target.resolve())
  archive.extractall(target)
info=dict(at=dt.datetime.now().astimezone().isoformat(),version=stable['version'],manifest=manifest,source=url,manifestTimestamp=data['timestamp'],packageSha256=hashlib.sha256(package.read_bytes()).hexdigest(),executable=str(target/'chrome-win64/chrome.exe'))
(ROOT/'.local/cft-browser-20261029.json').write_bytes(json.dumps(info,indent=2).encode())
print(json.dumps(dict(complete=True,version=info['version'],packageSha256=info['packageSha256'])),flush=True)
