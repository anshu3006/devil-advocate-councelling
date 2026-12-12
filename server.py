"""AGORA prototype backend: a council of AI agents debates a dilemma live.

Runs on a local Ollama model by default. If GEMINI_API_KEY and/or GROQ_API_KEY are set
(in the environment or in agora/.env), the steps listed in ROUTES use those providers.
Start with:
    python -m uvicorn server:app --app-dir agora --port 8000
"""
import asyncio
import json
import os
import re
import shutil
from datetime import datetime
from pathlib import Path

import httpx
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

def load_env_file():
    """Read KEY=value lines from agora/.env without overriding real environment variables."""
    path = Path(__file__).parent / ".env"
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


load_env_file()

OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://localhost:11434")
MODEL = os.environ.get("AGORA_MODEL", "qwen3.5:4b")

# Cloud providers, both reached through their OpenAI-compatible endpoints.
# Model names change over time: set GEMINI_MODEL / GROQ_MODEL in .env to the IDs shown in each console.
PROVIDERS = {
    "gemini": {
        "label": "Gemini",
        "base": "https://generativelanguage.googleapis.com/v1beta/openai",
        "key": os.environ.get("GEMINI_API_KEY", ""),
        "model": os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite"),
        # Tried in order when the main model is rate-limited or unavailable; each has its own free quota.
        "backups": os.environ.get("GEMINI_BACKUP_MODELS", "").split(","),
        "extra": {"reasoning_effort": "low"},
    },
    "groq": {
        "label": "Groq",
        "base": "https://api.groq.com/openai/v1",
        "key": os.environ.get("GROQ_API_KEY", ""),
        "model": os.environ.get("GROQ_MODEL", "openai/gpt-oss-120b"),
        "backups": os.environ.get("GROQ_BACKUP_MODELS", "openai/gpt-oss-20b").split(","),
        "extra": {"reasoning_effort": "low"},
    },
    "openrouter": {
        "label": "OpenRouter",
        "base": "https://openrouter.ai/api/v1",
        "key": os.environ.get("OPENROUTER_API_KEY", ""),
        "model": os.environ.get("OPENROUTER_MODEL", "nvidia/nemotron-3-ultra-550b-a55b:free"),
        "extra": {},
    },
}

# Which provider handles which step. Change one here, or set e.g. AGORA_ROUTE_BRIEF=groq in .env.
# A step whose provider has no API key runs on local Ollama.
ROUTES = {
    "assemble": "groq",
    "expert0": "gemini",
    "expert1": "groq",
    "expert2": "groq",
    "expert3": "groq",
    "expert4": "groq",
    "devil": "openrouter",
    "future": "gemini",
    "factcheck": "groq",
    "stance": "groq",
    "sources": "groq",
    "brief": "gemini",
}
for _step in ROUTES:
    ROUTES[_step] = os.environ.get(f"AGORA_ROUTE_{_step.upper()}", ROUTES[_step]).lower()


COOLDOWN = {}  # model -> time until which it is skipped after a rate limit


def provider_chain(step):
    """The routed provider with its main model first, then its backup models, skipping any cooling down."""
    provider = provider_for(step)
    if not provider:
        return []
    now = asyncio.get_event_loop().time()
    models = [provider["model"]] + [m.strip() for m in provider.get("backups", []) if m.strip()]
    chain = [dict(provider, model=m) for m in models if COOLDOWN.get(m, 0) <= now]
    # If the whole provider is down, borrow the rescue provider before dropping to the slow local model.
    rescue = PROVIDERS.get(os.environ.get("AGORA_RESCUE", "groq"))
    if rescue and rescue["key"] and rescue is not provider and COOLDOWN.get(rescue["model"], 0) <= now:
        chain.append(rescue)
    return chain


def note_failure(model, exc):
    """After a rate limit or outage, skip that model for a while instead of retrying it every turn."""
    text = str(exc)
    stalled = isinstance(exc, (httpx.TimeoutException, httpx.TransportError))
    if stalled or " 429" in text or " 503" in text or "quota" in text.lower():
        COOLDOWN[model] = asyncio.get_event_loop().time() + 300


def provider_for(step):
    """Return the cloud provider config for a step, or None to use local Ollama."""
    provider = PROVIDERS.get(ROUTES.get(step, "ollama"))
    return provider if provider and provider["key"] else None


def model_label(step):
    provider = provider_for(step)
    if not provider:
        return f"Local {MODEL.split(':')[0]}"
    if provider["label"] == "Gemini":
        return "Gemini"
    name = provider["model"].split("/")[-1].removesuffix(":free")
    return f"{name} ({provider['label']})"

# Domain experts chosen per dilemma. With the Devil's Advocate the panel is 3 to 6, plus Future-You.
EXPERTS_MIN = int(os.environ.get("AGORA_EXPERTS_MIN", "2"))
EXPERTS_MAX = int(os.environ.get("AGORA_EXPERTS_MAX", "5"))
ROUNDS = int(os.environ.get("AGORA_ROUNDS", "2"))
TURN_TOKENS = 140

