import asyncio
import importlib
import ssl

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from ams_api.auth import AuthService
from ams_api.database import Database, database_url
from ams_api.errors import ApiError
from ams_api.mail import Mailer
from ams_api.production import FrontendFiles, validate_production


@pytest.fixture
def production_env(monkeypatch, tmp_path):
    for key in ("DEV_AUTH", "SUPABASE_URL", "SUPABASE_ANON_KEY", "MIGRATION_DATABASE_URL", "PLATFORM_OWNER_PASSWORD"):
        monkeypatch.delenv(key, raising=False)
    for key, value in {
        "NODE_ENV": "production", "PLATFORM_SESSION_SECRET": "session-secret-with-at-least-32-characters",
        "CREDENTIAL_HANDOFF_KEY": "handoff-secret-with-at-least-32-characters",
        "WEB_ORIGINS": "https://user.example,https://mobile.example,https://platform.example",
        "USER_APP_ORIGIN": "https://user.example", "MOBILE_APP_ORIGIN": "https://mobile.example",
        "PLATFORM_APP_ORIGIN": "https://platform.example", "FRONTEND_DIST": str(tmp_path),
        "DATABASE_URL": "postgresql://ams_app:password@database.example/ams?sslmode=verify-full",
        "SMTP_HOST": "smtp.gmail.com", "SMTP_FROM": "test@example.com",
        "SMTP_USERNAME": "test@example.com", "SMTP_PASSWORD": "test-only-app-password",
    }.items(): monkeypatch.setenv(key, value)
    (tmp_path / "index.html").write_text("<html>AMS portal</html>")
    return tmp_path


def test_production_settings_fail_closed(production_env, monkeypatch):
    validate_production()
    for key, value in (("DEV_AUTH", "true"), ("PLATFORM_SESSION_SECRET", "short"), ("CREDENTIAL_HANDOFF_KEY", "short"),
                       ("WEB_ORIGINS", "https://*.example"), ("WEB_ORIGINS", "http://user.example"),
                       ("WEB_ORIGINS", "https://user.example/path"), ("FRONTEND_DIST", "missing-directory"),
                       ("MIGRATION_DATABASE_URL", "postgresql://owner:secret@host/db"), ("PLATFORM_OWNER_PASSWORD", "bootstrap-only")):
        with monkeypatch.context() as change:
            change.setenv(key, value)
            with pytest.raises(RuntimeError): validate_production()


def test_cookie_auth_without_supabase_rejects_bearer(production_env, monkeypatch):
    auth = AuthService(None)
    with pytest.raises(ApiError) as error: asyncio.run(auth.verify("forged-token"))
    assert error.value.status == 401
    with pytest.raises(ApiError): auth.issue_demo("11111111-1111-4111-8111-111111111111")
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    with pytest.raises(RuntimeError, match="both SUPABASE"): AuthService(None)


def test_database_uses_verified_tls(production_env, monkeypatch):
    import ams_api.database as module
    captured = {}
    monkeypatch.setattr(module, "create_async_engine", lambda url, **options: captured.update(url=url, **options))
    monkeypatch.setattr(module, "async_sessionmaker", lambda *args, **options: None)
    Database()
    context = captured["connect_args"]["ssl"]
    assert context.check_hostname and context.verify_mode == ssl.CERT_REQUIRED
    assert "sslmode" not in captured["url"] and captured["url"].startswith("postgresql+asyncpg://")
    for mode in ("disable", "require", "verify-ca", ""):
        monkeypatch.setenv("DATABASE_URL", "postgresql://ams_app:password@host/ams" + (f"?sslmode={mode}" if mode else ""))
        with pytest.raises(RuntimeError, match="verify-full"): database_url()


def test_mail_configuration_without_sending(production_env, monkeypatch):
    Mailer()  # Construction performs no network access and sends no message.
    monkeypatch.delenv("SMTP_PASSWORD")
    with pytest.raises(RuntimeError, match="Gmail requires"): Mailer()
    monkeypatch.setenv("SMTP_PASSWORD", "test-only-app-password")
    monkeypatch.setenv("SMTP_SECURITY", "none")
    with pytest.raises(RuntimeError, match="requires TLS"): Mailer()


def test_spa_routes_do_not_hide_api_or_asset_errors(tmp_path):
    (tmp_path / "index.html").write_text("<html>portal</html>")
    (tmp_path / "assets").mkdir()
    (tmp_path / "assets/app.js").write_text("console.log('portal')")
    app = FastAPI()
    @app.get("/api/health")
    def health(): return {"status": "ok"}
    app.mount("/", FrontendFiles(directory=tmp_path, html=True))
    with TestClient(app) as client:
        for path in ("/", "/athletes", "/calendar/week"): assert "<html>portal" in client.get(path).text
        assert client.get("/api/health").json() == {"status": "ok"}
        assert client.get("/assets/app.js").status_code == 200
        for path in ("/api", "/api/missing", "/assets/missing.js", "/assets/missing", "/missing.svg", "/.env", "/%2e%2e/.env"):
            assert client.get(path).status_code == 404
        assert client.post("/athletes").status_code == 405


def test_production_routes_and_secure_cookies(production_env, monkeypatch):
    # Reload import-time production settings; restore them for the existing tests.
    import ams_api.main as module
    class DB:
        async def verify_runtime_role(self): pass
        async def close(self): pass
    class Auth:
        demo = False
        async def platform_sign_in(self, username, password): return "test-session"
        async def verify(self, token): raise ApiError(401, "Unauthorized")
        def issue_demo(self, user_id): raise ApiError(401, "Unauthorized")
    try:
        module = importlib.reload(module)
        monkeypatch.setattr(module, "Database", DB)
        monkeypatch.setattr(module, "AuthService", lambda db: Auth())
        monkeypatch.setattr(module, "AcademyService", lambda db: None)
        with TestClient(module.app, base_url="https://platform.example") as client:
            response = client.post("/api/platform/auth/sign-in", json={"username": "platform.owner", "password": "test-password"}, headers={"Origin": "https://platform.example"})
            assert response.status_code == 204
            cookie = response.headers.get_list("set-cookie")[-1].lower()
            assert all(flag in cookie for flag in ("secure", "httponly", "samesite=strict", "path=/api"))
            assert client.get("/api/me", headers={"Authorization": "Bearer forged"}).status_code == 401
            assert client.post("/api/platform/auth/sign-in", json={"username": "platform.owner", "password": "test-password"}, headers={"Origin": "https://evil.example"}).status_code == 403
            assert client.get("/api/auth/config").json() == {"demo": False, "profiles": []}
            assert client.post("/api/auth/demo", json={"userId": "11111111-1111-4111-8111-111111111111"}, headers={"Origin": "https://platform.example"}).status_code == 401
            assert client.get("/api/missing").status_code == 404
            assert client.get("/api/docs").status_code == 404
            assert client.get("/api/openapi.json").status_code == 404
    finally:
        with monkeypatch.context() as change:
            change.setenv("NODE_ENV", "test")
            change.delenv("FRONTEND_DIST", raising=False)
            importlib.reload(module)
