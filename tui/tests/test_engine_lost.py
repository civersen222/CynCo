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
        await _until(lambda: len(events) == 2, "the frame after the bad one")
        assert bridge.connected is True
        assert lost == []

    events, lost = _against(engine, then)
    # The bad one is said, on the way an engine's own errors take: the terminal app keeps no log a person can read.
    assert events[0].type == "session.error" and "could not be read" in events[0].error
    assert events[1].model == "qwen4-35b-a3b"
    # Closing it ourselves is not losing it.
    assert lost == []


def test_a_handler_that_fails_does_not_deafen_the_terminal_either():
    async def run():
        heard, lost = [], []

        async def engine(ws):
            await ws.send(READY)
            await ws.send(READY)
            await ws.wait_closed()

        def handler(event):
            heard.append(event)
            if len(heard) == 1:
                raise RuntimeError("no screen yet")

        async with websockets.asyncio.server.serve(engine, "127.0.0.1", 0) as server:
            bridge = EngineBridge(port=server.sockets[0].getsockname()[1], on_event=handler, on_closed=lost.append)
            with patch("localcode_tui.bridge.bridge_token", return_value=""):
                await bridge.connect(retries=3, delay=0.05)
            await _until(lambda: len(heard) == 2, "the frame after the one that failed")
            assert bridge.connected is True
            await bridge.close()
        assert lost == []
    asyncio.run(run())


def test_a_command_after_the_loss_raises_nothing_and_says_it_was_not_sent():
    async def engine(ws):
        await ws.close(code=1001, reason="going away")

    async def then(bridge, events, lost):
        await _until(lambda: lost, "the app to be told")
        assert await bridge.send(AbortCommand()) is False

    _against(engine, then)


def test_the_app_says_the_engine_is_gone_and_forgets_what_it_said():
    from localcode_tui.app import LocalCodeApp
    said, stopped = [], []
    widget = SimpleNamespace(finish_streaming=lambda: None, add_error=said.append, stop_activity=lambda: stopped.append(1))
    app = SimpleNamespace(
        _engine_busy=True, _model_asked=True, engine_provider="llama-cpp", sub_title="Model: qwen4",
        _on_every_screen=lambda kind: [widget], notify=MagicMock(), _current_message="half an ans",
    )
    LocalCodeApp._handle_engine_lost(app, "closed by the engine")
    assert (app._engine_busy, app._model_asked, app.engine_provider) == (False, False, "")
    assert "qwen4" not in app.sub_title
    app.notify.assert_called_once()
    assert app.notify.call_args.kwargs["severity"] == "error"
    assert len(said) == 1 and "closed by the engine" in said[0]
    assert stopped == [1]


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


def test_whatever_is_asked_of_a_bridge_is_something_a_bridge_has():
    """The picker called `bridge.disconnect()` under an `except: pass`; there is none, so a replaced bridge stayed open."""
    import re
    from pathlib import Path
    root = Path(__file__).parent.parent / "localcode_tui"
    asked = {name for p in root.rglob("*.py") for name in re.findall(r"\bbridge\.(\w+)\(", p.read_text(encoding="utf-8"))}
    assert {"connect", "send", "close"} <= asked
    assert [name for name in sorted(asked) if not hasattr(EngineBridge, name)] == []


class _Mounted:
    """The real app against a socket that says it is ready, then closes when told to."""

    def __init__(self):
        self.received = []

    def run(self, scenario, size=(140, 40)):
        from localcode_tui.app import LocalCodeApp

        async def main():
            leave = asyncio.Event()

            async def engine(ws):
                await ws.send(READY)

                async def listen():
                    async for frame in ws:
                        self.received.append(frame)
                ears = asyncio.create_task(listen())
                await leave.wait()
                await ws.close(code=1001)
                ears.cancel()

            async with websockets.asyncio.server.serve(engine, "127.0.0.1", 0) as server:
                app = LocalCodeApp(port=server.sockets[0].getsockname()[1], project=".")
                with patch("localcode_tui.bridge.bridge_token", return_value=""), patch("localcode_tui.app.save_config"):
                    async with app.run_test(size=size) as pilot:
                        await _until(lambda: app.engine_provider == "llama-cpp", "session.ready")

                        async def lose():
                            leave.set()
                            await _until(lambda: app.sub_title == "No engine", "the loss")
                            await pilot.pause()
                        return await scenario(app, pilot, lose)
        return asyncio.run(main())


