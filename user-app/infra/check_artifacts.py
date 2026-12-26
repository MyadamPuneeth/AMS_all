"""Check release ZIPs against their manifest and current shared production source."""
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import zipfile
from build_artifacts import ROOT, archive

directory = Path(sys.argv[1]) if len(sys.argv) > 1 else max((ROOT / ".local/releases").iterdir())
manifest = json.loads((directory / "manifest.json").read_text())
assert set(manifest) == {"user-app", "super-admin-app", "mobile-app"}
for portal, entry in manifest.items():
    artifact = directory / entry["file"]
    assert hashlib.sha256(artifact.read_bytes()).hexdigest() == entry["sha256"], f"Checksum mismatch: {portal}"
    with zipfile.ZipFile(artifact) as zipped:
        files = {name: zipped.read(name) for name in zipped.namelist()}
    assert "frontend/index.html" in files and "ams_api/__main__.py" in files
    assert files["uv.lock"] == (ROOT / "runtime/api/uv.lock").read_bytes()
    assert b"--hash=sha256:" in files["requirements.txt"]
    for name, contents in files.items():
        path = Path(name)
        assert not path.is_absolute() and ".." not in path.parts
        assert not any(part.startswith(".") for part in path.parts)
        assert name.startswith(("frontend/", "ams_api/")) or name in {"requirements.txt", "uv.lock"}
        if name.startswith("ams_api/"): assert contents == (ROOT / "runtime/api" / name).read_bytes(), f"Stale API module: {name}"
    with tempfile.TemporaryDirectory(dir=ROOT / ".local") as temporary:
        rebuilt = Path(temporary) / "repacked.zip"
        archive(files, rebuilt)
        assert artifact.read_bytes() == rebuilt.read_bytes(), f"ZIP is not reproducible: {portal}"
print("All three artifacts verified: hashes, current API source, locked dependencies, safe contents and reproducible ZIPs.")
