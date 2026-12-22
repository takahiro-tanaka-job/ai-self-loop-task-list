"""案のフォルダが決まった形になっているかを確かめる。CI と手元の両方で使う。

使い方: python3 scripts/check_proposals.py
"""

import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PROPOSALS = ROOT / "proposals"
FILES = {"screen.drawio", "README.md"}
HEADINGS = ["狙い", "画面", "データ構造", "集計と表示の決まり", "操作", "弱い点"]
# 実装コードは置かない（オーナーの依頼、2026-12-22）
FORBIDDEN = ["src", "docs", "e2e", "package.json", "index.html"]


def check_drawio(path: Path) -> list[str]:
    try:
        root = ET.parse(path).getroot()
    except ET.ParseError as e:
        return [f"XML として読めない: {e}"]
    errors = []
    pages = root.findall("diagram")
    if root.tag != "mxfile" or not pages:
        return ["draw.io のページがない"]
    page_ids = {p.get("id") for p in pages}
    if len(page_ids) != len(pages):
        errors.append("ページの id が重複している")
    for page in pages:
        name = page.get("name") or "（名前なし）"
        if not page.get("name"):
            errors.append("名前のないページがある")
        cells = page.find("mxGraphModel/root")
        if cells is None:
            errors.append(f"{name}: 図がない（圧縮せずに保存する）")
            continue
        ids = [c.get("id") for c in cells]
        if len(set(ids)) != len(ids):
            errors.append(f"{name}: 図形の id が重複している")
        if len(ids) <= 2:
            errors.append(f"{name}: 図形がない")
        for cell in cells.iter("mxCell"):
            parent = cell.get("parent")
            if parent is not None and parent not in ids:
                errors.append(f"{name}: 親の図形 {parent} がない")
        for item in cells:
            link = item.get("link") or ""
            if link.startswith("data:page/id,") and link.split(",", 1)[1] not in page_ids:
                errors.append(f"{name}: リンク先のページがない: {link}")
    return errors


def check_readme(path: Path) -> list[str]:
    headings = re.findall(r"^## (.+)$", path.read_text(encoding="utf-8"), re.M)
    return [f"見出し「{h}」がない" for h in HEADINGS if not any(x.startswith(h) for x in headings)]


def main() -> int:
    errors = [f"{name}: 実装コードは置かない" for name in FORBIDDEN if (ROOT / name).exists()]
    folders = sorted(p for p in PROPOSALS.iterdir() if p.is_dir())
    index = (PROPOSALS / "README.md").read_text(encoding="utf-8")
    if not folders:
        errors.append("案が1つもない")
    for number, folder in enumerate(folders, start=1):
        label = f"proposals/{folder.name}"
        if not re.fullmatch(r"\d{3}-[a-z0-9]+(-[a-z0-9]+)*", folder.name):
            errors.append(f"{label}: フォルダ名は「3桁の番号-英小文字の名前」にする")
        elif int(folder.name[:3]) != number:
            errors.append(f"{label}: 番号が続いていない（{number:03d} のはず）")
        if f"]({folder.name}/README.md)" not in index:
            errors.append(f"{label}: proposals/README.md の一覧にない")
        found = {p.name for p in folder.iterdir()}
        for name in sorted(FILES - found):
            errors.append(f"{label}: {name} がない")
        for name in sorted(found - FILES):
            errors.append(f"{label}: 決まっていないファイルがある: {name}")
        if "screen.drawio" in found:
            errors += [f"{label}/screen.drawio: {e}" for e in check_drawio(folder / "screen.drawio")]
        if "README.md" in found:
            errors += [f"{label}/README.md: {e}" for e in check_readme(folder / "README.md")]
    for error in errors:
        print(f"NG {error}")
    if not errors:
        print(f"OK 案 {len(folders)}件")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
