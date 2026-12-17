#!/usr/bin/env python3
"""Чернетка нового плейлиста для catalog.json із плейлиста YouTube.

Потрібен ключ YouTube Data API v3 (Google Cloud Console → APIs & Services → Credentials).
Плейлист має бути «Загальнодоступний» або «За посиланням».

    YT_API_KEY=... python3 tools/import_playlist.py PLxxxxxxxx "Назва плейлиста" > draft.json

Скрипт заповнює videoId, ytTitle і тривалість. Поля composer / work / part треба
заповнити вручну, а потім перенести об'єкт у масив "playlists" файлу catalog.json.
Щоб поділити довгий запис на частини, додайте кілька items з тим самим videoId
і різними start / end (секунди).
"""
import json
import os
import re
import sys
import urllib.parse
import urllib.request

API = "https://www.googleapis.com/youtube/v3/"


def get(endpoint, **params):
    params["key"] = os.environ["YT_API_KEY"]
    with urllib.request.urlopen(API + endpoint + "?" + urllib.parse.urlencode(params), timeout=30) as r:
        return json.load(r)


def iso_seconds(d):
    m = re.fullmatch(r"P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?", d)
    days, h, mnt, s = (int(x or 0) for x in m.groups())
    return days * 86400 + h * 3600 + mnt * 60 + s


def main():
    if len(sys.argv) < 3 or "YT_API_KEY" not in os.environ:
        sys.exit(__doc__)
    playlist_id, title = sys.argv[1], sys.argv[2]
    ids, token = [], None
    while True:
        kw = {"part": "contentDetails", "playlistId": playlist_id, "maxResults": 50}
        if token:
            kw["pageToken"] = token
        page = get("playlistItems", **kw)
        ids += [i["contentDetails"]["videoId"] for i in page["items"]]
        token = page.get("nextPageToken")
        if not token:
            break
    items = []
    for k in range(0, len(ids), 50):
        chunk = get("videos", part="snippet,contentDetails,status", id=",".join(ids[k:k + 50]))
        info = {v["id"]: v for v in chunk["items"]}
        for vid in ids[k:k + 50]:
            v = info.get(vid)
            if not v:
                print(f"пропущено {vid}: відео недоступне", file=sys.stderr)
                continue
            if not v["status"].get("embeddable", True):
                print(f"увага {vid}: вбудовування заборонене власником", file=sys.stderr)
            items.append({
                "id": vid,
                "composer": "",
                "work": "",
                "sources": [{
                    "videoId": vid,
                    "start": 0,
                    "end": iso_seconds(v["contentDetails"]["duration"]),
                    "ytTitle": v["snippet"]["title"],
                }],
            })
    slug = re.sub(r"[^a-z0-9]+", "-", playlist_id.lower()).strip("-")
    json.dump({"id": slug, "title": title, "youtubePlaylistId": playlist_id, "items": items},
              sys.stdout, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
