import os

if os.getenv("NODE_ENV") != "production":
    raise RuntimeError("The Vercel entrypoint requires NODE_ENV=production.")

from ams_api.main import app