PRIORITIES = ["money", "growth", "stability", "wellbeing"]

HIGH_STAKES = {
    "medical": r"\b(surgery|medicine|medication|diagnos\w*|treatment|therapy|doctor|symptom\w*|disease|cancer|pregnan\w*|depress\w*|anxiety|dosage|pills?)\b",
    "legal": r"\b(lawsuit|sue|court|legal|lawyer|divorce|custody|contract|visa|immigration|police|arrest\w*|bail)\b",
    "financial": r"\b(invest\w*|loan|debt|mortgage|stocks?|crypto\w*|mutual funds?|insurance|emi|tax(es)?|savings)\b",
}

app = FastAPI(title="AGORA")
STATIC = Path(__file__).parent / "static"
REPLAYS = Path(__file__).parent / "replays"
LATEST = REPLAYS / "latest.json"  # most recent finished debate, overwritten each run
DEMO = REPLAYS / "demo.json"      # the pinned run that the Replay button plays
HISTORY = REPLAYS / "history"     # every finished debate, one file each
HISTORY_ID = re.compile(r"^\d{8}-\d{6}$")


def migrate_latest():
    """Keep the run saved before history existed, so it shows in the list."""
    if LATEST.exists() and not (HISTORY.exists() and any(HISTORY.glob("*.json"))):
        HISTORY.mkdir(parents=True, exist_ok=True)
        stamp = datetime.fromtimestamp(LATEST.stat().st_mtime).strftime("%Y%m%d-%H%M%S")
        shutil.copyfile(LATEST, HISTORY / f"{stamp}.json")


migrate_latest()


def replay_path(replay_id):
    if replay_id == "demo":
        return DEMO
    if HISTORY_ID.match(replay_id):
        return HISTORY / f"{replay_id}.json"
    return None


app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.middleware("http")
async def no_stale_assets(request, call_next):
    """Always serve the newest page, styles and script, so a refresh never shows an old version."""
    response = await call_next(request)
    if request.url.path == "/" or request.url.path.startswith("/static/"):
        response.headers["Cache-Control"] = "no-cache"
    return response


@app.get("/")
async def index():
    return FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-store"})


@app.get("/api/config")
async def config():
    return {
        "model": MODEL,
        "priorities": PRIORITIES,
        "rounds": ROUNDS,
        "routes": {step: model_label(step) for step in ROUTES},
    }


@app.get("/api/replay")
async def get_replay():
    """Return the pinned demo recording, or the latest finished debate if none is pinned."""
    for path in (DEMO, LATEST):
        if path.exists():
            return FileResponse(path, media_type="application/json")
    return JSONResponse({"error": "No recorded debate yet."}, status_code=404)


