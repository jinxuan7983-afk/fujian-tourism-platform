"""独立MySQL/JAR的NFR01/NFR02；full严格执行2分钟预热+10分钟50用户。

所有大样本与合成身份只写随机端口t38_perf独立实例。smoke仅检查驱动，不作性能验收。
"""
import argparse
import base64
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import ctypes
from ctypes import wintypes
import datetime as dt
import gzip
import hashlib
import http.client
import importlib.metadata
import json
import math
import os
from pathlib import Path
import random
import secrets
import socket
import subprocess
import threading
import time
import urllib.parse
import urllib.request
import uuid
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from t38_mysql_metrics import identify as identify_mysql_server

ROOT=Path(__file__).resolve().parents[1]
MYSQL=Path('D:/Program Files/MySQL/MySQL Server 26.7/bin')
JAVA=Path('D:/Program Files/Java/jdk-21.0.12/bin/java.exe')
ZONE=dt.timezone(dt.timedelta(hours=8))
STAMP=dt.datetime.now(ZONE).strftime('%Y%m%dT%H%M%S%z')+'-'+uuid.uuid4().hex[:6]
RUNTIME=Path(os.environ['TEMP'])/'FujianTourismDev'/('t38-'+STAMP)
PASSWORD=secrets.token_hex(24)
ADMIN_PASSWORD=secrets.token_hex(24)
PHONE_KEY=secrets.token_bytes(32)
HTTP_PORT=18089
DB_PORT=0
PROCESSES=[]
RESOURCE_PIDS={}
STREAMS=[]
REPORT=dict(at=dt.datetime.now(ZONE).isoformat(),scope='isolated t38_perf, main3307/8081 untouched',checks=[],scriptSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),dependencyHashes={file:hashlib.sha256((ROOT/'tests'/file).read_bytes()).hexdigest() for file in ['t38_mysql_metrics.py','m6_runtime_audit.py']},cryptographyVersion=importlib.metadata.version('cryptography'))
LOCK=threading.Lock()
MAIN_BEFORE=None

def save():
    (ROOT/'验收记录'/('T38_性能与正确性_'+STAMP+'.json')).write_text(json.dumps(REPORT,ensure_ascii=False,indent=2),encoding='utf-8')

def check(name,passed,evidence=None):
    REPORT['checks'].append(dict(name=name,passed=bool(passed),evidence=evidence));save()
    if not passed:raise RuntimeError(name)

