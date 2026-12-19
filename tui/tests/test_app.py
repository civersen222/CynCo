"""Tests for the main LocalCode TUI application (Task 23).

Tests cover: LocalCodeApp class, event routing, main() entry point.
"""
import pytest
from unittest.mock import MagicMock, patch, AsyncMock

from textual.app import App


# ─── LocalCodeApp ─────────────────────────────────────────────

class TestLocalCodeApp:
    """Tests for the main Textual application."""

    def test_import(self):
        from localcode_tui.app import LocalCodeApp
        assert LocalCodeApp is not None

    def test_inherits_app(self):
        from localcode_tui.app import LocalCodeApp
        assert issubclass(LocalCodeApp, App)

    def test_constructor_defaults(self):
        from localcode_tui.app import LocalCodeApp
        app = LocalCodeApp()
        assert app.bridge_port == 9160
        assert app.show_setup is False
        assert app.bridge is None
        assert app._current_message == ""

    def test_constructor_custom_port(self):
        from localcode_tui.app import LocalCodeApp
        app = LocalCodeApp(port=8080)
        assert app.bridge_port == 8080

    def test_constructor_setup_flag(self):
        from localcode_tui.app import LocalCodeApp
        app = LocalCodeApp(setup=True)
        assert app.show_setup is True

    def test_has_title(self):
        from localcode_tui.app import LocalCodeApp
        assert LocalCodeApp.TITLE == "LocalCode"

    def test_has_bindings(self):
        from localcode_tui.app import LocalCodeApp
        assert LocalCodeApp.BINDINGS is not None
        # Should have at least quit and switch mode
        binding_keys = [b[0] for b in LocalCodeApp.BINDINGS]
        assert "ctrl+q" in binding_keys
        assert "ctrl+w" in binding_keys

    def test_has_send_message(self):
        from localcode_tui.app import LocalCodeApp
        assert hasattr(LocalCodeApp, "send_message")

    def test_has_action_switch_mode(self):
        from localcode_tui.app import LocalCodeApp
        assert hasattr(LocalCodeApp, "action_switch_mode")

    def test_has_action_quit(self):
        from localcode_tui.app import LocalCodeApp
        assert hasattr(LocalCodeApp, "action_quit")

    def test_loads_config(self):
        from localcode_tui.app import LocalCodeApp
        app = LocalCodeApp()
        assert app.config is not None
        assert hasattr(app.config, "ui")

    def test_event_handler_methods(self):
        """App should have handlers for all protocol events."""
        from localcode_tui.app import LocalCodeApp
        app = LocalCodeApp()
        assert hasattr(app, "_handle_stream_token")
        assert hasattr(app, "_handle_message_complete")
        assert hasattr(app, "_handle_tool_start")
        assert hasattr(app, "_handle_tool_complete")
        assert hasattr(app, "_handle_approval_request")
        assert hasattr(app, "_handle_context_status")
        assert hasattr(app, "_handle_context_warning")

    def test_process_event_dispatch_stream_token(self):
        """on_local_code_app_engine_event_received should route StreamTokenEvent to handler."""
        from localcode_tui.app import LocalCodeApp
        from localcode_tui.protocol import StreamTokenEvent
        app = LocalCodeApp()
        app._handle_stream_token = MagicMock()
        event = StreamTokenEvent(text="hello")
        msg = LocalCodeApp.EngineEventReceived(event)
        app.on_local_code_app_engine_event_received(msg)
        app._handle_stream_token.assert_called_once_with(event)

    def test_process_event_dispatch_message_complete(self):
        from localcode_tui.app import LocalCodeApp
        from localcode_tui.protocol import MessageCompleteEvent
        app = LocalCodeApp()
        app._handle_message_complete = MagicMock()
        event = MessageCompleteEvent(message_id="123")
        msg = LocalCodeApp.EngineEventReceived(event)
        app.on_local_code_app_engine_event_received(msg)
        app._handle_message_complete.assert_called_once_with(event)

    def test_process_event_dispatch_tool_start(self):
        from localcode_tui.app import LocalCodeApp
        from localcode_tui.protocol import ToolStartEvent
        app = LocalCodeApp()
        app._handle_tool_start = MagicMock()
        event = ToolStartEvent(tool_id="t1", tool_name="read")
        msg = LocalCodeApp.EngineEventReceived(event)
        app.on_local_code_app_engine_event_received(msg)
        app._handle_tool_start.assert_called_once_with(event)

    def test_process_event_dispatch_tool_complete(self):
        from localcode_tui.app import LocalCodeApp
        from localcode_tui.protocol import ToolCompleteEvent
        app = LocalCodeApp()
        app._handle_tool_complete = MagicMock()
        event = ToolCompleteEvent(tool_id="t1")
        msg = LocalCodeApp.EngineEventReceived(event)
        app.on_local_code_app_engine_event_received(msg)
        app._handle_tool_complete.assert_called_once_with(event)

    def test_process_event_dispatch_context_status(self):
        from localcode_tui.app import LocalCodeApp
        from localcode_tui.protocol import ContextStatusEvent
        app = LocalCodeApp()
        app._handle_context_status = MagicMock()
        event = ContextStatusEvent(utilization=0.5)
        msg = LocalCodeApp.EngineEventReceived(event)
        app.on_local_code_app_engine_event_received(msg)
        app._handle_context_status.assert_called_once_with(event)

    def test_process_event_dispatch_toolcall_transport(self):
        from localcode_tui.app import LocalCodeApp
        from localcode_tui.protocol import ToolcallTransportEvent
        app = LocalCodeApp()
        app._handle_toolcall_transport = MagicMock()
        event = ToolcallTransportEvent(stage="discarded", tool_name="Read", detail="Unexpected token")
        msg = LocalCodeApp.EngineEventReceived(event)
        app.on_local_code_app_engine_event_received(msg)
        app._handle_toolcall_transport.assert_called_once_with(event)

    def test_process_event_dispatch_governance_alert(self):
        from localcode_tui.app import LocalCodeApp
        from localcode_tui.protocol import GovernanceAlertEvent
        app = LocalCodeApp()
        app._handle_governance_alert = MagicMock()
        event = GovernanceAlertEvent(severity="critical", message="boom", source="algedonic")
        msg = LocalCodeApp.EngineEventReceived(event)
        app.on_local_code_app_engine_event_received(msg)
        app._handle_governance_alert.assert_called_once_with(event)

    def test_governance_alert_critical_routes_to_chat(self):
        """critical severity → chat panel gets a system message containing the alert text."""
        from localcode_tui.app import LocalCodeApp
        from localcode_tui.protocol import GovernanceAlertEvent
        app = LocalCodeApp()
        chat = MagicMock()
        app.query_one = MagicMock(return_value=chat)
        event = GovernanceAlertEvent(severity="critical", message="loop stalled", source="algedonic")
        app._handle_governance_alert(event)
        chat.add_system_message.assert_called_once()
        text = chat.add_system_message.call_args[0][0]
        assert "loop stalled" in text
        assert "algedonic" in text
        assert text.startswith("[red]")

    def test_governance_alert_low_severity_skips_chat(self):
        """low severity → log only, chat panel never touched."""
        from localcode_tui.app import LocalCodeApp
        from localcode_tui.protocol import GovernanceAlertEvent
        app = LocalCodeApp()
        chat = MagicMock()
        app.query_one = MagicMock(return_value=chat)
        event = GovernanceAlertEvent(severity="low", message="minor drift", source="algedonic")
        app._handle_governance_alert(event)
        chat.add_system_message.assert_not_called()

    def test_governance_alert_brackets_in_message_reach_chat(self):
        """Bracket-laden alert text must not raise MarkupError and must reach the chat."""
        from rich.text import Text
        from localcode_tui.app import LocalCodeApp
        from localcode_tui.protocol import GovernanceAlertEvent
        app = LocalCodeApp()
        chat = MagicMock()
        app.query_one = MagicMock(return_value=chat)
        event = GovernanceAlertEvent(
            severity="critical", message="[Errno 2] no such file", source="algedonic"
        )
        app._handle_governance_alert(event)
        chat.add_system_message.assert_called_once()
        text = chat.add_system_message.call_args[0][0]
        assert "Errno" in text
        # The produced string must be valid Rich markup (escaped brackets)
        Text.from_markup(text)

    def test_process_event_dispatch_session_ready(self):
        from localcode_tui.app import LocalCodeApp
        from localcode_tui.protocol import SessionReadyEvent
        app = LocalCodeApp()
        app.notify = MagicMock()
        app._handle_session_ready = MagicMock()
        event = SessionReadyEvent(model="llama3.2:7b")
        msg = LocalCodeApp.EngineEventReceived(event)
        app.on_local_code_app_engine_event_received(msg)
        assert app.sub_title == "Model: llama3.2:7b"
        app._handle_session_ready.assert_called_once_with(event)

    def test_handle_stream_token_accumulates(self):
        from localcode_tui.app import LocalCodeApp
        from localcode_tui.protocol import StreamTokenEvent
        app = LocalCodeApp()
        app._handle_stream_token(StreamTokenEvent(text="hello "))
        assert app._current_message == "hello "
        app._handle_stream_token(StreamTokenEvent(text="world"))
        assert app._current_message == "hello world"

    def test_handle_message_complete_resets(self):
        from localcode_tui.app import LocalCodeApp
        from localcode_tui.protocol import MessageCompleteEvent
        app = LocalCodeApp()
        app._current_message = "accumulated text"
        app._handle_message_complete(MessageCompleteEvent(message_id="m1"))
        assert app._current_message == ""


