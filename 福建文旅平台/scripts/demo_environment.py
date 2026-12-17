"""可重建的本机演示。只创建新库/目录；不读取正式凭证、不删除旧数据。

serve 保持当前窗口，stop 仅投递本轮停止文件，reset 停止后创建新实例。
所有子进程继承本轮 Windows Job，窗口异常关闭时不遗留演示服务。
"""
import argparse
import base64
import ctypes
from ctypes import wintypes as W
import datetime as dt
import hashlib
import http.client
import json
import msvcrt
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import sys
import time
import uuid
import webbrowser

import backup_bundle as bundle

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / '.local/demo'
API_PORT, ADMIN_PORT = 18095, 15179
MYSQL = Path(os.environ.get('DEMO_MYSQL_HOME', 'D:/Program Files/MySQL/MySQL Server 26.7'))
JAVA = Path(os.environ.get('DEMO_JAVA', 'D:/Program Files/Java/jdk-21.0.12/bin/java.exe'))
NODE = Path(os.environ.get('DEMO_NODE', 'D:/Program Files/nodejs/node.exe'))
SCHEMA = 'tourism_demo'
JOB = None


def atomic(path, value):
    temp = path.with_name(path.name + '.' + uuid.uuid4().hex + '.tmp')
    bundle.write_json(temp, value)
    # Windows readers may briefly deny delete-sharing while reading status JSON.
    # Retain the old complete file and retry only this same prepared replacement.
    # Persistent ACL/sharing failures still raise; the temp stays for diagnosis.
    for attempt in range(41):
        try:
            os.replace(temp, path)
            return
        except PermissionError as error:
            if os.name != 'nt' or error.winerror not in (5, 32, 33) or attempt == 40:
                raise
            time.sleep(.025)


def port_free(port):
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', port))


def job_guard():
    # https://learn.microsoft.com/windows/win32/procthread/job-objects
    # Assign the runner BEFORE any children are created; descendants inherit it.
    class Basic(ctypes.Structure):
        _fields_ = [('perProcess', ctypes.c_int64), ('perJob', ctypes.c_int64), ('flags', W.DWORD), ('minimum', ctypes.c_size_t), ('maximum', ctypes.c_size_t), ('active', W.DWORD), ('affinity', ctypes.c_size_t), ('priority', W.DWORD), ('scheduling', W.DWORD)]
    class IO(ctypes.Structure):
        _fields_ = [(name, ctypes.c_uint64) for name in ['read', 'write', 'other', 'readBytes', 'writeBytes', 'otherBytes']]
    class Extended(ctypes.Structure):
        _fields_ = [('basic', Basic), ('io', IO)] + [(name, ctypes.c_size_t) for name in ['processLimit', 'jobLimit', 'peakProcess', 'peakJob']]
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, W.LPCWSTR]
    kernel.CreateJobObjectW.restype = W.HANDLE
    kernel.GetCurrentProcess.restype = W.HANDLE
    kernel.SetInformationJobObject.argtypes = [W.HANDLE, ctypes.c_int, ctypes.c_void_p, W.DWORD]
    kernel.AssignProcessToJobObject.argtypes = [W.HANDLE, W.HANDLE]
    handle = kernel.CreateJobObjectW(None, None)
    limits = Extended(); limits.basic.flags = 0x2000  # KILL_ON_JOB_CLOSE
    if not handle or not kernel.SetInformationJobObject(handle, 9, ctypes.byref(limits), ctypes.sizeof(limits)) or not kernel.AssignProcessToJobObject(handle, kernel.GetCurrentProcess()):
        raise RuntimeError('演示进程保护初始化失败；未启动服务')
    # Deliberately held until process exit. Closing it here would kill this runner.
    return kernel, handle


