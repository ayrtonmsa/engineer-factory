"""Cross-package the macOS assistant on Linux with an existing trusted Ubuntu guest."""
from hashlib import sha256
from pathlib import Path
import json
import os
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZIP_STORED, ZipFile

import gi
from PIL import Image

gi.require_version("Rsvg", "2.0")
from gi.repository import Rsvg

ROOT = Path(__file__).resolve().parents[2]
HERE = ROOT / "packaging/macos"


def digest(path):
    h = sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1048576), b""):
            h.update(block)
    return h.hexdigest()


def build(package, expected, output):
    version = json.loads((ROOT / "package.json").read_text())["version"]
    number = r"(?:0|[1-9][0-9]*)"
    match = isinstance(version, str) and re.fullmatch(
        rf"({number}\.{number}\.{number})(?:-alpha\.({number}))?", version)
    if not match:
        raise ValueError("Expected a stable or alpha version.")
    release, alpha = match.groups()
    # Keep existing alpha build numbers and reserve the highest four-digit build for stable.
    if alpha is not None and (len(alpha) > 4 or not 1 <= int(alpha) < 9999):
        raise ValueError("Alpha build exceeds the macOS version range.")
    build_number = alpha or "9999"
    if output.suffix != ".zip" or output.exists() or output.is_symlink():
        raise ValueError("Choose a new ZIP path.")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        stage = Path(tmp)
        contents = stage / "Engineer Factory.app/Contents"
        resources = contents / "Resources"
        launcher = contents / "MacOS/Factory"
        launcher.parent.mkdir(parents=True)
        resources.mkdir()
        deb = resources / "factory.deb"
        shutil.copyfile(package, deb)
        if digest(deb) != expected:
            raise ValueError("Guest checksum mismatch.")
        helper = resources / "install-guest.sh"
        shutil.copyfile(ROOT / "scripts/install-guest.sh", helper)
        # The Linux packager and the eventual VM may have different architectures.
        # Validate metadata here. The guest helper checks its own CPU on installation.
        product = subprocess.check_output(["dpkg-deb", "-f", deb, "Package"], text=True).strip()
        arch = subprocess.check_output(["dpkg-deb", "-f", deb, "Architecture"], text=True).strip()
        actual = subprocess.check_output(["dpkg-deb", "-f", deb, "Version"], text=True).strip()
        if product != "engineer-factory" or arch not in ("amd64", "arm64"):
            raise ValueError("Unexpected guest package or architecture.")
        if actual != version.replace("-", "~", 1):
            raise ValueError("Guest version mismatch.")
        for name in ("factory/host-bridge.mjs", "scripts/connect-host.mjs"):
            target = resources / name
            target.parent.mkdir()
            shutil.copyfile(ROOT / name, target)
        (resources / "transfer.sh").write_text((HERE / "transfer.sh").read_text().replace("@ARCH@", arch))
        shutil.copyfile(ROOT / "LICENSE", resources / "LICENSE")
        launcher.write_text((HERE / "Factory").read_text().replace("@VERSION@", version).replace("@ARCH@", arch)
                            .replace("@DEBSHA@", expected).replace("@HELPERSHA@", digest(helper)))
        launcher.chmod(0o755)
        subprocess.run(["bash", "-n", launcher], check=True)
        svg = (ROOT / "packaging/ubuntu/engineer-factory.svg").read_text()
        svg = svg.replace('width="128" height="128"', 'width="1024" height="1024"', 1)
        pixels = Rsvg.Handle.new_from_data(svg.encode()).get_pixbuf()
        Image.frombytes("RGBA", (1024, 1024), pixels.get_pixels()).save(resources / "Factory.icns")
        metadata = dict(CFBundleName="Engineer Factory", CFBundleIdentifier="io.github.ayrtonmsa.EngineerFactory.Setup",
                        CFBundlePackageType="APPL", CFBundleExecutable="Factory", CFBundleIconFile="Factory",
                        CFBundleShortVersionString=release, CFBundleVersion=build_number)
        (contents / "Info.plist").write_bytes(plistlib.dumps(metadata))
        archive = stage / "assistant.zip"
        with ZipFile(archive, "x", ZIP_STORED) as bundle:
            for file in sorted(contents.rglob("*")):
                if file.is_file():
                    bundle.write(file, file.relative_to(stage))
        with ZipFile(archive) as bundle:
            if bundle.testzip() is not None:
                raise ValueError("Damaged archive.")
        os.link(archive, output)
        print(digest(output), output)


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit("Expected guest.deb, trusted SHA-256 and a new ZIP file path.")
    build(Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3]))
