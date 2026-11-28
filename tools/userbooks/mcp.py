#!/usr/bin/env python3
"""Local, read-only MCP resources for the userbooks reference collection."""

import base64
import csv
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2] / "userbooks"
BOOK = ROOT / "wzzs_origin"
BASE = "userbooks://wzzs"
CATALOG = "userbooks://library/catalog"
MAX_LINES = 80
VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
REPORTS = {
    "index-guide": ("插图索引说明", "插图来源、覆盖范围与定位字段的含义。", "README.md"),
    "index-audit": ("插图索引最终校验", "以本报告与当前总表核对数量和定位统计。", "校验报告.md"),
    "style-report": (
        "插图风格分析报告", "构图、人物、黑白技法与色彩。统计请以最终校验为准。",
        "风格分析报告_deepseeek_v41_flash.md",
    ),
}


class RequestError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def source(relative):
    path = (BOOK / relative).resolve()
    if not path.is_relative_to(BOOK):
        raise ValueError("Source is outside the configured book directory")
    return path


def metadata(name, title, description, mime_type, address, *, template=False):
    return {
        "uriTemplate" if template else "uri": address,
        "name": name, "title": title, "description": description, "mimeType": mime_type,
    }


RESOURCES = [
    metadata("catalog", "用户书库目录", "从这里进入作品、分卷图目与报告。",
             "application/json", CATALOG),
    *(metadata(key, title, description, "text/markdown", f"{BASE}/reports/{key}")
      for key, (title, description, _) in REPORTS.items()),
]

TEMPLATES = [
    metadata(name, title, description, mime, BASE + pattern, template=True)
    for name, title, description, mime, pattern in [
        ("volume", "卷详情", "正文行数、分卷插图目录与可读 URI。卷 ID 来自书库目录。",
         "application/json", "/volumes/{volume}"),
        ("lines", "正文行段", "首尾均包含，1-based，每次最多 80 行。",
         "text/plain", "/volumes/{volume}/lines/{start}-{end}"),
        ("illustration", "单张插图记录", "画面说明、来源、版面定位和图片 URI。",
         "application/json", "/illustrations/{image_id}"),
        ("thumbnail", "单张插图缩略图", "图库现有的 JPEG 缩略图。",
         "image/jpeg", "/illustrations/{image_id}/thumbnail"),
        ("original", "单张插图原图", "需要检查细节时读取的 JPEG 原图。",
         "image/jpeg", "/illustrations/{image_id}/original"),
    ]
]


def volume_uri(volume):
    return f"{BASE}/volumes/{volume}"


def lines_uri(volume, start, end):
    return f"{volume_uri(volume)}/lines/{start}-{end}"


def image_uri(image_id):
    return f"{BASE}/illustrations/{image_id}"


def read_lines(relative):
    # Universal newlines handle CRLF. Only actual line breaks count as new lines.
    text = source(relative).read_text(encoding="utf-8-sig")
    return (text[:-1] if text.endswith("\n") else text).split("\n") if text else []


def load_library():
    volumes = {}
    for path in sorted(source("txt_novel").iterdir()):
        match = re.fullmatch(r"第([0-9]{2})卷 .+\.txt", path.name)
        if not match:
            continue
        number = int(match[1])
        volume = f"s{number - 29:02}" if 30 <= number <= 32 else f"v{number:02}"
        if volume in volumes:
            raise ValueError(f"Duplicate volume ID: {volume}")
        relative = f"txt_novel/{path.name}"
        volumes[volume] = {"title": path.stem, "file": relative,
                           "lines": read_lines(relative), "images": []}

    images = {}
    csv_path = source("Illustration_index/插图总表.csv")
    with csv_path.open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            match = re.fullmatch(r"images/([vs][0-9]{2})/[^/]+\.jpg", row["图片文件"])
            sequence = row["书内序号"]
            if not match or match[1] not in volumes or not re.fullmatch(r"[0-9]{2}", sequence):
                raise ValueError("Unexpected volume, image path or sequence in illustration index")
            volume = match[1]
            image_id = f"{volume}_{sequence}"
            if image_id in images:
                raise ValueError(f"Duplicate illustration ID: {image_id}")
            volumes[volume]["images"].append(image_id)
            images[image_id] = row
    for volume in volumes.values():
        volume["images"].sort()
    return volumes, images


def illustration(image_id, row, volume, line_count):
    uri = image_uri(image_id)
    line = int(row["TXT行"]) if row["TXT行"] else None
    context = None
    if line is not None and 1 <= line <= line_count:
        context = lines_uri(volume, max(1, line - 8), min(line_count, line + 8))

    return {
        "id": image_id,
        "volumeUri": volume_uri(volume),
        "type": row["类型"],
        "description": row["画面说明"],
        "placement": {
            "section": row["位置"],
            "chapterLabel": row["TXT章节"] if row["TXT章节"] not in ("", "—") else None,
            "insertionLine": line,
            "match": row["匹配方式"],
            "insertionContextUri": context,
        },
        "thumbnailUri": f"{uri}/thumbnail",
        "originalUri": f"{uri}/original",
        "source": {"image": row["图片文件"], "epub": row["EPUB文件"]},
        "size": {"width": int(row["宽"]), "height": int(row["高"])},
        "notes": row["备注"] or None,
    }


