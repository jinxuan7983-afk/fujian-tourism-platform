"""T37隔离端到端环境：真实JAR/HTTP/MySQL，独立后台与小程序副本。

后台18087/15175，独立随机MySQL；微信/地图密钥仅在服务端私有内存中加载。
通过.local/t37-command.json控制自己创建的后端断开/恢复/结束，不操作主项目。
--test-workflows 仅运行合成游客 HTTP 回归，使用随机端口、独立报告并自动停机。
"""
from current_contract import migrations_match
import argparse
import base64
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import stat
import subprocess
import time
import urllib.error
import urllib.request
import uuid

ROOT=Path(__file__).resolve().parents[1]
LOCAL=ROOT/'.local'
MYSQL=Path('D:/Program Files/MySQL/MySQL Server 26.7/bin')
JAVA=Path('D:/Program Files/Java/jdk-21.0.12/bin/java.exe')
NODE=Path('D:/Program Files/nodejs/node.exe')
STAMP=dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
RUN_ID=uuid.uuid4().hex
RUNTIME=Path(os.environ['TEMP'])/'FujianTourismDev'/('t37-'+STAMP+'-'+RUN_ID[:8])
JAR_NAME='tourism-0.1.0.jar'
PASSWORD=secrets.token_hex(24)
ADMIN_PASSWORD='E2eOnlyAa12_'+secrets.token_hex(12)
PORT=0
API_BASE='http://127.0.0.1:18087'
PROCESSES=[]
STREAMS=[]
BACKEND=None
ENV=None
REPORT=dict(runId=RUN_ID,at=dt.datetime.now().astimezone().isoformat(),scope='isolated E2E, no business writes to main3307/8081',checks=[])


def check(name,ok,evidence=None):
    REPORT['checks'].append(dict(name=name,passed=bool(ok),**({'evidence':evidence} if evidence is not None else {})))
    if not ok:raise RuntimeError(name)


