"""The sidebar's GPU line comes from the server that serves the engine's model, or says nothing (R3).

On every session.ready the terminal asked Ollama what it had loaded (`/api/ps`) and showed the
first model as the GPU's. Under llama.cpp, Ollama is not the engine's model server: what Ollama
holds there is another program's model (one of the owner's apps), shown as if it were CynCo's.
Now Ollama is asked only when the engine says Ollama serves (or says nothing, an engine from before
R3), at the address the terminal is configured with; under any other provider the line is cleared.
"""
import asyncio
import json
from types import SimpleNamespace
from unittest.mock import patch

from localcode_tui.app import LocalCodeApp


class Sidebar:
    def __init__(self):
        self.gpu = None

    def set_gpu_info(self, info: str) -> None:
        self.gpu = info


class Answer:
    def __init__(self, body: dict):
        self.body = json.dumps(body).encode()

    def read(self):
        return self.body


def _session_ready(provider: str, base_url: str = "http://127.0.0.1:11434"):
    """Hand session.ready to the app's handler; return the sidebar and the URLs Ollama was asked at."""
    sidebar = Sidebar()
    asked: list[str] = []

    def urlopen(url, timeout=None):
        asked.append(url)
        return Answer({"models": [{"name": "an-apps-model:7b", "size_vram": 8 * 1024**3}]})

    fake = SimpleNamespace(
        screen=object(), engine_provider=provider, config=SimpleNamespace(base_url=base_url),
        query_one=lambda *_: sidebar,
    )

    async def run():
        with patch("urllib.request.urlopen", side_effect=urlopen):
            LocalCodeApp._handle_session_ready(fake, SimpleNamespace(model="m"))
            for _ in range(5):
                await asyncio.sleep(0)

    asyncio.run(run())
    return sidebar, asked


def test_under_llama_cpp_ollama_is_not_asked_and_the_line_says_nothing():
    sidebar, asked = _session_ready("llama-cpp")
    assert asked == []
    assert sidebar.gpu == ""


def test_under_ollama_it_is_asked_at_the_configured_address():
    sidebar, asked = _session_ready("ollama", "http://127.0.0.1:11999")
    assert asked == ["http://127.0.0.1:11999/api/ps"]
    assert sidebar.gpu.startswith("an-apps-model:7b")


def test_an_engine_that_does_not_say_its_provider_keeps_the_old_line():
    sidebar, asked = _session_ready("")
    assert asked == ["http://127.0.0.1:11434/api/ps"]
