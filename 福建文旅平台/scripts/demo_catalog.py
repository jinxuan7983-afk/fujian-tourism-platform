"""Offline, source-labelled catalog for a NEW owned demo instance only.

There is deliberately no URL, database override, or standalone import command.
The existing demo runner owns all HTTP connections and process lifetimes.
"""
import datetime as dt
import hashlib
import json
import math
from pathlib import Path
import re
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
DIRECTORY = ROOT / 'data/demo_catalog'
MANIFEST = DIRECTORY / 'catalog.json'
PHOTO_MANIFEST = DIRECTORY / 'photos.json'
PHOTO_LICENSES = {
    f'CC {name} {version}': f'https://creativecommons.org/licenses/{code}/{version}/'
    for name, code in [('BY', 'by'), ('BY-SA', 'by-sa')]
    for version in ('2.0', '2.5', '3.0', '4.0')
}
PHOTO_LICENSES['CC0 1.0'] = 'https://creativecommons.org/publicdomain/zero/1.0/'
PHOTO_SIGNATURES = {'.jpg': b'\xff\xd8\xff', '.jpeg': b'\xff\xd8\xff', '.png': b'\x89PNG\r\n\x1a\n'}


def require(ok, message):
    if not ok:
        raise RuntimeError('演示资料包：' + message)


def load_photos(path, known_slugs):
    if not path.exists() and not path.is_symlink():
        return {section: {} for section in known_slugs}
    require(path.resolve() == path and path.is_file(), '实景照片清单须为资料包内的文件')
    value = json.loads(path.read_text(encoding='utf-8'))
    require(isinstance(value, dict) and value.get('version') == 1 and isinstance(value.get('photos'), dict), '实景照片清单格式不符')
    groups = {section: value.get(section, {}) for section in known_slugs}
    require(all(isinstance(photos, dict) for photos in groups.values()), '实景照片分组格式不符')
    seen_files = set()
    seen_hashes = set()
    records = (
        (section, slug, photo)
        for section, photos in groups.items()
        for slug, photo in photos.items()
    )
    for section, slug, photo in records:
        require(slug in known_slugs[section], '实景照片对应未知资源：' + slug)
        require(isinstance(photo, dict), '实景照片条目格式不符：' + slug)
        fields = ('file', 'title', 'author', 'sourceUrl', 'license', 'licenseUrl', 'changes', 'sha256')
        for field in fields:
            entry = photo.get(field)
            require(isinstance(entry, str) and entry.strip() and entry.strip() == entry and '\n' not in entry and '\r' not in entry, '实景照片资料无效：' + slug + '/' + field)
        if section == 'hotelPhotos':
            subject = photo.get('subject')
            require(isinstance(subject, str) and subject.strip() and '\n' not in subject and '\r' not in subject, '酒店照片缺少画面说明：' + slug)
        require(re.fullmatch(r'photos/[a-z0-9][a-z0-9_-]*\.(?:jpg|jpeg|png)', photo['file']) is not None, '实景照片文件名不符：' + slug)
        image = path.parent / photo['file']
        require(image.resolve() == image and image.is_file(), '实景照片须为资料包 photos 目录内的文件：' + slug)
        require(image.stat().st_size <= 5 * 1024 * 1024, '实景照片超过上传大小限制：' + slug)
        source = urlsplit(photo['sourceUrl'])
        require(source.scheme == 'https' and source.hostname and source.username is None and source.password is None and not any(char.isspace() for char in photo['sourceUrl']), '实景照片来源链接不符：' + slug)
        require(PHOTO_LICENSES.get(photo['license']) == photo['licenseUrl'], '实景照片许可或许可链接不符：' + slug)
        contents = image.read_bytes()
        require(contents.startswith(PHOTO_SIGNATURES[image.suffix]), '实景照片格式与文件后缀不符：' + slug)
        require(hashlib.sha256(contents).hexdigest() == photo['sha256'], '实景照片校验值不符：' + slug)
        require(image not in seen_files and photo['sha256'] not in seen_hashes, '多个资源引用同一实景照片：' + slug)
        seen_files.add(image)
        seen_hashes.add(photo['sha256'])
    return groups