def identify_mysql(port, data, launcher):
    bundle.require(isinstance(port, int) and port not in (3306, 3307) and 1 <= port <= 65535, '拒绝受保护数据库端口')
    code = "$ErrorActionPreference='Stop'; $ls=@(Get-NetTCPConnection -State Listen -LocalPort " + str(port) + "); if($ls.Count-ne 1){throw 'listener'}; $c=Get-CimInstance Win32_Process -Filter ('ProcessId='+$ls[0].OwningProcess); $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$c.ParentProcessId); @{address=$ls[0].LocalAddress; child=$c|Select-Object ProcessId,ParentProcessId,ExecutablePath,CommandLine; parent=$p|Select-Object ProcessId,ExecutablePath,CommandLine}|ConvertTo-Json -Depth 4 -Compress"
    done = subprocess.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', code], capture_output=True, encoding='utf-8', timeout=20, creationflags=subprocess.CREATE_NO_WINDOW)
    bundle.require(done.returncode == 0, '尚未确认演示MySQL监听身份')
    value = json.loads(done.stdout.lstrip('\ufeff'))
    expected, marker = str(MYSQL / 'bin/mysqld.exe').replace('\\', '/').lower(), str(data).replace('\\', '/').lower()
    bundle.require(value['address'] == '127.0.0.1' and value['parent']['ProcessId'] == launcher and value['child']['ParentProcessId'] == launcher, '演示监听归属不符')
    for item in [value['child'], value['parent']]:
        bundle.require(item['ExecutablePath'].replace('\\', '/').lower() == expected and marker in item['CommandLine'].replace('\\', '/').lower(), '演示监听路径不符')
    return value['child']['ProcessId']


