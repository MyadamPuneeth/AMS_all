import os
import uvicorn

if __name__ == "__main__":
    if os.getenv("NODE_ENV") != "production": raise RuntimeError("The production entrypoint requires NODE_ENV=production.")
    uvicorn.run("ams_api.main:app", host="0.0.0.0", port=int(os.getenv("PORT", "8000")), proxy_headers=True, forwarded_allow_ips=os.getenv("FORWARDED_ALLOW_IPS", "127.0.0.1"))
