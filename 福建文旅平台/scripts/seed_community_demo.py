"""Load the community demo into the running local project through its APIs."""
import hashlib
import json
import msvcrt
import os
from pathlib import Path
import re
import secrets
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

from backup_bundle import Database, read_json, require
from demo_catalog import DIRECTORY, load as load_catalog, photo_credit


ROOT = Path(__file__).resolve().parents[1]
LOCAL = ROOT / '.local'
FIXTURE = ROOT / 'scripts/fixtures/community_demo_notes.json'
KEY = re.compile(r'[a-z][a-z0-9-]{0,40}')


def text(value):
    return "CONVERT(UNHEX('" + value.encode('utf-8').hex() + "') USING utf8mb4)"


def api_client(port):
    origin = f'http://127.0.0.1:{port}'
    direct = build_opener(ProxyHandler({}))

    def call(path, method='GET', data=None, token=None, content_type='application/json'):
        headers = {'Content-Type': content_type}
        if token:
            headers['Authorization'] = 'Bearer ' + token
        if data is not None and not isinstance(data, bytes):
            data = json.dumps(data, ensure_ascii=False).encode('utf-8')
        try:
            with direct.open(Request(origin + '/api/v1' + path, data, headers, method=method), timeout=20) as response:
                payload = json.load(response)
        except HTTPError as error:
            try:
                code = json.load(error).get('code')
            except (ValueError, AttributeError):
                code = None
            raise RuntimeError(f'{method} {path.split("?")[0]} 返回 {error.code} {code or ""}') from None
        require(payload.get('code') == 'OK', f'{method} {path.split("?")[0]} 返回业务错误')
        return payload['data']

    def verify_picture(url, digest):
        require(isinstance(url, str), '游记没有返回同源图片')
        path = url.removeprefix(origin) if url.startswith(origin + '/') else url
        require(re.fullmatch(r'/api/v1/media/[1-9]\d*\?[^#\r\n]+', path), '游记没有返回同源图片')
        with direct.open(origin + path, timeout=20) as response:
            require(response.headers.get_content_type().startswith('image/'), '游记图片响应类型异常')
            require(hashlib.sha256(response.read(5 * 1024 * 1024 + 1)).hexdigest() == digest, '游记公开照片摘要不一致，请确认后端已更新')

    return call, verify_picture


def load_fixture():
    source = read_json(FIXTURE)
    authors = {row['key']: row['nickname'] for row in source['authors']}
    require(len(authors) == len(source['authors']) and all(KEY.fullmatch(key) and 1 <= len(name) <= 32 and name == name.strip()
            for key, name in authors.items()), '演示作者配置无效')
    notes = source['notes']
    require(len({row['key'] for row in notes}) == len({row['title'] for row in notes}) == len(notes), '游记编号或标题重复')
    for note in notes:
        require(KEY.fullmatch(note['key']) and note['author'] in authors and 1 <= len(note['title']) <= 60
                and 20 <= len(note['content']) <= 3000 and re.fullmatch(r'[0-9a-f]{64}', note['publicPhotoSha256']),
                '演示游记配置无效')
        require(len({(c['author'], c['content']) for c in note['comments']}) == len(note['comments'])
                and all(c['author'] in authors and c['author'] != note['author'] and 1 <= len(c['content']) <= 500
                        for c in note['comments']), '演示评论配置无效')
    return authors, notes


def published_spots(api, wanted):
    names = {}
    page = 1
    while True:
        batch = api(f'/spots?page={page}&size=50')
        for spot in batch['items']:
            if spot['name'] in wanted:
                require(spot['name'] not in names, f'已发布景点重名 {spot["name"]}')
                names[spot['name']] = spot['id']
        if page * 50 >= batch['total']:
            return names
        page += 1


def refresh_legacy_nicknames(db, authors):
    updates = [
        f'UPDATE app_user SET nickname={text(name)},updated_at=NOW(),version=version+1 '
        f'WHERE openid={text("community_demo_v1_" + key)} AND BINARY nickname={text(name + "（演示）")};'
        for key, name in authors.items()
    ]
    db.sql('START TRANSACTION; ' + ' '.join(updates) + ' COMMIT;')


def create_sessions(db, authors, sessions):
    refresh_legacy_nicknames(db, authors)
    for key, nickname in authors.items():
        openid = text('community_demo_v1_' + key)
        db.sql('INSERT INTO app_user(openid,nickname,created_at,updated_at) VALUES '
               f'({openid},{text(nickname)},NOW(),NOW()) ON DUPLICATE KEY UPDATE openid=openid')
        user_id = db.sql(f"SELECT id FROM app_user WHERE openid={openid} AND status='ENABLED'")
        require(user_id.isdecimal(), f'演示用户 {key} 已停用')
        token = secrets.token_urlsafe(32)
        digest = hashlib.sha256(token.encode()).hexdigest()
        sessions[key] = (user_id, token, digest)
        db.sql("SET time_zone='+08:00'; INSERT INTO auth_session(token_hash,subject_type,user_id,expires_at,created_at,updated_at) "
               f"VALUES ('{digest}','USER',{user_id},DATE_ADD(NOW(),INTERVAL 30 MINUTE),NOW(),NOW())")


def upload_photo(db, api, owner, photo):
    user_id, token, _ = owner
    saved = db.sql(f"SELECT id FROM file_asset WHERE owner_user_id={user_id} AND purpose='NOTE_IMAGE' "
                   f"AND sha256='{photo['sha256']}' AND status IN ('ACTIVE','TEMP') ORDER BY id LIMIT 1")
    if saved:
        return saved
    file = DIRECTORY / photo['file']
    boundary = 'community-demo-' + secrets.token_hex(16)
    mime = 'image/png' if file.suffix == '.png' else 'image/jpeg'
    headers = (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{file.name}"\r\n'
               f'Content-Type: {mime}\r\n\r\n').encode()
    form = headers + file.read_bytes() + f'\r\n--{boundary}--\r\n'.encode()
    return api('/assets?purpose=NOTE_IMAGE', 'POST', form, token, f'multipart/form-data; boundary={boundary}')['id']


