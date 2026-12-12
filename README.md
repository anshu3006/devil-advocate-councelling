# AGORA

**A council of AI agents that argue before you decide.**

AI chatbots answer life decisions with one confident, agreeable answer. AGORA does the opposite: a council of AI experts debates your dilemma live, cross-examines each other, and returns a decision brief showing where they agree, where they truly disagree, and the one or two questions only you can answer. AGORA never decides for you.

Built by Team ONE WAVE for HACK-Z 2026.

## How it works

1. **Ask:** describe your dilemma and set priority sliders (money, growth, stability, wellbeing). Medical, legal and financial questions show a "consult a professional" notice.
2. **Assemble:** AGORA picks experts suited to the dilemma, plus a mandatory Devil's Advocate and a Future-You who argues as you in five years.
3. **Argue:** two rounds, streamed live. In round 2 every agent must rebut the strongest opposing claim. You can interject at any time.
4. **Check:** a fact-checker labels each agent's key claim as EVIDENCE, OPINION or ASSUMPTION. A stance tracker then reports whether each agent HELD its position, SHIFTED for a stated reason, or CAVED without one.
5. **Map and advise:** a disagreement map shows who stands on each side of each split, the crux questions, and option scores re-weighted live by your sliders. The brief can be saved as a PDF.

## Models

Each role runs on its own model, so the adversary never shares a model with the experts it attacks.

| Role | Model |
|---|---|
| Expert 1, Future-You, decision brief | Gemini |
| Expert 2, fact-checker, stance tracker | GPT-OSS 120B on Groq |
| Devil's Advocate | NVIDIA Nemotron Ultra on OpenRouter |
| Picking the panel | Local Qwen via Ollama |

If a cloud key is missing or a call fails, that role falls back to the local model, so AGORA also runs fully offline (more slowly).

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
| `AGORA_ROUTE_<ROLE>=gemini\|groq\|openrouter\|ollama` | Move a role to another provider. Roles: `assemble`, `expert0`, `expert1`, `devil`, `future`, `factcheck`, `stance`, `brief` |
| `AGORA_MODEL` | Local Ollama model (default `qwen3.5:4b`) |
| `AGORA_EXPERTS`, `AGORA_ROUNDS` | Number of domain experts (default 2) and debate rounds (default 2) |

## Demo replay

Every finished debate is saved to `replays/latest.json`. Click **Save this run as the demo replay** under a brief to keep it; **Replay saved demo** then plays it back without calling any model.

## Files

- `server.py`: FastAPI backend, model routing and the debate engine (WebSocket at `/ws`)
- `static/index.html`: the whole front end, with no build step
- `replays/demo.json`: the saved demo debate
