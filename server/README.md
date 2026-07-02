# Manga Translator — OCR companion server

Optional local server that gives the extension high-quality OCR for
**Japanese** manga (vertical text). English/Polish work without it.

Uses [mokuro](https://github.com/kha-white/mokuro), which combines
comic-text-detector (finds speech bubbles) and manga-ocr (reads Japanese).

## Install (once)

Requires a regular Python 3.10–3.12 (**not** the free-threaded 3.13t build —
it lacks binary wheels for the ML dependencies, pip then tries to compile
scipy from source and fails).

```
cd server
py -V:Astral/CPython3.11.15 -m venv .venv    # or: py -3.12 -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
```

This downloads PyTorch and friends (~2 GB, CPU version is fine).

## Run (whenever you read Japanese manga)

Double-click **`start-server.bat`** in this folder — or manually:

```
cd server
.venv\Scripts\activate
python server.py
```

The **first run downloads ~450 MB of OCR models** — watch the console.
When it prints `Models ready.`, the extension popup's status dot turns green.

The server listens on `http://127.0.0.1:8787` and only accepts local
connections. Stop it with Ctrl+C.
