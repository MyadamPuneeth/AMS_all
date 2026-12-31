import os
import ssl
from contextlib import asynccontextmanager
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.engine import make_url

def database_url() -> str:
    url = os.environ.get("DATABASE_URL", "")
    if not url: raise RuntimeError("DATABASE_URL is required.")
    parsed = make_url(url)
    if parsed.drivername not in {"postgresql", "postgresql+asyncpg"}: raise RuntimeError("DATABASE_URL must use PostgreSQL.")
    if "channel_binding" in parsed.query:
        raise RuntimeError("The asyncpg runtime does not support channel_binding in DATABASE_URL. Use a compatible URL with sslmode=verify-full.")
    if os.getenv("NODE_ENV") == "production":
        if parsed.query.get("sslmode") != "verify-full" or any(key.startswith("ssl") and key != "sslmode" for key in parsed.query):
            raise RuntimeError("Production DATABASE_URL requires sslmode=verify-full; use PGSSLROOTCERT for an optional CA file.")
        # asyncpg accepts an SSL context, not libpq's sslmode keyword.
        parsed = parsed.difference_update_query(["sslmode"])
    return parsed.set(drivername="postgresql+asyncpg").render_as_string(hide_password=False)

class Database:
    def __init__(self) -> None:
        options = {"ssl": ssl.create_default_context(cafile=os.getenv("PGSSLROOTCERT") or None)} if os.getenv("NODE_ENV") == "production" else {}
        # Each running API instance can use up to three connections.
        pool = {"pool_size": 2, "max_overflow": 1} if os.getenv("NODE_ENV") == "production" else {}
        self.engine = create_async_engine(database_url(), pool_pre_ping=True, connect_args=options, **pool)
        self.sessions = async_sessionmaker(self.engine, expire_on_commit=False)

    async def verify_runtime_role(self) -> None:
        async with self.sessions() as session:
            row = (await session.execute(text("SELECT current_user, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user"))).mappings().first()
            # A migration owner can bypass RLS, so fail fast if it reaches request handling.
            if not row or row["current_user"] != "ams_app" or row["rolsuper"] or row["rolbypassrls"]:
                raise RuntimeError("DATABASE_URL must use the restricted ams_app role, not the migration owner.")

    @asynccontextmanager
    async def as_actor(self, actor, academy_id=None):
        async with self.sessions.begin() as session:
            # `true` makes each setting transaction-local, preventing pooled connections
            # from carrying one actor's tenant context into a later request.
            await session.execute(text("SELECT set_config('app.actor', :actor, true), set_config('app.email', :email, true), set_config('app.academy', :academy, true)"), {"actor": str(actor.id), "email": actor.email.lower(), "academy": str(academy_id or "")})
            yield session

    async def close(self) -> None: await self.engine.dispose()