def photo_credit(photo):
    return (
        f'\n\n封面摄影《{photo["title"]}》｜作者 {photo["author"]}｜{photo["license"]}'
        f'\n原图 {photo["sourceUrl"]}\n许可条款 {photo["licenseUrl"]}\n本地处理 {photo["changes"]}'
    )


def load(path=MANIFEST):
    path = Path(path)
    value = json.loads(path.read_text(encoding='utf-8'))
    require(value.get('version') == 1 and value.get('coordinateSystem') == 'GCJ02', '版本或坐标系不符')
    require(value.get('illustrations') == ['landscape.png', 'coast.png', 'heritage.png'], '示意图清单不符')
    spots, hotels = value['spots'], value['hotels']
    require(len(spots) == 20 and len(hotels) == 5, '须有20个景点和5家酒店')
    require(len({s['city'] for s in spots}) >= 5, '须覆盖至少5个城市')
    for kind, records in [('景点', spots), ('酒店', hotels)]:
        require(len({r['slug'] for r in records}) == len(records), kind + '编号重复')
        require(len({r['name'] for r in records}) == len(records), kind + '名称重复')
        for r in records:
            require(re.fullmatch(r'[a-z][a-z0-9-]*', r['slug']) is not None, '编号格式不符')
            require(all(isinstance(r[k], str) and r[k].strip() for k in ['name', 'city', 'address', 'description']), '缺少文字资料')
            for key, low, high in [('latitude', 23.5, 28.5), ('longitude', 115, 121)]:
                number = r[key]
                require(type(number) in (int, float) and math.isfinite(number) and low <= number <= high and abs(number - round(number, 6)) < 1e-9, '坐标越界或精度不符')
            require(r['illustration'] in value['illustrations'], '未知示意图')
            source = r['provenance']
            require(source['reviewState'] in ('historical-baseline', 'verified-public-source'), '来源状态不符')
            require(bool(source['sources']), '缺少来源')
            if source['reviewState'] == 'verified-public-source':
                dt.date.fromisoformat(source['reviewedOn'])
                for entry in source['sources']:
                    url = urlsplit(entry['url'])
                    require(bool(entry['title']) and url.scheme == 'https' and bool(url.hostname) and not url.username and not url.password, '来源链接不符')
    by_slug = {s['slug']: s for s in spots}
    for s in spots:
        require(s['categoryId'] in ('1', '2', '3') and all(t in ('1', '2', '3', '4') for t in s['tagIds']), '分类标签不符')
    for h in hotels:
        require(h['scenicSlug'] in by_slug and h['city'] == by_slug[h['scenicSlug']]['city'], '酒店关联景点不符')
        require(len(h['rooms']) >= 2 and len({r['name'] for r in h['rooms']}) == len(h['rooms']), '每家酒店须有至少2种不同房型')
        require(all(r['name'].startswith('DEMO·') and type(r['priceCents']) is int and r['priceCents'] > 0 for r in h['rooms']), '房型须明确为演示配置')
    for filename in value['illustrations']:
        require((DIRECTORY / filename).is_file(), '缺少可移植的自制示意图')
    known_slugs = {
        'photos': by_slug,
        'hotelPhotos': {hotel['slug'] for hotel in hotels},
        'activityPhotos': {'fujian-museum'},
    }
    if path.resolve() == MANIFEST:
        value.update(load_photos(PHOTO_MANIFEST, known_slugs))
    else:
        value.update({section: {} for section in known_slugs})
    return value


