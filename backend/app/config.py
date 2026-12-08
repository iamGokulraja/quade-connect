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
        os.environ[k.strip()] = v.strip().strip('"').strip("'")


_load_dotenv()


def _list(name: str, default: str = "") -> list[str]:
    return [x.strip() for x in os.getenv(name, default).split(",") if x.strip()]


SUPABASE_URL = os.getenv("SUPABASE_URL", "").rstrip("/")
# Publishable / anon key. Never the service-role key: user requests must stay under RLS.
SUPABASE_KEY = os.getenv("SUPABASE_PUBLISHABLE_KEY", "")
ALLOWED_ORIGINS = _list("ALLOWED_ORIGINS", "http://localhost:5173")
REQUEST_TIMEOUT = float(os.getenv("REQUEST_TIMEOUT_SECONDS", "30"))
MAX_BODY_BYTES = int(os.getenv("MAX_BODY_MB", "10")) * 1024 * 1024
QUOTE_TIMEZONE = os.getenv("QUOTE_TIMEZONE", "Asia/Kolkata")
AI_API_KEY = os.getenv("AI_API_KEY", "")
AI_API_URL = os.getenv("AI_API_URL", "https://api.openai.com/v1/chat/completions")
AI_MODEL = os.getenv("AI_MODEL", "gpt-4o-mini")
AI_TIMEOUT = float(os.getenv("AI_TIMEOUT_SECONDS", "45"))


def missing() -> list[str]:
    return [n for n, v in (("SUPABASE_URL", SUPABASE_URL), ("SUPABASE_PUBLISHABLE_KEY", SUPABASE_KEY)) if not v]
