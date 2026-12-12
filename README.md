# AGORA

**A council of AI agents that argue before you decide.**

AI chatbots answer life decisions with one confident, agreeable answer. AGORA does the opposite: a council of AI experts debates your dilemma live, cross-examines each other, and returns a decision brief showing where they agree, where they truly disagree, and the one or two questions only you can answer. AGORA never decides for you.

Built by Team ONE WAVE for HACK-Z 2026.

## How it works

1. **Ask:** describe your dilemma and set priority sliders (money, growth, stability, wellbeing). Medical, legal and financial questions show a "consult a professional" notice.
2. **Assemble:** AGORA picks 2 to 5 domain experts suited to the dilemma (more for dilemmas involving money, family, health or several stakeholders). With the mandatory Devil's Advocate that makes a panel of 3 to 6, plus a Future-You who argues as you in five years.
3. **Argue:** two rounds, streamed live. In round 2 every agent must rebut the strongest opposing claim. You can interject at any time.
4. **Check:** a fact-checker labels each agent's key claim as EVIDENCE, OPINION or ASSUMPTION. Each EVIDENCE claim is first matched against AGORA's own source library (ChromaDB, stored in `knowledge_db/`), then searched on the web through Tavily (if `TAVILY_API_KEY` is set), with Wikipedia as the backup. Every source found is saved to the library, so similar claims later are checked instantly and offline. The library only answers stable facts: claims about money, rates, dates, rankings or the present (for example cut-offs, fees, salaries, "this year") always go to a live search, and saved passages expire after 30 days. Library sources show the date they were saved. Each claim is marked SUPPORTED, CONTRADICTED or UNVERIFIED, with a link to the source it relied on. A stance tracker then reports whether each agent HELD its position, SHIFTED for a stated reason, or CAVED without one.
5. **Map and advise:** a disagreement map shows who stands on each side of each split, the crux questions, and option scores re-weighted live by your sliders. The brief can be saved as a PDF.

## Models

Each role runs on its own model, so the adversary never shares a model with the experts it attacks.

| Role | Model |
|---|---|
| Expert 1, Future-You, decision brief | Gemini 3.5 Flash-Lite |
| Other experts, picking the panel, fact-checker, source checks, stance tracker | GPT-OSS 120B on Groq (backup GPT-OSS 20B) |
| Devil's Advocate | NVIDIA Nemotron Ultra on OpenRouter |
| Fallback for every role | Local Qwen via Ollama |

If a model is rate-limited, stalls for 15 seconds or is unavailable, AGORA tries that provider's backup model, then Groq as a rescue, then the local model, so it also runs fully offline (more slowly). A failed model is skipped for five minutes.

Free tiers are small: on our key, Gemini 3.5 Flash allowed 20 requests a day, about four debates; the backup model has its own quota.

## Setup

Requirements: Python 3.10+ and [Ollama](https://ollama.com) with the local model:

```
ollama pull qwen3.5:4b
pip install -r requirements.txt
```

Copy `.env.example` to `.env` and add your keys (all optional):

```
GEMINI_API_KEY=...
GROQ_API_KEY=...
OPENROUTER_API_KEY=...
```

Never commit `.env`; it is listed in `.gitignore`.

Run from the folder that contains `agora`:

```
python -m uvicorn server:app --app-dir agora --port 8000
```

Then open http://localhost:8000.

## Settings

All optional, in `.env`:

| Setting | Purpose |
|---|---|
| `GEMINI_MODEL`, `GROQ_MODEL`, `OPENROUTER_MODEL` | Model ID for each provider |
| `GEMINI_BACKUP_MODELS`, `GROQ_BACKUP_MODELS` | Comma-separated backup model IDs |
| `AGORA_ROUTE_<ROLE>=gemini\|groq\|openrouter\|ollama` | Move a role to another provider. Roles: `assemble`, `expert0` to `expert4`, `devil`, `future`, `factcheck`, `stance`, `brief` |
| `AGORA_MODEL` | Local Ollama model (default `qwen3.5:4b`) |
| `AGORA_EXPERTS_MIN`, `AGORA_EXPERTS_MAX` | Range of domain experts per dilemma (default 2 to 5) |
| `AGORA_ROUNDS` | Debate rounds (default 2) |
| `AGORA_LIBRARY_MAX_AGE_DAYS` | Days a saved source is trusted before it is searched again (default 30) |

## Demo replay

Every debate is saved to `replays/history/` and listed on the Archive page; unfinished ones are marked partial. Click **Save this run as the demo replay** under a brief to keep it; **Replay saved demo** then plays it back without calling any model.

## Files

- `server.py`: FastAPI backend, model routing and the debate engine (WebSocket at `/ws`)
- `static/index.html`, `static/agora.css`, `static/agora.js`: the front end (Home, Council, Method and Archive pages), with no build step
- `replays/demo.json`: the saved demo debate
