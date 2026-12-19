"""A model picked in the terminal is asked of the engine; the chat never says it switched (R3).

The engine answers every /model itself: a `[System]` line with what happened (switched, loads
next, refused by name, failed and what serves now) and a fresh session.ready naming the model
that serves. Until R3 the picker wrote "Model switched to <name>" into the chat before it had
even sent the request: on a refusal, on a failure and with no engine connected alike. A typed
`/model <name>` already said only "Asked the engine for model <name>...".

The real WorkspaceScreen, mounted in a small host app. The picker screen itself is not opened
(it would ask a live Ollama for its models): its callback is taken from push_screen and called
with the name a person picked, as Textual would.
"""
import asyncio

from textual.app import App

from localcode_tui.screens.workspace import WorkspaceScreen


class Host(App):
    """Stands in for LocalCodeApp where the workspace touches it: switch_model and push_screen."""

    def __init__(self, connected: bool = True, provider: str = ""):
        super().__init__()
        self.connected = connected
        self.engine_provider = provider
        self.asked: list[str] = []
        self.sent: list = []

    def send_command(self, cmd) -> None:
        self.sent.append(cmd)

    def on_mount(self) -> None:
        self.push_screen(WorkspaceScreen())

    def switch_model(self, model: str) -> bool:
        """As LocalCodeApp.switch_model: the request is sent only to a connected engine."""
        self.asked.append(model)
        return self.connected


async def _pick(connected: bool, picked: str, provider: str = ""):
    """Open the picker from the workspace, pick `picked` ("" is a cancel), and return what the chat showed."""
    app = Host(connected=connected, provider=provider)
    async with app.run_test() as pilot:
        await pilot.pause()
        screen = app.screen
        assert isinstance(screen, WorkspaceScreen)
        shown: list[str] = []
        chat = screen.query_one("#chat")
        real = chat.add_system_message
        chat.add_system_message = lambda text: (shown.append(text), real(text))[1]
        captured = []
        real_push = app.push_screen
        app.push_screen = lambda s, callback=None, **kw: captured.append((s, callback))
        screen.action_pick_model()
        app.push_screen = real_push
        assert len(captured) == 1, "the picker was not opened"
        app.opened = captured[0][0]
        if app.opened.by_profile:
            # What the mounted picker does first: ask the engine for its profiles.
            app.opened._ask_profiles()
        await captured[0][1](picked)
        await pilot.pause()
    return app, shown


def test_a_pick_is_asked_and_nothing_says_it_switched():
    app, shown = asyncio.run(_pick(connected=True, picked="qwen4"))
    assert app.asked == ["qwen4"]
    assert not any("switched" in s.lower() for s in shown), shown
    assert any("Asked the engine for model" in s and "qwen4" in s for s in shown), shown


def test_a_pick_with_no_engine_asks_nothing_and_claims_nothing():
    app, shown = asyncio.run(_pick(connected=False, picked="qwen4"))
    assert app.asked == ["qwen4"]  # tried; the app itself says it is not connected
    assert not any("switched" in s.lower() or "Asked the engine" in s for s in shown), shown


def test_a_cancelled_pick_asks_nothing_and_says_nothing():
    app, shown = asyncio.run(_pick(connected=True, picked=""))
    assert app.asked == []
    assert shown == []


async def _typed(connected: bool, text: str):
    """Type `text` into the workspace as a slash command and return what the chat showed."""
    app = Host(connected=connected)
    async with app.run_test() as pilot:
        await pilot.pause()
        screen = app.screen
        shown: list[str] = []
        chat = screen.query_one("#chat")
        real = chat.add_system_message
        chat.add_system_message = lambda text: (shown.append(text), real(text))[1]
        screen._handle_slash_command(text)
        await pilot.pause()
    return app, shown


def test_a_typed_model_is_asked_the_same_way():
    app, shown = asyncio.run(_typed(True, "/model qwen4"))
    assert app.asked == ["qwen4"]
    assert any("Asked the engine for model" in s and "qwen4" in s for s in shown), shown
    assert not any("switched" in s.lower() for s in shown), shown


def test_a_typed_model_with_no_engine_claims_nothing():
    app, shown = asyncio.run(_typed(False, "/model qwen4"))
    assert not any("Asked the engine" in s for s in shown), shown


def test_the_picker_is_opened_for_the_provider_the_engine_said():
    from localcode_tui.protocol import ProfileListCommand
    app, _ = asyncio.run(_pick(connected=True, picked="", provider="llama-cpp"))
    assert app.opened.by_profile is True
    # Its request for the list goes to the engine as profile.list.
    assert len(app.sent) == 1 and isinstance(app.sent[0], ProfileListCommand)
    app, _ = asyncio.run(_pick(connected=True, picked="", provider="ollama"))
    assert app.opened.by_profile is False
