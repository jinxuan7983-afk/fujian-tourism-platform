"""Full unchanged T38 workload for the user's current local deployment scope.

Reuse the held-handle sampling and cleanup from the frozen baseline runner,
using the actual local Java21/MySQL26.7 versions in a new isolated instance.
"""
import base64
import datetime as dt
import json
from pathlib import Path
import subprocess
import sys
import traceback

import t38_baseline_runtime as runner

perf, bundle, demo = runner.perf, runner.bundle, runner.demo
ROOT=perf.ROOT
JAVA=Path('D:/Program Files/Java/jdk-21.0.12')
MYSQL=Path('D:/Program Files/MySQL/MySQL Server 26.7')
PRIVATE=ROOT/'.local'/('t38-local-'+perf.STAMP)
OUTPUT=ROOT/'验收记录'/('T38_实际本机全窗口_'+perf.STAMP+'.json')
ENTRY_SHA=bundle.sha(__file__)
REPORT=runner.REPORT


def save():
    REPORT.update(scope='user-requested current-host local deployment; isolated Java21/MySQL26.7; no main-port load',
        mode='FULL_ACTUAL_LOCAL',entrypointSourceSha256=ENTRY_SHA,
        deploymentScope=dict(userInstruction='项目准备本地部署不用云端部署',date='2026-10-25',
            currentTarget='current Windows computer, loopback HTTP, local services and media',
            cloudDeploymentRequested=False,publicDomainHttpsRequiredForLocalDelivery=False),
        referenceFourCore8GBLanTargetAccepted=False,
        limitations=[
            'Shared current host; JVM ActiveProcessorCount=4 and 1GiB maximum heap, MySQL512MiB buffer pool; OS scheduling is not limited to four CPUs',
            'Synthetic isolated instance on the actual deployment computer, not a load test against formal8081/3307 or an exact copy of its JVM settings',
            'Same-host loopback HTTP; LAN/domain/public HTTPS not exercised and are future publication conditions',
            '100000 baseline orders are synthetic CANCELLED data; no claim about production admin-order query performance',
            'Phones, real external identity concurrency, audio natural expiry, first-user usability and manuscript review remain separate'])
    REPORT.setdefault('sourceFiles',{}).setdefault('tests/t38_local_runtime.py',ENTRY_SHA)
    REPORT.setdefault('localDeploymentCriteriaPassed',False)
    demo.atomic(OUTPUT,REPORT)


def seed():
    demo.atomic(PRIVATE/'credentials-private.json',dict(dbPort=perf.DB_PORT,dbUser='root',
        dbPassword=perf.PASSWORD,schema='t38_perf',mysqlHome=str(MYSQL),
        mysqlDataRoot=str(perf.RUNTIME/'data'),adminPassword=perf.ADMIN_PASSWORD,
        phoneKey=base64.b64encode(perf.PHONE_KEY).decode()))
    done=subprocess.run([str(JAVA/'bin/jcmd.exe'),str(perf.RESOURCE_PIDS['backend']),'VM.version'],
        capture_output=True,encoding='utf-8',timeout=20,creationflags=subprocess.CREATE_NO_WINDOW)
    version=perf.sql('SELECT VERSION()')
    perf.check('实际本机版本JVM21和MySQL26.7读回',done.returncode==0
        and '21.0.12' in done.stdout and version=='26.7.0',
        dict(jvm=done.stdout.strip().splitlines(),mysql=version))
    return runner.ORIGINAL_SEED()


def main():
    runner.JAVA,runner.MYSQL=JAVA,MYSQL
    runner.PRIVATE,runner.OUTPUT=PRIVATE,OUTPUT
    runner.save,runner.seed=save,seed
    result=runner.main()
    bundle.require(bundle.sha(__file__)==ENTRY_SHA,'执行包装脚本在运行中变化')
    if result==0:
        bundle.require(REPORT['complete'] and REPORT['fullLocalCriteriaPassed']
            and REPORT['resourceCoverage']['fullMeasurementBracketed'], '完整本机验收门槛未全部满足')
        REPORT['localDeploymentCriteriaPassed']=True
    save()
    return result


if __name__=='__main__':
    try:
        code=main()
    except Exception as error:
        PRIVATE.mkdir(exist_ok=True)
        (PRIVATE/'entrypoint-failure-private.txt').write_text(traceback.format_exc(),encoding='utf-8')
        REPORT.update(complete=False,localDeploymentCriteriaPassed=False,failure=type(error).__name__)
        if any(p.poll() is None for p in perf.PROCESSES):
            try:runner.cleanup()
            except Exception:REPORT['cleanupPending']='Owned isolated processes not confirmed stopped; Job remains fallback'
        REPORT['finishedAt']=dt.datetime.now(perf.ZONE).isoformat()
        save();code=1
    print(json.dumps(dict(complete=REPORT.get('complete',False),localDeploymentCriteriaPassed=REPORT.get('localDeploymentCriteriaPassed',False),
        report=OUTPUT.name),ensure_ascii=False),flush=True)
    raise SystemExit(code)
