"""TC31真实原生二次错误/离页释放的独立环境；不替换微信API或事件。

复用既有隔离初始化与停机保护。额外代理只在明确控制阶段读完真实上游
200音频后关闭下游TCP；客户端只能收到实际网络故障，不能收到假错误回调。
"""
import hashlib
import http.client
import json
from pathlib import Path
import sys
import time
from urllib.parse import parse_qs, urlsplit

import resilience_runtime as base

DRIVER = Path(__file__).resolve()
ORIGINAL_CLONE = base.clone


def control():
    path = base.PRIVATE / 'lifecycle-control.json'
    return base.bundle.read_json(path) if path.exists() else dict(mode='live')


class LifecycleHandler(base.Handler):
    def forward(self):
        path = urlsplit(self.path)
        mode = control()
        if (self.command != 'GET' or path.path != '/api/v1/media/' + str(base.LONG_ASSET)
                or mode.get('mode') != 'reset'):
            return super().forward()
        upstream = http.client.HTTPConnection('127.0.0.1', base.demo.API_PORT, timeout=30)
        try:
            upstream.request('GET', self.path, headers={'Connection': 'close'})
            response = upstream.getresponse()
            data = response.read()
            meta = dict(upstreamStatus=response.status, upstreamBytes=len(data),
                        signedPathSha256=hashlib.sha256(self.path.encode()).hexdigest(),
                        expiresAtEpoch=int(parse_qs(path.query).get('exp', ['0'])[0]),
                        requestAtEpoch=time.time(), phase=mode.get('phase'))
            if response.status != 200:
                base.event('faultPreconditionNotMet', **meta)
                return self.send_data(response, data)
            base.event('realAudioResponseHeldForReset', **meta)
            # Gives the official SDK time to attach passive native-event listeners.
            base.STOP.wait(min(5, max(0, float(mode.get('delaySeconds', 5)))))
            base.event('realAudioResponseReset', downstreamResponseBytes=0, **meta)
            self.close_connection = True
            base.reset_connection(self.connection)
        except (OSError, TimeoutError):
            base.event('lifecycleTransportClosed', path=path.path)
            self.close_connection = True
        finally:
            upstream.close()


def clone(instance, fixture, purpose, port, long_audio):
    value = ORIGINAL_CLONE(instance, fixture, purpose, port, long_audio)
    if purpose == 'TC31':
        page = Path(value['path']) / 'pages/verification-audio'
        (page / 'index.js').write_text("Page({leave(){wx.switchTab({url:'/pages/index/index'})}})", encoding='utf-8')
        (page / 'index.wxml').write_text(
            '<view style="padding:32rpx"><view>TC31 独立二次错误与离页释放</view>'
            '<view>合成音轨；真实网络故障；未修改生产音频组件。</view>'
            '<audio-panel id="tc31-audio" spot-id="' + long_audio['spotId'] + '"/>'
            '<button bindtap="leave">返回首页并释放播放器</button></view>', encoding='utf-8')
        base.REPORT['lifecycleDriverSha256'] = base.bundle.sha(DRIVER)
        base.REPORT['lifecycleFaultScope'] = 'real upstream200 read then downstreamTCP reset; native callbacks untouched'
    return value


if __name__ == '__main__':
    base.AUDIO_PORT, base.LOSS_PORT = 18099, 18100
    base.Handler, base.clone = LifecycleHandler, clone
    try:
        base.main()
    except Exception as error:
        print('TC31隔离运行失败：' + (str(error) if isinstance(error, RuntimeError) else type(error).__name__), file=sys.stderr)
        sys.exit(1)
