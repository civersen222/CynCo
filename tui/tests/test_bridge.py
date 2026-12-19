"""Tests for localcode_tui.bridge module."""
import asyncio
import pytest
import websockets.asyncio.server
from localcode_tui.bridge import EngineBridge


class TestEngineBridgeInit:
    def test_default_port(self):
        bridge = EngineBridge()
        assert bridge.port == 9160

    def test_custom_port(self):
        bridge = EngineBridge(port=8080)
        assert bridge.port == 8080

    def test_not_connected_initially(self):
        bridge = EngineBridge()
        assert bridge.connected is False

    def test_on_event_callback(self):
        cb = lambda e: None
        bridge = EngineBridge(on_event=cb)
        assert bridge.on_event is cb

    def test_on_event_default_none(self):
        bridge = EngineBridge()
        assert bridge.on_event is None


class TestEngineBridgeConnect:
    def test_connect_raises_on_no_server(self):
        """connect() should raise ConnectionError when no server is running."""
        import asyncio
        bridge = EngineBridge(port=19999)
        with pytest.raises(ConnectionError, match="Could not connect"):
            asyncio.run(bridge.connect(retries=1, delay=0.01))

    def test_a_refused_connect_says_how_to_start_an_engine(self):
        """`-p <dir>` connects to an engine the user must already have started.

        "Could not connect to engine on port 19999" names the symptom and
        nothing else, so the user is left guessing whether the TUI was meant
        to start one. Say how: the project picker launches it, and
        `bun engine/main.ts` runs it alone (GLM review O3a).
        """
        bridge = EngineBridge(port=19999)
        with pytest.raises(ConnectionError) as excinfo:
            asyncio.run(bridge.connect(retries=1, delay=0.01))
        message = str(excinfo.value)
        assert "python -m localcode_tui.app" in message
        assert "bun engine/main.ts" in message

    def test_a_refused_upgrade_raises_ConnectionError_without_retrying(self):
        """The engine answers an unauthorized upgrade with 401.

        Left alone that surfaces as websockets' InvalidStatus escaping connect() —
        a traceback out of app startup, and eleven pointless retries first, since
        a 401 will not become a 200 by waiting. Convert it, and say the status.
        """
        async def run():
            attempts = 0

            def process_request(connection, request):
                nonlocal attempts
                attempts += 1
                return connection.respond(401, "bridge token required\n")

            # asyncio.server, not the legacy one: it is the API the bridge's
            # client half uses, and the only one whose process_request can answer
            # with a real status.
            async with websockets.asyncio.server.serve(
                lambda ws: None, "127.0.0.1", 19998, process_request=process_request
            ):
                bridge = EngineBridge(port=19998)
                with pytest.raises(ConnectionError, match="401"):
                    await bridge.connect(retries=5, delay=0.01)
                return attempts

        assert asyncio.run(run()) == 1

    def test_close_when_not_connected(self):
        """close() should not raise when never connected."""
        import asyncio
        bridge = EngineBridge()
        asyncio.run(bridge.close())
        assert bridge.connected is False


class TestBridgeHost:
    """The terminal dials the address the engine listens on, never a name Windows looks up at ::1 first."""

    @pytest.mark.parametrize("env,dialled", [
        (None, "127.0.0.1"), ("", "127.0.0.1"), ("127.0.0.1", "127.0.0.1"), ("0.0.0.0", "127.0.0.1"), ("::1", "[::1]"),
        # The engine binds each of these too (seen with Bun on ports of their own, 2026-12-19): an address that stands
        # for every address is no address to dial, and one already in brackets gets no second pair.
        ("::", "[::1]"), ("[::]", "[::1]"), ("[::1]", "[::1]"), ("192.168.1.20", "192.168.1.20"), ("my-pc", "my-pc"),
    ])
    def test_the_address_follows_the_engines_own_variable(self, monkeypatch, env, dialled):
        from localcode_tui.bridge import bridge_host
        monkeypatch.delenv("LOCALCODE_BRIDGE_HOST", raising=False)
        if env is not None:
            monkeypatch.setenv("LOCALCODE_BRIDGE_HOST", env)
        assert bridge_host() == dialled
