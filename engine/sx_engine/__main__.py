"""Start SX Engine: python -m sx_engine

Electron passes SX_ENGINE_PORT and SX_ENGINE_TOKEN. The server only binds to 127.0.0.1.
"""
import uvicorn

from sx_engine.api.app import create_app
from sx_engine.core.config import settings


def main() -> None:
    uvicorn.run(create_app(), host="127.0.0.1", port=settings.port, log_level="info")


if __name__ == "__main__":
    main()
