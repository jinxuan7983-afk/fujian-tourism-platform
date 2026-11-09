"""Read-only actual MySQL server metrics supplement for an existing T38 run.

The original runner samples the Windows mysqld launcher. This sidecar validates
the listening child and reads its process counters without changing the workload.
"""
import argparse
import ctypes
from ctypes import wintypes
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import subprocess
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
ZONE = dt.timezone(dt.timedelta(hours=8))
MYSQL = Path('D:/Program Files/MySQL/MySQL Server 26.7/bin/mysqld.exe')


class ProcessMemory(ctypes.Structure):
    _fields_ = [('cb', wintypes.DWORD), ('PageFaultCount', wintypes.DWORD)] + [
        (name, ctypes.c_size_t) for name in ['PeakWorkingSetSize', 'WorkingSetSize',
        'QuotaPeakPagedPoolUsage', 'QuotaPagedPoolUsage', 'QuotaPeakNonPagedPoolUsage',
        'QuotaNonPagedPoolUsage', 'PagefileUsage', 'PeakPagefileUsage', 'PrivateUsage']]


def identify(port, data):
    # Only the numeric port is interpolated. Command lines are used privately for
    # identity validation, never written to public output or diagnostic messages.
    script = "$ErrorActionPreference='Stop'; $listeners=@(Get-NetTCPConnection -State Listen -LocalPort " + str(port) + "); if($listeners.Count -ne 1){throw 'listener count'}; $child=Get-CimInstance Win32_Process -Filter ('ProcessId='+$listeners[0].OwningProcess); $parent=Get-CimInstance Win32_Process -Filter ('ProcessId='+$child.ParentProcessId); @{listener=$listeners[0]|Select-Object LocalAddress,LocalPort,OwningProcess; child=$child|Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine; parent=$parent|Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine}|ConvertTo-Json -Depth 4 -Compress"
    result = subprocess.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', script], capture_output=True, encoding='utf-8', timeout=20, creationflags=subprocess.CREATE_NO_WINDOW)
    if result.returncode:
        raise RuntimeError('Cannot identify the isolated MySQL listener')
    info = json.loads(result.stdout.lstrip('\ufeff'))
    child, parent, listener = info['child'], info['parent'], info['listener']
    if listener['LocalAddress'] != '127.0.0.1' or int(listener['LocalPort']) != port:
        raise RuntimeError('Listener is not the expected loopback endpoint')
    expected = str(MYSQL).replace('\\', '/').lower()
    marker = str(data).replace('\\', '/').lower()
    for process in [child, parent]:
        if process['Name'].lower() != 'mysqld.exe' or process['ExecutablePath'].replace('\\', '/').lower() != expected:
            raise RuntimeError('Listener process path or launcher path mismatch')
        command = process.get('CommandLine', '').replace('\\', '/').lower()
        if marker not in command:
            raise RuntimeError('Isolated data directory marker missing from process ancestry')
    if child['ParentProcessId'] != parent['ProcessId'] or child['ProcessId'] == parent['ProcessId']:
        raise RuntimeError('MySQL launcher/server ancestry mismatch')
    return int(child['ProcessId']), int(parent['ProcessId'])


