"""种子脚本共用的HTTP与上传封装（标准库实现）。"""
import json
import os
import urllib.error
import urllib.request
import uuid
from urllib.parse import urlparse

BASE = os.environ.get("TOURISM_SEED_API_BASE", "http://127.0.0.1:8081/api/v1")
_url = urlparse(BASE)
if _url.scheme != 'http' or _url.hostname != '127.0.0.1' or _url.path != '/api/v1' or _url.username or _url.password or _url.query or _url.fragment:
    raise RuntimeError('种子只允许写入明确指定的本机后端')


def call(path, method="GET", body=None, token=None):
    data = json.dumps(body, ensure_ascii=False).encode() if body is not None else None
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    request = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=25) as response:
            return json.loads(response.read())["data"]
    except urllib.error.HTTPError as error:
        raise SystemExit(f"{method} {path} -> {error.code} {error.read().decode('utf-8', 'replace')}")


def upload(path, purpose, token):
    boundary = "seed" + uuid.uuid4().hex
    content = open(path, "rb").read()
    mime = "audio/mpeg" if path.lower().endswith(".mp3") else "image/png"
    payload = "".join([
        f'--{boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\n{purpose}\r\n',
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{os.path.basename(path)}"\r\nContent-Type: {mime}\r\n\r\n',
    ]).encode() + content + f"\r\n--{boundary}--\r\n".encode()
    request = urllib.request.Request(BASE + "/assets", data=payload, method="POST", headers={
        "Authorization": "Bearer " + token, "Content-Type": f"multipart/form-data; boundary={boundary}"})
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return json.loads(response.read())["data"]["id"]
    except urllib.error.HTTPError as error:
        raise SystemExit(f"上传 {os.path.basename(path)} 失败：{error.code}")