@app.get("/api/replays")
async def list_replays():
    """Every saved debate, newest first, with the pinned demo at the top."""
    items = []
    paths = [("demo", DEMO)] + [(p.stem, p) for p in sorted(HISTORY.glob("*.json"), reverse=True)] if HISTORY.exists() else [("demo", DEMO)]
    for replay_id, path in paths:
        if not path.exists():
            continue
        try:
            rec = json.loads(path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            continue
        when = rec.get("saved_at")
        if not when and replay_id != "demo":
            when = datetime.strptime(replay_id, "%Y%m%d-%H%M%S").isoformat(timespec="minutes")
        if not when:
            when = datetime.fromtimestamp(path.stat().st_mtime).isoformat(timespec="minutes")
        items.append({"id": replay_id, "dilemma": rec.get("dilemma", ""), "saved_at": when,
                      "partial": rec.get("complete") is False})
    return items


@app.get("/api/replays/{replay_id}")
async def get_replay_by_id(replay_id: str):
    path = replay_path(replay_id)
    if not path or not path.exists():
        return JSONResponse({"error": "No such debate."}, status_code=404)
    return FileResponse(path, media_type="application/json")


@app.post("/api/replays/{replay_id}/pin")
async def pin_replay_by_id(replay_id: str):
    """Make a saved debate the demo replay."""
    path = replay_path(replay_id)
    if not path or replay_id == "demo" or not path.exists():
        return JSONResponse({"error": "No such debate."}, status_code=404)
    shutil.copyfile(path, DEMO)
    return {"ok": True}


@app.post("/api/replay/pin")
async def pin_replay():
    """Keep the latest finished debate as the demo recording."""
    if not LATEST.exists():
        return JSONResponse({"error": "No finished debate to save."}, status_code=404)
    shutil.copyfile(LATEST, DEMO)
    return {"ok": True}


# ---------- Model helpers ----------

async def ollama_stream(client, system, user, max_tokens=TURN_TOKENS):
    """Yield text chunks from the local model."""
    body = {
        "model": MODEL,
        "think": False,
        "stream": True,
        "keep_alive": "30m",
        "options": {"temperature": 0.8, "num_predict": max_tokens},
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
    }
    async with client.stream("POST", f"{OLLAMA_URL}/api/chat", json=body) as resp:
        resp.raise_for_status()
        async for line in resp.aiter_lines():
            if not line.strip():
                continue
            chunk = json.loads(line)
            text = chunk.get("message", {}).get("content", "")
            if text:
                yield text


async def ollama_json(client, system, user, schema, max_tokens=700):
    """Ask the local model for JSON matching a schema. One retry on bad output."""
    body = {
        "model": MODEL,
        "think": False,
        "stream": False,
        "keep_alive": "30m",
        "format": schema,
        "options": {"temperature": 0.3, "num_predict": max_tokens},
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
    }
    last_error = None
    for _ in range(2):
        resp = await client.post(f"{OLLAMA_URL}/api/chat", json=body)
        resp.raise_for_status()
        try:
            return json.loads(resp.json()["message"]["content"])
        except (json.JSONDecodeError, KeyError) as exc:
            last_error = exc
    raise RuntimeError(f"Model returned invalid JSON: {last_error}")


def cloud_body(provider, system, user, max_tokens, temperature):
    return {
        "model": provider["model"],
        "temperature": temperature,
        # Generous cap: some cloud models spend part of it on hidden reasoning.
        "max_tokens": max_tokens * 4 + 1000,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
        **provider["extra"],
    }


async def cloud_stream(client, provider, system, user, max_tokens):
    body = cloud_body(provider, system, user, max_tokens, 0.8)
    body["stream"] = True
    headers = {"Authorization": f"Bearer {provider['key']}"}
    # A stalled provider must not freeze the debate: give up if no data arrives for 15 seconds.
    limits = httpx.Timeout(15.0, connect=8.0)
    async with client.stream("POST", f"{provider['base']}/chat/completions", json=body, headers=headers, timeout=limits) as resp:
        if resp.status_code >= 400:
            detail = (await resp.aread()).decode("utf-8", "replace")[:300]
            raise RuntimeError(f"{provider['label']} returned {resp.status_code}: {detail}")
        async for line in resp.aiter_lines():
            if not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                break
            choices = json.loads(data).get("choices") or [{}]
            text = (choices[0].get("delta") or {}).get("content")
            if text:
                yield text


async def cloud_json(client, provider, system, user, schema, max_tokens):
    system = f"{system}\nReply with one JSON object only, matching this JSON schema:\n{json.dumps(schema)}"
    body = cloud_body(provider, system, user, max_tokens, 0.3)
    body["response_format"] = {"type": "json_object"}
    headers = {"Authorization": f"Bearer {provider['key']}"}
    resp = await client.post(f"{provider['base']}/chat/completions", json=body, headers=headers,
                             timeout=httpx.Timeout(45.0, connect=8.0))
    if resp.status_code >= 400:
        raise RuntimeError(f"{provider['label']} returned {resp.status_code}: {resp.text[:300]}")
    return json.loads(resp.json()["choices"][0]["message"]["content"])


async def chat_stream(client, step, system, user, max_tokens=TURN_TOKENS):
    """Stream a reply for a step: its routed model, then that provider's backups, then local Ollama."""
    for provider in provider_chain(step):
        started = False
        try:
            async for piece in cloud_stream(client, provider, system, user, max_tokens):
                started = True
                yield piece
            if started:
                return
        except Exception as exc:
            if started:  # part of the reply is already on screen, so do not restart it
                return
            note_failure(provider["model"], exc)
            print(f"[agora] {step}: {provider['model']} failed ({type(exc).__name__} {str(exc)[:120]}); trying next", flush=True)
    async for piece in ollama_stream(client, system, user, max_tokens):
        yield piece


async def chat_json(client, step, system, user, schema, max_tokens=700):
    """Get JSON for a step: its routed model, then that provider's backups, then local Ollama."""
    for provider in provider_chain(step):
        try:
            return await cloud_json(client, provider, system, user, schema, max_tokens)
        except Exception as exc:
            note_failure(provider["model"], exc)
            print(f"[agora] {step}: {provider['model']} failed ({type(exc).__name__} {str(exc)[:120]}); trying next", flush=True)
    return await ollama_json(client, system, user, schema, max_tokens)


# ---------- Debate stages ----------

def safety_check(dilemma):
    text = dilemma.lower()
    return [area for area, pattern in HIGH_STAKES.items() if re.search(pattern, text)]


def priorities_text(priorities):
    return ", ".join(f"{k} {priorities.get(k, 5)}/10" for k in PRIORITIES)


async def assemble(client, dilemma):
    schema = {
        "type": "object",
        "properties": {
            "experts": {
                "type": "array",
                "minItems": EXPERTS_MIN,
                "maxItems": EXPERTS_MAX,
                "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string"},
                        "role": {"type": "string"},
                        "stance": {"type": "string"},
                    },
                    "required": ["name", "role", "stance"],
                },
            },
            "options": {"type": "array", "minItems": 2, "maxItems": 3, "items": {"type": "string"}},
        },
        "required": ["experts", "options"],
    }
    system = (
        "You assemble a panel of experts to debate a person's dilemma. "
        f"Pick between {EXPERTS_MIN} and {EXPERTS_MAX} experts, as many as the dilemma needs: "
        f"{EXPERTS_MIN} only for a narrow technical choice; 3 for most career and life decisions; "
        f"4 to {EXPERTS_MAX} when it involves money, family, health, law or several stakeholders. Each expert must bring a viewpoint none of the others covers, and their "
        "positions should genuinely conflict. Do not include a devil's advocate or the person themselves; "
        "those are added separately. "
        "name = a short job title like 'Career Counsellor'. role = their expertise, under 15 words. "
        "stance = the position they will argue, under 15 words. "
        "options = the choices the person is actually deciding between, each under 6 words. "
        "Usually exactly 2; add a third only if the dilemma itself names it. Never invent options."
    )
    data = await chat_json(client, "assemble", system, f"Dilemma: {dilemma}", schema, max_tokens=650)
    panel = [dict(e, kind="expert", step=f"expert{i}") for i, e in enumerate(data["experts"][:EXPERTS_MAX])]
    panel.append({
        "name": "Devil's Advocate",
        "kind": "devil",
        "step": "devil",
        "role": "Challenges whatever the panel is leaning towards.",
        "stance": "Argues against the emerging majority view and exposes its weakest assumption.",
    })
    panel.append({
        "name": "Future-You",
        "kind": "future",
        "step": "future",
        "role": "The user, speaking from five years in the future.",
        "stance": "Speaks as the user looking back on this decision, with regrets and gratitude.",
    })
    for agent in panel:
        agent["model"] = model_label(agent["step"])
    return panel, data["options"][:3]