def main(report_path):
    report_path = report_path.resolve()
    if report_path.parent != (ROOT / '验收记录').resolve() or not report_path.name.startswith('T38_性能与正确性_'):
        raise RuntimeError('Only a project T38 report can be sampled')
    source = json.loads(report_path.read_text(encoding='utf-8'))
    stamp = report_path.stem.removeprefix('T38_性能与正确性_')
    port = next(c['evidence']['dbPort'] for c in source['checks'] if c.get('evidence', {}).get('dbPort'))
    if not isinstance(port, int) or port in (0, 3306, 3307) or not 1 <= port <= 65535:
        raise RuntimeError('Protected or invalid database port')
    data = Path(os.environ['TEMP']) / 'FujianTourismDev' / ('t38-' + stamp) / 'data'
    pid, launcher = identify(port, data)
    clock = source['measurementClock']
    start = dt.datetime.fromisoformat(clock['warmupStartedAt']) + dt.timedelta(seconds=clock['measurementStartsAfterSeconds'])
    end = start + dt.timedelta(seconds=clock['measurementDurationSeconds'])
    output = ROOT / '验收记录' / ('T38_MySQL实际服务资源补充_' + stamp + '-' + uuid.uuid4().hex[:6] + '.json')
    result = dict(sourceReport=report_path.name, scriptSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(), scope='read-only actual isolated MySQL server process; HTTP workload unchanged', correction='Original report resources.mysql identifies the Windows mysqld launcher, not the actual server. Use this supplement for actual MySQL resource usage.', serverPid=pid, launcherPid=launcher, dbPort=port, identityVerified=True, sampleIntervalSeconds=5, expectedMeasurementStart=start.isoformat(), expectedMeasurementEnd=end.isoformat(), samples=[], complete=False)

    def save():
        output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')

    kernel, psapi = ctypes.WinDLL('kernel32', use_last_error=True), ctypes.WinDLL('psapi', use_last_error=True)
    kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
    kernel.GetProcessTimes.argtypes = [wintypes.HANDLE] + [ctypes.POINTER(wintypes.FILETIME)] * 4
    psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(ProcessMemory), wintypes.DWORD]
    handle = kernel.OpenProcess(0x0400 | 0x0010, False, pid)
    if not handle:
        raise RuntimeError('Cannot open the verified MySQL server process')
    save()
    print(json.dumps(dict(started=True, report=output.name, serverPid=pid, launcherPid=launcher)), flush=True)
    deadline = time.perf_counter() + max(60, (end - dt.datetime.now(ZONE)).total_seconds() + 180)
    next_sample = time.perf_counter()
    try:
        while time.perf_counter() < deadline:
            status = wintypes.DWORD()
            if not kernel.GetExitCodeProcess(handle, ctypes.byref(status)):
                raise RuntimeError('Cannot inspect server process state')
            if status.value != 259:
                result['complete'] = True
                result['endReason'] = 'Verified server process exited'
                break
            if time.perf_counter() >= next_sample:
                counters = ProcessMemory(); counters.cb = ctypes.sizeof(counters)
                creation, exit_time, kernel_time, user_time = [wintypes.FILETIME() for _ in range(4)]
                if not psapi.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb) or not kernel.GetProcessTimes(handle, ctypes.byref(creation), ctypes.byref(exit_time), ctypes.byref(kernel_time), ctypes.byref(user_time)):
                    raise RuntimeError('Verified server counter read failed')
                now = dt.datetime.now(ZONE)
                cpu = sum((v.dwHighDateTime << 32) | v.dwLowDateTime for v in [kernel_time, user_time]) / 10000000
                result['samples'].append(dict(at=now.isoformat(), monotonic=time.perf_counter(), measurementOffsetSeconds=(now-start).total_seconds(), phase='warmup' if now<start else 'measurement' if now<end else 'after-measurement', cpuSeconds=cpu, workingSetMiB=counters.WorkingSetSize/1048576, privateMiB=counters.PrivateUsage/1048576))
                save(); next_sample = time.perf_counter() + 5
            time.sleep(.5)
        else:
            result['endReason'] = 'Sampling deadline reached while server still exists'
    except Exception:
        result['failure'] = 'Read-only resource sampling failed; partial observations retained'
        raise
    finally:
        kernel.CloseHandle(handle)
        rows = result['samples']
        result['collectionEndedAt'] = dt.datetime.now(ZONE).isoformat()
        result['fullMeasurementCovered'] = bool(rows and rows[0]['measurementOffsetSeconds'] <= 0 and rows[-1]['measurementOffsetSeconds'] >= clock['measurementDurationSeconds'])
        if rows:
            result['observedWindowSeconds'] = [rows[0]['measurementOffsetSeconds'], rows[-1]['measurementOffsetSeconds']]
            intervals = [(b['cpuSeconds']-a['cpuSeconds'])/(b['monotonic']-a['monotonic'])*100 for a,b in zip(rows,rows[1:])]
            result['summary'] = dict(sampleCount=len(rows), peakWorkingSetMiB=max(r['workingSetMiB'] for r in rows), peakPrivateMiB=max(r['privateMiB'] for r in rows), peakCpuOneCorePercent=max(intervals) if intervals else None, meanCpuOneCorePercent=(rows[-1]['cpuSeconds']-rows[0]['cpuSeconds'])/(rows[-1]['monotonic']-rows[0]['monotonic'])*100 if len(rows)>1 else None, cpuPercentDefinition='100 percent = one logical CPU; time-weighted mean over observed sample window')
        save()
        print(json.dumps(dict(complete=result['complete'], report=output.name, fullMeasurementCovered=result['fullMeasurementCovered'])), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--report', required=True, type=Path)
    main(parser.parse_args().report)
