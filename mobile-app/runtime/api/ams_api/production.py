import os
from pathlib import Path
from urllib.parse import urlsplit

from starlette.exceptions import HTTPException
from starlette.staticfiles import StaticFiles


def validate_production() -> None:
    if os.getenv("NODE_ENV") != "production": return
    if os.getenv("DEV_AUTH") == "true": raise RuntimeError("DEV_AUTH is forbidden in production.")
    for key in ("PLATFORM_SESSION_SECRET", "CREDENTIAL_HANDOFF_KEY"):
        if len(os.getenv(key, "")) < 32: raise RuntimeError(f"{key} must contain at least 32 characters.")
    if any(os.getenv(key) for key in ("MIGRATION_DATABASE_URL", "PLATFORM_OWNER_PASSWORD")):
        raise RuntimeError("Migration and bootstrap credentials must not be installed in the runtime.")
    origins = os.getenv("WEB_ORIGINS", "").split(",")
    for origin in origins:
        value = urlsplit(origin)
        if origin != origin.strip() or value.scheme != "https" or not value.hostname or value.username or value.password or value.path or value.query or value.fragment or "*" in origin:
            raise RuntimeError("WEB_ORIGINS must contain exact HTTPS origins, without paths or wildcards.")
    for key in ("USER_APP_ORIGIN", "MOBILE_APP_ORIGIN", "PLATFORM_APP_ORIGIN"):
        if os.getenv(key) not in origins: raise RuntimeError(f"{key} must be included in WEB_ORIGINS.")
    validate_frontend_dist()


def validate_frontend_dist(*, required: bool = False) -> None:
    directory = os.getenv("FRONTEND_DIST")
    if directory and (Path(directory) / "index.html").is_file():
        return
    if directory or required:
        raise RuntimeError("FRONTEND_DIST must contain a built frontend index.html.")


class FrontendFiles(StaticFiles):
    """Use native safe file serving; fall back to the SPA only for page routes."""
    async def get_response(self, path, scope):
        path = path.replace(os.sep, "/")
        if path == "api" or path.startswith("api/") or any(part.startswith(".") for part in path.split("/") if part != "."):
            raise HTTPException(404)
        try:
            return await super().get_response(path, scope)
        except HTTPException as error:
            if error.status_code != 404 or Path(path).suffix or path.startswith("assets/"): raise
            return await super().get_response("index.html", scope)
