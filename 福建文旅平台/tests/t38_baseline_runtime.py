"""Run the unchanged full T38 workload on portable Java17/MySQL8.4.

Keeps a Windows Job, verifies the actual MySQL listener before SQL, holds
resource process handles across the complete window, and preserves the main
database/config/media fingerprints. This is same-host HTTP, not target LAN QA.
"""
import base64
import ctypes
from ctypes import wintypes as W
import datetime as dt
import json
import msvcrt
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
import traceback

import t38_performance as perf
import t38_mysql_metrics as metrics
from t39_restore import main_state

sys.path.insert(0, str(perf.ROOT / 'scripts'))
import backup_bundle as bundle
import demo_environment as demo

JAVA = perf.ROOT / '.local/toolchains/OpenJDK17U-jdk_x64_windows_hotspot_17.0.20.1_1-extracted/jdk-17.0.20.1+1'
MYSQL = Path(os.environ['LOCALAPPDATA']) / 'FujianTourismDev/toolchains/mysql-8.4.13-winx64'
PRIVATE = perf.ROOT / '.local' / ('t38-baseline-' + perf.STAMP)
OUTPUT = perf.ROOT / '验收记录' / ('T38_基线版本全窗口_' + perf.STAMP + '.json')
REPORT = perf.REPORT
HANDLES = {}
IDENTITY = None
BEFORE = None
ORIGINAL_LAUNCH = perf.launch
ORIGINAL_SEED = perf.seed
KERNEL = ctypes.WinDLL('kernel32', use_last_error=True)
PSAPI = ctypes.WinDLL('psapi', use_last_error=True)
KERNEL.OpenProcess.argtypes = [W.DWORD, W.BOOL, W.DWORD]
KERNEL.OpenProcess.restype = W.HANDLE
KERNEL.CloseHandle.argtypes = [W.HANDLE]
KERNEL.GetProcessTimes.argtypes = [W.HANDLE] + [ctypes.POINTER(W.FILETIME)] * 4
KERNEL.GetExitCodeProcess.argtypes = [W.HANDLE, ctypes.POINTER(W.DWORD)]
PSAPI.GetProcessMemoryInfo.argtypes = [W.HANDLE, ctypes.POINTER(perf.ProcessMemory), W.DWORD]


def save():
    demo.atomic(OUTPUT, REPORT)


def launch(args, label, env=None):
    global IDENTITY
    child = ORIGINAL_LAUNCH(args, label, env)
    if label == 'mysql':
        for _ in range(150):
            bundle.require(child.poll() is None, '独立MySQL提前退出，保留私有日志')
            with socket.socket() as probe:
                if probe.connect_ex(('127.0.0.1', perf.DB_PORT)) == 0:
                    break
            time.sleep(.2)
        else:
            raise RuntimeError('独立MySQL监听未就绪')
        server, launcher = metrics.identify(perf.DB_PORT, perf.RUNTIME / 'data')
        bundle.require(launcher == child.pid, 'MySQL监听并非本轮启动器，拒绝SQL')
        IDENTITY = dict(server=server, launcher=launcher, port=perf.DB_PORT)
    return child


def seed():
    # The existing workload does not record secrets. Retain private reproduction
    # context separately so an independent reviewer can query this isolated DB.
    demo.atomic(PRIVATE / 'credentials-private.json', dict(
        dbPort=perf.DB_PORT, dbUser='root', dbPassword=perf.PASSWORD,
        schema='t38_perf', mysqlHome=str(MYSQL), mysqlDataRoot=str(perf.RUNTIME / 'data'),
        adminPassword=perf.ADMIN_PASSWORD, phoneKey=base64.b64encode(perf.PHONE_KEY).decode()))
    done = subprocess.run([str(JAVA / 'bin/jcmd.exe'), str(perf.RESOURCE_PIDS['backend']), 'VM.version'],
                          capture_output=True, encoding='utf8', timeout=20, creationflags=subprocess.CREATE_NO_WINDOW)
    perf.check('实际后端JVM17及独立SQL8.4版本读回', done.returncode == 0 and '17.0.20.1' in done.stdout
               and perf.sql('SELECT VERSION()').startswith('8.4.13'),
               dict(jvm=done.stdout.strip().splitlines(), mysql=perf.sql('SELECT VERSION()')))
    return ORIGINAL_SEED()