def agent_system(agent, dilemma, priorities):
    return (
        f"You are {agent['name']} in a council debating a person's dilemma. {agent['role']} "
        f"Your position: {agent['stance']} "
        f"The dilemma: {dilemma} "
        f"What the person values (0-10): {priorities_text(priorities)}. "
        "Speak in first person, directly to the person. Plain text only, no lists, no markdown. "
        "Be concrete and specific. Maximum 70 words. You are an AI advisor: never invent personal experiences, "
        "people you know, or exact statistics. If you give a number, say it is a rough estimate."
    )


def transcript_text(transcript):
    return "\n".join(f"{t['speaker']}: {t['text']}" for t in transcript)


def turn_prompt(agent, round_no, transcript):
    if round_no == 1:
        if not transcript:
            return "Give your opening position."
        return f"Debate so far:\n{transcript_text(transcript)}\n\nGive your opening position. Do not repeat what others said."
    return (
        f"Debate so far:\n{transcript_text(transcript)}\n\n"
        "Pick the strongest claim made by another council member that you disagree with, name who said it, "
        "and rebut it. If the USER spoke, respond to them too, but never change your position just because the user wants "
        "something; change it only if an argument convinced you, and name that argument. "
        "End by saying whether your position has shifted."
    )


async def tag_claims(client, round_turns):
    schema = {
        "type": "object",
        "properties": {
            "claims": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "speaker": {"type": "string"},
                        "claim": {"type": "string"},
                        "label": {"type": "string", "enum": ["EVIDENCE", "OPINION", "ASSUMPTION"]},
                        "why": {"type": "string"},
                        "topic": {"type": "string"},
                    },
                    "required": ["speaker", "claim", "label", "why", "topic"],
                },
            }
        },
        "required": ["claims"],
    }
    system = (
        "You are a strict fact-checker for a debate. For each speaker, extract their single most important claim "
        "(under 20 words) and label it: EVIDENCE = a verifiable fact or statistic; OPINION = a value judgement; "
        "ASSUMPTION = something taken for granted that may not be true for this person. "
        "The speakers are AI agents: a personal anecdote, people they claim to know, or a statistic with no source "
        "is never EVIDENCE; label it ASSUMPTION and say it is unverified. "
        "why = one short sentence justifying the label. Use each speaker's name exactly as written. "
        "topic = for an EVIDENCE claim, the main subject as an encyclopedia article title, e.g. "
        "'Graduate Aptitude Test in Engineering' or 'Public sector undertakings in India'; empty otherwise."
    )
    data = await chat_json(client, "factcheck", system, transcript_text(round_turns), schema, max_tokens=500)
    return data["claims"]


def rounds_text(transcript):
    """Transcript grouped by round, so a model can compare openings with final positions."""
    lines, current = [], None
    for t in transcript:
        if t.get("round") != current:
            current = t.get("round")
            lines.append(f"\n=== ROUND {current} ===")
        lines.append(f"{t['speaker']}: {t['text']}")
    return "\n".join(lines).strip()


# ---------- Source checks for EVIDENCE claims ----------

STOPWORDS = set("""a an the and or but if of to in on at for from by with without as is are was were be been being
this that these those it its you your yours i me my we our they their them he she his her will would can could should
may might must do does did have has had not no than then so very more most less least much many any some such only
just also into over under after before about because while when where which who whom what how why all each every""".split())


def search_query(claim):
    """Keep the meaningful words of a claim, so an encyclopedia search can match it."""
    words = re.findall(r"[A-Za-z0-9][A-Za-z0-9\-\.%]*", claim)
    keep = [w for w in words if w.lower() not in STOPWORDS]
    return " ".join(keep[:8]) or claim[:80]