def system_environment():
    # 不继承会改变数据源、Java/Node 启动选项或外部代理的开发环境变量。
    system = {'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'PATH', 'PATHEXT', 'COMSPEC',
              'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'APPDATA'}
    return {k: v for k, v in os.environ.items() if k.upper() in system}


def launch(args,label,env=None,cwd=ROOT):
    if env is None:
        env = system_environment()
    stream=(RUNTIME/(label+'.log')).open('wb');STREAMS.append(stream)
    child=subprocess.Popen(args,cwd=cwd,env=env,stdout=stream,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
    PROCESSES.append(child);return child


def sql(statement,password=PASSWORD):
    env=system_environment();env['MYSQL_PWD']=password
    done=subprocess.run([str(MYSQL/'mysql.exe'),'--no-defaults','--protocol=TCP','-h127.0.0.1',f'--port={PORT}','-uroot','--default-character-set=utf8mb4','--batch','--raw','--skip-column-names'],input=statement,encoding='utf-8',capture_output=True,env=env,timeout=20,creationflags=subprocess.CREATE_NO_WINDOW)
    if done.returncode:raise RuntimeError('隔离SQL失败，未输出凭证或SQL')
    return done.stdout.strip()


def initialize_database(mysql, data):
    # 随机端口从探测到 mysqld 监听之间可能被占用。改密前必须确认是本轮目录。
    for _ in range(100):
        if mysql.poll() is not None:
            raise RuntimeError('隔离 MySQL 已提前退出')
        try:
            identity = sql('SELECT @@port, @@datadir;', password='').split('\t')
        except RuntimeError:
            time.sleep(.2)
            continue
        if (len(identity) != 2 or identity[0] != str(PORT)
                or Path(identity[1]).resolve() != data.resolve()):
            raise RuntimeError('拒绝初始化非本轮 MySQL 实例')
        sql(f"ALTER USER 'root'@'localhost' IDENTIFIED BY '{PASSWORD}';CREATE DATABASE t37_e2e CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;",password='')
        return
    raise RuntimeError('隔离 MySQL 就绪超时')


def backend_environment(test_workflows):
    env = system_environment()
    env['SPRING_CONFIG_LOCATION'] = 'classpath:/application.yml'
    if test_workflows:
        env['ROUTE_FALLBACK_ENABLED'] = 'false'
        return env
    for name,fields in [('wechat.json',{'appId':'WECHAT_APP_ID','appSecret':'WECHAT_APP_SECRET'}),('map.json',{'key':'TENCENT_MAP_KEY','timeoutMs':'TENCENT_MAP_TIMEOUT_MS'})]:
        config=json.loads((LOCAL/name).read_text(encoding='utf-8-sig'))
        for key,env_key in fields.items():
            if config.get(key):env[env_key]=str(config[key])
    return env


def vite_environment():
    return dict(system_environment(), TOURISM_API_PROXY=API_BASE)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # 验收只访问本轮服务，禁止携带凭据跳转到其他端口或外部地址。
        return None


LOCAL_HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())


def api(path,method='GET',body=None,token=None,*,expected_error=None):
    headers={'Content-Type':'application/json'}
    if token:headers['Authorization']='Bearer '+token
    request=urllib.request.Request(API_BASE+'/api/v1'+path,headers=headers,method=method,data=None if body is None else json.dumps(body).encode())
    try:response=LOCAL_HTTP.open(request,timeout=20)
    except urllib.error.HTTPError as error:
        with error:
            try:code=json.loads(error.read()).get('code')
            except (ValueError, AttributeError):code='UNKNOWN'
        if expected_error == (error.code, code):
            return
        raise RuntimeError(method+' '+path.split('?')[0]+' '+str(error.code)+' '+str(code)) from None
    with response:
        if expected_error is not None:
            raise RuntimeError('隔离操作应被拒绝却已成功')
        return json.loads(response.read())['data']


def upload(file,purpose,token):
    boundary='t37'+uuid.uuid4().hex
    mime='audio/mpeg' if file.suffix=='.mp3' else 'image/png'
    data=(f'--{boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\n{purpose}\r\n'
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{file.name}"\r\nContent-Type: {mime}\r\n\r\n').encode()+file.read_bytes()+f'\r\n--{boundary}--\r\n'.encode()
    request=urllib.request.Request(API_BASE+'/api/v1/assets',data=data,headers={'Authorization':'Bearer '+token,'Content-Type':'multipart/form-data; boundary='+boundary},method='POST')
    with LOCAL_HTTP.open(request,timeout=20) as response:return json.loads(response.read())['data']['id']


def wait_http(url,child):
    for _ in range(240):
        if child.poll() is not None:raise RuntimeError('隔离服务提前退出，见私有日志')
        try:
            with LOCAL_HTTP.open(url,timeout=1) as response:
                if response.status==200:return
        except OSError:pass
        time.sleep(.25)
    raise RuntimeError('隔离服务就绪超时')


def jar_sha256(path):
    try:
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or (
                getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
            raise RuntimeError('验收运行包必须是普通文件')
        digest = hashlib.sha256()
        with path.open('rb') as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b''):
                digest.update(block)
        return digest.hexdigest()
    except OSError as error:
        raise RuntimeError('验收所需运行包无法读取') from error


def snapshot_backend_jar():
    source = ROOT / 'backend' / 'target' / JAR_NAME
    candidate = RUNTIME / JAR_NAME
    digest = jar_sha256(source)
    try:
        with source.open('rb') as current, candidate.open('xb') as frozen:
            shutil.copyfileobj(current, frozen)
    except OSError as error:
        raise RuntimeError('本轮隔离运行包复制失败') from error
    if jar_sha256(candidate) != digest or jar_sha256(source) != digest:
        raise RuntimeError('复制期间源运行包变化或本轮运行包摘要不符')
    REPORT['jarSha256'] = digest


def verified_backend_jar():
    candidate = RUNTIME / JAR_NAME
    if not REPORT.get('jarSha256') or jar_sha256(candidate) != REPORT['jarSha256']:
        raise RuntimeError('本轮冻结运行包摘要不符')
    return candidate


def start_backend(label):
    global BACKEND
    candidate = verified_backend_jar()
    BACKEND = launch([str(JAVA), '-jar', str(candidate)], label, ENV)
    start = dict(label=label, jarSha256=REPORT['jarSha256'], ready=False)
    REPORT.setdefault('backendStarts', []).append(start)
    wait_http(API_BASE+'/actuator/health',BACKEND)
    verified_backend_jar()
    start['ready'] = True


def write_json(path, value):
    temporary = path.with_name('.' + path.name + '.' + RUN_ID + '.tmp')
    try:
        temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def read_control(path, run_id, seen):
    try:
        command = json.loads(path.read_text(encoding='utf-8-sig'))
    except (OSError, ValueError):
        return None
    if not isinstance(command, dict) or command.get('runId') != run_id:
        return None
    ident = command.get('id')
    action = command.get('action')
    if not isinstance(ident, str) or not ident.strip() or ident in seen:
        return None
    if action not in ('stop-backend', 'start-backend', 'finish'):
        return None
    return ident, action


def acknowledge(ident, action, backend_running):
    write_json(LOCAL / 't37-ack.json', dict(runId=RUN_ID, id=ident, action=action, backendRunning=backend_running))


def watch_controls(mysql, vite):
    command_path = LOCAL / 't37-command.json'
    seen = set()
    while True:
        if mysql.poll() is not None or vite.poll() is not None:
            raise RuntimeError('隔离基础进程提前退出')
        command = read_control(command_path, RUN_ID, seen)
        if command:
            ident, action = command
            seen.add(ident)
            if action == 'finish':
                return ident
            if action == 'stop-backend' and BACKEND.poll() is None:
                BACKEND.terminate()
                BACKEND.wait(timeout=20)
            elif action == 'start-backend' and BACKEND.poll() is not None:
                start_backend('backend-restart-' + str(len(seen)))
            acknowledge(ident, action, BACKEND.poll() is None)
        time.sleep(.3)


def main(*, route_fixture=False, workflow_fixture=False, test_workflows=False):
    global PORT,ENV,API_BASE
    RUNTIME.mkdir(parents=True)
    if not test_workflows:
        for port in [18087,15175]:
            with socket.socket() as probe:probe.bind(('127.0.0.1',port))
    snapshot_backend_jar()
    with socket.socket() as probe:probe.bind(('127.0.0.1',0));PORT=probe.getsockname()[1]
    check('MySQL使用全新目录和独立端口',PORT not in (3306,3307),dict(port=PORT))
    data=RUNTIME/'data';data.mkdir()
    done=subprocess.run([str(MYSQL/'mysqld.exe'),'--no-defaults','--initialize-insecure','--basedir='+str(MYSQL.parent),'--datadir='+str(data)],capture_output=True,env=system_environment(),creationflags=subprocess.CREATE_NO_WINDOW,timeout=90)
    check('新实例初始化成功',done.returncode==0)
    mysql=launch([str(MYSQL/'mysqld.exe'),'--no-defaults','--basedir='+str(MYSQL.parent),'--datadir='+str(data),f'--port={PORT}','--bind-address=127.0.0.1','--mysqlx=0','--character-set-server=utf8mb4','--collation-server=utf8mb4_unicode_ci'],'mysql')
    initialize_database(mysql, data)
    backend_port = 18087
    if test_workflows:
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', 0))
            backend_port = probe.getsockname()[1]
        REPORT.update(scope='isolated synthetic API workflows, no device or real login', backendPort=backend_port)
    API_BASE=f'http://127.0.0.1:{backend_port}'
    ENV=backend_environment(test_workflows)
    ENV.update(DB_URL=f'jdbc:mysql://127.0.0.1:{PORT}/t37_e2e?connectionTimeZone=%2B08:00&forceConnectionTimeZoneToSession=true&characterEncoding=UTF-8',DB_USER='root',DB_PASSWORD=PASSWORD,MEDIA_SECRET=secrets.token_hex(32),MEDIA_DIR=str(RUNTIME/'media'),ORDER_PHONE_KEY=base64.b64encode(secrets.token_bytes(32)).decode(),BOOTSTRAP_ADMIN='admin',BOOTSTRAP_PASSWORD=ADMIN_PASSWORD,SERVER_ADDRESS='127.0.0.1',SERVER_PORT=str(backend_port),MEDIA_CLEANUP_ENABLED='false',ORDER_EXPIRY_ENABLED='false',DEMO_PAYMENT_ENABLED='true')
    start_backend('backend')
    check('真实JAR迁移历史与当前源码一致',migrations_match(sql, 't37_e2e'))
    fixture=prepare(route_fixture=route_fixture, workflow_fixture=workflow_fixture or test_workflows)
    if test_workflows:
        from t37_workflows import exercise_workflows
        token=api('/admin/auth/login','POST',dict(username='admin',password=ADMIN_PASSWORD))['token']
        exercise_workflows(api, sql, check, fixture, token)
        api('/admin/auth/logout','POST',token=token)
        verified_backend_jar()
        return 'workflows'
    vite=launch([str(NODE),str(ROOT/'admin/node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port','15175','--strictPort'],'admin',vite_environment(),ROOT/'admin')
    wait_http('http://127.0.0.1:15175/',vite)
    fixture.update(runId=RUN_ID,stamp=STAMP,runtime=str(RUNTIME),schema='t37_e2e',dbPort=PORT,dbPassword=PASSWORD,adminUser='admin',adminPassword=ADMIN_PASSWORD,backendPort=18087,adminPort=15175,jarSha256=REPORT['jarSha256'])
    write_json(LOCAL/'t37-runtime.json', fixture)
    REPORT.update(ready=True,runtime=str(RUNTIME))
    print(json.dumps(dict(ready=True,runId=RUN_ID,backend=18087,admin=15175,report='T37_隔离环境_'+STAMP+'.json'),ensure_ascii=False),flush=True)
    finish_id = watch_controls(mysql, vite)
    verified_backend_jar()
    return finish_id


def prepare_route_fixture(origin, hidden, template, token):
    cover = upload(ROOT / 'data/demo_catalog/landscape.png', 'RESOURCE_IMAGE', token)
    body = {**template, 'name': 'T37隔离·福州西湖公园', 'address': '福州市鼓楼区湖滨路（隔离验收）',
            'latitude': 26.0908, 'longitude': 119.291, 'coverAssetId': cover}
    destination = api('/admin/spots', 'POST', body, token)
    destination = api('/admin/spots/' + destination['id'] + '/status', 'PATCH',
                      dict(version=destination['version'], status='PUBLISHED'), token)
    expected = {str(origin['id']): (template['latitude'], template['longitude']),
                str(destination['id']): (body['latitude'], body['longitude'])}
    items = api('/map/spots?city=%E7%A6%8F%E5%B7%9E')['items']
    points = {str(item['id']): (float(item['latitude']), float(item['longitude'])) for item in items}
    check('隔离导览可匿名选择两个不同的已发布地点且未发布地点不可见',
          len(items) == len(expected) == len(set(expected.values())) == 2
          and points == expected and str(hidden['id']) not in points)
    return dict(originSpotId=origin['id'], destinationSpotId=destination['id'])


def prepare(*, route_fixture=False, workflow_fixture=False):
    token=api('/admin/auth/login','POST',dict(username='admin',password=ADMIN_PASSWORD))['token']
    cover=upload(ROOT/'data/demo_catalog/heritage.png','RESOURCE_IMAGE',token)
    body=dict(categoryId='2',name='T37隔离·三坊七巷',city='福州',address='福州市鼓楼区南后街（隔离验收）',latitude=26.081,longitude=119.297,summary='仅存在于独立验收实例的真实地点展示',description='跨端端到端验证资源，不写入主项目，不用于真实出行。',openHours='以官方公告为准',coverAssetId=cover,galleryAssetIds=[],tagIds=['2'])
    spot=api('/admin/spots','POST',body,token);spot=api('/admin/spots/'+spot['id']+'/status','PATCH',dict(version=spot['version'],status='PUBLISHED'),token)
    hidden=api('/admin/spots','POST',{**body,'name':'T37隔离·未发布资源'},token)
    route = prepare_route_fixture(spot, hidden, body, token) if route_fixture else None
    day=dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).date()+dt.timedelta(days=2)
    ticket=api('/admin/tickets','POST',dict(scenicId=spot['id'],name='T37隔离演示票',bookingNotice='演示票价库存，不产生真实门票或扣款',status='ENABLED'),token)
    api('/admin/tickets/'+ticket['id']+'/calendar','PUT',dict(days=[dict(date=day.isoformat(),priceCents=1200,totalCount=5,saleStatus='OPEN'),dict(date=(day+dt.timedelta(days=1)).isoformat(),priceCents=1200,totalCount=0,saleStatus='OPEN')]),token)
    audio_asset=upload(ROOT/'tests/fixtures/media/demo-guide.mp3','AUDIO',token)
    api('/admin/spots/'+spot['id']+'/audios','POST',dict(assetId=audio_asset,title='坊巷漫步讲解',transcript='隔离实例中的合成语音讲解，验证播放进度和文字稿。',sortOrder=1,status='ENABLED'),token)
    hotel=api('/admin/hotels','POST',dict(name='T37隔离·福建旅居',city='福州',scenicId=spot['id'],address='福州市鼓楼区（隔离验收）',latitude=26.08,longitude=119.29,description='只用于端到端验收的演示住宿',coverAssetId=cover,galleryAssetIds=[]),token)
    api('/admin/hotels/'+hotel['id']+'/status','PATCH',dict(version=hotel['version'],status='PUBLISHED'),token)
    room=api('/admin/room-types','POST',dict(hotelId=hotel['id'],name='隔离双床房',bedDescription='两张单人床',maxGuests=2,facilities='独立卫浴',status='ENABLED'),token)
    api('/admin/room-types/'+room['id']+'/calendar','PUT',dict(days=[dict(date=(day+dt.timedelta(days=i)).isoformat(),priceCents=2400+200*i,totalCount=5,saleStatus='OPEN') for i in range(2)]),token)
    summary = body['name'] + '游览指南' if workflow_fixture else '跨端正文验证'
    article=api('/admin/articles','POST',dict(title='T37隔离·坊巷指南',category='GUIDE',summary=summary,coverAssetId=cover,content='<p>坊巷文化与出行提示，仅用于隔离验收。</p>'),token)
    api('/admin/articles/'+article['id']+'/status','PATCH',dict(version=article['version'],status='PUBLISHED'),token)
    activity=api('/admin/activities','POST',dict(title='T37隔离·常设文化展示',city='福州',location='隔离验收地点',startAt=(dt.datetime.now().astimezone()-dt.timedelta(days=1)).isoformat(timespec='seconds'),endAt=(dt.datetime.now().astimezone()+dt.timedelta(days=10)).isoformat(timespec='seconds'),coverAssetId=cover,content='<p>隔离活动正文。</p>'),token)
    api('/admin/activities/'+activity['id']+'/status','PATCH',dict(version=activity['version'],status='PUBLISHED'),token)
    sessions=[]
    for suffix in ['a','b']:
        openid='t37_'+STAMP+'_'+suffix
        sql(f"INSERT INTO t37_e2e.app_user(openid,nickname,created_at,updated_at) VALUES ('{openid}','隔离验收游客{suffix}',NOW(),NOW());")
        ident=sql(f"SELECT id FROM t37_e2e.app_user WHERE openid='{openid}';")
        session=secrets.token_urlsafe(32)
        sql(f"INSERT INTO t37_e2e.auth_session(token_hash,subject_type,user_id,expires_at,created_at,updated_at) VALUES ('{hashlib.sha256(session.encode()).hexdigest()}','USER',{ident},DATE_ADD(NOW(),INTERVAL 1 DAY),NOW(),NOW());")
        sessions.append(dict(subjectType='USER',token=session,expiresAt=(dt.datetime.now(dt.timezone.utc)+dt.timedelta(days=1)).isoformat(),profile=dict(id=ident,nickname='隔离验收游客'+suffix)))
    check('跨端资源通过正常管理与媒体接口准备',True)
    fixture = dict(spotId=spot['id'],hiddenSpotId=hidden['id'],ticketId=ticket['id'],hotelId=hotel['id'],roomId=room['id'],articleId=article['id'],activityId=activity['id'],date=day.isoformat(),checkOut=(day+dt.timedelta(days=2)).isoformat(),sessions=sessions)
    if route is not None:
        fixture['routeFixture'] = route
    if workflow_fixture:
        from t37_workflows import seed_workflows
        fixture['workflows'] = seed_workflows(api, sql, check, fixture, token, PORT, RUNTIME / 'data')
    api('/admin/auth/logout','POST',token=token)
    return fixture


def stop_owned():
    errors = []
    for child in reversed(PROCESSES[1:]):
        try:
            if child.poll() is None:
                child.terminate()
                child.wait(timeout=20)
        except (OSError, subprocess.SubprocessError) as error:
            errors.append(type(error).__name__)
    if PROCESSES and PROCESSES[0].poll() is None:
        mysql = PROCESSES[0]
        env = system_environment()
        env['MYSQL_PWD'] = PASSWORD
        try:
            subprocess.run([str(MYSQL/'mysqladmin.exe'),'--no-defaults','--protocol=TCP',
                            '-h127.0.0.1',f'--port={PORT}','-uroot','shutdown'],
                           env=env, capture_output=True, timeout=25,
                           creationflags=subprocess.CREATE_NO_WINDOW, check=True)
            mysql.wait(timeout=25)
        except (OSError, subprocess.SubprocessError) as error:
            errors.append(type(error).__name__)
            if mysql.poll() is None:
                try:
                    mysql.terminate()
                    mysql.wait(timeout=10)
                except (OSError, subprocess.SubprocessError) as fallback_error:
                    errors.append(type(fallback_error).__name__)
    for stream in STREAMS:
        try:
            stream.close()
        except OSError as error:
            errors.append(type(error).__name__)
    return errors


def run(*, route_fixture=False, workflow_fixture=False, test_workflows=False):
    finish_id = None
    try:
        finish_id = main(route_fixture=route_fixture, workflow_fixture=workflow_fixture, test_workflows=test_workflows)
    except Exception as error:
        REPORT['failure'] = str(error)[:200] if isinstance(error, RuntimeError) else type(error).__name__
    except KeyboardInterrupt:
        REPORT['failure'] = '隔离验收启动器被中断'
    finally:
        cleanup_errors = stop_owned()
        if cleanup_errors:
            REPORT['cleanupErrors'] = cleanup_errors
        REPORT['ownedProcessesStopped'] = all(p.poll() is not None for p in PROCESSES)
        REPORT['complete'] = bool(finish_id and not cleanup_errors and REPORT['ownedProcessesStopped'])
        if REPORT['complete'] and not test_workflows:
            try:
                acknowledge(finish_id, 'finish', False)
            except OSError:
                REPORT.update(complete=False, failure='隔离停机完成，收尾回执写入失败')
        prefix = 'T37_隔离订单回归_' if test_workflows else 'T37_隔离环境_'
        target = ROOT/'验收记录'/(prefix+STAMP+'.json')
        target.parent.mkdir(exist_ok=True)
        write_json(target, REPORT)
        print(json.dumps(dict(runId=RUN_ID,complete=REPORT['complete'],failure=REPORT.get('failure'),report=target.name),ensure_ascii=False),flush=True)
    return 0 if REPORT['complete'] else 1


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--route-fixture', action='store_true', help='在隔离环境增设可选为路线终点的第二个已发布景点')
    workflow = parser.add_mutually_exclusive_group()
    workflow.add_argument('--workflow-fixture', action='store_true',
                          help='额外准备关联推荐及隔离游客 A 的订单样本，勿与原两单复算混用')
    workflow.add_argument('--test-workflows', action='store_true',
                          help='在独立随机端口复测推荐和订单操作后自动停机，无需微信、前端或设备')
    options = parser.parse_args()
    raise SystemExit(run(route_fixture=options.route_fixture, workflow_fixture=options.workflow_fixture,
                         test_workflows=options.test_workflows))
