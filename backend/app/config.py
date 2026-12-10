"""Settings loaded from backend/.env (or real environment variables)."""
import os
from pathlib import Path


def _read(path: Path) -> str:
    raw = path.read_bytes()
    for enc in ("utf-8-sig", "utf-16"):  # handles a Notepad BOM and PowerShell UTF-16 files
        try:
            return raw.decode(enc)
        except UnicodeError:
            continue
    return raw.decode("utf-8", errors="ignore")


def _load_dotenv() -> None:
    path = Path(__file__).resolve().parent.parent / ".env"
    if not path.exists():
        return
    for line in _read(path).splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        # Vercel (and other hosts) must take precedence over a local dotenv file.
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


_load_dotenv()


def _list(name: str, default: str = "") -> list[str]:
    return [x.strip() for x in os.getenv(name, default).split(",") if x.strip()]


SUPABASE_URL = os.getenv("SUPABASE_URL", "").rstrip("/")
# Publishable / anon key. Never the service-role key: user requests must stay under RLS.
SUPABASE_KEY = os.getenv("SUPABASE_PUBLISHABLE_KEY", "")
_local_origins = "" if os.getenv("VERCEL") == "1" else "http://localhost:5173"
ALLOWED_ORIGINS = list(dict.fromkeys(_list("ALLOWED_ORIGINS", _local_origins) + _list("FRONTEND_URL")))
REQUEST_TIMEOUT = float(os.getenv("REQUEST_TIMEOUT_SECONDS", "30"))
MAX_BODY_BYTES = int(os.getenv("MAX_BODY_MB", "10")) * 1024 * 1024
QUOTE_TIMEZONE = os.getenv("QUOTE_TIMEZONE", "Asia/Kolkata")
AI_PROVIDER = os.getenv("AI_PROVIDER", "groq").strip().lower()
AI_API_KEY = os.getenv("AI_API_KEY", "")
_AI_PROVIDERS = {
    "groq": ("https://api.groq.com/openai/v1/chat/completions", "openai/gpt-oss-20b"),
    "openai": ("https://api.openai.com/v1/chat/completions", "gpt-4o-mini"),
}
_provider_defaults = _AI_PROVIDERS.get(AI_PROVIDER, ("", ""))
AI_API_URL = os.getenv("AI_API_URL", _provider_defaults[0]).strip()
AI_MODEL = os.getenv("AI_MODEL", _provider_defaults[1]).strip()
AI_TIMEOUT = float(os.getenv("AI_TIMEOUT_SECONDS", "45"))
# Separate PostgreSQL for the engineering workflow from the existing Supabase
# data store. Never expose this credential to the browser.
ENGINEERING_DATABASE_URL = os.getenv("ENGINEERING_DATABASE_URL", "").strip()


def missing() -> list[str]:
    return [n for n, v in (("SUPABASE_URL", SUPABASE_URL), ("SUPABASE_PUBLISHABLE_KEY", SUPABASE_KEY)) if not v]
