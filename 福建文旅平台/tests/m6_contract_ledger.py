"""把T36实际成功的逐项矩阵整理成可读台账，不从源码推断测试通过。"""
import argparse
import collections
import datetime as dt
import hashlib
import json
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
AXES=[('registration','路由'),('normal','正常/DTO'),('validation','参数'),('authentication','认证'),('role','角色'),('ownership','归属')]


def task(ident):
    number=int(ident[1:])
    if ident.startswith('C'):return 'T11/T28/T29'
    if ident.startswith('U'):
        if number<=4:return 'T09'
        if number<=7:return 'T12/T13'
        if number<=11:return 'T14'
        if number==12 or number==13:return 'T27'
        if number==14:return 'T28'
        if number<=16 or number in (19,42):return 'T23/T24'
        if number<=18:return 'T16/T17'
        if number<=24:return 'T18–T22/T25'
        if number<=32:return 'T29'
        if number<=37:return 'T30/T31'
        if number<=39:return 'T32'
        return 'T34' if number==40 else 'T33'
    if number<=4:return 'T08'
    if number<=15:return 'T12/T13'
    if number<=18:return 'T28'
    if number<=23:return 'T16/T17'
    if number<=33:return 'T23/T24'
    if number<=37:return 'T21/T25'
    if number<=40:return 'T10'
    if number<=50:return 'T14'
    if number<=57:return 'T29/T30'
    return 'T35'


def main(matrix_name):
    source=(ROOT/'验收记录'/matrix_name).resolve()
    if source.parent!=(ROOT/'验收记录').resolve() or not source.name.startswith('M6_T36_接口矩阵_'):
        raise RuntimeError('只接受验收目录中明确命名的T36矩阵')
    data=json.loads(source.read_text(encoding='utf-8'))
    count=data['endpoints']
    assert data['complete'] and len(data['items'])==count and data['failedChecks']==0
    assert len({r['id'] for r in data['items']})==count
    totals=collections.Counter(c['result'] for r in data['items'] for c in r['checks'])
    requests=sum(len(c.get('requests',[])) for r in data['items'] for c in r['checks'])
    design=ROOT.parent/'开发文档/05_接口设计文档.md'
    assert data['designSha256']==hashlib.sha256(design.read_bytes()).hexdigest(), '设计已变化，需重新执行矩阵'
    date=dt.datetime.fromisoformat(data['at']).date().isoformat()
    lines=[f'# T36 全{count}接口契约与权限验收台账','',
        f'{date}，由 Spring MockMvc 调用实际控制器、认证拦截器和隔离 MySQL。微信交换和腾讯路线使用本机替身。','',
        f'证据：[{source.name}]({source.name})；SHA256：`{hashlib.sha256(source.read_bytes()).hexdigest()}`。设计SHA256：`{data["designSha256"]}`。','',
        f'{count}/{count} 个接口均登记。共发出 {requests} 次请求，{totals["PASS"]} 项检查通过，{totals["N/A"]} 项不适用，零失败。','',
        '认证项包括适用接口的未登录、伪造、过期、撤销、停用及错误参数组合；角色项区分管理员、普通用户、匿名与媒体签名。参数项至少一条代表性失败路径，不是全部输入组合的穷举。归属项覆盖订单、草稿、评论、文件及会话派生列表；公开资源和管理员共享工作区写明不适用原因。','',
        '| 编号 | 方法与路径 | 实现任务 | 路由 | 正常/DTO | 参数 | 认证 | 角色 | 归属 |','| --- | --- | --- | --- | --- | --- | --- | --- | --- |']
    for row in data['items']:
        cells=[]
        for axis,_ in AXES:
            checks=[c for c in row['checks'] if c['axis']==axis]
            assert checks
            assert all(c['result'] in ('PASS','N/A') for c in checks)
            passed=[c for c in checks if c['result']=='PASS']
            if passed:cells.append('通过（'+str(sum(len(c.get('requests',[])) for c in passed))+'请求）' if axis!='registration' else '通过')
            else:
                reasons='；'.join(c['reason'] for c in checks)
                assert reasons.strip()
                cells.append('不适用：'+reasons.replace('|','\\|'))
        lines.append('| '+row['id']+' | `'+row['method']+' '+row['path']+'` | '+task(row['id'])+' | '+' | '.join(cells)+' |')
    lines+=['','正常项会验证HTTP状态、JSON响应包装、关键DTO类型/业务状态；媒体流核对实际字节与206，不套JSON。订单首次创建201及幂等重放200、退出重放、改密撤销、未发布资源404、点赞收藏归属隔离也有实际请求。每条请求的期望/实际HTTP及场景详见JSON；不保存Token、微信code、联系人或签名查询串。','']
    target=source.with_name(source.name.replace('接口矩阵_', '接口验收台账_', 1)).with_suffix('.md')
    target.write_text('\n'.join(lines),encoding='utf-8')
    print(json.dumps(dict(endpoints=count,requests=requests,checks=dict(totals),ledger=target.name),ensure_ascii=False))


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--matrix',required=True);args=parser.parse_args();main(args.matrix)