def resource_sample():
    bundle.require(all(child.poll() is None for child in perf.PROCESSES), '计量服务进程提前退出')
    sample = dict(at=dt.datetime.now(perf.ZONE).isoformat(), monotonic=time.perf_counter(), processes={})
    memory = perf.HostMemory(); memory.length = ctypes.sizeof(memory)
    bundle.require(KERNEL.GlobalMemoryStatusEx(ctypes.byref(memory)), '主机内存采样失败')
    sample.update(hostTotalPhysicalMiB=round(memory.totalPhys / 1048576, 2), hostMemoryLoadPercent=memory.load)
    for label, pid in perf.RESOURCE_PIDS.items():
        if label not in HANDLES:
            handle = KERNEL.OpenProcess(0x0400 | 0x0010, False, pid)
            bundle.require(bool(handle), '无法持有已确认服务进程句柄')
            HANDLES[label] = handle
        handle = HANDLES[label]
        status = W.DWORD()
        counters = perf.ProcessMemory(); counters.cb = ctypes.sizeof(counters)
        creation, exited, kernel_time, user_time = [W.FILETIME() for _ in range(4)]
        bundle.require(KERNEL.GetExitCodeProcess(handle, ctypes.byref(status)) and status.value == 259
                       and PSAPI.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb)
                       and KERNEL.GetProcessTimes(handle, ctypes.byref(creation), ctypes.byref(exited),
                                                  ctypes.byref(kernel_time), ctypes.byref(user_time)),
                       '已确认服务进程资源采样失败')
        cpu = sum((v.dwHighDateTime << 32) | v.dwLowDateTime for v in [kernel_time, user_time]) / 10000000
        sample['processes'][label] = dict(cpuSeconds=cpu, workingSetMiB=round(counters.WorkingSetSize / 1048576, 3),
                                           privateMiB=round(counters.PrivateUsage / 1048576, 3))
        REPORT.setdefault('heldResourceProcesses', {})[label] = dict(pid=pid,
            creationFiletime=(creation.dwHighDateTime << 32) | creation.dwLowDateTime,
            method='one held Windows handle for the whole window; never reopen by reused PID')
    return sample


def verify_window():
    rows = REPORT['resources']['samples']; clock = REPORT['measurementClock']
    start = dt.datetime.fromisoformat(clock['warmupStartedAt']) + dt.timedelta(seconds=clock['measurementStartsAfterSeconds'])
    offsets = [(dt.datetime.fromisoformat(r['at']) - start).total_seconds() for r in rows]
    monotonic = [r['monotonic'] for r in rows]
    drift = max(abs((offset - offsets[0]) - (tick - monotonic[0])) for offset, tick in zip(offsets, monotonic))
    gaps = [b - a for a, b in zip(monotonic, monotonic[1:])]
    covered = bool(rows and offsets[0] <= 0 and offsets[-1] >= 600 and drift < .1 and max(gaps) <= 6)
    REPORT['resourceCoverage'] = dict(firstMeasurementOffsetSeconds=offsets[0], lastMeasurementOffsetSeconds=offsets[-1],
        maximumSampleGapSeconds=max(gaps), wallVsMonotonicMaximumDriftSeconds=drift,
        fullMeasurementBracketed=covered, sampleCount=len(rows),
        definition='5-second periodic observations before and after the complete 600-second measurement, not continuous peak monitoring')
    perf.check('实际MySQL及后端持有句柄采样完整包围600秒窗口', covered, REPORT['resourceCoverage'])
    server, launcher = metrics.identify(perf.DB_PORT, perf.RUNTIME / 'data')
    perf.check('全窗口后实际MySQL监听和父进程身份保持', IDENTITY == dict(server=server, launcher=launcher, port=perf.DB_PORT))