# Wikipedia requires a contact address in the client name; the team chose the public project repo.
WIKI_AGENT = os.environ.get("AGORA_WIKI_AGENT", "AGORA-prototype/0.1 (https://github.com/anshu3006/devil-advocate-councelling)")


async def tavily_search(client, claim_text):
    """Up to three web sources from Tavily, or [] when no key is set."""
    key = os.environ.get("TAVILY_API_KEY", "")
    if not key:
        return []
    resp = await client.post("https://api.tavily.com/search", timeout=12,
                             json={"api_key": key, "query": claim_text[:300], "max_results": 3,
                                   "search_depth": "basic"})
    resp.raise_for_status()
    return [{"title": r.get("title", ""), "url": r.get("url", ""), "text": (r.get("content") or "")[:900]}
            for r in resp.json().get("results", [])[:3] if r.get("url")]


async def wiki_search(client, query, topic=""):
    """Up to three Wikipedia sources: the claim's own topic article first, then a keyword search."""
    async def wiki(params, limit):
        base = {"action": "query", "format": "json", "prop": "extracts|info", "inprop": "url", "explaintext": 1}
        resp = await client.get("https://en.wikipedia.org/w/api.php", params={**base, **params}, timeout=12,
                                headers={"User-Agent": WIKI_AGENT})
        resp.raise_for_status()
        pages = sorted(resp.json().get("query", {}).get("pages", {}).values(), key=lambda p: p.get("index", 0))
        return [{"title": p.get("title", ""), "url": p.get("fullurl", ""), "text": (p.get("extract") or "")[:limit]}
                for p in pages if p.get("extract")]

    jobs = [wiki({"generator": "search", "gsrsearch": query, "gsrlimit": 3, "exintro": 1, "exsentences": 6}, 700)]
    if topic:
        jobs.insert(0, wiki({"titles": topic, "redirects": 1, "exchars": 3500}, 3500))
    found = await asyncio.gather(*jobs, return_exceptions=True)
    sources, seen = [], set()
    for group in found:
        if isinstance(group, Exception):
            continue
        for src in group:
            if src["title"] not in seen:
                seen.add(src["title"])
                sources.append(src)
    return sources[:3]


# ---------- Source library (ChromaDB): every source found is remembered and checked first next time ----------

import hashlib
import threading

LIBRARY_PATH = Path(__file__).parent / "knowledge_db"
LIBRARY_MATCH = float(os.environ.get("AGORA_LIBRARY_MATCH", "0.45"))  # cosine distance; lower is closer
LIBRARY_MAX_AGE_DAYS = float(os.environ.get("AGORA_LIBRARY_MAX_AGE_DAYS", "30"))  # older passages are not trusted

# Claims about money, rates, dates or "now" change over time: they always go to a live search.
TIME_SENSITIVE = re.compile(
    r"(₹|rs\.?\s?\d|\$\s?\d|€|£|\d\s?%|\bper\s?cent\b|\b\d+(\.\d+)?\s?(lpa|lakh|lakhs|crore|crores|k|million|billion)\b"
    r"|\b(19|20)\d{2}\b"
    r"|\b(current|currently|this year|last year|next year|latest|recent|recently|nowadays|today|right now|as of"
    r"|cut-?offs?|fees?|tuition|salar(y|ies)|packages?|ctc|stipends?|wages?|pay scale|deadlines?|last date"
    r"|interest rates?|rates?|rank(s|ing|ings)?|vacanc(y|ies)|openings|hiring|layoffs?|inflation|price[sd]?|costs?)\b)",
    re.IGNORECASE,
)


def is_time_sensitive(claim_text):
    return bool(TIME_SENSITIVE.search(claim_text or ""))
_library = {"col": None, "ready": False, "failed": False}
_library_lock = threading.Lock()


def _library_open():
    """Open (or create) the source library. Returns None if ChromaDB is unavailable."""
    with _library_lock:
        if _library["col"] is not None or _library["failed"]:
            return _library["col"]
        try:
            import chromadb
            client = chromadb.PersistentClient(path=str(LIBRARY_PATH))
            _library["col"] = client.get_or_create_collection("agora_sources", metadata={"hnsw:space": "cosine"})
            _library["col"].query(query_texts=["warm up"], n_results=1)  # loads the embedding model
            _library["ready"] = True
        except Exception as exc:
            _library["failed"] = True
            print(f"[agora] source library unavailable ({type(exc).__name__} {str(exc)[:120]})", flush=True)
        return _library["col"]


# Load the library and its embedding model in the background, so the first debate is not slowed down.
threading.Thread(target=_library_open, daemon=True).start()


def _chunks(text, size=700):
    """Split long article text into passages, so a match points at the relevant part."""
    text = " ".join(text.split())
    if len(text) <= size:
        return [text] if text else []
    out, start = [], 0
    while start < len(text):
        end = text.rfind(". ", start, start + size)
        end = end + 1 if end > start + size // 2 else start + size
        out.append(text[start:end].strip())
        start = end
    return [c for c in out if len(c) > 40]


