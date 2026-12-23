"""案のフォルダが決まった形になっているかを確かめる。CI と手元の両方で使う。

使い方: python3 scripts/check_proposals.py
"""

import base64
import json
import re
import sys
import urllib.parse
import xml.etree.ElementTree as ET
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PROPOSALS = ROOT / "proposals"
APPROACHES = ROOT / "approaches"
SCREEN = re.compile(r"screen-(\d+)\.drawio\.svg")
HEADINGS = ["狙い", "画面", "データ構造", "集計と表示の決まり", "操作", "弱い点"]
AIM_ITEMS = ["構成", "状態の持ち方", "データフロー", "依存の向き", "トレードオフ"]
APPROACH_HEADINGS = ["狙い", "全体の形", "共通ライブラリ", "パーツ群", "組み立て", "確かめたこと", "ほかの方式との違い", "弱い点"]
# 実装コードは置かない（オーナーの依頼、2026-12-22）
FORBIDDEN = ["src", "docs", "e2e", "package.json", "index.html"]
# どの案の data.json にもある、説明の要らないキー
COMMON_KEYS = set(
    "examples name screens tasks title children status links from to kind"
    " total done doing stuck ready waiting todo".split()
)
# 表に書かなくてよい、どの案にもある項目
COMMON_FIELDS = set("id title fromId toId kind taskId at item before".split())


def inflate(text: str) -> str:
    """draw.io が圧縮して保存した図を戻す。"""
    return urllib.parse.unquote(zlib.decompress(base64.b64decode(text), -15).decode("utf-8"))


def check_screen(path: Path) -> list[str]:
    """画像として見える SVG で、draw.io で直せるデータが1画面分入っていることを確かめる。"""
    try:
        svg = ET.parse(path).getroot()
    except ET.ParseError as e:
        return [f"XML として読めない: {e}"]
    if svg.tag != "{http://www.w3.org/2000/svg}svg":
        return ["SVG ではない"]
    content = svg.get("content")
    if not content:
        return ["draw.io のデータが入っていない（content 属性がない）"]
    try:
        if not content.lstrip().startswith("<"):
            content = inflate(content)
        pages = ET.fromstring(content).findall("diagram")
        if len(pages) != 1:
            return [f"draw.io のページが {len(pages)} ある（1枚に1ページにする）"]
        model = pages[0].find("mxGraphModel")
        if model is None:
            model = ET.fromstring(inflate((pages[0].text or "").strip()))
    except (ET.ParseError, ValueError, zlib.error) as e:
        return [f"draw.io のデータを読めない: {e}"]
    errors = []
    if not pages[0].get("name"):
        errors.append("ページに名前がない")
    cells = model.find("root")
    if cells is None or len(cells) <= 2:
        return errors + ["draw.io のデータに図形がない"]
    ids = [c.get("id") for c in cells]
    if len(set(ids)) != len(ids):
        errors.append("図形の id が重複している")
    for cell in cells.iter("mxCell"):
        parent = cell.get("parent")
        if parent is not None and parent not in ids:
            errors.append(f"親の図形 {parent} がない")
    return errors


def check_counts(task: dict, errors: list[str]) -> dict[str, int]:
    """件数の合計が合うかを確かめ、下にある作業の件数を返す。"""
    name = task.get("title") or "（名前のない作業）"
    children = task.get("children", [])
    below: dict[str, int] = {}
    for child in children:
        for key, n in check_counts(child, errors).items():
            below[key] = below.get(key, 0) + n
    for key, n in task.get("unnamed", {}).items():
        for k in (key, "total"):
            below[k] = below.get(k, 0) + n
    counts = task.get("counts")
    if counts is None:
        if children:
            return below
        status = task.get("status")
        if status not in ("todo", "doing", "done"):
            errors.append(f"{name}: 子も件数もないのに status がない")
        return {"total": 1, status: 1}
    if counts["done"] + counts["doing"] > counts["total"] or counts.get("stuck", 0) > counts["doing"]:
        errors.append(f"{name}: 件数の内訳が合わない")
    if "ready" in counts and counts["total"] != sum(counts[k] for k in ("done", "doing", "ready", "waiting")):
        errors.append(f"{name}: 件数の内訳が合わない")
    for key in ("total", "done", "doing", "stuck", "ready", "waiting"):
        if below.get(key, 0) > counts.get(key, below.get(key, 0)):
            errors.append(f"{name}: 子の件数の合計が counts より多い（{key}）")
    return counts