def cleanup():
    errors = []
    for child in reversed(perf.PROCESSES[1:]):
        try:
            if child.poll() is None:
                child.terminate(); child.wait(timeout=25)
        except Exception:
            errors.append('本轮后端未确认停止')
    if perf.PROCESSES and perf.PROCESSES[0].poll() is None:
        try:
            server, launcher = metrics.identify(perf.DB_PORT, perf.RUNTIME / 'data')
            bundle.require(IDENTITY == dict(server=server, launcher=launcher, port=perf.DB_PORT), '停止前归属不匹配')
            env = os.environ.copy(); env['MYSQL_PWD'] = perf.PASSWORD
            done = subprocess.run([str(MYSQL / 'bin/mysqladmin.exe'), '--no-defaults', '--protocol=TCP', '-h127.0.0.1',
                '-P' + str(perf.DB_PORT), '-uroot', 'shutdown'], env=env, capture_output=True, timeout=30,
                creationflags=subprocess.CREATE_NO_WINDOW)
            bundle.require(done.returncode == 0, '正常停库失败')
            perf.PROCESSES[0].wait(timeout=30)
        except Exception:
            errors.append('独立MySQL未确认正常停止；保留现场与Job退出兜底')
    for handle in HANDLES.values(): KERNEL.CloseHandle(handle)
    for stream in perf.STREAMS: stream.close()
    REPORT['cleanupErrors'] = errors
    REPORT['ownedProcessesStopped'] = all(p.poll() is not None for p in perf.PROCESSES)
    perf.check('本轮正常停机且没有清理错误', not errors and REPORT['ownedProcessesStopped'])
    for port in [perf.HTTP_PORT] + ([perf.DB_PORT] if perf.DB_PORT else []):
        with socket.socket() as probe:
            perf.check('独立端口释放 ' + str(port), probe.connect_ex(('127.0.0.1', port)) != 0)


def main():
    global BEFORE
    PRIVATE.mkdir()
    lock = (perf.ROOT / '.local/t38-baseline.lock').open('a+b'); lock.seek(0)
    msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
    demo.JOB = demo.job_guard()
    perf.MYSQL, perf.JAVA, metrics.MYSQL = MYSQL / 'bin', JAVA / 'bin/java.exe', MYSQL / 'bin/mysqld.exe'
    perf.save, perf.launch, perf.seed, perf.resource_sample = save, launch, seed, resource_sample
    REPORT.update(complete=False, failure=None, mode='FULL_BASELINE_LOCAL', orchestrationSha256=bundle.sha(__file__),
        sourceFiles={p.relative_to(perf.ROOT).as_posix(): bundle.sha(p) for p in [Path(__file__),
            perf.ROOT / 'tests/t38_performance.py', perf.ROOT / 'tests/t38_mysql_metrics.py', perf.ROOT / 'tests/t39_restore.py',
            perf.ROOT / 'tests/m6_runtime_audit.py', perf.ROOT / 'scripts/backup_bundle.py', perf.ROOT / 'scripts/demo_environment.py']},
        toolchainSha256={name: bundle.sha(path) for name, path in {'java.exe': perf.JAVA,
            'jcmd.exe': JAVA / 'bin/jcmd.exe', 'mysqld.exe': metrics.MYSQL,
            'mysql.exe': MYSQL / 'bin/mysql.exe', 'mysqladmin.exe': MYSQL / 'bin/mysqladmin.exe'}.items()})
    jar_before = bundle.sha(perf.ROOT / 'backend/target/tourism-0.1.0.jar')
    body_passed = False
    try:
        BEFORE = main_state(); demo.atomic(PRIVATE / 'main-before-private.json', BEFORE)
        perf.main(False)
        REPORT['complete'] = False  # Final success also requires cleanup and main protection.
        verify_window()
        body_passed = True
    except Exception as error:
        REPORT['complete'] = False; REPORT['failure'] = type(error).__name__
        (PRIVATE / 'diagnostic-private.txt').write_text(traceback.format_exc(), encoding='utf8')
    finally:
        try: cleanup()
        except Exception as error: REPORT['failure'] = REPORT['failure'] or type(error).__name__
        try:
            after = main_state(); demo.atomic(PRIVATE / 'main-after-private.json', after)
            perf.check('主27表结构数据四配置及媒体全树保持', BEFORE is not None and BEFORE == after,
                       dict(tables=len(after['tables']), configs=len(after['configs']), media=len(after['media'])))
            perf.check('原生产JAR及执行源码未被覆盖', jar_before == bundle.sha(perf.ROOT / 'backend/target/tourism-0.1.0.jar')
                       and all(bundle.sha(perf.ROOT / p) == h for p, h in REPORT['sourceFiles'].items()))
        except Exception as error: REPORT['failure'] = REPORT['failure'] or type(error).__name__
        REPORT['complete'] = bool(body_passed and not REPORT['failure'] and REPORT.get('ownedProcessesStopped')
                                  and all(c['passed'] for c in REPORT['checks']))
        REPORT['finishedAt'] = dt.datetime.now(perf.ZONE).isoformat(); save(); lock.close()
    print(json.dumps(dict(complete=REPORT['complete'], report=OUTPUT.name, checks=len(REPORT['checks'])), ensure_ascii=False), flush=True)
    return 0 if REPORT['complete'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
