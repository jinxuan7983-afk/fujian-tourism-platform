"""M1资讯活动HTTP联调及可复用演示数据；文案、封面均明确标注为虚拟占位。"""
import datetime as dt
import json
import urllib.request
import uuid
from html import unescape
from pathlib import Path
import re
from password_smoke import ROOT, CONFIG, BASE, request
from catalog_smoke import png, multipart


def main():
    checks = []
    token = None
    def check(name, condition):
        checks.append({"name": name, "pass": bool(condition)})
        if not condition:
            raise AssertionError(name)
    def call(method, path, body=None, admin=False, expected=200):
        code, result = request(method, path, body, token if admin else None)
        check(f"{method} {path.split('?')[0]} → {expected}", code == expected)
        return result.get('data')
    def media_status(url, expected):
        try:
            result = urllib.request.urlopen('http://127.0.0.1:8081' + url, timeout=10)
            code = result.status
        except urllib.error.HTTPError as error:
            code = error.code
        check(f"媒体引用访问 → {expected}", code == expected)
    def state(kind, item, status):
        return call('PATCH', f"/admin/{kind}/{item['id']}/status", {'version': item['version'], 'status': status, 'reason': '明确标注的M1虚拟内容状态验收'}, True)
    def upload():
        body, mime = multipart(png(), 'm1-generated-placeholder.png', 'image/png')
        req = urllib.request.Request(BASE + '/assets', data=body, headers={'Content-Type': mime, 'Authorization': 'Bearer ' + token}, method='POST')
        with urllib.request.urlopen(req, timeout=20) as response:
            check('原创山形占位封面上传成功', response.status == 201)
            return json.loads(response.read())['data']['id']
    try:
        token = call('POST', '/admin/auth/login', {'username': CONFIG['adminUser'], 'password': CONFIG['adminPassword']})['token']
        cache_path = ROOT / '.local/m1-content-demo.json'
        seed = json.loads(cache_path.read_text(encoding='utf-8')) if cache_path.exists() else None
        if seed:
            for kind in ('articles', 'activities'):
                for item in seed[kind]:
                    call('GET', f"/admin/{kind}/{item['id']}", admin=True)
        else:
            cover, body = upload(), upload()
            text = '<p>本内容为平台功能演示，<strong>并非真实资讯、活动公告或出行建议</strong>。</p><h2>看见福建的更多可能</h2><p>用于验证后台编辑发布、游客浏览、图片引用和状态维护。图片为程序生成的原创山形占位图，不是景点实拍。</p>' + f'<img data-asset-id="{body}" alt="原创山形占位图">'
            seed = {'createdAt': dt.datetime.now(dt.timezone.utc).isoformat(), 'coverAssetId': cover, 'bodyAssetId': body, 'articles': [], 'activities': []}
            for title, category in [('联调示例·福建文旅阅读', 'NEWS'), ('联调示例·山海旅行手记', 'GUIDE')]:
                item = call('POST', '/admin/articles', {'title': title, 'category': category, 'summary': '虚拟功能演示内容；图片为原创占位，不代表真实文旅信息。', 'coverAssetId': cover, 'content': text}, True, 201)
                item = state('articles', item, 'PUBLISHED'); seed['articles'].append({'id': item['id'], 'title': title})
            for title, start, end in [('联调示例·山海阅读日（虚拟活动）', '2026-11-20T09:00:00+08:00', '2026-11-20T17:00:00+08:00'), ('联调示例·城市漫步回顾（虚拟活动）', '2026-10-01T09:00:00+08:00', '2026-10-01T17:00:00+08:00')]:
                item = call('POST', '/admin/activities', {'title': title, 'city': '福州', 'location': '虚拟活动地点，不用于真实出行', 'startAt': start, 'endAt': end, 'coverAssetId': cover, 'content': text}, True, 201)
                item = state('activities', item, 'PUBLISHED'); seed['activities'].append({'id': item['id'], 'title': title})
            cache_path.write_text(json.dumps(seed, ensure_ascii=False, indent=2), encoding='utf-8')
        article = call('GET', '/articles/' + seed['articles'][0]['id'])
        check('公开正文保留永久文件编号并生成短期图片链接', 'data-asset-id=' in article['content'] and 'scope=PUBLIC_ARTICLE' in article['content'])
        check('公开详情不含管理员版本和状态', 'version' not in article and 'status' not in article)
        old = unescape(re.search(r'<img[^>]+src="([^"]+)"', article['content']).group(1))
        media_status(old, 200)
        probe = ROOT / '.local/m1-media-expiry-probe.json'
        if not probe.exists():
            probe.write_text(json.dumps({'articleId': article['id'], 'url': old, 'createdAt': dt.datetime.now(dt.timezone.utc).isoformat()}, ensure_ascii=False), encoding='utf-8')
        for kind in ('articles', 'activities'):
            public = call('GET', '/' + kind)
            check(kind + '列表返回分页契约', set(public) == {'items', 'total', 'page', 'size'})
            for item in seed[kind]:
                call('GET', '/' + kind + '/' + item['id'])
        check('结束活动保留详情', call('GET', '/activities/' + seed['activities'][1]['id'])['phase'] == 'ENDED')
        visitor, first, duplicate = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
        write = {'eventId': first, 'targetType': 'ARTICLE', 'targetId': article['id'], 'visitorKey': visitor, 'eventType': 'VIEW'}
        check('首次匿名浏览计数', call('POST', '/behaviors', write)['recorded'])
        check('同事件重放不计数', call('POST', '/behaviors', write)['recorded'] is False)
        write['eventId'] = duplicate
        check('同分钟新事件保留不计数回执', call('POST', '/behaviors', write)['recorded'] is False)
        updated = call('GET', '/articles/' + article['id'])
        check('详情只读且浏览次数来自事件', updated['viewCount'] == article['viewCount'] + 1)
        call('GET', '/admin/articles', expected=401)
        call('GET', '/activities?phase=UNKNOWN', expected=400)
        # 独立草稿演示发布与下架；不下架为日常演示保留的四条内容。
        transient = call('POST', '/admin/articles', {'title': '流程测试·虚拟资讯·' + uuid.uuid4().hex[:8], 'category': 'NEWS', 'summary': '明确标注的流程验收夹具', 'coverAssetId': seed['coverAssetId'], 'content': f'<p>虚拟发布下架验收</p><img data-asset-id="{seed["bodyAssetId"]}" src="https://invalid.example/old">'}, True, 201)
        call('GET', '/articles/' + transient['id'], expected=404)
        transient = state('articles', transient, 'PUBLISHED')
        shown = call('GET', '/articles/' + transient['id'])
        media_status(shown['coverUrl'], 200)
        stale = transient.copy()
        transient = state('articles', transient, 'HIDDEN')
        call('GET', '/articles/' + transient['id'], expected=404)
        media_status(shown['coverUrl'], 404)
        media_status(article['coverUrl'], 200)
        call('PATCH', '/admin/articles/' + transient['id'] + '/status', {'version': stale['version'], 'status': 'PUBLISHED'}, True, 409)
    finally:
        if token:
            request('POST', '/admin/auth/logout', token=token)
        stamp = dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
        path = ROOT / '验收记录' / ('资讯活动_HTTP_' + stamp + '.json')
        report = {'time': dt.datetime.now(dt.timezone.utc).isoformat(), 'passed': sum(row['pass'] for row in checks), 'total': len(checks), 'checks': checks, 'scope': 'T14真实HTTP与虚拟演示数据，不代表M1全部完成'}
        path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps({'passed': report['passed'], 'total': report['total'], 'report': str(path)}, ensure_ascii=False))


if __name__ == '__main__':
    main()