def launch(args,label,env=None):
    stream=(RUNTIME/(label+'.log')).open('wb');STREAMS.append(stream)
    child=subprocess.Popen(args,cwd=ROOT,env=env,stdout=stream,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
    PROCESSES.append(child);return child

def sql(statement,password=PASSWORD):
    if DB_PORT in (0,3306,3307):raise RuntimeError('拒绝非独立数据库端口')
    env=os.environ.copy();env['MYSQL_PWD']=password
    result=subprocess.run([str(MYSQL/'mysql.exe'),'--no-defaults','--protocol=TCP','-h127.0.0.1','-P'+str(DB_PORT),'-uroot','--default-character-set=utf8mb4','--batch','--raw','--skip-column-names'],input=statement,encoding='utf-8',capture_output=True,env=env,timeout=120,creationflags=subprocess.CREATE_NO_WINDOW)
    if result.returncode:
        with (RUNTIME/'sql-errors.log').open('a',encoding='utf-8') as log:log.write(result.stderr)
        raise RuntimeError('独立SQL失败；诊断只写私有日志，不输出SQL/凭证')
    return result.stdout.strip()

def request(path,method='GET',body=None,token=None,timeout=20):
    conn=http.client.HTTPConnection('127.0.0.1',HTTP_PORT,timeout=timeout)
    try:
        headers={'Content-Type':'application/json'}
        if token:headers['Authorization']='Bearer '+token
        conn.request(method,'/api/v1'+path,body=None if body is None else json.dumps(body).encode(),headers=headers)
        response=conn.getresponse();return response.status,json.loads(response.read())
    finally:conn.close()

def api(path,method='GET',body=None,token=None):
    status,value=request(path,method,body,token)
    if status not in (200,201) or value.get('code')!='OK':raise RuntimeError('夹具API失败 '+method+' '+path.split('?')[0]+' '+str(status)+' '+str(value.get('code')))
    return value['data']

def upload(token):
    file=ROOT/'tests/fixtures/media/valid.png';boundary='t38'+uuid.uuid4().hex
    data=(f'--{boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\nRESOURCE_IMAGE\r\n--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="cover.png"\r\nContent-Type: image/png\r\n\r\n').encode()+file.read_bytes()+f'\r\n--{boundary}--\r\n'.encode()
    req=urllib.request.Request(f'http://127.0.0.1:{HTTP_PORT}/api/v1/assets',data=data,headers={'Authorization':'Bearer '+token,'Content-Type':'multipart/form-data; boundary='+boundary},method='POST')
    with urllib.request.urlopen(req,timeout=20) as response:return json.loads(response.read())['data']['id']

def wait_ready(url,child):
    for _ in range(240):
        if child.poll() is not None:raise RuntimeError('隔离进程提前退出，见私有日志')
        try:
            with urllib.request.urlopen(url,timeout=1) as response:
                if response.status==200:return
        except OSError:pass
        time.sleep(.25)
    raise RuntimeError('隔离进程就绪超时')

def setup():
    global DB_PORT
    RUNTIME.mkdir(parents=True)
    with socket.socket() as probe:probe.bind(('127.0.0.1',HTTP_PORT))
    with socket.socket() as probe:probe.bind(('127.0.0.1',0));DB_PORT=probe.getsockname()[1]
    check('端口与正式3306/3307隔离',DB_PORT not in (3306,3307),dict(dbPort=DB_PORT,httpPort=HTTP_PORT))
    data=RUNTIME/'data';data.mkdir()
    initialized=subprocess.run([str(MYSQL/'mysqld.exe'),'--no-defaults','--initialize-insecure','--basedir='+str(MYSQL.parent),'--datadir='+str(data)],capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW,timeout=90)
    check('全新独立MySQL目录初始化',initialized.returncode==0)
    mysql=launch([str(MYSQL/'mysqld.exe'),'--no-defaults','--basedir='+str(MYSQL.parent),'--datadir='+str(data),'--port='+str(DB_PORT),'--bind-address=127.0.0.1','--mysqlx=0','--innodb-buffer-pool-size=536870912','--character-set-server=utf8mb4','--collation-server=utf8mb4_unicode_ci'],'mysql')
    for _ in range(100):
        try:sql('SELECT 1',password='');break
        except RuntimeError:time.sleep(.2)
    sql("ALTER USER 'root'@'localhost' IDENTIFIED BY '"+PASSWORD+"';CREATE DATABASE t38_perf CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;",password='')
    env=os.environ.copy();env.update(DB_URL=f'jdbc:mysql://127.0.0.1:{DB_PORT}/t38_perf?connectionTimeZone=%2B08:00&forceConnectionTimeZoneToSession=true&characterEncoding=UTF-8',DB_USER='root',DB_PASSWORD=PASSWORD,SERVER_ADDRESS='127.0.0.1',SERVER_PORT=str(HTTP_PORT),MEDIA_DIR=str(RUNTIME/'media'),MEDIA_SECRET=secrets.token_hex(32),ORDER_PHONE_KEY=base64.b64encode(PHONE_KEY).decode(),BOOTSTRAP_ADMIN='admin',BOOTSTRAP_PASSWORD=ADMIN_PASSWORD,MEDIA_CLEANUP_ENABLED='false',ORDER_EXPIRY_ENABLED='false',DEMO_PAYMENT_ENABLED='true')
    # 不继承用户的外部服务密钥；本轮没有微信、地图或文件下载计量。
    for name in ['WECHAT_APP_ID','WECHAT_APP_SECRET','TENCENT_MAP_KEY']:env.pop(name,None)
    backend=launch([str(JAVA),'-XX:ActiveProcessorCount=4','-Xms256m','-Xmx1024m','-jar',str(ROOT/'backend/target/tourism-0.1.0.jar')],'backend',env)
    wait_ready(f'http://127.0.0.1:{HTTP_PORT}/actuator/health',backend)
    server_pid,launcher_pid=identify_mysql_server(DB_PORT,data)
    check('实际MySQL监听进程已验证且父进程属于本轮',launcher_pid==mysql.pid,dict(serverPid=server_pid,launcherPid=launcher_pid))
    RESOURCE_PIDS.update(mysql=server_pid,backend=backend.pid)
    REPORT['resourceProcessIdentity']=dict(mysqlServerPid=server_pid,mysqlLauncherPid=launcher_pid,backendPid=backend.pid,source='verified loopback listener, executable path, isolated data directory and owned launcher ancestry')
    check('隔离库迁移V1至V12完成',sql('SELECT COUNT(*) FROM t38_perf.flyway_schema_history WHERE success=1')=='12')
    REPORT['environment']=dict(hostLogicalCpus=os.cpu_count(),javaActiveProcessors=4,jvmMaxHeapMiB=1024,mysqlBufferPoolMiB=512,transport='same-host loopback HTTP; not LAN/4-core-8GB certification',jarSha256=hashlib.sha256((ROOT/'backend/target/tourism-0.1.0.jar').read_bytes()).hexdigest(),mysqlVersion=sql('SELECT VERSION()'))
    return mysql,backend

def seed():
    admin=api('/admin/auth/login','POST',dict(username='admin',password=ADMIN_PASSWORD))['token'];cover=upload(admin)
    spot=api('/admin/spots','POST',dict(categoryId='1',name='T38隔离景点000001',city='福州',address='性能验收专用虚拟地址',latitude=26.081,longitude=119.297,summary='只存在于独立性能实例',description='合成数据，不用于真实出行。',openHours='演示',coverAssetId=cover,galleryAssetIds=[],tagIds=[]),admin)
    api('/admin/spots/'+spot['id']+'/status','PATCH',dict(version=spot['version'],status='PUBLISHED'),admin)
    article=api('/admin/articles','POST',dict(title='T38隔离指南000001',category='GUIDE',summary='性能验收合成资讯',coverAssetId=cover,content='<p>只用于独立性能验收。</p>'),admin)
    api('/admin/articles/'+article['id']+'/status','PATCH',dict(version=article['version'],status='PUBLISHED'),admin)
    sql("USE t38_perf;SET SESSION cte_max_recursion_depth=100001;INSERT INTO scenic_spot(category_id,name,city,address,latitude,longitude,summary,description,open_hours,cover_asset_id,gallery_asset_ids,status,created_at,updated_at) WITH RECURSIVE nums(n) AS (SELECT 2 UNION ALL SELECT n+1 FROM nums WHERE n<10000) SELECT 1+(n%3),CONCAT('T38隔离景点',LPAD(n,6,'0')),ELT(1+(n%9),'福州','厦门','泉州','漳州','莆田','宁德','南平','三明','龙岩'),'虚拟地址',26.081,119.297,'隔离性能样本','只用于性能测试','演示',"+cover+",JSON_ARRAY(),'PUBLISHED',NOW(),NOW() FROM nums;")
    sql("USE t38_perf;SET SESSION cte_max_recursion_depth=100001;INSERT INTO article(title,category,summary,cover_asset_id,content,body_asset_ids,author_admin_id,status,published_at,created_at,updated_at) WITH RECURSIVE nums(n) AS (SELECT 2 UNION ALL SELECT n+1 FROM nums WHERE n<1000) SELECT CONCAT('T38隔离指南',LPAD(n,6,'0')),'GUIDE','隔离资讯',"+cover+",'<p>独立测试正文</p>',JSON_ARRAY(),1,'PUBLISHED',NOW(),NOW(),NOW() FROM nums;")
    sessions=[]
    for i in range(1,101):
        token=secrets.token_urlsafe(32)
        sql(f"USE t38_perf;INSERT INTO app_user(id,openid,nickname,created_at,updated_at) VALUES ({i},'t38_user_{i}','隔离游客{i}',NOW(),NOW());INSERT INTO auth_session(token_hash,subject_type,user_id,expires_at,created_at,updated_at) VALUES ('{hashlib.sha256(token.encode()).hexdigest()}','USER',{i},DATE_ADD(NOW(),INTERVAL 2 DAY),NOW(),NOW());")
        sessions.append(token)
    day=(dt.datetime.now(ZONE).date()+dt.timedelta(days=2)).isoformat()
    ticket=api('/admin/tickets','POST',dict(scenicId=spot['id'],name='T38基线演示票',bookingNotice='独立性能基线',status='ENABLED'),admin)
    api('/admin/tickets/'+ticket['id']+'/calendar','PUT',dict(days=[dict(date=day,priceCents=1200,totalCount=10,saleStatus='OPEN')]),admin)
    order=api('/orders','POST',dict(clientRequestId=str(uuid.uuid4()),orderType='TICKET',ticketProductId=ticket['id'],useDate=day,quantity=1,contactName='隔离游客',contactPhone='13800001234',expectedAmountCents=1200),sessions[0])
    api('/me/orders/'+order['orderNo']+'/cancel','POST',dict(reason='只建立已取消基线'),sessions[0])
    sql("USE t38_perf;SET SESSION cte_max_recursion_depth=100001;INSERT INTO booking_order(order_no,user_id,client_request_id,request_hash,order_type,ticket_product_id,use_date,quantity,amount_cents,product_snapshot,contact_name,contact_phone_cipher,phone_key_version,contact_phone_last4,payment_mode,status,expires_at,cancel_deadline,cancelled_at,cancel_reason,created_at,updated_at) WITH RECURSIVE nums(n) AS (SELECT 2 UNION ALL SELECT n+1 FROM nums WHERE n<100000) SELECT CONCAT('T38SEED',LPAD(n,12,'0')),1+(n%100),CONCAT('00000000-0000-4000-8000-',LPAD(n,12,'0')),b.request_hash,'TICKET',b.ticket_product_id,b.use_date,1,b.amount_cents,b.product_snapshot,b.contact_name,b.contact_phone_cipher,b.phone_key_version,b.contact_phone_last4,'DEMO','CANCELLED',b.expires_at,b.cancel_deadline,b.cancelled_at,b.cancel_reason,b.created_at,b.updated_at FROM nums CROSS JOIN (SELECT * FROM booking_order WHERE id=1) b;")
    inventory_id=sql('SELECT id FROM t38_perf.ticket_inventory WHERE ticket_product_id='+ticket['id'])
    sql("USE t38_perf;INSERT INTO order_inventory(order_id,ticket_inventory_id,inventory_date,quantity,unit_price_cents,state,created_at,updated_at) SELECT id,"+inventory_id+",use_date,1,1200,'RELEASED',created_at,updated_at FROM booking_order WHERE id>1;INSERT INTO order_event(order_id,from_status,to_status,action,actor_type,actor_id,reason,request_id,created_at) SELECT id,NULL,'PENDING_PAYMENT','CREATE','USER',user_id,NULL,'t38-seed',created_at FROM booking_order WHERE id>1;INSERT INTO order_event(order_id,from_status,to_status,action,actor_type,actor_id,reason,request_id,created_at) SELECT id,'PENDING_PAYMENT','CANCELLED','CANCEL','USER',user_id,'只建立已取消基线','t38-seed',updated_at FROM booking_order WHERE id>1;")
    # PhoneCipher的AAD绑定订单号和用户号；克隆历史后逐单重新加密，不能复制密文。
    cipher=AESGCM(PHONE_KEY)
    for first in range(2,100001,1000):
        patches=[]
        for n in range(first,min(first+1000,100001)):
            nonce=secrets.token_bytes(12);number='T38SEED'+str(n).zfill(12);user=1+n%100
            encrypted=nonce+cipher.encrypt(nonce,b'13800001234',f'v1:{number}:{user}'.encode())
            patches.append(f"SELECT {n} id,UNHEX('{encrypted.hex()}') encrypted")
        sql('USE t38_perf;UPDATE booking_order b JOIN ('+' UNION ALL '.join(patches)+') p ON b.id=p.id SET b.contact_phone_cipher=p.encrypted')
    nonces=set();validated=0
    for row in sql('SELECT order_no,user_id,HEX(contact_phone_cipher) FROM t38_perf.booking_order ORDER BY id').splitlines():
        number,user,hex_value=row.split('\t');value=bytes.fromhex(hex_value);nonces.add(value[:12])
        if cipher.decrypt(value[:12],value[12:],f'v1:{number}:{user}'.encode())!=b'13800001234':raise RuntimeError('合成订单密文内容不匹配')
        validated+=1
    check('十万订单均按自身订单号/用户号解密正确且nonce唯一',validated==100000 and len(nonces)==100000)
    for n in [2,50000,100000]:
        detail=api('/me/orders/T38SEED'+str(n).zfill(12),token=sessions[n%100])
        check('正常详情接口解密样本 '+str(n),detail['contactPhone']=='13800001234')
    check('计量前具有1万景点/10万已取消订单/1000资讯/100身份',sql('SELECT (SELECT COUNT(*) FROM t38_perf.scenic_spot),(SELECT COUNT(*) FROM t38_perf.booking_order),(SELECT COUNT(*) FROM t38_perf.article),(SELECT COUNT(*) FROM t38_perf.app_user)')=='10000\t100000\t1000\t100')
    REPORT['fixture']=dict(spots=10000,orders=100000,articles=1000,users=100,orderDistribution='100000 CANCELLED; SQL cloned history, independent per-order/user AES-GCM AAD+nonce, all decrypted and normal detail API sampled; matching released lines and CREATE/CANCEL events',seed=20261022)
    return dict(admin=admin,sessions=sessions,spotId=spot['id'],day=day,cover=cover)

def dataset_checksum():return sql('CHECKSUM TABLE t38_perf.scenic_spot,t38_perf.article,t38_perf.booking_order,t38_perf.ticket_inventory,t38_perf.order_inventory,t38_perf.order_event EXTENDED')

def main_state():
    from m6_runtime_audit import sql as main_sql
    tables=main_sql('SHOW TABLES').splitlines()
    hashes={table:hashlib.sha256('\n'.join(sorted(main_sql('SELECT * FROM `'+table+'`').splitlines())).encode()).hexdigest() for table in tables}
    keys={name:hashlib.sha256((ROOT/'.local'/name).read_bytes()).hexdigest() for name in ['runtime.json','wechat.json','map.json','order-keys.json']}
    return dict(tableHashes=hashes,privateConfigHashes=keys)

def percentile(values,p):return sorted(values)[max(0,math.ceil(len(values)*p)-1)] if values else None

class ProcessMemory(ctypes.Structure):
    _fields_=[('cb',wintypes.DWORD),('PageFaultCount',wintypes.DWORD)]+[(name,ctypes.c_size_t) for name in ['PeakWorkingSetSize','WorkingSetSize','QuotaPeakPagedPoolUsage','QuotaPagedPoolUsage','QuotaPeakNonPagedPoolUsage','QuotaNonPagedPoolUsage','PagefileUsage','PeakPagefileUsage','PrivateUsage']]

class HostMemory(ctypes.Structure):
    _fields_=[('length',wintypes.DWORD),('load',wintypes.DWORD)]+[(name,ctypes.c_ulonglong) for name in ['totalPhys','availPhys','totalPageFile','availPageFile','totalVirtual','availVirtual','availExtendedVirtual']]

def resource_sample():
    kernel=ctypes.WinDLL('kernel32',use_last_error=True);psapi=ctypes.WinDLL('psapi',use_last_error=True)
    kernel.OpenProcess.argtypes=[wintypes.DWORD,wintypes.BOOL,wintypes.DWORD];kernel.OpenProcess.restype=wintypes.HANDLE
    kernel.CloseHandle.argtypes=[wintypes.HANDLE]
    kernel.GetProcessTimes.argtypes=[wintypes.HANDLE]+[ctypes.POINTER(wintypes.FILETIME)]*4
    psapi.GetProcessMemoryInfo.argtypes=[wintypes.HANDLE,ctypes.POINTER(ProcessMemory),wintypes.DWORD]
    sample=dict(at=dt.datetime.now(ZONE).isoformat(),monotonic=time.perf_counter(),processes={})
    memory=HostMemory();memory.length=ctypes.sizeof(memory)
    if not kernel.GlobalMemoryStatusEx(ctypes.byref(memory)):raise RuntimeError('主机内存采样失败')
    sample['hostTotalPhysicalMiB']=round(memory.totalPhys/1048576,2);sample['hostMemoryLoadPercent']=memory.load
    for label,pid in RESOURCE_PIDS.items():
        handle=kernel.OpenProcess(0x0400|0x0010,False,pid)
        if not handle:raise RuntimeError('无法读取本轮自有进程资源')
        try:
            counters=ProcessMemory();counters.cb=ctypes.sizeof(counters)
            creation,exit_time,kernel_time,user_time=[wintypes.FILETIME() for _ in range(4)]
            if not psapi.GetProcessMemoryInfo(handle,ctypes.byref(counters),counters.cb) or not kernel.GetProcessTimes(handle,ctypes.byref(creation),ctypes.byref(exit_time),ctypes.byref(kernel_time),ctypes.byref(user_time)):raise RuntimeError('自有进程资源采样失败')
            cpu=sum((value.dwHighDateTime<<32)|value.dwLowDateTime for value in [kernel_time,user_time])/10000000
            sample['processes'][label]=dict(cpuSeconds=cpu,workingSetMiB=round(counters.WorkingSetSize/1048576,3),privateMiB=round(counters.PrivateUsage/1048576,3))
        finally:kernel.CloseHandle(handle)
    return sample

def run_queries(smoke):
    users,warmup,duration=(5,1,5) if smoke else (50,120,600)
    think=1.0;seed_value=20261022;samples=[];resources=[]
    warm_start=measurement_start=measurement_end=0
    def begin_clock():
        nonlocal warm_start,measurement_start,measurement_end
        warm_start=time.perf_counter();measurement_start=warm_start+warmup;measurement_end=measurement_start+duration
        REPORT['measurementClock']=dict(warmupStartedAt=dt.datetime.now(ZONE).isoformat(),measurementStartsAfterSeconds=warmup,measurementDurationSeconds=duration,origin='barrier action after all virtual users and controller arrive')
    barrier=threading.Barrier(users+1,action=begin_clock)
    counts=Counter();mix=['spots_list','spot_detail','spots_list','articles_list','spot_detail','spots_list','article_detail','spot_detail','articles_list','spots_list']
    def worker(index):
        rng=random.Random(seed_value+index);step=index;conn=http.client.HTTPConnection('127.0.0.1',HTTP_PORT,timeout=10);local=[]
        barrier.wait()
        try:
            while time.perf_counter()<measurement_end:
                group=mix[step%10];step+=1
                if group=='spots_list':
                    variants=['/spots?page=1&size=20','/spots?page=10&size=20','/spots?size=20&city='+urllib.parse.quote('福州')+'&categoryId=1','/spots?size=20&keyword='+urllib.parse.quote('T38隔离')];endpoint=variants[rng.randrange(4)]
                elif group=='spot_detail':endpoint='/spots/'+str(rng.randint(1,10000))
                elif group=='articles_list':endpoint='/articles?size=20&category=GUIDE&page='+str(rng.randint(1,10))
                else:endpoint='/articles/'+str(rng.randint(1,1000))
                started=time.perf_counter();status=0;code='NETWORK_ERROR';valid=False
                if started>=measurement_end:break
                try:
                    conn.request('GET','/api/v1'+endpoint);response=conn.getresponse();status=response.status;body=json.loads(response.read());code=body.get('code','MISSING_CODE')
                    data=body.get('data');valid=status==200 and code=='OK' and (isinstance(data,dict))
                    if valid and group.endswith('_list'):
                        rows=data.get('items',[]);params=urllib.parse.parse_qs(urllib.parse.urlsplit(endpoint).query)
                        expected_total=1112 if 'city' in params else 10000 if group=='spots_list' else 1000
                        valid=len(rows)==20 and len({row['id'] for row in rows})==20 and data.get('total')==expected_total and data.get('page')==int(params.get('page',['1'])[0]) and data.get('size')==20
                        if group=='spots_list' and 'city' in params:valid=valid and all(row.get('city')=='福州' and row.get('categoryId')=='1' for row in rows)
                        if group=='spots_list' and 'keyword' in params:valid=valid and all('T38隔离' in row.get('name','') for row in rows)
                        if group=='articles_list':valid=valid and all(row.get('category')=='GUIDE' for row in rows)
                    elif valid:valid=data.get('id')==endpoint.rsplit('/',1)[1]
                except (OSError,ValueError,http.client.HTTPException):conn.close();conn=http.client.HTTPConnection('127.0.0.1',HTTP_PORT,timeout=10)
                elapsed=(time.perf_counter()-started)*1000
                if started>=measurement_start:
                    row=dict(virtualUser=index,startOffsetSeconds=round(started-measurement_start,6),path=endpoint,group=group,elapsedMs=round(elapsed,4),status=status,code=code,valid=bool(valid));local.append(row)
                    with LOCK:counts[group]+=1
                time.sleep(think)
        finally:conn.close()
        return local
    started_at=dt.datetime.now(ZONE).isoformat()
    with ThreadPoolExecutor(max_workers=users) as pool:
        futures=[pool.submit(worker,i) for i in range(users)]
        # 所有虚拟用户到达同一屏障后确定计时原点，避免线程创建侵占预热时长。
        barrier.wait()
        next_log=next_sample=time.perf_counter()
        while not all(f.done() for f in futures):
            now=time.perf_counter()
            if now>=next_sample:resources.append(resource_sample());next_sample=now+5
            if now>=next_log:
                REPORT['progress']=dict(phase='warmup' if now<measurement_start else 'measurement',elapsedSeconds=round(now-warm_start),measuredRequests=sum(counts.values()));save();print(json.dumps(REPORT['progress']),flush=True);next_log=now+30
            time.sleep(.5)
        for future in futures:samples.extend(future.result())
    resources.append(resource_sample())
    metrics={}
    for group in ['spots_list','spot_detail','articles_list','article_detail']:
        rows=[s for s in samples if s['group']==group];values=[s['elapsedMs'] for s in rows];errors=sum(not s['valid'] for s in rows)
        metrics[group]=dict(count=len(rows),errorCount=errors,errorRate=errors/len(rows) if rows else 1,p50Ms=percentile(values,.5),p95Ms=percentile(values,.95),p99Ms=percentile(values,.99),maxMs=max(values) if values else None,codes=dict(Counter(str(s['status'])+':'+str(s['code']) for s in rows)))
    target=ROOT/'验收记录'/('T38_请求样本_'+STAMP+'.jsonl.gz')
    with gzip.open(target,'wt',encoding='utf-8') as output:
        for row in samples:output.write(json.dumps(row)+'\n')
    REPORT['queryPerformance']=dict(mode='SMOKE_ONLY' if smoke else 'FULL',startedAt=started_at,users=users,warmupSeconds=warmup,measurementSeconds=duration,thinkSeconds=think,weights=dict(spots_list=.4,spot_detail=.3,articles_list=.2,article_detail=.1),actualWeights={group:value['count']/len(samples) for group,value in metrics.items()},metrics=metrics,measuredRequests=len(samples),throughputRps=len(samples)/duration,percentileMethod='nearest rank ceil(p*N)',timing='HTTP request start to full JSON response; same-host network/client overhead included',rawSamples=target.name)
    REPORT['resources']=dict(sampleIntervalSeconds=5,sampleCount=len(resources),hostTotalPhysicalMiB=resources[0]['hostTotalPhysicalMiB'],samples=resources,summary={})
    REPORT['queryPerformance']['sampleWindowSeconds']=dict(firstStart=min(row['startOffsetSeconds'] for row in samples),lastStart=max(row['startOffsetSeconds'] for row in samples))
    for label in ['mysql','backend']:
        core_percent=[(b['processes'][label]['cpuSeconds']-a['processes'][label]['cpuSeconds'])/(b['monotonic']-a['monotonic'])*100 for a,b in zip(resources,resources[1:])]
        REPORT['resources']['summary'][label]=dict(peakWorkingSetMiB=max(s['processes'][label]['workingSetMiB'] for s in resources),peakPrivateMiB=max(s['processes'][label]['privateMiB'] for s in resources),peakCpuOneCorePercent=max(core_percent),meanCpuOneCorePercent=(resources[-1]['processes'][label]['cpuSeconds']-resources[0]['processes'][label]['cpuSeconds'])/(resources[-1]['monotonic']-resources[0]['monotonic'])*100,cpuPercentDefinition='100 percent = one logical CPU; time-weighted mean, not normalized to host count')
    by_user={index:sorted((r for r in samples if r['virtualUser']==index),key=lambda r:r['startOffsetSeconds']) for index in range(users)}
    check('按运行模式的用户数执行，每用户顺序请求且至少思考1秒',all(rows and all((b['startOffsetSeconds']-a['startOffsetSeconds'])*1000>=a['elapsedMs']+999 for a,b in zip(rows,rows[1:])) for rows in by_user.values()),dict(actualVirtualUsers=len([rows for rows in by_user.values() if rows])))
    check('四类查询均有计量样本且语义正确',all(m['count']>0 and m['errorCount']==0 for m in metrics.values()))
    check('四类查询分别P95不高于1000ms且非预期错误率低于1%',all(m['p95Ms'] is not None and m['p95Ms']<=1000 and m['errorRate']<.01 for m in metrics.values()))

def correctness(fixture):
    admin=fixture['admin'];day=fixture['day']
    ticket=api('/admin/tickets','POST',dict(scenicId=fixture['spotId'],name='T38并发10份',bookingNotice='仅用于独立并发验收',status='ENABLED'),admin)
    api('/admin/tickets/'+ticket['id']+'/calendar','PUT',dict(days=[dict(date=day,priceCents=1200,totalCount=10,saleStatus='OPEN')]),admin)
    barrier=threading.Barrier(100)
    def buy(index):
        body=dict(clientRequestId=str(uuid.UUID(int=1000000+index)),orderType='TICKET',ticketProductId=ticket['id'],useDate=day,quantity=1,contactName='隔离并发游客',contactPhone='13800001234',expectedAmountCents=1200)
        barrier.wait();start=time.perf_counter()
        try:
            status,result=request('/orders','POST',body,fixture['sessions'][index],timeout=30)
            return dict(status=status,code=result.get('code'),orderNo=(result.get('data') or {}).get('orderNo'),elapsedMs=round((time.perf_counter()-start)*1000,3))
        except OSError:return dict(status=0,code='NETWORK_ERROR')
    with ThreadPoolExecutor(max_workers=100) as pool:results=list(pool.map(buy,range(100)))
    good=[r for r in results if r['status'] in (200,201) and r['code']=='OK'];rejected=[r for r in results if r['status']==409 and r['code']=='STOCK_INSUFFICIENT']
    state=sql('SELECT total_count,held_count,sold_count FROM t38_perf.ticket_inventory WHERE ticket_product_id='+ticket['id'])
    counts=sql("SELECT COUNT(*),COALESCE(SUM(quantity),0) FROM t38_perf.booking_order WHERE ticket_product_id="+ticket['id']+" AND status='PENDING_PAYMENT'")
    events=sql("SELECT COUNT(*) FROM t38_perf.order_event e JOIN t38_perf.booking_order o ON o.id=e.order_id WHERE o.ticket_product_id="+ticket['id']+" AND e.action='CREATE'")
    actual_numbers=set(sql('SELECT order_no FROM t38_perf.booking_order WHERE ticket_product_id='+ticket['id']).splitlines())
    inventory_id=sql('SELECT id FROM t38_perf.ticket_inventory WHERE ticket_product_id='+ticket['id'])
    lines=sql("SELECT o.order_no,COUNT(i.id),COALESCE(SUM(i.quantity),0),COALESCE(SUM(i.state='HELD' AND i.ticket_inventory_id="+inventory_id+" AND i.room_inventory_id IS NULL AND i.inventory_date='"+day+"' AND i.quantity=1 AND i.unit_price_cents=1200),0) FROM t38_perf.booking_order o LEFT JOIN t38_perf.order_inventory i ON i.order_id=o.id WHERE o.ticket_product_id="+ticket['id']+" GROUP BY o.order_no ORDER BY o.order_no")
    line_rows=[line.split('\t') for line in lines.splitlines()]
    REPORT['ticketConcurrency']=dict(users=100,barrier=True,success=len(good),stockRejected=len(rejected),otherResults=[dict(status=r['status'],code=r['code']) for r in results if r not in good and r not in rejected],inventory=state,committedOrderCountAndQuantity=counts,createEvents=events,distinctOrderNumbers=len({r['orderNo'] for r in good}),allOrderNumbersMatchResponses=actual_numbers=={r['orderNo'] for r in good},dateLines=[dict(orderNo=r[0],lineCount=r[1],quantity=r[2],validHeldLines=r[3]) for r in line_rows])
    check('100有效用户同屏障争10份：恰好10单提交、90个明确库存不足',len(good)==10 and len(rejected)==90 and len({r['orderNo'] for r in good})==10)
    check('HELD与订单/CREATE事件一致且无负可售量',state=='10\t10\t0' and counts=='10\t10' and events=='10')
    check('成功响应等于全部提交订单集合、每单恰好一条正确HELD明细',REPORT['ticketConcurrency']['allOrderNumbersMatchResponses'] and len(line_rows)==10 and all(row[1:]==['1','1','1'] for row in line_rows))
    hotel=api('/admin/hotels','POST',dict(name='T38隔离住宿',city='福州',scenicId=fixture['spotId'],address='隔离地址',latitude=26.08,longitude=119.29,description='中间一晚缺房回滚',coverAssetId=fixture['cover'],galleryAssetIds=[]),admin)
    api('/admin/hotels/'+hotel['id']+'/status','PATCH',dict(version=hotel['version'],status='PUBLISHED'),admin)
    room=api('/admin/room-types','POST',dict(hotelId=hotel['id'],name='隔离双床房',bedDescription='演示',maxGuests=2,facilities='演示',status='ENABLED'),admin)
    first=dt.date.fromisoformat(day);days=[dict(date=(first+dt.timedelta(days=i)).isoformat(),priceCents=2000+100*i,totalCount=0 if i==1 else 5,saleStatus='OPEN') for i in range(3)]
    api('/admin/room-types/'+room['id']+'/calendar','PUT',dict(days=days),admin)
    before=sql('SELECT id,held_count,sold_count FROM t38_perf.room_inventory ORDER BY id')
    status,result=request('/orders','POST',dict(clientRequestId=str(uuid.uuid4()),orderType='HOTEL',roomTypeId=room['id'],checkIn=day,checkOut=(first+dt.timedelta(days=3)).isoformat(),quantity=1,contactName='隔离住宿游客',contactPhone='13800001234',expectedAmountCents=6300),fixture['sessions'][0])
    hotel_order_count=sql('SELECT COUNT(*) FROM t38_perf.booking_order WHERE room_type_id='+room['id'])
    REPORT['hotelRollback']=dict(status=status,code=result.get('code'),beforeInventory=before,afterInventory=sql('SELECT id,held_count,sold_count FROM t38_perf.room_inventory ORDER BY id'),orders=hotel_order_count)
    check('酒店中间一晚缺房时拒绝且其他两晚无残留占用',status==409 and result.get('code')=='STOCK_INSUFFICIENT' and REPORT['hotelRollback']['afterInventory']==before and hotel_order_count=='0')

def main(smoke):
    global MAIN_BEFORE
    MAIN_BEFORE=main_state();setup();fixture=seed();before=dataset_checksum();run_queries(smoke)
    check('混合查询期间固定数据不变',before==dataset_checksum())
    correctness(fixture)
    REPORT['mode']='SMOKE_ONLY' if smoke else 'FULL_LOCAL'
    REPORT['fullLocalCriteriaPassed']=not smoke
    REPORT['targetEnvironmentAccepted']=False
    REPORT['limitations']=['共享宿主，JVM按4处理器计算内部线程池等/1GiB堆、MySQL512MiB缓冲池，未限制OS调度为4核，不等同4核8GB整机','本机回环HTTP，未模拟真实局域网时延','10万基线订单均为已取消合成数据；不代表后台订单查询性能','Android/iOS及HTTPS目标环境另行验收']
    REPORT['complete']=True

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--smoke',action='store_true');args=parser.parse_args()
    try:main(args.smoke)
    except Exception as error:REPORT['failure']=str(error)[:200]
    finally:
        for child in reversed(PROCESSES[1:]):
            if child.poll() is None:child.terminate();child.wait(timeout=25)
        if PROCESSES and PROCESSES[0].poll() is None:
            env=os.environ.copy();env['MYSQL_PWD']=PASSWORD
            result=subprocess.run([str(MYSQL/'mysqladmin.exe'),'--no-defaults','--protocol=TCP','-h127.0.0.1','-P'+str(DB_PORT),'-uroot','shutdown'],env=env,capture_output=True,timeout=30,creationflags=subprocess.CREATE_NO_WINDOW)
            if result.returncode==0:PROCESSES[0].wait(timeout=30)
            else:REPORT['cleanupPending']='独立MySQL未确认正常关闭，保留现场；未操作其他进程'
        for stream in STREAMS:stream.close()
        if MAIN_BEFORE is not None:
            try:
                unchanged=MAIN_BEFORE==main_state()
                REPORT['checks'].append(dict(name='正式主库全部表及四份私有配置在成功/失败路径均只读核对',passed=unchanged,evidence=dict(tableCount=len(MAIN_BEFORE['tableHashes']),configCount=4)))
                if not unchanged:REPORT['complete']=False;REPORT['failure']='正式主库或配置摘要发生变化，需核查'
            except Exception:REPORT['complete']=False;REPORT['failure']='正式主库最终保护核对失败，不能宣称未受影响'
        REPORT['ownedProcessesStopped']=all(p.poll() is not None for p in PROCESSES);save()
        print(json.dumps(dict(complete=REPORT.get('complete',False),mode=REPORT.get('mode'),failure=REPORT.get('failure'),report='T38_性能与正确性_'+STAMP+'.json'),ensure_ascii=False),flush=True)
    raise SystemExit(0 if REPORT.get('complete') and REPORT['ownedProcessesStopped'] else 1)
