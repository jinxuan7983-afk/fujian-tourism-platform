"""T37隔离库会话失效注入与业务结果复算，拒绝主实例。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess

ROOT=Path(__file__).resolve().parents[1]
CONFIG=json.loads((ROOT/'.local/t37-runtime.json').read_text(encoding='utf-8'))
if CONFIG['schema']!='t37_e2e' or CONFIG['dbPort'] in [3306,3307]:raise RuntimeError('拒绝非T37独立实例')

def sql(statement):
    env=os.environ.copy();env['MYSQL_PWD']=CONFIG['dbPassword']
    result=subprocess.run(['D:/Program Files/MySQL/MySQL Server 26.7/bin/mysql.exe','--no-defaults','--protocol=TCP','-h127.0.0.1','-P'+str(CONFIG['dbPort']),'-uroot','--default-character-set=utf8mb4','--batch','--raw','--skip-column-names','t37_e2e'],input=statement,encoding='utf-8',capture_output=True,env=env,creationflags=subprocess.CREATE_NO_WINDOW,timeout=20)
    if result.returncode:raise RuntimeError('隔离SQL失败；未输出SQL与凭证')
    return result.stdout.strip()

def verify():
    checks=[]
    for name,statement,expected in [
        ('两张演示订单均已取消',"SELECT COUNT(*) FROM booking_order WHERE status='CANCELLED'",'2'),
        ('门票取消归还全部占用与已售',"SELECT SUM(held_count)+SUM(sold_count) FROM ticket_inventory",'0'),
        ('住宿取消归还两个日期全部占用与已售',"SELECT SUM(held_count)+SUM(sold_count) FROM room_inventory",'0'),
        ('订单三条日期明细全部释放',"SELECT COUNT(*) FROM order_inventory WHERE state='RELEASED'",'3'),
        ('曾确认一张门票的演示金额为1200分',"SELECT COALESCE(SUM(amount_cents),0) FROM booking_order WHERE confirmed_at IS NOT NULL",'1200'),
        ('当前有效演示金额为零',"SELECT COALESCE(SUM(amount_cents),0) FROM booking_order WHERE status IN ('CONFIRMED','COMPLETED')",'0'),
    ]:
        actual=sql(statement);checks.append(dict(name=name,passed=actual==expected,expected=expected,actual=actual))
    report=dict(scope='isolated t37_e2e only',checks=checks)
    target=ROOT/'验收记录'/('T37_隔离库业务复算_'+CONFIG['stamp']+'.json')
    target.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(dict(passed=sum(c['passed'] for c in checks),total=len(checks)),ensure_ascii=False))
    if not all(c['passed'] for c in checks):raise RuntimeError('业务复算失败')

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('action',choices=['expire-user-a','verify']);args=parser.parse_args()
    if args.action=='expire-user-a':
        token_hash=hashlib.sha256(CONFIG['sessions'][0]['token'].encode()).hexdigest()
        sql("UPDATE auth_session SET expires_at=DATE_SUB(NOW(),INTERVAL 1 MINUTE) WHERE token_hash='"+token_hash+"' AND subject_type='USER'")
        print('仅隔离游客A会话已过期；不修改客户端时钟或主库。')
    else:verify()
