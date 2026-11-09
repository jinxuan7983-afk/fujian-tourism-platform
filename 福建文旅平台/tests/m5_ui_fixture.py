"""为当前m5_isolated.py实例准备后台驳回/下架与日志翻页数据；不访问主库。"""
import json
from pathlib import Path
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
config = json.loads((ROOT / '.local/m5-verification.json').read_text(encoding='utf-8'))
if config.get('backendPort') != 18085 or config.get('schema') != 'm5_ui' or 'm5-isolated-' not in config.get('runtime', ''):
    raise SystemExit('需要先运行M5隔离验收环境')


def api(route, method='GET', body=None, token=None):
    request = urllib.request.Request('http://127.0.0.1:18085/api/v1' + route, method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={'Content-Type': 'application/json', **({'Authorization': 'Bearer ' + token} if token else {})})
    with urllib.request.urlopen(request, timeout=15) as response:
        return json.loads(response.read())['data']


if __name__ == '__main__':
    path = ROOT / '.local/m5-ui-actions.json'
    if path.exists() and json.loads(path.read_text()).get('runtime') == config['runtime']:
        print('当前隔离实例的界面夹具已准备，未重复创建')
        raise SystemExit(0)
    admin = api('/admin/auth/login', 'POST', dict(username=config['adminUser'], password=config['adminPassword']))['token']
    try:
        notes = []
        for suffix in ['驳回与重提', '通过与下架']:
            note = api('/me/notes', 'POST', dict(title='隔离验收·' + suffix, content='这篇游记仅用于独立隔离实例的后台界面验收，用来核对审核原因、版本、状态与下架处理。', scenicId=config['spotId'], imageAssetIds=[]), config['userToken'])
            note = api('/me/notes/' + note['id'] + '/submit', 'POST', dict(version=note['version']), config['userToken'])
            notes.append(note['id'])
        for index in range(12):
            api('/admin/tags', 'POST', dict(name='隔离审计项' + str(index), status='ENABLED'), admin)
        path.write_text(json.dumps(dict(runtime=config['runtime'], notes=notes)), encoding='utf-8')
        print('已准备两篇待审游记及日志翻页数据，主库未连接')
    finally:
        api('/admin/auth/logout', 'POST', token=admin)
