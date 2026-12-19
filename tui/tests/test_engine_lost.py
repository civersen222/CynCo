"""A connection the engine ended is said, and nothing is claimed to have been sent after it (R3).

The receive loop marked the bridge disconnected only when the library raised ConnectionClosed. An
engine that ends normally (its /quit, a restart) closes with 1000 or 1001, and then the loop simply
ends: `connected` stayed True, the app was told nothing, a typed message went nowhere and a picked
model read "Asked the engine for model ...". A frame that could not be parsed ended the loop the
same way. Real websocket servers on ports of their own; no engine.
"""
import asyncio
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import websockets.asyncio.server

from localcode_tui.bridge import EngineBridge
from localcode_tui.protocol import AbortCommand

READY = '{"type": "session.ready", "model": "qwen4-35b-a3b", "contextLength": 262144, "provider": "llama-cpp"}'


async def _until(cond, what: str) -> None:
    for _ in range(400):
        if cond():
            return
        await asyncio.sleep(0.01)
    raise AssertionError(f"timed out waiting for {what}")


def _against(engine, then):
    """Connect a bridge to a server whose side of each connection is `engine(ws)`, and run `then`."""
    async def run():
        events, lost = [], []
        async with websockets.asyncio.server.serve(engine, "127.0.0.1", 0) as server:
            port = server.sockets[0].getsockname()[1]
            bridge = EngineBridge(port=port, on_event=events.append, on_closed=lost.append)
            with patch("localcode_tui.bridge.bridge_token", return_value=""):
                await bridge.connect(retries=3, delay=0.05)
            await then(bridge, events, lost)
            await bridge.close()
            assert bridge.connected is False
        return events, lost
    return asyncio.run(run())


def test_an_engine_that_closes_normally_is_gone():
    async def engine(ws):
        await ws.send(READY)
        await ws.close(code=1000, reason="")

    async def then(bridge, events, lost):
        await _until(lambda: lost, "the app to be told")
        assert bridge.connected is False
        assert len(events) == 1

    _, lost = _against(engine, then)
    assert len(lost) == 1


def test_an_engine_that_dies_is_gone_too():
    async def engine(ws):
        await ws.send(READY)
        ws.transport.abort()

    async def then(bridge, events, lost):
        await _until(lambda: lost, "the app to be told")
        assert bridge.connected is False

    _, lost = _against(engine, then)
    assert len(lost) == 1


def test_a_frame_that_cannot_be_read_does_not_deafen_the_terminal():
    async def engine(ws):
        await ws.send("not json at all")
        await ws.send(READY)
        await ws.wait_closed()

    async def then(bridge, events, lost):
        await _until(lambda: events, "the frame after the bad one")
        assert bridge.connected is True
        assert lost == []

    events, lost = _against(engine, then)
    assert events[0].model == "qwen4-35b-a3b"
    # Closing it ourselves is not losing it.
    assert lost == []


def test_a_command_after_the_loss_raises_nothing_and_says_it_was_not_sent():
    async def engine(ws):
        await ws.close(code=1001, reason="going away")

    async def then(bridge, events, lost):
        await _until(lambda: lost, "the app to be told")
        assert await bridge.send(AbortCommand()) is False

    _against(engine, then)


def test_the_app_says_the_engine_is_gone_and_forgets_what_it_said():
    from localcode_tui.app import LocalCodeApp
    said = []
    chat = SimpleNamespace(finish_streaming=lambda: None, add_error=said.append)
    app = SimpleNamespace(
        _engine_busy=True, _model_asked=True, engine_provider="llama-cpp", sub_title="Model: qwen4",
        query_one=lambda *_: chat, notify=MagicMock(), log=lambda *_: None, _current_message="half an ans",
    )
    LocalCodeApp._handle_engine_lost(app, "closed by the engine")
    assert (app._engine_busy, app._model_asked, app.engine_provider) == (False, False, "")
    assert "qwen4" not in app.sub_title
    app.notify.assert_called_once()
    assert app.notify.call_args.kwargs["severity"] == "error"
    assert len(said) == 1 and "closed by the engine" in said[0]


def test_every_bridge_the_app_builds_tells_it_of_a_loss():
    from pathlib import Path
    root = Path(__file__).parent.parent / "localcode_tui"
    sites = [line for p in root.rglob("*.py") for line in p.read_text(encoding="utf-8").splitlines()
             if "EngineBridge(" in line and "class " not in line]
    assert len(sites) == 2
    assert all("on_closed=" in line for line in sites), sites


def test_mounted_the_chat_keeps_the_half_answer_and_says_the_engine_is_gone():
    """The whole path: a real app on a real socket, the engine closing normally in the middle of an answer."""
    from localcode_tui.app import LocalCodeApp
    from localcode_tui.widgets import ChatPanel

    async def run():
        hold = asyncio.Event()

        async def engine(ws):
            await ws.send(READY)
            await ws.send('{"type": "stream.token", "text": "half an ans"}')
            await hold.wait()
            await ws.close(code=1001)

        async with websockets.asyncio.server.serve(engine, "127.0.0.1", 0) as server:
            app = LocalCodeApp(port=server.sockets[0].getsockname()[1], project=".")
            with patch("localcode_tui.bridge.bridge_token", return_value=""), patch("localcode_tui.app.save_config"):
                async with app.run_test(size=(140, 40)) as pilot:
                    await _until(lambda: app.engine_provider == "llama-cpp", "session.ready")
                    hold.set()
                    await _until(lambda: app.sub_title == "No engine", "the loss")
                    await pilot.pause()
                    assert app.switch_model("qwen4") is False
                    return " ".join(" ".join(line.text for line in app.screen.query_one(ChatPanel).lines).split())

    text = asyncio.run(run())
    assert text.count("half an ans") == 1
    assert text.count("Engine disconnected") == 1
    assert text.index("half an ans") < text.index("Engine disconnected")
