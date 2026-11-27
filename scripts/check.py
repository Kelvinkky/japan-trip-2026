"""Verify runtime files and stage only the GitHub Pages payload."""

import argparse
import hashlib
import json
import re
import shutil
import struct
import subprocess
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin, urlparse

ROOT = Path(__file__).resolve().parents[1]
RUNTIME_DIRS = ["css", "js", "assets", "apps-script"]
RUNTIME_ROOT = {"index.html", "manifest.webmanifest", "sw.js"}


class HTMLFiles(HTMLParser):
    def __init__(self):
        super().__init__()
        self.paths = []
        self.links = {}

    def handle_starttag(self, tag, attrs):
        properties = dict(attrs)
        if tag == "link":
            self.links[properties["rel"]] = properties["href"]
        for key in ("src", "href"):
            if key in properties:
                self.paths.append(properties[key])


def reference(location, value, runtime):
    url = urlparse(value)
    assert value.startswith(("./", "../")) and not (url.scheme or url.netloc or url.query or url.fragment), value
    path = (ROOT / location).parent / url.path
    relative = path.resolve().relative_to(ROOT).as_posix()
    assert relative in runtime and path.is_file(), f"{location}: missing runtime file {value}"
    prefix = "https://example.test/travel/repo/"
    assert urljoin(prefix + location, url.path) == prefix + relative, value
    return relative


def verify():
    runtime = RUNTIME_ROOT | {p.relative_to(ROOT).as_posix() for directory in RUNTIME_DIRS
                              for p in (ROOT / directory).rglob("*") if p.is_file() and p.name != ".DS_Store"}
    worker = (ROOT / "sw.js").read_text()
    entries = re.search(r"const PRECACHE = \[([^\]]+)\]", worker).group(1)
    files = re.findall(r"'([^']+)'", entries)
    assert all(path.startswith("./") for path in files), "Precache paths must be relative to SW scope"
    assert len(files) == len(set(files)), "Duplicate precache path"
    assert {path[2:] for path in files} == runtime, (set(files), runtime)
    assert all((ROOT / file).is_file() for file in runtime), "Missing runtime file"

    html = HTMLFiles()
    html.feed((ROOT / "index.html").read_text())
    for path in html.paths:
        reference("index.html", path, runtime)
    assert html.links["manifest"] == "./manifest.webmanifest"

    manifest = json.loads((ROOT / "manifest.webmanifest").read_text())
    assert manifest["id"] == manifest["start_url"] == manifest["scope"] == "./"
    assert manifest["display"] == "standalone"
    assert {icon["sizes"] for icon in manifest["icons"]} == {"180x180", "192x192", "512x512"}
    icon_paths = []
    for icon in manifest["icons"]:
        path = reference("manifest.webmanifest", icon["src"], runtime)
        icon_paths.append(path)
        data = (ROOT / path).read_bytes()
        assert data[:8] == b"\x89PNG\r\n\x1a\n" and data[12:16] == b"IHDR"
        assert struct.unpack(">II", data[16:24]) == tuple(map(int, icon["sizes"].split("x"))), path
        assert icon["type"] == "image/png"
    assert {path for path in runtime if path.startswith("assets/icons/")} == set(icon_paths)
    assert html.links["apple-touch-icon"][2:] in icon_paths

    for file in runtime:
        path = ROOT / file
        if path.suffix in (".js", ".gs"):
            subprocess.run(["node", "--check", "--input-type=module"], input=path.read_bytes(), check=True)
            if path.suffix == ".js":
                for dependency in re.findall(r"""from ['"]([^'"]+)['"]""", path.read_text()):
                    reference(file, dependency, runtime)
        if path.suffix == ".css":
            for dependency in re.findall(r"""url\(['"]?([^)'"]+)['"]?\)""", path.read_text()):
                reference(file, dependency, runtime)
        if path.suffix == ".woff2":
            assert path.read_bytes()[:4] == b"wOF2", file
    app = (ROOT / "js/app.js").read_text()
    for dependency in re.findall(r"""(?:fetch|register)\(['"]([^'"]+)['"]""", app):
        reference("index.html", dependency, runtime)
    print(f"Verified {len(runtime)} runtime files, JavaScript syntax, relative references, manifest PNG sizes, and exact precache coverage.")
    return runtime


def stage(runtime, target):
    directory = ROOT / target
    if directory.exists():
        extra = {p.relative_to(directory).as_posix() for p in directory.rglob("*")
                 if p.is_file() and p.name != ".DS_Store"} - runtime
        if extra:
            raise SystemExit(f"Unexpected files in staging folder: {sorted(extra)}")
    digest = hashlib.sha256()
    for file in sorted(runtime):
        data = (ROOT / file).read_bytes()
        digest.update(file.encode() + b"\0" + hashlib.sha256(data).digest())
        destination = directory / file
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / file, destination)
    version = digest.hexdigest()[:16]
    worker = directory / "sw.js"
    worker.write_text(re.sub(r"const VERSION = '[^']+';", f"const VERSION = '{version}';", worker.read_text(), count=1))
    print(f"Staged {len(runtime)} static files in {directory} (cache {version}).")


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("--stage", choices=["_site"])
    options = args.parse_args()
    runtime = verify()
    if options.stage:
        stage(runtime, options.stage)
