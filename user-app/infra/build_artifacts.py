"""Build the three portals and package only production code, using locked dependencies."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]


def archive(files, destination):
    with zipfile.ZipFile(destination, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as output:
        for name, content in sorted(files.items()):
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.external_attr = 0o100644 << 16
            output.writestr(info, content, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)


if __name__ == "__main__":
    subprocess.run(["node", "runtime/scripts/sync-runtime.mjs", "--check"], cwd=ROOT, check=True)
    requirements = subprocess.check_output([sys.executable, "-m", "uv", "export", "--project", str(ROOT / "runtime/api"), "--locked", "--no-dev", "--no-emit-project", "--no-header", "--format", "requirements-txt"], cwd=ROOT, env={**os.environ, "UV_CACHE_DIR": str(ROOT / ".local/uv-cache")})
    api = ROOT / "runtime/api/ams_api"
    common = {"ams_api/" + file.relative_to(api).as_posix(): file.read_bytes() for file in api.rglob("*.py") if "__pycache__" not in file.parts}
    common["requirements.txt"] = requirements
    common["uv.lock"] = (ROOT / "runtime/api/uv.lock").read_bytes()
    release_id = hashlib.sha256(requirements + b"".join(common[name] for name in sorted(common))).hexdigest()[:12]
    # Timestamped releases retain earlier artifacts rather than replacing a rollback copy.
    from datetime import datetime, timezone
    destination = ROOT / ".local/releases" / (datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ") + "-" + release_id)
    destination.mkdir(parents=True)
    manifest = {}
    for name in ("user-app", "super-admin-app", "mobile-app"):
        app = ROOT if name == "user-app" else ROOT.parent / name
        subprocess.run(["npm.cmd" if os.name == "nt" else "npm", "run", "build"], cwd=app, check=True)
        files = dict(common)
        files.update({"frontend/" + file.relative_to(app / "dist").as_posix(): file.read_bytes() for file in (app / "dist").rglob("*") if file.is_file()})
        assert "frontend/index.html" in files
        if any(part.startswith(".") for name in files for part in Path(name).parts):
            raise RuntimeError("Hidden files are forbidden in production artifacts.")
        artifact = destination / f"{name}.zip"
        archive(files, artifact)
        manifest[name] = {"file": artifact.name, "sha256": hashlib.sha256(artifact.read_bytes()).hexdigest()}
    (destination / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"Production artifacts: {destination}")
