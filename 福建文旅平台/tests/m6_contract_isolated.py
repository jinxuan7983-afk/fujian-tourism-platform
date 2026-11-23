"""T36专用全新MySQL实例，默认107项接口矩阵，--full执行全部后端回归。

不读取本机runtime/wechat/order密钥；不连接3306/3307，临时目录与私有日志保留。
"""
import argparse
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import time
import uuid
import xml.etree.ElementTree as ET

ROOT=Path(__file__).resolve().parents[1]
MYSQL=Path('D:/Program Files/MySQL/MySQL Server 26.7/bin')
JAVA=Path('D:/Program Files/Java/jdk-21.0.12')
MAVEN='D:/Program Files/IntelliJ IDEA 2026.1.4/plugins/maven/lib/maven3/bin/mvn.cmd'
ENDPOINT_COUNT=107
STAMP=dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
RUNTIME=Path(os.environ['TEMP'])/'FujianTourismDev'/('m6-contract-'+STAMP+'-'+uuid.uuid4().hex[:8])
PASSWORD=secrets.token_hex(24)
PORT=0
processes=[]
streams=[]
report=dict(at=dt.datetime.now().astimezone().isoformat(),scope='new independent MySQL, never connects3306/3307',checks=[])


def check(name,ok,evidence=None):
    report['checks'].append(dict(name=name,passed=bool(ok),**({'evidence':evidence} if evidence is not None else {})))
    if not ok:raise RuntimeError(name)


