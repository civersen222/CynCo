"""The picker lists what the engine can switch to: its profiles under llama.cpp, Ollama's models otherwise (R3).

Until R3 the picker asked Ollama for its installed models whatever the engine ran. Under llama.cpp
a model is switched by profile (`/model <profile>`, engine/llama/modelSwitch.ts), so the list was
the wrong one: Ollama tags the engine refuses by name, or "No models found ... ollama serve" when
Ollama was not running at all. The engine now says which provider serves on session.ready, and
the picker asks the engine for its profiles (`profile.list`) when that provider is llama.cpp.

The real ModelPicker in a small host app. Ollama is never asked: `fetch_local_models` is replaced,
and a call to it under llama.cpp fails the test.
"""
import asyncio
from unittest.mock import patch

from textual.app import App
from textual.widgets import OptionList

from localcode_tui.protocol import ProfileListEvent, ProfileListCommand, parse_event, serialize_command
from localcode_tui.screens.model_picker import ModelPicker


class Host(App):
    def __init__(self, picker: ModelPicker):
        super().__init__()
        self.picker = picker
        self.result = None

    def on_mount(self) -> None:
        def done(value):
            self.result = value
        self.push_screen(self.picker, done)


async def _open(picker: ModelPicker, then):
    app = Host(picker)
    async with app.run_test() as pilot:
        await pilot.pause()
        await then(app, pilot)
        await pilot.pause()
    return app


def test_session_ready_carries_the_provider():
    event = parse_event('{"type": "session.ready", "model": "qwen4-35b-a3b", "contextLength": 262144, "provider": "llama-cpp"}')
    assert event.provider == "llama-cpp"
    # An engine from before R3 says nothing; the field is empty, never a guess.
    assert parse_event('{"type": "session.ready", "model": "m", "contextLength": 1}').provider == ""


def test_the_profile_list_command_is_what_the_engine_reads():
    assert serialize_command(ProfileListCommand()) == '{"type": "profile.list"}'


def test_under_llama_cpp_the_engine_is_asked_for_its_profiles_and_ollama_is_not():
    asked = []

    async def then(app, pilot):
        assert asked == ["profiles"]
        app.picker.handle_profile_list(ProfileListEvent(profiles=[
            {"name": "qwen4", "scope": "user", "active": True},
            {"name": "qwen4-uncensored", "scope": "user", "active": False},
        ]))
        await pilot.pause()
        options = app.picker.query_one("#model-list", OptionList)
        labels = [str(options.get_option_at_index(i).prompt) for i in range(options.option_count)]
        assert labels[0].startswith("qwen4") and "serving" in labels[0]
        assert labels[1].startswith("qwen4-uncensored") and "serving" not in labels[1]
        options.highlighted = 1
        await pilot.click("#select")

    with patch("localcode_tui.screens.model_picker.fetch_local_models", side_effect=AssertionError("Ollama was asked under llama.cpp")):
        app = asyncio.run(_open(ModelPicker(provider="llama-cpp", ask_profiles=lambda: asked.append("profiles")), then))
    # The profile's name is what /model is sent, never a model file's name.
    assert app.result == "qwen4-uncensored"


def test_under_llama_cpp_an_engine_with_no_profiles_says_so():
    async def then(app, pilot):
        app.picker.handle_profile_list(ProfileListEvent(profiles=[]))
        await pilot.pause()
        text = " ".join(str(w.render()) for w in app.picker.query("Static"))
        assert "no profiles" in text.lower()
        assert "ollama" not in text.lower()

    with patch("localcode_tui.screens.model_picker.fetch_local_models", side_effect=AssertionError("Ollama was asked")):
        asyncio.run(_open(ModelPicker(provider="llama-cpp", ask_profiles=lambda: None), then))


