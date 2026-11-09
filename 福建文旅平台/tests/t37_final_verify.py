"""T37源码留痕、客户端回归与主库只读保护核对；不重启主项目。"""
import datetime as dt
import hashlib
import json
from pathlib import Path
import subprocess
import urllib.request
from m6_runtime_audit import fingerprint, sql

ROOT=Path(__file__).resolve().parents[1]
STAMP=json.loads((ROOT/'.local/t37-runtime.json').read_text(encoding='utf-8'))['stamp']
report=dict(at=dt.datetime.now().astimezone().isoformat(),scope='client regression and read-only main protection',checks=[])
def check(name,passed,evidence=None):
    report['checks'].append(dict(name=name,passed=bool(passed),evidence=evidence))
    if not passed:raise RuntimeError(name)
def sha(file):return hashlib.sha256(file.read_bytes()).hexdigest()
try:
    baseline=json.loads((ROOT/'验收记录/M6_主项目运行审计_20261021-153440.json').read_text(encoding='utf-8'))
    current=fingerprint()
    # 历史审计后T36正式部署曾正常登录admin，其last_login/version随登录更新。
    # 资源表逐行对比；管理员另按T37启动时刻检查，避免把历史登录误判为本轮污染。
    tables=[name for name in current if name!='admin_user']
    check('主库12张资源表与历史基线摘要完全一致',all(baseline['resourceHashes'][name]==current[name] for name in tables))
    start=dt.datetime.strptime(STAMP,'%Y%m%dT%H%M%SZ').replace(tzinfo=dt.timezone.utc).astimezone(dt.timezone(dt.timedelta(hours=8))).strftime('%Y-%m-%d %H:%M:%S')
    check('T37开始后主库管理员记录未被更新',sql("SELECT COUNT(*) FROM admin_user WHERE updated_at >= '"+start+"' OR last_login_at >= '"+start+"'")=='0')
    check('主库仍无合成用户订单社区收藏及浏览记录',sql('SELECT (SELECT COUNT(*) FROM app_user)+(SELECT COUNT(*) FROM booking_order)+(SELECT COUNT(*) FROM travel_note)+(SELECT COUNT(*) FROM note_comment)+(SELECT COUNT(*) FROM scenic_favorite)+(SELECT COUNT(*) FROM user_behavior)')=='0')
    for port,path in [(8081,'/actuator/health'),(5173,'/')]:
        with urllib.request.urlopen('http://127.0.0.1:'+str(port)+path,timeout=10) as response:check('主项目服务保持就绪 '+str(port),response.status==200)
    previous=json.loads((ROOT/'验收记录/M6_T36_本机部署复核_20261021.json').read_text(encoding='utf-8'))
    check('后端JAR保持T36已验收版本',sha(ROOT/'backend/target/tourism-0.1.0.jar')==previous['jarSha256'])
    copy=ROOT/'.local'/('t37-mini-'+STAMP)
    for file in ['app.json','pages/map/index.js']:
        check('隔离小程序已包含最终源码 '+file,sha(ROOT/'miniprogram'/file)==sha(copy/file))
    files=['miniprogram/app.json','miniprogram/pages/map/index.js','tests/mini-map-audio.test.cjs','tests/t37_isolated.py','tests/t37_miniprogram.cjs','tests/t37_database.py','tests/t37_final_verify.py','scripts/Open-T37-Verification.ps1']
    report['sourceHashes']={name:sha(ROOT/name) for name in files}
    package=json.loads((ROOT/'tests/package.json').read_text(encoding='utf-8'))
    # 从项目清单取固定测试文件列表，直接调用Node，不经shell拼接。
    args=package['scripts']['test'].split()
    result=subprocess.run(['D:/Program Files/nodejs/node.exe',*args[1:]],cwd=ROOT/'tests',capture_output=True,encoding='utf-8',timeout=60)
    (ROOT/'验收记录'/('T37_客户端回归_'+STAMP+'.txt')).write_text(result.stdout+result.stderr,encoding='utf-8')
    check('客户端全量100项通过，无失败或跳过',result.returncode==0 and all(text in result.stdout for text in ['tests 100','pass 100','fail 0','skipped 0']),dict(exitCode=result.returncode))
    report['complete']=True
except Exception as error:report['failure']=str(error)[:200]
target=ROOT/'验收记录'/('T37_最终源码与主项目保护_'+STAMP+'.json')
target.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(dict(complete=report.get('complete',False),passed=sum(c['passed'] for c in report['checks']),total=len(report['checks']),failure=report.get('failure')),ensure_ascii=False))
raise SystemExit(0 if report.get('complete') else 1)