def _typed(app, box: str, text: str):
    from textual.widgets import Input
    widget = app.screen.query_one(box, Input)
    widget.value = text
    widget.focus()


def _text(chat) -> str:
    return " ".join(" ".join(line.text for line in chat.lines).split())


def test_mounted_a_loss_under_an_open_question_reaches_the_chat_and_stops_the_worker():
    from localcode_tui.protocol import AskRequestEvent
    from localcode_tui.widgets import ChatPanel, WorkerAnimation
    from localcode_tui.widgets.ask_dialog import AskDialog
    server = _Mounted()

    async def scenario(app, pilot, lose):
        workspace = app.screen
        _typed(app, "#input", "fix the tests")
        await pilot.press("enter")
        await _until(lambda: server.received, "the message to arrive")
        worker = workspace.query_one(WorkerAnimation)
        assert worker._activity == "build"
        app._handle_ask_request(AskRequestEvent(request_id="q1", question="Which one?", options=[]))
        await _until(lambda: isinstance(app.screen, AskDialog), "the question")
        await lose()
        assert worker._activity == "idle"
        chat = workspace.query_one(ChatPanel)
        assert _text(chat).count("Engine disconnected") == 1
        # An answer given now goes nowhere, and that is said rather than dropped.
        app.screen.dismiss("the second")
        await _until(lambda: app.screen is workspace, "the question to close")
        await pilot.pause()
        return _text(chat)

    text = server.run(scenario)
    assert text.count("Not sent") == 1
    assert len(server.received) == 1


def test_mounted_a_message_typed_after_the_loss_starts_no_work_and_is_said_not_sent():
    from localcode_tui.widgets import ChatPanel, WorkerAnimation

    async def scenario(app, pilot, lose):
        await lose()
        _typed(app, "#input", "are you there")
        await pilot.press("enter")
        await pilot.pause()
        app.screen.action_stop_model()
        return _text(app.screen.query_one(ChatPanel)), app.screen.query_one(WorkerAnimation)._activity, app._engine_busy

    text, activity, busy = _Mounted().run(scenario)
    assert (activity, busy) == ("idle", False)
    assert text.count("Not sent") == 2  # the message, and the stop
    assert "Interrupted" not in text


def test_mounted_the_guided_build_screen_is_told_the_same():
    from localcode_tui.screens.vibe_loop import VibeLoopScreen
    from localcode_tui.widgets import ChatPanel, WorkerAnimation
    server = _Mounted()

    async def scenario(app, pilot, lose):
        app.push_screen(VibeLoopScreen())
        await _until(lambda: isinstance(app.screen, VibeLoopScreen), "the guided screen")
        await pilot.pause()
        already = len(server.received)
        _typed(app, "#vibe-input", "a page for my shop")
        await pilot.press("enter")
        await _until(lambda: len(server.received) > already, "the first words to arrive")
        worker = app.screen.query_one("#vibe-worker", WorkerAnimation)
        assert worker._activity != "idle"
        await lose()
        assert worker._activity == "idle"
        _typed(app, "#vibe-input", "hello?")
        await pilot.press("enter")
        await pilot.pause()
        app.screen.action_stop_model()
        return _text(app.screen.query_one("#vibe-chat", ChatPanel)), worker._activity

    text, activity = server.run(scenario)
    assert activity == "idle"
    assert text.count("Engine disconnected") == 1
    assert text.count("Not sent") == 2  # the words, and the stop
    assert "Interrupted" not in text
