import os

# Tests must never touch the production database. An empty DATABASE_URL makes db_manager fall back to
# SQLite, and load_dotenv (which never overrides existing variables) cannot re-add the Neon URL from .env.local.
os.environ["DATABASE_URL"] = ""
os.environ["DATABASE_URL_UNPOOLED"] = ""
os.environ["ENRICH_BACKGROUND"] = "0"

# Some Windows machines block the native `impit` HTTP library that apify_client imports (Application Control).
# Every test mocks ApifyClient, so a stand-in module is enough to import it there. Real installs are untouched.
import sys
import types

try:
    import apify_client  # noqa: F401
except ImportError:
    for _name in list(sys.modules):
        if _name == "impit" or _name.startswith("impit.") or _name.startswith("apify_client"):
            del sys.modules[_name]

    class _Any:
        def __init__(self, *a, **k):
            pass

        def __getattr__(self, _):
            return _Any

    _stub = types.ModuleType("impit")
    _stub.__getattr__ = lambda name: _Any
    sys.modules["impit"] = _stub
    try:
        import apify_client  # noqa: F401
    except Exception:
        _client_stub = types.ModuleType("apify_client")
        _client_stub.ApifyClient = _Any
        sys.modules["apify_client"] = _client_stub
