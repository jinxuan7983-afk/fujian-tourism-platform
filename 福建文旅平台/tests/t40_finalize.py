import datetime as dt
import hashlib
import http.client
import json
from pathlib import Path
import re
import subprocess
import sys
import cryptography

root=Path(__file__).resolve().parents[1];repo=root.parent
def sha(p):return hashlib.sha256(Path(p).read_bytes()).hexdigest()
def git(*args):return subprocess.check_output(['git',*args],cwd=repo)
def read(p):return json.loads(Path(p).read_text(encoding='utf-8-sig'))
checks=[]
def check(name,ok,evidence=None):
    checks.append(dict(name=name,passed=bool(ok),evidence=evidence))
    if not ok:raise RuntimeError(name)

files=[x.decode('utf-8') for x in git('diff','--cached','--name-only','-z').split(b'\0') if x and not x.decode('utf-8').endswith('/T40_交付核对_20261023.json')]
check('仅暂存本轮项目/文档，无开题材料和私有配置',bool(files) and all((x.startswith('福建文旅平台/') or x.startswith('开发文档/')) and '/.local/' not in x and not x.startswith('开题材料/') for x in files))
raw={x:git('show',':'+x) for x in files}
for x in files:
    actual=(repo/x).read_bytes()
    text_file=x.endswith('.md') or x.endswith('.gitattributes')
    check('暂存内容与当前文件一致（文档仅规范CRLF） '+x,raw[x]==actual or text_file and raw[x]==actual.replace(b'\r\n',b'\n'))
known=[]
for p in ['runtime.json','wechat.json','map.json','order-keys.json']:
    cfg=read(root/'.local'/p)
    for key in ['dbPassword','rootPassword','adminPassword','mediaSecret','appSecret','key','phoneKey']:
        value=cfg.get(key)
        if isinstance(value,str) and len(value)>=12:known.append(value.encode())
leaks=[x for x,data in raw.items() if any(value in data for value in known)]
check('正式长凭证未进入任何暂存文件',not leaks,dict(scannedFiles=len(files),matchingFiles=leaks))
docs=[repo/'开发文档'/name for name in ['00_文档导航与设计基线.md','08_开发任务与验收清单.md','26_本机部署与运行说明.md','27_用户与后台操作手册.md','28_系统测试报告.md','29_演示流程与可重置数据说明.md']]+[root/'README.md']
broken=[]
for path in docs:
    for dest in re.findall(r'\]\(([^)]+)\)',path.read_text(encoding='utf-8')):
        if '://' not in dest and not dest.startswith('#') and not (path.parent/dest.split('#')[0]).exists():broken.append(dict(file=path.name,target=dest))
check('本轮文档及README所有本地链接有效',not broken,broken)
text=(repo/'开发文档/28_系统测试报告.md').read_text(encoding='utf-8')
matrix=re.findall(r'^\| (TC\d{2}) \|[^\n]+',text,re.M)
check('报告完整包含44条唯一TC且不改编号',matrix==['TC'+str(i).zfill(2) for i in range(1,45)])
evidence=root/'验收记录'
mandatory={'T40_独立演示生命周期_20261022T192112-aec1ee.json':18,'T40_小程序演示复现_20261023T135547+0800-5d1d7802.json':20,'T40_后台演示复现_20261023T135547+0800-5d1d7802.json':7,'T40_界面业务SQL复算_20261023T135547+0800-5d1d7802.json':8,'T40_界面轮次与主环境保护_20261023T140517-b85132.json':6,'T40_BAT入口复核_20261023T142154-84b9ef.json':7}
for name,count in mandatory.items():
    report=read(evidence/name);check('证据层检查数及结果 '+name,len(report['checks'])==count and all(c['passed'] for c in report['checks']))
snap=evidence/'脚本快照/T40_生命周期_20261022'
old=read(evidence/'T40_独立演示生命周期_20261022T192112-aec1ee.json')
check('旧生命周期源/驱动快照精确匹配执行摘要',sha(snap/'demo_environment.py')==old['sourceSha256'] and sha(snap/'t40_demo.py')==old['testSha256'])
current=read(evidence/'T40_界面轮次与主环境保护_20261023T140517-b85132.json')
check('现行工具与attach/finish驱动摘要匹配',sha(root/'scripts/demo_environment.py')==current['sourceSha256'] and sha(root/'tests/t40_demo.py')==current['testSha256'])
oldbrowser=read(evidence/'T40_后台演示初次提示观察_20261023T135547+0800-5d1d7802.json')
check('初次瞬时提示观察失败原件仍保留',sum(not c['passed'] for c in oldbrowser['checks'])==1)
for port,path in [(8081,'/actuator/health'),(5173,'/')]:
    conn=http.client.HTTPConnection('127.0.0.1',port,timeout=5);conn.request('GET',path);response=conn.getresponse();response.read();conn.close();check('主服务只读HTTP200 '+str(port),response.status==200)
bundle={'at':dt.datetime.now().astimezone().isoformat(),'scope':'delivery source/evidence/link/staged-byte validation, not extra business scenarios; manifest hashes staged Git blobs, docs normalize CRLF','sourceSha256':sha(__file__),'python':sys.version.split()[0],'cryptography':cryptography.__version__,'checks':checks,'fileSha256':{x:hashlib.sha256(data).hexdigest() for x,data in raw.items()}}
out=evidence/'T40_交付核对_20261023.json';out.write_text(json.dumps(bundle,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(dict(passed=len(checks),report=out.name,stagedFiles=len(files)),ensure_ascii=False))
