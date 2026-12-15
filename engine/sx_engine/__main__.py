"""Start SX Engine: python -m sx_engine

Electron passes SX_ENGINE_PORT and SX_ENGINE_TOKEN. The server only binds to 127.0.0.1.
"""
import logging
import re

import uvicorn

from sx_engine.api.app import create_app
from sx_engine.core.config import settings

_TOKEN_RE = re.compile(r"((?:token|sig)=)[^&\s\"']+")


class RedactTokens(logging.Filter):
    """The WebSocket URL carries the engine token; never write it to a log."""

    def filter(self, record: logging.LogRecord) -> bool:
        if record.args:
            record.args = tuple(_TOKEN_RE.sub(r"\1***", a) if isinstance(a, str) else a for a in record.args)
        if isinstance(record.msg, str):
            record.msg = _TOKEN_RE.sub(r"\1***", record.msg)
        return True


class QuietClientResets(logging.Filter):
    """Windows logs a scary traceback whenever the video player cancels a request while seeking. Harmless."""

    def filter(self, record: logging.LogRecord) -> bool:
        exc = record.exc_info[1] if record.exc_info else None
        return not (isinstance(exc, ConnectionResetError) and "_call_connection_lost" in record.getMessage())


def main() -> None:
    logging.getLogger("asyncio").addFilter(QuietClientResets())
    logging.getLogger("uvicorn.access").addFilter(RedactTokens())
    logging.getLogger("uvicorn.error").addFilter(RedactTokens())
    uvicorn.run(create_app(), host="127.0.0.1", port=settings.port, log_level="info", ws="websockets")


if __name__ == "__main__":
    main()