def test_under_ollama_its_installed_models_are_listed_as_before():
    async def then(app, pilot):
        for _ in range(20):
            if app.picker.query("#model-list"):
                break
            await pilot.pause()
        options = app.picker.query_one("#model-list", OptionList)
        assert options.option_count == 1
        assert str(options.get_option_at_index(0).prompt).startswith("qwen3.6")

    with patch("localcode_tui.screens.model_picker.fetch_local_models", return_value=[("qwen3.6", "20.0GB")]) as fetched:
        asyncio.run(_open(ModelPicker(provider="ollama", ask_profiles=lambda: (_ for _ in ()).throw(AssertionError("profiles asked under Ollama"))), then))
    fetched.assert_called_once()


def test_the_app_hands_the_profile_list_to_an_open_picker():
    from localcode_tui.app import LocalCodeApp
    picker = ModelPicker(provider="llama-cpp", ask_profiles=lambda: None)
    app = LocalCodeApp.__new__(LocalCodeApp)
    with patch.object(LocalCodeApp, "screen", new_callable=lambda: property(lambda self: picker)), \
         patch.object(ModelPicker, "handle_profile_list") as handled:
        event = ProfileListEvent(profiles=[{"name": "qwen4", "scope": "user", "active": True}])
        LocalCodeApp._handle_profile_list(app, event)
    handled.assert_called_once_with(event)


def test_a_picker_waiting_for_the_engine_can_be_closed_and_escaped():
    """An engine that never answers (stopped after its session.ready) must not trap the picker."""
    async def then(app, pilot):
        assert app.picker.query("#close"), "no way out while the engine is asked"
        await pilot.press("escape")
        await pilot.pause()

    with patch("localcode_tui.screens.model_picker.fetch_local_models", side_effect=AssertionError("Ollama was asked")):
        app = asyncio.run(_open(ModelPicker(provider="llama-cpp", ask_profiles=lambda: None), then))
    assert app.result == ""


def test_a_second_answer_changes_nothing_and_raises_nothing():
    async def then(app, pilot):
        app.picker.handle_profile_list(ProfileListEvent(profiles=[]))
        await pilot.pause()
        app.picker.handle_profile_list(ProfileListEvent(profiles=[]))
        app.picker.handle_profile_list(ProfileListEvent(profiles=[{"name": "qwen4", "scope": "user", "active": True}]))
        await pilot.pause()
        assert len(app.picker.query("#close")) == 1
        assert not app.picker.query("#model-list")

    with patch("localcode_tui.screens.model_picker.fetch_local_models", side_effect=AssertionError("Ollama was asked")):
        asyncio.run(_open(ModelPicker(provider="llama-cpp", ask_profiles=lambda: None), then))


def test_under_another_provider_neither_list_is_offered():
    """openai-compat: a model is named with /model <name>; Ollama's models are not what that server has."""
    async def then(app, pilot):
        text = " ".join(str(w.render()) for w in app.picker.query("Static"))
        assert "/model <name>" in text and "openai-compat" in text
        assert app.picker.query("#close")

    with patch("localcode_tui.screens.model_picker.fetch_local_models", side_effect=AssertionError("Ollama was asked")):
        asyncio.run(_open(ModelPicker(provider="openai-compat", ask_profiles=lambda: (_ for _ in ()).throw(AssertionError("profiles asked"))), then))


def test_the_app_keeps_the_provider_the_engine_says():
    from unittest.mock import MagicMock
    from localcode_tui.app import LocalCodeApp
    from localcode_tui.protocol import SessionReadyEvent
    with patch("localcode_tui.app.load_config") as load:
        load.return_value = MagicMock(model="qwen4-35b-a3b")
        app = LocalCodeApp()
    assert app.engine_provider == ""
    with patch.object(LocalCodeApp, "notify"), patch.object(LocalCodeApp, "_handle_session_ready"):
        app.on_local_code_app_engine_event_received(MagicMock(event=SessionReadyEvent(model="qwen4-35b-a3b", provider="llama-cpp")))
    assert app.engine_provider == "llama-cpp"
