"""真实cmd/BAT入口复核：只创建和停止本轮独立演示，不执行清库。"""
import datetime as dt
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import uuid

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import backup_bundle as bundle
import demo_environment as demo
from t39_restore import main_state

stamp=dt.datetime.now().strftime('%Y%m%dT%H%M%S')+'-'+uuid.uuid4().hex[:6]
private=ROOT/'.local'/('t40-bat-'+stamp);private.mkdir()
report=dict(at=dt.datetime.now().astimezone().isoformat(),scope='actual cmd/BAT/PowerShell launchers in Chinese directory; isolated demo only',sourceSha256=bundle.sha(__file__),checks=[],files={p:bundle.sha(ROOT/p) for p in ['启动独立演示.bat','停止独立演示.bat','重置独立演示.bat','scripts/Run-Demo.ps1','scripts/demo_environment.py']})
output=ROOT/'验收记录'/('T40_BAT入口复核_'+stamp+'.json')
owned=[]

def save():output.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
def check(name,ok):
    report['checks'].append(dict(name=name,passed=bool(ok)));save();bundle.require(ok,name)
def launch(file,label):
    env=os.environ.copy();env.update(FUJIAN_NO_PAUSE='1',DEMO_PYTHON=sys.executable)
    # File names contain no cmd metacharacters; argv quoting is performed by
    # Python, not JSON or a second shell assembled from computed file lists.
    with (private/(label+'.log')).open('ab') as stream:
        return subprocess.Popen(['cmd.exe','/d','/c',str(ROOT/file),'-NoBrowser'] if file!='停止独立演示.bat' else ['cmd.exe','/d','/c',str(ROOT/file)],env=env,cwd=private,stdout=stream,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
def ready(child,previous):
    for _ in range(480):
        bundle.require(child.poll() is None,'BAT提前退出，私有日志保留')
        try:
            run=bundle.read_json(demo.BASE/'active.json')['runId']
            state=bundle.read_json(demo.BASE/run/'status.json')
            if run!=previous and state['status']=='ready':owned.append(run);return run,state
        except FileNotFoundError:pass
        time.sleep(.25)
    raise RuntimeError('BAT启动超时')

try:
    for port in [demo.API_PORT,demo.ADMIN_PORT]:demo.port_free(port)
    before=main_state()
    previous=bundle.read_json(demo.BASE/'active.json')['runId']
    first=launch('启动独立演示.bat','start');one,s1=ready(first,previous)
    check('从其他中文工作目录调用启动BAT成功',s1['status']=='ready')
    duplicate=launch('启动独立演示.bat','duplicate')
    check('重复启动BAT返回1并保留原服务',duplicate.wait(timeout=20)==1 and first.poll() is None)
    stop=launch('停止独立演示.bat','stop')
    check('停止BAT返回0且启动窗口正常结束',stop.wait(timeout=90)==0 and first.wait(timeout=20)==0)
    reset=launch('重置独立演示.bat','reset');two,s2=ready(reset,one)
    check('重置BAT另建轮次并保留旧目录',two!=one and (demo.BASE/one/'credentials-private.json').is_file())
    stop2=launch('停止独立演示.bat','stop-reset')
    check('重置轮停止返回0且无cleanupErrors',stop2.wait(timeout=90)==0 and reset.wait(timeout=20)==0 and not bundle.read_json(demo.BASE/two/'status.json')['cleanupErrors'])
    for port in [demo.API_PORT,demo.ADMIN_PORT,s1['dbPort'],s2['dbPort']]:demo.port_free(port)
    check('两轮演示所有监听均释放',True)
    check('主27表/四配置/完整媒体摘要不变',main_state()==before)
    report.update(runIds=owned,complete=True);save()
    print(json.dumps(dict(report=output.name,passed=len(report['checks'])),ensure_ascii=False))
except Exception:
    report['failure']='BAT复核失败；保留私有日志，不操作其他环境';save()
    active=bundle.read_json(demo.BASE/'active.json')['runId']
    if active in owned:demo.stop_current()
    raise