def launch(args,label,env=None,cwd=ROOT):
    stream=(RUNTIME/(label+'.log')).open('wb');streams.append(stream)
    child=subprocess.Popen(args,cwd=cwd,env=env,stdout=stream,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
    processes.append(child);return child


def sql(statement,password=PASSWORD):
    env=os.environ.copy();env['MYSQL_PWD']=password
    done=subprocess.run([str(MYSQL/'mysql.exe'),'--no-defaults','--protocol=TCP','-h127.0.0.1',f'--port={PORT}','-uroot','--default-character-set=utf8mb4'],input=statement,encoding='utf-8',capture_output=True,env=env,timeout=20,creationflags=subprocess.CREATE_NO_WINDOW)
    if done.returncode:raise RuntimeError('隔离SQL失败，未输出SQL或凭证')
    return done.stdout


def main(full):
    global PORT
    RUNTIME.mkdir(parents=True)
    with socket.socket() as probe:probe.bind(('127.0.0.1',0));PORT=probe.getsockname()[1]
    check('独立端口避开主项目与系统库',PORT not in (3306,3307),dict(port=PORT))
    source_paths=list((ROOT/'backend/src').rglob('*.java'))+list((ROOT/'backend/src/main/resources').rglob('*.*'))+[ROOT/'backend/pom.xml',Path(__file__),ROOT.parent/'开发文档/05_接口设计文档.md']
    source_hashes={p.relative_to(ROOT.parent).as_posix():hashlib.sha256(p.read_bytes()).hexdigest() for p in source_paths}
    report['sourceHashes']=source_hashes
    data=RUNTIME/'data';data.mkdir()
    done=subprocess.run([str(MYSQL/'mysqld.exe'),'--no-defaults','--initialize-insecure','--basedir='+str(MYSQL.parent),'--datadir='+str(data)],capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW,timeout=90)
    check('全新数据库目录初始化',done.returncode==0)
    child=launch([str(MYSQL/'mysqld.exe'),'--no-defaults','--basedir='+str(MYSQL.parent),'--datadir='+str(data),f'--port={PORT}','--bind-address=127.0.0.1','--mysqlx=0','--character-set-server=utf8mb4','--collation-server=utf8mb4_unicode_ci'],'mysql')
    for _ in range(100):
        if child.poll() is not None:raise RuntimeError('隔离数据库提前退出')
        try:sql('SELECT 1',password='');break
        except RuntimeError:time.sleep(.2)
    schema='m6_contract_full' if full else 'm6_contract_matrix'
    sql(f"ALTER USER 'root'@'localhost' IDENTIFIED BY '{PASSWORD}'; CREATE DATABASE {schema} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;",password='')
    env=os.environ.copy();env.update(JAVA_HOME=str(JAVA),PATH=str(JAVA/'bin')+os.pathsep+env.get('PATH',''),DB_URL=f'jdbc:mysql://127.0.0.1:{PORT}/{schema}?connectionTimeZone=%2B08:00&forceConnectionTimeZoneToSession=true&characterEncoding=UTF-8',DB_USER='root',DB_PASSWORD=PASSWORD,MEDIA_SECRET=secrets.token_hex(32),MEDIA_DIR=str(RUNTIME/'media'),ORDER_PHONE_KEY=__import__('base64').b64encode(secrets.token_bytes(32)).decode(),BOOTSTRAP_ADMIN='admin',BOOTSTRAP_PASSWORD='IsolatedAa12_'+secrets.token_hex(16),MEDIA_CLEANUP_ENABLED='false',ORDER_EXPIRY_ENABLED='false',DEMO_PAYMENT_ENABLED='true')
    matrix='M6_T36_接口矩阵_'+STAMP+'.json'
    args=[MAVEN,'-B','-Ddatabase.tests=true','-Dm6.contract.report=../验收记录/'+matrix,'-Dcontract.report=../验收记录/M6_回归中的M1注册_'+STAMP+'.json','-Dm2.contract.report=../验收记录/M6_回归中的M2矩阵_'+STAMP+'.json']
    if not full:args.append('-Dtest=M6ContractMatrixTest')
    args.append('test')
    begin=time.time();test=launch(args,'backend-tests',env,ROOT/'backend');test.wait()
    totals={k:0 for k in ['tests','failures','errors','skipped']}
    for path in (ROOT/'backend/target/surefire-reports').glob('TEST-*.xml'):
        if path.stat().st_mtime<begin:continue
        node=ET.parse(path).getroot()
        for key in totals:totals[key]+=int(node.attrib.get(key,0))
    report.update(backend=totals,runtime=str(RUNTIME),matrix=matrix,fullRegression=full)
    check('后端矩阵/回归全部通过且无跳过',test.returncode==0 and totals['tests']>=ENDPOINT_COUNT and not any(totals[k] for k in ['failures','errors','skipped']),totals)
    result=json.loads((ROOT/'验收记录'/matrix).read_text(encoding='utf-8'))
    check(f'{ENDPOINT_COUNT}接口均有结果且无失败',result['complete'] and result['endpoints']==ENDPOINT_COUNT and result['failedChecks']==0)
    axes={'registration','normal','validation','authentication','role','ownership'}
    check('每接口六个维度均执行或明确不适用',all(axes=={c['axis'] for c in item['checks']} for item in result['items']))
    check('运行期间源码与设计摘要未变化',source_hashes=={p.relative_to(ROOT.parent).as_posix():hashlib.sha256(p.read_bytes()).hexdigest() for p in source_paths})
    report['complete']=True


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--full',action='store_true');args=parser.parse_args()
    try:main(args.full)
    except Exception as error:report['failure']=str(error)[:200]
    finally:
        for child in reversed(processes[1:]):
            if child.poll() is None:child.terminate();child.wait(timeout=15)
        if processes and processes[0].poll() is None:
            env=os.environ.copy();env['MYSQL_PWD']=PASSWORD
            subprocess.run([str(MYSQL/'mysqladmin.exe'),'--no-defaults','--protocol=TCP','-h127.0.0.1',f'--port={PORT}','-uroot','shutdown'],env=env,capture_output=True,timeout=25,creationflags=subprocess.CREATE_NO_WINDOW)
            processes[0].wait(timeout=25)
        for stream in streams:stream.close()
        report['ownedProcessesStopped']=all(child.poll() is not None for child in processes)
        path=ROOT/'验收记录'/('M6_T36_隔离执行_'+STAMP+'.json');path.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
        print(json.dumps(dict(complete=report.get('complete',False),backend=report.get('backend'),failure=report.get('failure'),runtime=str(RUNTIME),report=path.name),ensure_ascii=False),flush=True)
    raise SystemExit(0 if report.get('complete') else 1)