class Demo:
    def __init__(self, catalog=False):
        self.catalog = None
        if catalog:
            import demo_catalog
            self.catalog = demo_catalog.load()
        self.run_id = dt.datetime.now().astimezone().strftime('%Y%m%dT%H%M%S%z') + '-' + uuid.uuid4().hex[:8]
        self.private = BASE / self.run_id
        self.runtime = bundle.plain_path(Path(os.environ['TEMP']) / 'FujianTourismDev' / ('demo-' + self.run_id))
        self.data = self.runtime / 'data'
        self.children, self.streams = [], []
        self.mysql = self.backend = self.admin = None
        self.verified = False
        self.profile = None
        self.public = dict(runId=self.run_id, status='starting', identity='synthetic only; NOT real WeChat login', apiPort=API_PORT, adminPort=ADMIN_PORT, sourceSha256=bundle.sha(__file__), jarSha256=bundle.sha(ROOT / 'backend/target/tourism-0.1.0.jar'))
        if self.catalog:
            self.public.update(catalogSha256=bundle.sha(demo_catalog.MANIFEST), catalogImporterSha256=bundle.sha(demo_catalog.__file__), catalogMode='20 places / 5 hotels / synthetic commercial configuration')
            self.public['catalogPhotoCount'] = len(self.catalog['photos'])
            self.public['catalogHotelPhotoCount'] = len(self.catalog['hotelPhotos'])
            if demo_catalog.PHOTO_MANIFEST.is_file():
                self.public['catalogPhotosSha256'] = bundle.sha(demo_catalog.PHOTO_MANIFEST)

    def save(self, status=None):
        if status:
            self.public['status'] = status
        atomic(self.private / 'status.json', self.public)

    def launch(self, args, name, env=None, cwd=ROOT):
        self.check_stop()
        stream = (self.runtime / (name + '.log')).open('ab'); self.streams.append(stream)
        child = subprocess.Popen(args, cwd=cwd, env=env, stdout=stream, stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)
        self.children.append(child)
        return child

    def wait_http(self, port, path, child):
        for _ in range(240):
            self.check_stop()
            bundle.require(child.poll() is None, '演示服务提前退出，日志保留在私有目录')
            conn = http.client.HTTPConnection('127.0.0.1', port, timeout=1)
            try:
                conn.request('GET', path); response = conn.getresponse(); response.read()
                if response.status == 200:
                    return
            except OSError:
                pass
            finally:
                conn.close()
            time.sleep(.25)
        raise RuntimeError('演示服务就绪超时')

    def api(self, path, method='GET', body=None, token=None):
        self.check_stop()
        headers = {'Content-Type': 'application/json'}
        if token:
            headers['Authorization'] = 'Bearer ' + token
        conn = http.client.HTTPConnection('127.0.0.1', API_PORT, timeout=20)
        try:
            conn.request(method, '/api/v1' + path, None if body is None else json.dumps(body).encode(), headers)
            response = conn.getresponse(); result = json.loads(response.read())
            bundle.require(response.status in (200, 201) and result.get('code') == 'OK', '演示接口失败 ' + method + ' ' + path.split('?')[0] + ' ' + str(result.get('code')))
            return result['data']
        finally:
            conn.close()

    def upload(self, file, purpose, token):
        boundary = 'demo' + uuid.uuid4().hex
        mime = {'.mp3': 'audio/mpeg', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg'}.get(file.suffix.lower())
        bundle.require(mime is not None, '演示素材格式不支持：' + file.suffix)
        body = (f'--{boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\n{purpose}\r\n--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{file.name}"\r\nContent-Type: {mime}\r\n\r\n').encode() + file.read_bytes() + f'\r\n--{boundary}--\r\n'.encode()
        conn = http.client.HTTPConnection('127.0.0.1', API_PORT, timeout=20)
        try:
            conn.request('POST', '/api/v1/assets', body, {'Content-Type': 'multipart/form-data; boundary=' + boundary, 'Authorization': 'Bearer ' + token})
            response = conn.getresponse(); value = json.loads(response.read())
            bundle.require(response.status == 201, '演示素材上传失败')
            return value['data']['id']
        finally:
            conn.close()

    def start(self):
        self.private.mkdir(); self.runtime.mkdir(parents=True); self.data.mkdir()
        self.save()
        atomic(BASE / 'active.json', dict(runId=self.run_id))
        for port in [API_PORT, ADMIN_PORT]:
            port_free(port)
        for file in [MYSQL / 'bin/mysqld.exe', JAVA, NODE, ROOT / 'backend/target/tourism-0.1.0.jar', ROOT / 'admin/node_modules/vite/bin/vite.js', ROOT / 'tests/fixtures/media/demo-guide.mp3']:
            bundle.require(file.is_file(), '演示依赖未准备：' + file.name)
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0)); port = sock.getsockname()[1]
        bundle.require(port not in (3306, 3307), '演示数据库端口不隔离')
        self.profile = dict(mysqlHome=str(MYSQL), mysqlDataRoot=str(self.data), dbPort=port, dbUser='root', dbPassword=secrets.token_hex(24), schema=SCHEMA)
        self.db = bundle.Database(self.profile)
        atomic(self.private / 'database-private.json', self.profile)
        initialize = self.launch([str(MYSQL / 'bin/mysqld.exe'), '--no-defaults', '--initialize-insecure', '--basedir=' + str(MYSQL), '--datadir=' + str(self.data)], 'initialize')
        bundle.require(initialize.wait(timeout=90) == 0, '演示MySQL初始化失败')
        self.mysql = self.launch([str(MYSQL / 'bin/mysqld.exe'), '--no-defaults', '--basedir=' + str(MYSQL), '--datadir=' + str(self.data), '--port=' + str(port), '--bind-address=127.0.0.1', '--mysqlx=0', '--innodb-buffer-pool-size=134217728', '--character-set-server=utf8mb4', '--collation-server=utf8mb4_unicode_ci'], 'mysql')
        for _ in range(30):
            self.check_stop()
            bundle.require(self.mysql.poll() is None, '演示MySQL提前退出')
            try:
                server = identify_mysql(port, self.data, self.mysql.pid)
                self.verified = True
                break
            except RuntimeError:
                time.sleep(.2)
        else:
            raise RuntimeError('未确认本轮监听身份，拒绝SQL')
        self.db.env['MYSQL_PWD'] = ''
        self.check_stop()
        self.db.sql("ALTER USER 'root'@'localhost' IDENTIFIED BY '" + self.profile['dbPassword'] + "'", False)
        self.db.env['MYSQL_PWD'] = self.profile['dbPassword']
        self.db.sql('CREATE DATABASE ' + SCHEMA + ' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci', False)
        cfg = dict(adminUser='demo_admin', adminPassword='DemoAa12_' + secrets.token_hex(10), mediaSecret=secrets.token_hex(32), phoneKey=base64.b64encode(secrets.token_bytes(32)).decode())
        atomic(self.private / 'credentials-private.json', cfg)
        env = os.environ.copy()
        env.update(DB_URL=f'jdbc:mysql://127.0.0.1:{port}/{SCHEMA}?connectionTimeZone=%2B08:00&forceConnectionTimeZoneToSession=true&characterEncoding=UTF-8', DB_USER='root', DB_PASSWORD=self.profile['dbPassword'], SERVER_ADDRESS='127.0.0.1', SERVER_PORT=str(API_PORT), MEDIA_DIR=str(self.runtime / 'media'), MEDIA_SECRET=cfg['mediaSecret'], ORDER_PHONE_KEY=cfg['phoneKey'], BOOTSTRAP_ADMIN=cfg['adminUser'], BOOTSTRAP_PASSWORD=cfg['adminPassword'], WECHAT_APP_ID='', WECHAT_APP_SECRET='', TENCENT_MAP_KEY='', ROUTE_FALLBACK_ENABLED='true', ROUTE_FALLBACK_BASE='https://routing.openstreetmap.de', ORDER_EXPIRY_ENABLED='true', MEDIA_CLEANUP_ENABLED='true', DEMO_PAYMENT_ENABLED='true', TOURISM_API_PROXY=f'http://127.0.0.1:{API_PORT}')
        self.backend = self.launch([str(JAVA), '-Xmx512m', '-jar', str(ROOT / 'backend/target/tourism-0.1.0.jar')], 'backend', env)
        self.wait_http(API_PORT, '/actuator/health', self.backend)
        bundle.require(set(self.db.sql('SELECT script FROM flyway_schema_history WHERE success=1').splitlines()) == {path.name for path in (ROOT / 'backend/src/main/resources/db/migration').glob('V*__*.sql')}, '演示迁移版本不符')
        fixture = self.seed(cfg)
        atomic(self.private / 'fixture-private.json', fixture)
        self.clone_clients(fixture)
        self.admin = self.launch([str(NODE), str(self.private / 'admin/node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', str(ADMIN_PORT), '--strictPort'], 'admin', env, self.private / 'admin')
        self.wait_http(ADMIN_PORT, '/', self.admin)
        self.public.update(dbPort=port, serverPid=server, launcherPid=self.mysql.pid, backendPid=self.backend.pid, adminPid=self.admin.pid, initialCounts={table:int(self.db.sql('SELECT COUNT(*) FROM ' + table)) for table in ['app_user','scenic_spot','booking_order','travel_note','file_asset']}, date=fixture['date'], checkOut=fixture['checkOut'], miniProject=str(self.private / 'miniprogram'))
        self.save('ready')

    def check_stop(self):
        bundle.require(not (self.private / 'STOP.json').exists(), '独立演示启动已收到停止请求')

    def seed(self, cfg):
        api = self.api
        admin = api('/admin/auth/login', 'POST', dict(username=cfg['adminUser'], password=cfg['adminPassword']))['token']
        cover = self.upload(ROOT / 'tests/fixtures/media/valid.png', 'RESOURCE_IMAGE', admin)
        common = dict(categoryId='1', city='福州', address='合成演示地址，请勿用于出行', latitude=26.0806, longitude=119.2965, summary='独立演示合成数据，图片为程序占位图。', description='用于浏览、预订、导览和社区的可重建演示。非真实景点，不产生真实票证或消费。', openHours='仅演示，不提供出行承诺', coverAssetId=cover, galleryAssetIds=[], tagIds=[])
        day = dt.datetime.now().astimezone().date() + dt.timedelta(days=2)
        portfolio = None
        if self.catalog:
            import demo_catalog
            portfolio = demo_catalog.seed(self, admin, day)
            spot = dict(id=portfolio['spotId'])
        else:
            spot = api('/admin/spots', 'POST', dict(common, name='DEMO·坊巷风景'), admin)
            api('/admin/spots/' + spot['id'] + '/status', 'PATCH', dict(version=spot['version'], status='PUBLISHED'), admin)
        hidden = api('/admin/spots', 'POST', dict(common, name='DEMO·未发布草稿'), admin)
        if portfolio:
            down = api('/admin/spots', 'POST', dict(common, name='DEMO·已下架样本'), admin)
            down = api('/admin/spots/' + down['id'] + '/status', 'PATCH', dict(version=down['version'], status='PUBLISHED'), admin)
            api('/admin/spots/' + down['id'] + '/status', 'PATCH', dict(version=down['version'], status='HIDDEN', reason='独立演示下架样本，不是实际景点'), admin)
            portfolio['downSpotId'] = down['id']
        audio = self.upload(ROOT / 'tests/fixtures/media/demo-guide.mp3', 'AUDIO', admin)
        api('/admin/spots/' + spot['id'] + '/audios', 'POST', dict(assetId=audio, title='DEMO·合成坊巷讲解', transcript='项目自撰坊巷格局讲解，经语音合成生成；非真人录音、非景区官方音频。', sortOrder=1, status='ENABLED'), admin)
        ticket = api('/admin/tickets', 'POST', dict(scenicId=spot['id'], name='DEMO·体验票', bookingNotice='合成票价，仅模拟支付，不真实扣款', status='ENABLED'), admin)
        api('/admin/tickets/' + ticket['id'] + '/calendar', 'PUT', dict(days=[dict(date=(day+dt.timedelta(days=i)).isoformat(), priceCents=1200, totalCount=0 if portfolio and i == 6 else 20, saleStatus='OPEN') for i in range(30)]), admin)
        if portfolio:
            hotel, room = dict(id=portfolio['hotelId']), dict(id=portfolio['roomId'])
        else:
            hotel = api('/admin/hotels', 'POST', dict(name='DEMO·山海客栈', city='福州', scenicId=spot['id'], address='合成酒店地址，非真实住宿', latitude=26.08, longitude=119.29, description='独立演示住宿，价格与房量均为合成数据。', coverAssetId=cover, galleryAssetIds=[]), admin)
            api('/admin/hotels/' + hotel['id'] + '/status', 'PATCH', dict(version=hotel['version'], status='PUBLISHED'), admin)
            room = api('/admin/room-types', 'POST', dict(hotelId=hotel['id'], name='DEMO·双床房', bedDescription='演示双床', maxGuests=2, facilities='演示设施', status='ENABLED'), admin)
            api('/admin/room-types/' + room['id'] + '/calendar', 'PUT', dict(days=[dict(date=(day+dt.timedelta(days=i)).isoformat(), priceCents=2400+100*i, totalCount=5, saleStatus='OPEN') for i in range(30)]), admin)
        article = api('/admin/articles', 'POST', dict(title='DEMO·坊巷阅读指南', category='GUIDE', summary='合成演示指南', coverAssetId=cover, content='<p>阅读正文后返回景点，完成模拟预订。实际出行请另行核实。</p>'), admin)
        api('/admin/articles/' + article['id'] + '/status', 'PATCH', dict(version=article['version'], status='PUBLISHED'), admin)
        now = dt.datetime.now().astimezone()
        activity = api('/admin/activities', 'POST', dict(title='DEMO·文化展示', city='福州', location='合成展示地点', startAt=(now-dt.timedelta(days=1)).isoformat(timespec='seconds'), endAt=(now+dt.timedelta(days=10)).isoformat(timespec='seconds'), coverAssetId=cover, content='<p>合成活动，不提供真实报名或票证。</p>'), admin)
        api('/admin/activities/' + activity['id'] + '/status', 'PATCH', dict(version=activity['version'], status='PUBLISHED'), admin)
        sessions = []
        for ident, suffix in [(1,'A'),(2,'B')]:
            token = secrets.token_urlsafe(32)
            self.db.sql(f"INSERT INTO app_user(id,openid,nickname,created_at,updated_at) VALUES ({ident},'demo_synthetic_{suffix}','演示游客{suffix}',NOW(),NOW());INSERT INTO auth_session(token_hash,subject_type,user_id,expires_at,created_at,updated_at) VALUES ('{hashlib.sha256(token.encode()).hexdigest()}','USER',{ident},DATE_ADD(NOW(),INTERVAL 2 DAY),NOW(),NOW())")
            sessions.append(dict(subjectType='USER', token=token, expiresAt=(now+dt.timedelta(days=2)).isoformat(), profile=dict(id=str(ident), nickname='演示游客'+suffix)))
        note = api('/me/notes', 'POST', dict(title='DEMO·待审核游记', content='这是一篇合成演示游记，用于演示先审后发与公开可见性。并非真实出行体验。', scenicId=spot['id'], imageAssetIds=[]), sessions[1]['token'])
        pending = api('/me/notes/' + note['id'] + '/submit', 'POST', dict(version=note['version']), sessions[1]['token'])
        api('/admin/auth/logout', 'POST', token=admin)
        return dict(spotId=spot['id'], hiddenSpotId=hidden['id'], ticketId=ticket['id'], hotelId=hotel['id'], roomId=room['id'], articleId=article['id'], activityId=activity['id'], pendingNoteId=pending['id'], date=day.isoformat(), checkOut=(day+dt.timedelta(days=2)).isoformat(), sessions=sessions, storageKey='tourism-demo-session-' + self.run_id, catalog=portfolio)

    def clone_miniprogram(self, fixture):
        mini = self.private / 'miniprogram'
        shutil.copytree(ROOT / 'miniprogram', mini, ignore=shutil.ignore_patterns('project.private.config.json'))
        app = mini / 'app.js'; app_source = app.read_text(encoding='utf-8')
        runtime = re.compile(r"""\.\.\.\s*createRuntime\s*\(\s*deployment\s*,\s*(['"])http://127\.0\.0\.1:8081/api/v1\1\s*\)""")
        bundle.require(app_source.count('127.0.0.1:8081') == 1 and len(runtime.findall(app_source)) == 1
                       and 'sessionNamespace' not in app_source, '小程序API源配置发生变化，拒绝演示克隆')
        # 演示始终使用副本 app.js 的回环地址，TC16/TC31 会再改为各自的独立代理端口。
        (mini / 'utils/deployment.js').write_text(
            "module.exports = { mode: 'local', apiBase: '', sessionNamespace: '' }\n", encoding='utf-8')
        namespace = 'demo-' + hashlib.sha256(self.run_id.encode()).hexdigest()[:32]
        isolated = runtime.sub(lambda m: m[0].replace('127.0.0.1:8081', '127.0.0.1:' + str(API_PORT))
                               + ',\n    sessionNamespace: ' + json.dumps(namespace), app_source)
        app.write_text(isolated, encoding='utf-8')
        session = mini / 'utils/session.js'; session_source = session.read_text(encoding='utf-8')
        bundle.require(session_source.count('fujian-tourism-user-session') == 1, '小程序会话源配置发生变化，拒绝演示克隆')
        session.write_text(session_source.replace('fujian-tourism-user-session', fixture['storageKey']), encoding='utf-8')
        pc = bundle.read_json(mini / 'project.config.json'); pc['projectname'] = 'DEMO-isolated-' + self.run_id; atomic(mini / 'project.config.json', pc)
        appcfg = bundle.read_json(mini / 'app.json'); appcfg['pages'].insert(0,'pages/demo/index'); appcfg['window']['navigationBarTitleText']='独立演示·山海闽行'; atomic(mini / 'app.json', appcfg)
        # Match the sign-in prompts to the synthetic identity picker in this copy only.
        for template in (mini / 'pages').rglob('*.wxml'):
            source = template.read_text(encoding='utf-8')
            if '微信登录' in source:
                template.write_text(source.replace('微信登录', '演示登录'), encoding='utf-8')
        gateway = mini / 'pages/demo'; gateway.mkdir()
        (mini / 'utils/demo-sessions.js').write_text('module.exports = ' + json.dumps(fixture['sessions'], ensure_ascii=False), encoding='utf-8')
        (gateway / 'index.json').write_text('{"navigationBarTitleText":"独立演示·合成身份"}', encoding='utf-8')
        (gateway / 'index.wxml').write_text('''<view class="demo">
  <view class="demo-title">独立演示环境</view>
  <text class="demo-hint">使用合成身份与数据体验。模拟支付不扣款。</text>
  <button class="demo-primary" bindtap="guest">匿名浏览</button>
  <text class="demo-hint">可查看景点、导览、讲解和社区。</text>
  <button bindtap="choose" data-index="0">演示游客A</button>
  <text class="demo-hint">体验下单、写游记或收藏。</text>
  <button bindtap="choose" data-index="1">演示游客B</button>
  <text class="demo-hint">切换身份，查看另一位游客自己的记录。</text>
</view>
''', encoding='utf-8')
        (gateway / 'index.wxss').write_text('''
.demo{padding:48rpx;line-height:1.6}
.demo-title{font-size:36rpx;font-weight:600}
.demo .demo-hint{display:block;color:#4f674d;font-size:24rpx;margin:12rpx 0 26rpx}
.demo button{margin:0;font-size:28rpx;line-height:2.8;background:#edf1e5;color:#2b6045}
.demo .demo-primary{background:#2b6045;color:#fffef9}
''', encoding='utf-8')
        (gateway / 'index.js').write_text('''const session = require('../../utils/session')
const sessions = require('../../utils/demo-sessions')
Page({
  guest() { session.clear(); wx.switchTab({ url: '/pages/index/index' }) },
  choose(event) {
    const identity = sessions[Number(event.currentTarget.dataset.index)]
    if (!identity) return
    session.save(identity)
    wx.switchTab({ url: '/pages/index/index' })
  }
})
''', encoding='utf-8')
        # Explicit demo auth page: no wx.login patch, no upstream fake response.
        auth = mini / 'pages/auth'
        (auth / 'index.wxml').write_text('''<view class="login-page demo-login">
  <view class="login-title">演示登录</view>
  <view id="demo-login-purpose" class="login-intro">{{loginPurpose}}</view>
  <view class="login-card">
    <view class="login-card-title">选择演示游客</view>
    <view class="login-hint">使用合成身份体验。模拟支付不扣款。</view>
    <button class="primary" data-index="0" bindtap="choose">演示游客A</button>
    <view class="login-hint">用于下单、写游记等常用操作。</view>
    <button class="cancel" data-index="1" bindtap="choose">演示游客B</button>
    <view class="login-hint">切换身份，查看另一位游客自己的记录。</view>
    <button id="demo-login-cancel" class="cancel" bindtap="cancel">返回浏览</button>
  </view>
</view>
''', encoding='utf-8')
        with (auth / 'index.wxss').open('a', encoding='utf-8') as style:
            style.write('\n.demo-login .login-intro,.demo-login .login-hint,.demo-login .cancel{color:#4f674d}\n')
        (auth / 'index.js').write_text('''const session = require('../../utils/session')
const sessions = require('../../utils/demo-sessions')
const flow = require('../../utils/login-flow')
const purpose = require('../../utils/login-purpose')
Page({
  data: { loginPurpose: purpose.forTarget() },
  onLoad(options = {}) {
    this._target = flow.safeReturn(options.returnTo)
    this.setData({ loginPurpose: purpose.forTarget(this._target) })
  },
  choose(event) {
    const identity = sessions[Number(event.currentTarget.dataset.index)]
    if (!identity) return
    session.save(identity)
    flow.finish(this._target)
  },
  cancel() { flow.cancel() }
})
''', encoding='utf-8')
        return mini

    def clone_clients(self, fixture):
        mini = self.clone_miniprogram(fixture)
        admin = self.private / 'admin'
        shutil.copytree(ROOT / 'admin', admin, ignore=shutil.ignore_patterns('node_modules', 'dist'))
        # Only this explicit dependency junction is allowed; data/media paths are plain.
        linkenv = os.environ.copy()
        linkenv.update(DEMO_DEP_LINK=str(admin / 'node_modules'), DEMO_DEP_TARGET=str(ROOT / 'admin/node_modules'))
        link = subprocess.run(['powershell.exe','-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop'; New-Item -ItemType Junction -Path $env:DEMO_DEP_LINK -Target $env:DEMO_DEP_TARGET | Out-Null"], env=linkenv, capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
        bundle.require(link.returncode == 0, '演示前端依赖连接失败')
        for file in (admin / 'src').rglob('*'):
            if file.suffix not in ('.js','.vue','.css'):
                continue
            text = file.read_text(encoding='utf-8').replace('fujian.admin.token','tourism.demo.admin.' + self.run_id)
            if file.name == 'App.vue':
                text = text.replace('欢迎回到山海闽行','独立演示 · 山海闽行').replace(' 本地开发',' 独立演示').replace('文旅管理工作台','合成数据演示工作台')
                guide_start = text.index('function showGuide()')
                guide_end = text.index('\n', guide_start)
                text = text[:guide_start] + 'function showGuide() { ElMessage.info(' + json.dumps('独立演示：开发者工具只导入 ' + str(mini) + '；后端127.0.0.1:18095。合成身份，不是真实微信登录。', ensure_ascii=False) + ') }' + text[guide_end:]
            file.write_text(text, encoding='utf-8')
        vite = admin / 'vite.config.js'; vite.write_text(vite.read_text(encoding='utf-8').replace('plugins: [vue()],','plugins: [vue()], cacheDir: ' + json.dumps(str(self.private / 'vite-cache')) + ','), encoding='utf-8')
        index = admin / 'index.html'; index.write_text(index.read_text(encoding='utf-8').replace('<title>','<title>独立演示 · '), encoding='utf-8')

    def stop(self):
        errors = []
        for child in [self.admin, self.backend]:
            if child and child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=25)
                except subprocess.TimeoutExpired:
                    errors.append('服务未及时停止')
        if self.mysql and self.mysql.poll() is None and not self.verified:
            errors.append('数据库归属未确认；仅由本轮Job退出回收，不发送关闭命令')
        if self.mysql and self.mysql.poll() is None and self.verified:
            try:
                identify_mysql(self.profile['dbPort'], self.data, self.mysql.pid)
                done = subprocess.run([str(MYSQL / 'bin/mysqladmin.exe')] + self.db.options + ['shutdown'], env=self.db.env, capture_output=True, timeout=30, creationflags=subprocess.CREATE_NO_WINDOW)
                bundle.require(done.returncode == 0, 'MySQL正常关闭失败')
                self.mysql.wait(timeout=30)
            except Exception:
                errors.append('数据库正常关闭未确认；Job在进程退出时回收本轮子进程')
        for stream in self.streams:
            stream.close()
        if self.private.exists():
            self.public.update(stoppedAt=dt.datetime.now().astimezone().isoformat(), cleanupErrors=errors)
            self.save('stopped' if not errors else 'cleanup-incomplete')


def stop_current():
    active = BASE / 'active.json'
    if not active.exists():
        print('没有已登记的独立演示。'); return
    value = bundle.read_json(bundle.plain_path(active))
    run = value.get('runId', '')
    bundle.require(isinstance(run, str) and run and all(c.isalnum() or c in '+-' for c in run), '演示登记无效')
    directory = bundle.plain_path(BASE / run)
    bundle.require(directory.parent == bundle.plain_path(BASE), '演示登记目录越界')
    state = bundle.read_json(directory / 'status.json')
    if state['status'] in ('stopped','abandoned'):
        wait_unlock()
        print('独立演示已停止，旧数据仍保留。'); return
    # A closed/crashed runner cannot consume STOP. Reclaim only its record when
    # the exclusive lock AND every recorded endpoint are free. Never kill PIDs.
    if lock_free():
        for port in [API_PORT, ADMIN_PORT, state.get('dbPort')]:
            if port:
                port_free(port)
        state.update(status='abandoned', cleanupErrors=['runner已退出；Job回收后端口空闲，未声明正常停机'])
        atomic(directory / 'status.json', state)
        print('上轮窗口已退出，端口空闲；保留旧现场，新一轮将另建目录。'); return
    atomic(directory / 'STOP.json', dict(runId=run))
    for _ in range(180):
        state = bundle.read_json(directory / 'status.json')
        if state['status'] in ('stopped','cleanup-incomplete'):
            bundle.require(state['status'] == 'stopped', '演示清理未完成，请保留私有日志')
            wait_unlock()
            print('独立演示已停止，旧数据仍保留。'); return
        time.sleep(.5)
    raise RuntimeError('停止请求未得到确认；没有终止其他进程')


def lock_free():
    with bundle.plain_path(BASE / 'runner.lock').open('a+b') as lock:
        lock.seek(0)
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            return False
        msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)
        return True


def wait_unlock():
    for _ in range(60):
        if lock_free():
            return
        time.sleep(.25)
    raise RuntimeError('旧演示仍持有运行锁，未启动新实例')


def serve(browser=True, catalog=False):
    global JOB
    BASE.mkdir(parents=True, exist_ok=True)
    bundle.plain_path(BASE)
    with bundle.plain_path(BASE / 'runner.lock').open('a+b') as lock:
        lock.seek(0)
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            raise RuntimeError('已有独立演示运行；请先停止，或使用 reset') from None
        JOB = job_guard()
        demo = Demo(catalog=catalog)
        try:
            demo.start()
            atomic(BASE / 'active.json', dict(runId=demo.run_id))
            print('独立演示已启动：http://127.0.0.1:15179/', flush=True)
            print('凭证仅在 ' + str(demo.private / 'credentials-private.json'), flush=True)
            print('小程序副本：' + str(demo.private / 'miniprogram'), flush=True)
            print('保持此窗口；Ctrl+C 或停止演示命令可正常停机。', flush=True)
            if browser:
                webbrowser.open('http://127.0.0.1:15179/')
            while not (demo.private / 'STOP.json').exists():
                bundle.require(all(child.poll() is None for child in [demo.mysql,demo.backend,demo.admin]), '演示服务异常退出')
                time.sleep(.5)
        finally:
            demo.stop()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['serve','stop','reset'])
    parser.add_argument('--no-browser', action='store_true')
    parser.add_argument('--catalog', action='store_true', help='在新独立演示库载入20景点、5酒店及合成房型资料包')
    args = parser.parse_args()
    try:
        if args.command in ('stop','reset'):
            stop_current()
        if args.command in ('serve','reset'):
            serve(not args.no_browser, catalog=args.catalog)
    except KeyboardInterrupt:
        print('独立演示已结束。')
    except Exception as error:
        # Do not print driver diagnostics, environment or exception SQL.
        print('独立演示失败：' + (str(error) if isinstance(error, RuntimeError) else type(error).__name__), file=sys.stderr)
        sys.exit(1)