def check_data(path: Path, screens: list[str]) -> list[str]:
    try:
        examples = json.loads(path.read_text(encoding="utf-8"))["examples"]
        errors: list[str] = []
        shown = [s for e in examples for s in e["screens"]]
        for name in sorted(set(screens) ^ set(shown)):
            errors.append(f"screens と画面のファイルが合わない: {name}")
        for example in examples:
            for task in example["tasks"]:
                check_counts(task, errors)
        return errors
    except (ValueError, KeyError, TypeError, AttributeError) as e:
        return [f"例のデータの形になっていない: {e!r}"]


def keys_in(value: object) -> set[str]:
    if isinstance(value, dict):
        return set(value) | {k for v in value.values() for k in keys_in(v)}
    if isinstance(value, list):
        return {k for v in value for k in keys_in(v)}
    return set()


def check_structure(readme: str, data: str | None) -> list[str]:
    """案ごとのデータ構造に、使う項目だけがあることを確かめる。

    図の項目は全部「使う場所」の表に出ていること、data.json のキーは全部説明があることを見る。
    """
    section = re.search(r"^## データ構造[^\n]*\n(.*?)(?=^## |\Z)", readme, re.S | re.M)
    if section is None:
        return []  # 見出しの抜けは check_readme が出す
    text = section[1]
    diagram = re.search(r"```mermaid\nerDiagram\n(.*?)```", text, re.S)
    if diagram is None:
        return ["「データ構造」に、この案の erDiagram がない"]
    fields = set(re.findall(r"^    [\w\[\]]+ (\w+)", diagram[1], re.M)) - COMMON_FIELDS
    rows = "\n".join(re.findall(r"^\|(.+?)\|", text, re.M))
    errors = [f"{f} の使う場所が表にない（使わないなら消す）" for f in sorted(fields - set(re.findall(r"\w+", rows)))]
    if data is not None:
        try:
            keys = keys_in(json.loads(data)) - COMMON_KEYS
        except ValueError:
            return errors  # 読めないことは check_data が出す
        named = set(re.findall(r"\w+", " ".join(re.findall(r"`[^`\n]+`", text))))
        errors += [f"data.json の {k} の説明がない（使わないなら消す）" for k in sorted(keys - named)]
    return errors


def check_readme(path: Path, expected: list[str] = HEADINGS) -> list[str]:
    headings = re.findall(r"^## (.+)$", path.read_text(encoding="utf-8"), re.M)
    return [f"見出し「{h}」がない" for h in expected if not any(x.startswith(h) for x in headings)]


def check_folder(folder: Path, number: int, index: str) -> list[str]:
    errors = []
    if not re.fullmatch(r"\d{3}-[a-z0-9]+(-[a-z0-9]+)*", folder.name):
        errors.append("フォルダ名は「3桁の番号-英小文字の名前」にする")
    elif int(folder.name[:3]) != number:
        errors.append(f"番号が続いていない（{number:03d} のはず）")
    if f"]({folder.name}/README.md)" not in index:
        errors.append(f"{folder.parent.name}/README.md の一覧にない")
    return errors