def json_content(uri, value):
    return {"uri": uri, "mimeType": "application/json", "text": json.dumps(value, ensure_ascii=False)}


def read_resource(uri, volumes, images):
    if uri == CATALOG:
        return json_content(uri, {
            "work": {"id": "wzzs", "title": "无职转生", "volumes": [
                {"id": key, "title": volume["title"], "uri": volume_uri(key),
                 "illustrationCount": len(volume["images"])}
                for key, volume in volumes.items()
            ]},
            "reports": [{"title": r["title"], "uri": r["uri"]} for r in RESOURCES[1:]],
        })

    match = re.fullmatch(BASE + r"/reports/([a-z-]+)", uri)
    if match and match[1] in REPORTS:
        text = source("Illustration_index/" + REPORTS[match[1]][2]).read_text(encoding="utf-8-sig")
        return {"uri": uri, "mimeType": "text/markdown", "text": text}

    match = re.fullmatch(BASE + r"/volumes/([vs][0-9]{2})(?:/lines/([1-9][0-9]{0,5})-([1-9][0-9]{0,5}))?", uri)
    if match and match[1] in volumes:
        key, start, end = match.groups()
        volume = volumes[key]
        count = len(volume["lines"])
        if start is not None:
            start, end = int(start), int(end)
            if not (1 <= start <= end <= count and end - start + 1 <= MAX_LINES):
                raise RequestError(-32602, f"Use 1–{MAX_LINES} lines within the volume (1–{count})")
            return {"uri": uri, "mimeType": "text/plain",
                    "text": "\n".join(volume["lines"][start - 1:end])}
        return json_content(uri, {
            "id": key, "title": volume["title"], "textSource": volume["file"],
            "lineCount": count, "maxLinesPerRead": MAX_LINES,
            "openingUri": lines_uri(key, 1, min(count, MAX_LINES)) if count else None,
            "illustrations": [
                {"id": image_id, "uri": image_uri(image_id), "type": images[image_id]["类型"],
                 "description": images[image_id]["画面说明"]}
                for image_id in volume["images"]
            ],
        })

    match = re.fullmatch(BASE + r"/illustrations/(([vs][0-9]{2})_[0-9]{2})(?:/(thumbnail|original))?", uri)
    if match and match[1] in images:
        image_id, volume, variant = match.groups()
        row = images[image_id]
        if variant is None:
            return json_content(uri, illustration(image_id, row, volume, len(volumes[volume]["lines"])))
        relative = row["图片文件"] if variant == "original" else f"gallery/thumbs/{image_id}.jpg"
        data = source("Illustration_index/" + relative).read_bytes()
        return {"uri": uri, "mimeType": "image/jpeg", "blob": base64.b64encode(data).decode("ascii")}

    raise RequestError(-32002, "Resource not found")


def dispatch(method, params, volumes, images):
    if method == "initialize":
        version = params.get("protocolVersion")
        return {
            "protocolVersion": version if version in VERSIONS else VERSIONS[0],
            "capabilities": {"resources": {}},
            "serverInfo": {"name": "userbooks", "version": "0.1.0"},
            "instructions": (
                f"从 {CATALOG} 开始。正文按 1-based 行号读取，"
                "图片先读记录和缩略图。插入行号表示 EPUB 版面对应位置。"
            ),
        }
    if method == "ping":
        return {}
    if method == "resources/list":
        return {"resources": RESOURCES}
    if method == "resources/templates/list":
        return {"resourceTemplates": TEMPLATES}
    if method == "resources/read":
        uri = params.get("uri")
        if not isinstance(uri, str):
            raise RequestError(-32602, "A resource URI is required")
        return {"contents": [read_resource(uri, volumes, images)]}
    raise RequestError(-32601, "Method not found")


def send(message_id, **fields):
    print(json.dumps({"jsonrpc": "2.0", "id": message_id, **fields}, ensure_ascii=True), flush=True)


def serve():
    volumes, images = load_library()
    for line in sys.stdin.buffer:
        try:
            message = json.loads(line)
        except (ValueError, UnicodeError):
            send(None, error={"code": -32700, "message": "Parse error"})
            continue
        if (not isinstance(message, dict) or message.get("jsonrpc") != "2.0"
                or not isinstance(message.get("method"), str)):
            send(None, error={"code": -32600, "message": "Invalid request"})
            continue
        if "id" not in message:
            continue
        message_id = message["id"]
        try:
            params = message.get("params", {})
            if not isinstance(params, dict):
                raise RequestError(-32602, "Expected named parameters")
            send(message_id, result=dispatch(message["method"], params, volumes, images))
        except RequestError as error:
            send(message_id, error={"code": error.code, "message": str(error)})
        except FileNotFoundError:
            send(message_id, error={"code": -32002, "message": "Resource source not found"})
        except (OSError, ValueError) as error:
            print(error, file=sys.stderr)
            send(message_id, error={"code": -32603, "message": "Unable to read resource"})


if __name__ == "__main__":
    serve()