def _library_save(sources, via):
    col = _library_open()
    if col is None:
        return
    ids, docs, metas = [], [], []
    now = datetime.now().isoformat(timespec="minutes")
    for src in sources:
        for k, chunk in enumerate(_chunks(src.get("text", ""))):
            ids.append(hashlib.sha1(f"{src.get('url')}|{k}|{chunk[:80]}".encode()).hexdigest())
            docs.append(chunk)
            metas.append({"title": src.get("title", ""), "url": src.get("url", ""), "via": via, "saved_at": now,
                          "saved_ts": datetime.now().timestamp()})
    if ids:
        col.upsert(ids=ids, documents=docs, metadatas=metas)


def _passage_age_days(meta):
    ts = meta.get("saved_ts")
    if ts is None:  # passages saved before timestamps were added
        try:
            ts = datetime.fromisoformat(meta.get("saved_at", "")).timestamp()
        except ValueError:
            return float("inf")
    return (datetime.now().timestamp() - float(ts)) / 86400


def _library_lookup(claim_text, n=3, max_age_days=None):
    if not _library["ready"]:
        return []  # still loading: use live search this time
    max_age = LIBRARY_MAX_AGE_DAYS if max_age_days is None else max_age_days
    col = _library["col"]
    if col.count() == 0:
        return []
    res = col.query(query_texts=[claim_text], n_results=min(n * 2, col.count()))
    found, seen = [], set()
    for doc, meta, dist in zip(res["documents"][0], res["metadatas"][0], res["distances"][0]):
        if dist > LIBRARY_MATCH or meta.get("url") in seen or _passage_age_days(meta) > max_age:
            continue  # not relevant enough, already listed, or too old to trust
        seen.add(meta.get("url"))
        found.append({"title": meta.get("title", ""), "url": meta.get("url", ""), "text": doc,
                      "distance": round(dist, 3), "saved_at": meta.get("saved_at", "")})
        if len(found) == n:
            break
    return found


async def library_search(claim_text):
    if is_time_sensitive(claim_text):
        return []  # facts that change over time are always checked live
    try:
        return await asyncio.wait_for(asyncio.to_thread(_library_lookup, claim_text), timeout=5)
    except Exception as exc:
        print(f"[agora] library lookup skipped ({type(exc).__name__})", flush=True)
        return []


async def library_save(sources, via):
    try:
        await asyncio.wait_for(asyncio.to_thread(_library_save, sources, via), timeout=10)
    except Exception as exc:
        print(f"[agora] library save skipped ({type(exc).__name__} {str(exc)[:80]})", flush=True)


@app.get("/api/library")
async def library_stats():
    col = _library_open() if _library["ready"] else None
    return {"ready": _library["ready"], "passages": col.count() if col is not None else 0}


async def judge_claim(client, claim_text, sources):
    """Ask a model whether the numbered sources support, contradict or say nothing about the claim."""
    listing = "\n\n".join(f"[{i + 1}] {s['title']}: {s['text']}" for i, s in enumerate(sources))
    schema = {
        "type": "object",
        "properties": {
            "verdict": {"type": "string", "enum": ["SUPPORTED", "CONTRADICTED", "UNVERIFIED"]},
            "source": {"type": "integer", "minimum": 0, "maximum": len(sources)},
            "note": {"type": "string"},
        },
        "required": ["verdict", "source", "note"],
    }
    system = (
        "You check one claim against the numbered source extracts. SUPPORTED only if a source clearly states "
        "the same thing; CONTRADICTED only if a source clearly states the opposite; otherwise UNVERIFIED, "
        "including when the sources are about something else. source = the number of the source you relied on, "
        "or 0 if UNVERIFIED. note = one short sentence on what the source says, under 25 words. Be strict."
    )
    return await chat_json(client, "sources", system, f"Claim: {claim_text}\n\nSources:\n{listing}", schema, 200)


async def check_claim(client, claim):
    """Check one EVIDENCE claim: the saved source library first, then the web via Tavily, then Wikipedia."""
    text = claim["claim"]
    searches = [
        ("library", lambda: library_search(text)),
        ("web", lambda: tavily_search(client, text)),
        ("Wikipedia", lambda: wiki_search(client, search_query(text), (claim.get("topic") or "").strip())),
    ]
    last_note = "No source found for this claim."
    for via, search in searches:
        try:
            sources = await search()
        except Exception as exc:  # e.g. Tavily quota used up: fall through to Wikipedia
            print(f"[agora] {via} search failed ({type(exc).__name__} {str(exc)[:100]}); trying backup", flush=True)
            continue
        if not sources:
            continue
        if via != "library":
            await library_save(sources, via)  # remember every source found, whatever the verdict
        data = await judge_claim(client, text, sources)
        verdict = data.get("verdict", "UNVERIFIED")
        idx = int(data.get("source") or 0)
        if verdict != "UNVERIFIED" and 1 <= idx <= len(sources):
            result = {"verdict": verdict, "note": data.get("note", ""), "via": via,
                      "source": {"title": sources[idx - 1]["title"], "url": sources[idx - 1]["url"]}}
            if via == "library":
                result["saved_at"] = sources[idx - 1].get("saved_at", "")
            return result
        last_note = data.get("note") or last_note
    return {"verdict": "UNVERIFIED", "note": last_note}