def seed(demo, admin, day):
    """Create the portfolio through real APIs after verifying a fresh owned DB."""
    # Use the live runner identity, never an address/port supplied by the manifest.
    require(demo.verified and demo.profile['schema'] == 'tourism_demo', '只允许本轮独立演示库')
    require(demo.data.resolve() == Path(demo.profile['mysqlDataRoot']).resolve(), '物理目录不符')
    require(demo.db.sql('SELECT (SELECT COUNT(*) FROM scenic_spot)+(SELECT COUNT(*) FROM hotel)+(SELECT COUNT(*) FROM room_type)+(SELECT COUNT(*) FROM booking_order)+(SELECT COUNT(*) FROM app_user)+(SELECT COUNT(*) FROM travel_note)') == '0', '目标已有资料或业务，拒绝重复导入')
    value, api = demo.catalog, demo.api
    photos, hotel_photos = value['photos'], value['hotelPhotos']
    illustrations = {s['illustration'] for s in value['spots'] if s['slug'] not in photos}
    illustrations.update(h['illustration'] for h in value['hotels'] if h['slug'] not in hotel_photos)
    covers = {name: demo.upload(DIRECTORY / name, 'RESOURCE_IMAGE', admin) for name in value['illustrations'] if name in illustrations}
    spots, hotels, rooms = {}, {}, []
    for s in value['spots']:
        photo = photos.get(s['slug'])
        description = s['description'] + ' 本条用于本机演示；地图点位仅作参考，非测绘入口。'
        if photo:
            cover = demo.upload(DIRECTORY / photo['file'], 'RESOURCE_IMAGE', admin)
            summary = '演示资料·实景照片。' + s['summary']
            description += photo_credit(photo)
        else:
            cover = covers[s['illustration']]
            summary = '演示资料·自制示意图。' + s['summary']
            description += ' 封面为自制示意图。'
        spot = api('/admin/spots', 'POST', dict(
            categoryId=s['categoryId'], name=s['name'], city=s['city'], address=s['address'],
            latitude=s['latitude'], longitude=s['longitude'],
            summary=summary, description=description,
            openHours='开放、预约及临时调整请以管理方公告为准。',
            coverAssetId=cover, galleryAssetIds=[], tagIds=s['tagIds']), admin)
        api('/admin/spots/' + spot['id'] + '/status', 'PATCH', dict(version=spot['version'], status='PUBLISHED'), admin)
        spots[s['slug']] = spot['id']
    for h in value['hotels']:
        photo = hotel_photos.get(h['slug'])
        description = h['description'] + ' 房型、设施、价格与房量均为合成演示配置，不构成酒店报价、真实库存或预订。'
        if photo:
            cover = demo.upload(DIRECTORY / photo['file'], 'RESOURCE_IMAGE', admin)
            description += '\n\n封面画面：' + photo['subject'] + photo_credit(photo)
        else:
            cover = covers[h['illustration']]
            description += ' 封面为自制示意图。'
        hotel = api('/admin/hotels', 'POST', dict(
            name=h['name'], city=h['city'], scenicId=spots[h['scenicSlug']], address=h['address'],
            latitude=h['latitude'], longitude=h['longitude'],
            description=description, coverAssetId=cover, galleryAssetIds=[]), admin)
        api('/admin/hotels/' + hotel['id'] + '/status', 'PATCH', dict(version=hotel['version'], status='PUBLISHED'), admin)
        hotels[h['slug']] = hotel['id']
        for r in h['rooms']:
            room = api('/admin/room-types', 'POST', dict(hotelId=hotel['id'], name=r['name'], bedDescription='合成演示床型', maxGuests=2, facilities='合成演示设施，请勿据此安排住宿', status='ENABLED'), admin)
            api('/admin/room-types/' + room['id'] + '/calendar', 'PUT', dict(days=[dict(
                date=(day + dt.timedelta(days=i)).isoformat(), priceCents=r['priceCents'],
                totalCount=0 if i == 6 else 5, saleStatus='OPEN') for i in range(30)]), admin)
            rooms.append(room['id'])
    return dict(spotId=spots['sanfang'], hotelId=hotels['juchunyuan'], roomId=rooms[0],
                spots=spots, hotels=hotels, rooms=rooms, shortageDate=(day+dt.timedelta(days=6)).isoformat())