# ─── main() entry point ──────────────────────────────────────

class TestMain:
    """Tests for the main() CLI entry point."""

    def test_main_exists(self):
        from localcode_tui.app import main
        assert callable(main)


# ─── Theme file exists ───────────────────────────────────────

class TestTheme:
    """Tests that theme.tcss exists and has content."""

    def test_theme_file_exists(self):
        from pathlib import Path
        theme_path = Path(__file__).parent.parent / "localcode_tui" / "styles" / "theme.tcss"
        assert theme_path.exists(), f"theme.tcss not found at {theme_path}"
        content = theme_path.read_text()
        assert len(content) > 0

    def test_workspace_tcss_exists(self):
        from pathlib import Path
        p = Path(__file__).parent.parent / "localcode_tui" / "styles" / "workspace.tcss"
        assert p.exists(), f"workspace.tcss not found at {p}"

    def test_guided_tcss_exists(self):
        from pathlib import Path
        p = Path(__file__).parent.parent / "localcode_tui" / "styles" / "guided.tcss"
        assert p.exists(), f"guided.tcss not found at {p}"


# ─── /model: only what the engine serves is saved ────────────

class TestSwitchModelSavesWhatTheEngineServes:
    """docs/NOW.md, "Found on the way in the model-descriptor work": switch_model wrote the asked-for name into the
    TUI's own config and its label before the engine had answered, so a name the engine refused was saved. The
    engine answers every /model with session.ready, which names the model that serves, switched or not."""

    def _app(self):
        from localcode_tui.app import LocalCodeApp
        with patch("localcode_tui.app.load_config") as load:
            load.return_value = MagicMock(model="qwen3.8-27b-nvfp4")
            app = LocalCodeApp()
        app.bridge = MagicMock()
        app.bridge.connected = True
        app.bridge.send = MagicMock(return_value=None)
        return app

    def test_asking_sends_the_command_and_saves_nothing(self):
        app = self._app()
        with patch("localcode_tui.app.save_config") as save, patch("localcode_tui.app.asyncio.ensure_future") as sent:
            assert app.switch_model("qwen4") is True
        assert app.config.model == "qwen3.8-27b-nvfp4"
        save.assert_not_called()
        sent.assert_called_once()
        command = app.bridge.send.call_args[0][0]
        assert command.command == "/model" and command.args == "qwen4"

    def test_the_engines_answer_after_a_switch_is_what_is_saved(self):
        app = self._app()
        with patch("localcode_tui.app.save_config") as save, patch("localcode_tui.app.asyncio.ensure_future"):
            app.switch_model("qwen4")
            # The engine switched: its session.ready names the model that serves now (the profile's model).
            app._note_engine_model("qwen4-35b-a3b")
        assert app.config.model == "qwen4-35b-a3b"
        save.assert_called_once_with(app.config)

    def test_a_refused_name_is_never_saved(self):
        app = self._app()
        with patch("localcode_tui.app.save_config") as save, patch("localcode_tui.app.asyncio.ensure_future"):
            app.switch_model("no-such-model")
            # Refused: session.ready names the model that still serves.
            app._note_engine_model("qwen3.8-27b-nvfp4")
        assert app.config.model == "qwen3.8-27b-nvfp4"
        save.assert_not_called()

    def test_a_session_ready_nobody_asked_for_saves_nothing(self):
        app = self._app()
        with patch("localcode_tui.app.save_config") as save:
            app._note_engine_model("qwen4-35b-a3b")
        assert app.config.model == "qwen3.8-27b-nvfp4"
        save.assert_not_called()

    def test_one_answer_settles_one_ask(self):
        app = self._app()
        with patch("localcode_tui.app.save_config") as save, patch("localcode_tui.app.asyncio.ensure_future"):
            app.switch_model("qwen4")
            app._note_engine_model("qwen4-35b-a3b")
            app._note_engine_model("something-else")  # a later session.ready, not an answer to an ask
        assert app.config.model == "qwen4-35b-a3b"
        assert save.call_count == 1

    def test_not_connected_says_so_and_saves_nothing(self):
        app = self._app()
        app.bridge.connected = False
        app.notify = MagicMock()
        with patch("localcode_tui.app.save_config") as save:
            assert app.switch_model("qwen4") is False
            app._note_engine_model("qwen4-35b-a3b")
        save.assert_not_called()
        app.notify.assert_called_once_with("Not connected to engine", severity="error")

    def test_session_ready_is_where_the_answer_is_read(self):
        import inspect
        from localcode_tui.app import LocalCodeApp
        src = inspect.getsource(LocalCodeApp.on_local_code_app_engine_event_received)
        assert "self._note_engine_model(event.model)" in src


def test_event_dispatch_registry_covers_all_event_types():
    from localcode_tui.app import LocalCodeApp
    app = LocalCodeApp()
    registry = app._event_dispatch_table()
    handled = set(registry.keys())
    for cls_name in ("StreamTokenEvent", "ToolStartEvent", "VibeQuestionEvent", "FileDiffEvent"):
        assert any(t.__name__ == cls_name for t in handled)