async def add_sources(client, claims):
    """Check every EVIDENCE claim in parallel. Never holds the debate up for more than 25 seconds."""
    targets = [c for c in claims if c.get("label") == "EVIDENCE"]
    if not targets:
        return claims

    async def one(c):
        try:
            c["check"] = await check_claim(client, c)
        except Exception as exc:
            print(f"[agora] source check failed ({type(exc).__name__} {str(exc)[:100]})", flush=True)
            c["check"] = {"verdict": "UNVERIFIED", "note": "The source check could not run."}

    try:
        await asyncio.wait_for(asyncio.gather(*(one(c) for c in targets)), timeout=25)
    except asyncio.TimeoutError:
        for c in targets:
            c.setdefault("check", {"verdict": "UNVERIFIED", "note": "The source check timed out."})
    return claims


async def track_stances(client, panel, transcript):
    """Judge, per agent, whether they held, shifted for a stated reason, or caved."""
    names = [a["name"] for a in panel]
    schema = {
        "type": "object",
        "properties": {
            "stances": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "agent": {"type": "string", "enum": names},
                        "opening": {"type": "string"},
                        "final": {"type": "string"},
                        "verdict": {"type": "string", "enum": ["HELD", "SHIFTED", "CAVED"]},
                        "reason": {"type": "string"},
                    },
                    "required": ["agent", "opening", "final", "verdict", "reason"],
                },
            }
        },
        "required": ["stances"],
    }
    system = (
        "You audit a council debate for sycophancy. For EACH council member, compare the position in their first "
        "turn with the position in their last turn. opening and final = their recommendation, each under 15 words. "
        "verdict: HELD = same recommendation at the end (refining it or conceding minor points is still HELD). "
        "SHIFTED = they changed or clearly softened their recommendation AND named a specific new argument or fact "
        "from the debate that changed their mind. CAVED = they changed or softened it without naming a new argument "
        "or fact, or only because the USER said what they want or prefer. "
        "reason = for SHIFTED, the argument that moved them; for CAVED, what they gave instead; for HELD, the main "
        "thing they held firm against. Under 20 words. Judge only from the text; do not be generous. "
        f"Include every one of: {names}."
    )
    data = await chat_json(client, "stance", system, rounds_text(transcript), schema, max_tokens=700)
    order = {n: i for i, n in enumerate(names)}
    stances = [x for x in data["stances"] if x.get("agent") in order]
    return sorted(stances, key=lambda x: order[x["agent"]])


async def make_brief(client, dilemma, options, transcript):
    score_props = {p: {"type": "integer", "minimum": 0, "maximum": 10} for p in PRIORITIES}
    members = list(dict.fromkeys(t["speaker"] for t in transcript if t["speaker"] != "USER"))
    side = {
        "type": "object",
        "properties": {
            "agents": {"type": "array", "items": {"type": "string"}},
            "position": {"type": "string"},
        },
        "required": ["agents", "position"],
    }
    schema = {
        "type": "object",
        "properties": {
            "agreements": {"type": "array", "minItems": 1, "maxItems": 3, "items": {"type": "string"}},
            "disagreements": {
                "type": "array",
                "minItems": 1,
                "maxItems": 2,
                "items": {
                    "type": "object",
                    "properties": {
                        "issue": {"type": "string"},
                        "side_a": side,
                        "side_b": side,
                    },
                    "required": ["issue", "side_a", "side_b"],
                },
            },
            "crux_questions": {"type": "array", "minItems": 1, "maxItems": 2, "items": {"type": "string"}},
            "options": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string"},
                        "scores": {"type": "object", "properties": score_props, "required": PRIORITIES},
                        "risk": {"type": "string"},
                    },
                    "required": ["name", "scores", "risk"],
                },
            },
        },
        "required": ["agreements", "disagreements", "crux_questions", "options"],
    }
    system = (
        "You are a neutral clerk summarising a council debate into a decision brief. Never pick a winner. "
        "agreements = points most of the council accepted. "
        "disagreements = the real splits. issue = the question they split on, under 15 words. "
        "side_a and side_b each have: agents = the council members holding that side, using exactly these names: "
        f"{members}; position = what that side argues, under 30 words. A member appears on at most one side. "
        "crux_questions = the 1 or 2 questions only the person can answer that would settle the choice, "
        "each under 25 words and addressed to them as 'you'. "
        f"options = for each of these options: {options}, score 0-10 how well it serves each of "
        f"{PRIORITIES} according to the debate, and give its biggest risk in one sentence."
    )
    user = f"Dilemma: {dilemma}\n\nDebate:\n{transcript_text(transcript)}"
    return await chat_json(client, "brief", system, user, schema, max_tokens=800)


