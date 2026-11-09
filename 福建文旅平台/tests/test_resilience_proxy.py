"""回归已观察到的验收代理缺陷；上游是本机HTTP测试桩，不是业务验收。"""
import http.client
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import json
from pathlib import Path
import threading
import types
import unittest
import uuid
import resilience_runtime as runtime

class Upstream(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_GET(self):self.reply()
    def do_POST(self):
        self.rfile.read(int(self.headers.get('Content-Length','0')));self.reply()
    def reply(self):
        status,value=self.server.responses.pop(0);data=json.dumps(value).encode()
        self.send_response(status);self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)

class ProxyRegression(unittest.TestCase):
    def setUp(self):
        self.upstream=ThreadingHTTPServer(('127.0.0.1',0),Upstream);self.upstream.responses=[]
        self.proxy=ThreadingHTTPServer(('127.0.0.1',0),runtime.Handler)
        self.threads=[]
        for server in [self.upstream,self.proxy]:
            thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start();self.threads.append(thread)
        runtime.demo.API_PORT=self.upstream.server_port;runtime.LOSS_PORT=self.proxy.server_port
        runtime.PRIVATE=runtime.ROOT/'.local'/('proxy-regression-'+uuid.uuid4().hex);runtime.PRIVATE.mkdir()
        runtime.FIRST_ORDER=None;runtime.STALE_LIST_USED=False;runtime.LONG_SPOT='3';runtime.LONG_ASSET='3'
        runtime.INSTANCE=types.SimpleNamespace(db=types.SimpleNamespace(sql=lambda _: '1\tTfixture\t2\t2400'))
        self.events=[];runtime.event=lambda kind,**fields:self.events.append(dict(kind=kind,**fields))
        self.control=dict(allowOrderRetry=True,audioListMode='live')
        runtime.controls=lambda:self.control
    def tearDown(self):
        for server in [self.proxy,self.upstream]:server.shutdown();server.server_close()
        for thread in self.threads:thread.join(timeout=2)
    def request(self,path,method='GET',body=None):
        connection=http.client.HTTPConnection('127.0.0.1',self.proxy.server_port,timeout=3)
        try:
            connection.request(method,path,None if body is None else json.dumps(body),{'Content-Type':'application/json'})
            response=connection.getresponse();return response.status,json.loads(response.read())
        finally:connection.close()
    def order_body(self):return dict(clientRequestId=str(uuid.uuid4()),quantity=2,expectedAmountCents=2400)
    def test_retry_null_error_data_keeps_http409(self):
        runtime.FIRST_ORDER={'already':'submitted'}
        self.upstream.responses.append((409,dict(code='IDEMPOTENCY_CONFLICT',data=None)))
        status,body=self.request('/api/v1/orders','POST',self.order_body())
        self.assertEqual((status,body['code']),(409,'IDEMPOTENCY_CONFLICT'))
        self.assertFalse(any(e['kind']=='committedOrderResponseDiscarded' for e in self.events))
    def test_failure_list_not_saved_and_count_zero(self):
        self.upstream.responses.append((401,dict(code='UNAUTHENTICATED',data=None)))
        self.assertEqual(self.request('/api/v1/spots/3/audios')[0],401)
        self.assertFalse((runtime.PRIVATE/'first-audio-list-private.json').exists())
        self.assertEqual(self.events[-1]['listCount'],0)
    def test_stale_data_retains_live_envelope(self):
        old=dict(code='OK',serverTime='2026-10-23T14:00:00+08:00',requestId='old',data=[dict(id='2',url='/api/v1/media/3?exp=123&signature=test')])
        runtime.demo.atomic(runtime.PRIVATE/'first-audio-list-private.json',old)
        self.control['audioListMode']='stale_once'
        live=dict(code='OK',serverTime='2026-10-23T14:20:00+08:00',requestId='live',data=[dict(id='2',url='/api/v1/media/3?exp=999&signature=new')])
        self.upstream.responses.append((200,live))
        status,body=self.request('/api/v1/spots/3/audios')
        self.assertEqual(status,200);self.assertEqual(body['serverTime'],live['serverTime']);self.assertEqual(body['requestId'],'live')
        self.assertTrue(body['data'][0]['url'].startswith(old['data'][0]['url']+'&cacheProbe='))
    def test_success_discards_only_validated_commit(self):
        self.upstream.responses.append((201,dict(code='OK',data=dict(orderNo='Tfixture'))))
        with self.assertRaises((http.client.RemoteDisconnected,ConnectionResetError)):
            self.request('/api/v1/orders','POST',self.order_body())
        self.assertEqual(self.events[-1]['kind'],'committedOrderResponseDiscarded')
        self.assertEqual(self.events[-1]['downstreamResponseBytes'],0)

if __name__=='__main__':unittest.main()