def check_approach(folder: Path) -> list[str]:
    """実装方式の案。md が1つだけで、共通ライブラリ・パーツ・テストのコードが載っていることを見る。

    コードが動くことは scripts/try-approach.mjs で確かめる。
    """
    found = {p.name for p in folder.iterdir()}
    errors = [f"決まっていないファイルがある: {name}" for name in sorted(found - {"README.md", "specs"})]
    if "README.md" not in found:
        return errors + ["README.md がない"]
    errors += check_readme(folder / "README.md", APPROACH_HEADINGS)
    text = (folder / "README.md").read_text(encoding="utf-8")
    files = re.findall(r"^\*\*`([^`\n]+\.tsx?)`\*\*[^\n]*\n+```tsx?\n", text, re.M)
    # 「狙い」は、どの案も同じ5項目で書く
    aim = re.search(r"^## 狙い\n(.*?)(?=^## )", text, re.M | re.S)
    errors += [f"「狙い」に「{x}」がない" for x in AIM_ITEMS if not aim or f"- **{x}**：" not in aim.group(1)]
    # approaches/README.md の「注意事項」
    for code in re.findall(r"^```tsx?\n(.*?)^```", text, re.M | re.S):
        for line in code.splitlines():
            if re.search(r"^\s*(export\s+)?(default\s+)?(declare\s+)?interface\s+\w", line):
                errors.append(f"interface ではなく type を使う: {line.strip()}")
            if re.search(r"\bfunction\b\s*\*?\s*\w*\s*[(<]", line):
                errors.append(f"function ではなくアロー関数を使う: {line.strip()}")
    # パーツの仕様書（なくてもよい）
    for spec in sorted((folder / "specs").glob("*")):
        if spec.suffix != ".md":
            errors.append(f"決まっていないファイルがある: specs/{spec.name}")
        elif f"](specs/{spec.name})" not in text:
            errors.append(f"README.md から specs/{spec.name} へのリンクがない")
    for label, ok in {
        "library/ のコード": any(f.startswith("library/") for f in files),
        "parts/ のコード": any(f.startswith("parts/") for f in files),
        "テスト": any(".test." in f for f in files),
    }.items():
        if not ok:
            errors.append(f"{label}が載っていない")
    return errors


def main() -> int:
    errors = [f"{name}: 実装コードは置かない" for name in FORBIDDEN if (ROOT / name).exists()]
    if (PROPOSALS / "DATA.md").exists():
        errors.append("proposals/DATA.md: 共通のデータ構造は置かない（案ごとの README.md に書く）")
    folders = sorted(p for p in PROPOSALS.iterdir() if p.is_dir())
    index = (PROPOSALS / "README.md").read_text(encoding="utf-8")
    if not folders:
        errors.append("案が1つもない")
    for number, folder in enumerate(folders, start=1):
        label = f"proposals/{folder.name}"
        errors += [f"{label}: {e}" for e in check_folder(folder, number, index)]
        found = {p.name for p in folder.iterdir()}
        screens = sorted((p for p in found if SCREEN.fullmatch(p)), key=lambda n: int(SCREEN.fullmatch(n)[1]))
        if screens != [f"screen-{i}.drawio.svg" for i in range(1, len(screens) + 1)] or not screens:
            errors.append(f"{label}: 画面は screen-1.drawio.svg から順に番号を付ける")
        for name in sorted(found - set(screens) - {"README.md", "data.json"}):
            errors.append(f"{label}: 決まっていないファイルがある: {name}")
        for name in screens:
            errors += [f"{label}/{name}: {e}" for e in check_screen(folder / name)]
        if "README.md" not in found:
            errors.append(f"{label}: README.md がない")
            continue
        errors += [f"{label}/README.md: {e}" for e in check_readme(folder / "README.md")]
        text = (folder / "README.md").read_text(encoding="utf-8")
        data = (folder / "data.json").read_text(encoding="utf-8") if "data.json" in found else None
        errors += [f"{label}/README.md: {e}" for e in check_structure(text, data)]
        if "data.json" in found:
            errors += [f"{label}/data.json: {e}" for e in check_data(folder / "data.json", screens)]
            if "](data.json)" not in text:
                errors.append(f"{label}/README.md: data.json へのリンクがない")
        elif "例のデータ：なし" not in text:
            errors.append(f"{label}: data.json がない（残せないなら、理由と一緒に「例のデータ：なし」と書く）")
        images = set(re.findall(r"!\[[^\]]+\]\(([^)]+)\)", text))
        for name in sorted(set(screens) - images):
            errors.append(f"{label}/README.md: {name} が画像として貼られていない")
        for name in sorted(images - set(screens)):
            errors.append(f"{label}/README.md: 貼った画像がない: {name}")
    approaches = sorted(p for p in APPROACHES.iterdir() if p.is_dir())
    index = (APPROACHES / "README.md").read_text(encoding="utf-8")
    for number, folder in enumerate(approaches, start=1):
        found_errors = check_folder(folder, number, index) + check_approach(folder)
        errors += [f"approaches/{folder.name}: {e}" for e in found_errors]
    for error in errors:
        print(f"NG {error}")
    if not errors:
        print(f"OK 画面の案 {len(folders)}件、実装方式の案 {len(approaches)}件")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