def seed_note(db, api, draft, owner, scenic_id, photo, admin):
    user_id, token, _ = owner
    title = draft['title']
    content = draft['content'].strip() + photo_credit(photo)
    candidates = db.sql(f'SELECT id,status FROM travel_note WHERE user_id={user_id} AND BINARY title={text(title)}').splitlines()
    require(len(candidates) <= 1, f'演示作者存在重名游记 {title}')
    if candidates:
        note_id, status = candidates[0].split('\t')
        require(status in ('DRAFT', 'PENDING', 'PUBLISHED'), f'已有演示游记处于人工处理状态 {title}')
        note = api('/me/notes/' + note_id, token=token)
        require(note['content'] == content and note['scenicId'] == scenic_id and len(note['imageAssetIds']) == 1,
                f'已有演示游记内容发生变化 {title}')
    else:
        asset = upload_photo(db, api, owner, photo)
        note = api('/me/notes', 'POST', dict(title=title, content=content, scenicId=scenic_id, imageAssetIds=[asset]), token)
        note_id, status = note['id'], note['status']
    if status == 'DRAFT':
        note = api(f'/me/notes/{note_id}/submit', 'POST', {'version': note['version']}, token)
        status = note['status']
    if status == 'PENDING':
        api(f'/admin/notes/{note_id}/review', 'POST', {'version': note['version'], 'decision': 'APPROVE'}, admin)
    return note_id


def seed_comment(db, api, note_id, comment, owner, admin):
    user_id, token, _ = owner
    value = comment['content'].strip()
    candidates = db.sql(f'SELECT id,status,version FROM note_comment WHERE note_id={int(note_id)} AND user_id={user_id} '
                        f'AND BINARY content={text(value)}').splitlines()
    require(len(candidates) <= 1, '有重复的演示评论，需核对现有记录')
    if candidates:
        comment_id, status, version = candidates[0].split('\t')
        require(status in ('PUBLISHED', 'PENDING'), '已有演示评论处于人工处理状态')
    else:
        result = api(f'/notes/{note_id}/comments', 'POST', {'content': value}, token)
        comment_id, status, version = result['id'], result['status'], result['version']
    if status == 'PENDING':
        api(f'/admin/comments/{comment_id}/review', 'POST', {'version': int(version), 'decision': 'APPROVE'}, admin)
    return comment_id


def run():
    authors, notes = load_fixture()
    catalog = load_catalog()
    photos = {spot['name']: catalog['photos'].get(spot['slug']) for spot in catalog['spots']}
    runtime = read_json(LOCAL / 'runtime.json')
    port = read_json(LOCAL / 'project-processes.json')['backend']['port']
    require(runtime['dbPort'] == 3307 and port in (8081, 18081), '仅可导入当前本机的福建文旅平台')
    db = Database({**runtime, 'schema': 'fujian_tourism', 'dbUser': 'fujian_app'})
    db.identity()
    api, verify_picture = api_client(port)
    names = published_spots(api, {note['scenicName'] for note in notes})
    require(all(photos.get(note['scenicName']) and note['scenicName'] in names for note in notes), '演示游记需要已发布景点和有授权记录的实景照片')
    admin = api('/admin/auth/login', 'POST', dict(username=os.environ.get('TEST_ADMIN_USER', runtime['adminUser']),
                password=os.environ.get('TEST_ADMIN_PASSWORD', runtime['adminPassword'])))['token']
    sessions, records = {}, []
    try:
        create_sessions(db, authors, sessions)
        for user_id, token, _ in sessions.values():
            require(api('/me', token=token)['id'] == user_id, '后端与本机演示账号身份不匹配')
        for i, draft in enumerate(notes):
            name = draft['scenicName']
            photo = photos[name]
            note_id = seed_note(db, api, draft, sessions[draft['author']], names[name], photo, admin)
            comments = [seed_comment(db, api, note_id, c, sessions[c['author']], admin) for c in draft['comments']]
            readers = [value for key, value in sessions.items() if key != draft['author']][:1 + i % 3]
            for _, token, _ in readers:
                api(f'/notes/{note_id}/like', 'PUT', {'liked': True}, token)
            public = api('/notes/' + note_id)
            exposed = api(f'/notes/{note_id}/comments?page=1&size=50')
            require(public['scenicId'] == names[name] and set(comments).issubset(c['id'] for c in exposed['items'])
                    and len(public['imageUrls']) == 1, '公开游记、景点关联或评论展示核验失败')
            verify_picture(public['imageUrls'][0], draft['publicPhotoSha256'])
            records.append(dict(id=note_id, title=public['title'], scenic=name, comments=len(comments)))
    finally:
        try:
            if sessions:
                hashes = ','.join("'" + row[2] + "'" for row in sessions.values())
                db.sql("SET time_zone='+08:00'; UPDATE auth_session SET revoked_at=NOW(),updated_at=NOW() "
                       f"WHERE subject_type='USER' AND revoked_at IS NULL AND token_hash IN ({hashes})")
        finally:
            api('/admin/auth/logout', 'POST', token=admin)
    print(json.dumps(dict(authors=len(authors), notes=records, commentCount=sum(row['comments'] for row in records)), ensure_ascii=False))


if __name__ == '__main__':
    with (LOCAL / 'community-demo.lock').open('a+b') as lock:
        if lock.tell() == 0:
            lock.write(b'\0')
            lock.flush()
        lock.seek(0)
        msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        run()