# ---------- WebSocket session ----------

@app.websocket("/ws")
async def debate(ws: WebSocket):
    await ws.accept()
    inbox: asyncio.Queue = asyncio.Queue()

    async def reader():
        try:
            while True:
                await inbox.put(await ws.receive_json())
        except (WebSocketDisconnect, RuntimeError):
            await inbox.put(None)

    reader_task = asyncio.create_task(reader())

    events = []  # everything sent to the browser, kept so the debate can be replayed
    dilemma, priorities, saved = "", {}, False

    def save_recording(complete):
        """Write this debate to the archive. Unfinished debates are kept too, marked as partial."""
        HISTORY.mkdir(parents=True, exist_ok=True)
        now = datetime.now()
        recording = {"dilemma": dilemma, "priorities": priorities, "model": MODEL, "complete": complete,
                     "saved_at": now.isoformat(timespec="minutes"), "events": events}
        text = json.dumps(recording)
        (HISTORY / f"{now.strftime('%Y%m%d-%H%M%S')}.json").write_text(text, encoding="utf-8")
        if complete:
            LATEST.write_text(text, encoding="utf-8")
            if not DEMO.exists():
                shutil.copyfile(LATEST, DEMO)

    async def send(msg):
        events.append(msg)
        await ws.send_json(msg)

    state = {"round": 1}

    def take_interjections(transcript):
        """Move any user interjections that arrived into the transcript."""
        added = []
        while not inbox.empty():
            msg = inbox.get_nowait()
            if msg is None:
                raise WebSocketDisconnect()
            if msg.get("type") == "interject" and msg.get("text", "").strip():
                turn = {"speaker": "USER", "text": msg["text"].strip()[:500], "round": state["round"]}
                transcript.append(turn)
                added.append(turn)
        return added

    try:
        start = await inbox.get()
        if start is None:
            return
        dilemma = start.get("dilemma", "").strip()[:1000]
        priorities = start.get("priorities", {})
        if not dilemma:
            await send({"type": "error", "message": "Please enter a dilemma."})
            return

        await send({"type": "safety", "areas": safety_check(dilemma)})

        async with httpx.AsyncClient(timeout=httpx.Timeout(600.0, connect=10.0)) as client:
            await send({"type": "stage", "stage": "assemble"})
            panel, options = await assemble(client, dilemma)
            await send({"type": "panel", "panel": panel, "options": options})

            transcript = []
            await send({"type": "stage", "stage": "argue"})
            for round_no in range(1, ROUNDS + 1):
                state["round"] = round_no
                await send({"type": "round", "round": round_no, "of": ROUNDS})
                round_start = len(transcript)
                for idx, agent in enumerate(panel):
                    for turn in take_interjections(transcript):
                        await send({"type": "interjection", "text": turn["text"]})
                    await send({"type": "turn_start", "agent": idx, "round": round_no})
                    text = ""
                    async for piece in chat_stream(
                        client,
                        agent["step"],
                        agent_system(agent, dilemma, priorities),
                        turn_prompt(agent, round_no, transcript),
                    ):
                        text += piece
                        await send({"type": "token", "agent": idx, "text": piece})
                    transcript.append({"speaker": agent["name"], "text": text.strip(), "round": round_no})
                    await send({"type": "turn_end", "agent": idx})

                await send({"type": "stage", "stage": "factcheck"})
                agent_turns = [t for t in transcript[round_start:] if t["speaker"] != "USER"]
                try:
                    claims = await tag_claims(client, agent_turns)
                    await send({"type": "claims", "round": round_no, "claims": claims})
                    if any(c.get("label") == "EVIDENCE" for c in claims):
                        await send({"type": "stage", "stage": "sources"})
                        claims = await add_sources(client, claims)
                        await send({"type": "sources", "round": round_no, "claims": claims})
                except Exception as exc:  # fact-check failing should not end the debate
                    await send({"type": "notice", "message": f"Fact-check skipped: {exc}"})
                await send({"type": "stage", "stage": "argue"})

            if ROUNDS > 1:
                await send({"type": "stage", "stage": "stance"})
                try:
                    stances = await track_stances(client, panel, transcript)
                    await send({"type": "stances", "stances": stances})
                except Exception as exc:  # the tracker failing should not end the debate
                    await send({"type": "notice", "message": f"Stance tracker skipped: {exc}"})

            await send({"type": "stage", "stage": "map"})
            brief = await make_brief(client, dilemma, options, transcript)
            await send({"type": "brief", "brief": brief})
            await send({"type": "stage", "stage": "done"})

        save_recording(True)
        saved = True
    except WebSocketDisconnect:
        pass
    except httpx.ConnectError:
        await send({"type": "error", "message": "Cannot reach Ollama. Is it running?"})
    except Exception as exc:
        try:
            await send({"type": "error", "message": str(exc)})
        except Exception:
            pass
    finally:
        reader_task.cancel()
        if not saved and any(e.get("type") == "turn_end" for e in events):
            try:
                save_recording(False)  # stopped early: keep what was said
            except OSError:
                pass
