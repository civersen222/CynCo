"""WebSocket bridge to the LocalCode TypeScript engine.

Connects to the engine's bridge on this machine, sends commands, receives events.
"""
from __future__ import annotations
import asyncio
import ipaddress
import json
import logging
import os
from typing import Callable, Optional, Any
import websockets
from websockets.asyncio.client import connect

from .protocol import SessionErrorEvent, parse_event, serialize_command
from .tokens import bridge_token

log = logging.getLogger(__name__)


def bridge_host() -> str:
    """The address the engine's bridge listens on: LOCALCODE_BRIDGE_HOST as the engine reads it, else 127.0.0.1.

    Never the name `localhost`: Windows tries ::1 for it first, where nothing listens, and every
    connect took two seconds longer (2.021 s against 0.001 s, 2026-12-19). An address that stands for
    every address (0.0.0.0, ::) is none to dial, and the engine takes an IPv6 one in brackets or without.
    """
    host = (os.environ.get("LOCALCODE_BRIDGE_HOST") or "127.0.0.1").strip("[]")
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return host  # a name
    if address.version == 4:
        return "127.0.0.1" if address.is_unspecified else host
    return "[::1]" if address.is_unspecified else f"[{host}]"


class EngineBridge:
    """WebSocket client that connects to the TS engine.

    `on_closed` is told, once and with why, that a connection this client had is gone. Closing it
    here (`close`) is not a loss and tells nobody.
    """

    def __init__(self, port: int = 9160, on_event: Optional[Callable] = None, on_closed: Optional[Callable[[str], None]] = None):
        self.port = port
        self.on_event = on_event
        self.on_closed = on_closed
        self._ws: Any = None
        self._connected = False
        self._receive_task: Optional[asyncio.Task] = None

    @property
    def connected(self) -> bool:
        return self._connected

    def _headers(self) -> dict:
        """Authorization header for the upgrade, if the engine has minted a token.

        The engine refuses an unauthenticated upgrade with 401. Sending no header
        when the token is unreadable is deliberate: the refusal then comes from
        the engine, with its own reason, instead of from a guess made here.

        A browser cannot set headers on a WebSocket handshake, which is the other
        half of why this gate keeps pages out while letting the TUI in.
        """
        secret = bridge_token()
        return {"Authorization": f"Bearer {secret}"} if secret else {}

    async def connect(self, retries: int = 10, delay: float = 0.5) -> None:
        """Connect to the engine with retry logic."""
        for attempt in range(retries):
            try:
                self._ws = await connect(
                    f"ws://{bridge_host()}:{self.port}",
                    additional_headers=self._headers(),
                )
                self._connected = True
                self._receive_task = asyncio.create_task(self._receive_loop())
                return
            except websockets.exceptions.InvalidStatus as e:
                # The engine answered the handshake and refused it: 401 no token,
                # 403 an Origin was present, 409 another client holds the bridge.
                # None of those change by waiting, so do not spend the retries.
                raise ConnectionError(
                    f"Engine refused the bridge connection on port {self.port}: "
                    f"HTTP {e.response.status_code}. "
                    f"The bridge token is minted at ~/.cynco/tokens.json when the "
                    f"engine starts."
                ) from e
            except (ConnectionRefusedError, OSError):
                if attempt < retries - 1:
                    await asyncio.sleep(delay)
        raise ConnectionError(
            f"Could not connect to engine on port {self.port}. Start one: "
            f"`python -m localcode_tui.app` (the project picker launches the engine "
            f"and writes its output to <project>/.cynco-engine.log), or run "
            f"`bun engine/main.ts` (CynCo's engine) from the folder you want to work in."
        )

    async def _receive_loop(self) -> None:
        """Listen for events from the engine until the connection ends, however it ends.

        The library ends the iteration without an exception when the engine closes normally (1000,
        1001), so the loss is noted after the loop and not in an except: until 2026-12-19 an engine
        that was quit or restarted left the terminal "connected" to nothing (F338). A frame that
        cannot be read is skipped and said as an engine error, and one its handler fails on is logged;
        either ended the loop too.
        """
        reason = "the engine closed the connection"
        try:
            async for message in self._ws:
                try:
                    event = parse_event(message)
                except Exception as e:
                    log.exception("an engine frame could not be read and was skipped: %.200r", message)
                    event = SessionErrorEvent(error=f"a message from the engine could not be read and was skipped ({type(e).__name__})")
                try:
                    if self.on_event:
                        self.on_event(event)
                except Exception:
                    log.exception("an engine frame could not be handled: %.200r", message)
        except websockets.exceptions.ConnectionClosed as e:
            reason = f"the connection broke: {e}"
        self._lost(reason)

    def _lost(self, reason: str) -> None:
        """The connection is gone. Told once; `close` clears `_connected` first, so its own end is not a loss."""
        if not self._connected:
            return
        self._connected = False
        if self.on_closed:
            self.on_closed(reason)

    async def send(self, command) -> bool:
        """Send a command to the engine; True when it was handed to a live connection."""
        return await self.send_raw(serialize_command(command))

    async def send_raw(self, json_str: str) -> bool:
        """Send a raw JSON string to the engine without serialization; True as for `send`."""
        if not (self._ws and self._connected):
            return False
        try:
            await self._ws.send(json_str)
            return True
        except websockets.exceptions.ConnectionClosed as e:
            self._lost(f"the connection broke: {e}")
            return False

    async def send_session_end(self) -> None:
        """Send session.end command and wait for it to be delivered before closing."""
        if self._ws and self._connected:
            from .protocol import SessionEndCommand, serialize_command
            try:
                await self._ws.send(serialize_command(SessionEndCommand()))
                # Give the engine a moment to process and write the handoff
                import asyncio
                await asyncio.sleep(0.5)
            except Exception:
                pass  # Best-effort — don't block quit on send failure

    async def close(self) -> None:
        """Close the connection. Ours to end, so it is not a loss (`_lost`)."""
        self._connected = False
        if self._receive_task:
            self._receive_task.cancel()
        if self._ws:
            await self._ws.close()
