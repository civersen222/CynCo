"""Model picker: what the engine can switch to.

Under llama.cpp a model is switched by profile (`/model <profile>`), so the engine is asked for its
profiles (`profile.list`). Under any other provider `/model <name>` names the model of the next
request, and Ollama is asked for its installed models, as before. The provider is the engine's own
word (session.ready); an engine that does not say gets the Ollama list it always had (R3).
"""
from typing import Callable, Optional

import httpx
from textual.screen import ModalScreen
from textual.widgets import Static, Button, OptionList
from textual.widgets.option_list import Option
from textual.containers import Vertical


def _format_size(size_bytes: int) -> str:
    """Format byte count to human-readable string."""
    if size_bytes >= 1_000_000_000:
        return f"{size_bytes / 1_000_000_000:.1f}GB"
    if size_bytes >= 1_000_000:
        return f"{size_bytes / 1_000_000:.0f}MB"
    return f"{size_bytes / 1_000:.0f}KB"


def fetch_local_models(base_url: str = "http://localhost:11434") -> list[tuple[str, str]]:
    """Query Ollama /api/tags for installed models. Returns [(name, size_str), ...]."""
    try:
        resp = httpx.get(f"{base_url}/api/tags", timeout=5.0)
        resp.raise_for_status()
        data = resp.json()
        models = []
        for m in data.get("models", []):
            name = m.get("name", "unknown")
            size = _format_size(m.get("size", 0))
            models.append((name, size))
        models.sort(key=lambda x: x[0])
        return models
    except Exception:
        return []


class ModelPicker(ModalScreen[str]):
    """Pick a llama.cpp profile or an Ollama model, by the engine's provider; dismissed with its name, or "" to cancel."""

    # Escape closes it whatever it is showing: an engine that never answers must not keep it open (R3 review).
    BINDINGS = [("escape", "cancel", "Close")]

    DEFAULT_CSS = """
    ModelPicker {
        align: center middle;
    }

    #picker-container {
        width: 65;
        height: auto;
        max-height: 30;
        background: $surface;
        border: heavy $accent;
        padding: 1 2;
    }
    """

    def __init__(
        self,
        base_url: str = "http://localhost:11434",
        provider: str = "",
        ask_profiles: Optional[Callable[[], None]] = None,
        **kwargs,
    ):
        super().__init__(**kwargs)
        self.base_url = base_url
        self.provider = provider
        self.by_profile = provider == "llama-cpp"
        # Neither list fits another provider (openai-compat): its model is named with /model <name>.
        self.by_name = provider not in ("", "ollama", "llama-cpp")
        self._ask_profiles = ask_profiles
        self._answered = False
        # (name, what is shown beside it): a model and its size, or a profile and whether it serves.
        self._models: list[tuple[str, str]] = []

    def compose(self):
        if self.by_name:
            yield Vertical(
                Static("[bold]Choose a Model[/bold]\n", id="picker-title"),
                Static(f"Under {self.provider} the model is named, not picked: type [bold]/model <name>[/bold]."),
                Button("Close", variant="error", id="close"),
                id="picker-container",
            )
        elif self.by_profile:
            yield Vertical(
                Static("[bold]Choose a Profile[/bold]\n", id="picker-title"),
                Static("[dim]Asking the engine for its profiles...[/dim]", id="picker-loading"),
                Button("Close", variant="error", id="close"),
                id="picker-container",
            )
        else:
            yield Vertical(
                Static("[bold]Choose a Model[/bold]\n", id="picker-title"),
                Static("[dim]Loading models from Ollama...[/dim]", id="picker-loading"),
                id="picker-container",
            )

    def action_cancel(self) -> None:
        self.dismiss("")

    def on_mount(self) -> None:
        """Ask for the list without blocking the TUI: the engine's profiles, or Ollama's models."""
        if self.by_name:
            return
        if self.by_profile:
            if self._ask_profiles:
                self._ask_profiles()
        else:
            self.run_worker(self._load_models, exclusive=True)

    def handle_profile_list(self, event) -> None:
        """The engine's profiles (profile.list); the one that serves is marked."""
        # One answer is the list; a later one (another screen asked too) changes nothing.
        if not self.by_profile or self._answered:
            return
        self._answered = True
        self._models = [
            (p.get("name", "?"), "serving" if p.get("active") else "")
            for p in (event.profiles or []) if isinstance(p, dict)
        ]
        container = self.query_one("#picker-container", Vertical)
        for loading in self.query("#picker-loading"):
            loading.remove()
        close = self.query_one("#close", Button)
        if self._models:
            close.remove()
            options = [
                Option(f"{name}  [dim]({mark})[/dim]" if mark else name, id=name)
                for name, mark in self._models
            ]
            container.mount(OptionList(*options, id="model-list"))
            container.mount(Button("Select", variant="primary", id="select"))
        else:
            # The waiting screen's Close button stays: a removal lands a tick later, a second "close" would collide.
            container.mount(Static(
                "[bold red]The engine has no profiles[/bold red]\n\n"
                "Under llama.cpp a model is chosen by its profile (~/.cynco/profiles/*.yaml)."
            ), before=close)

    async def _load_models(self) -> None:
        import asyncio
        # Run blocking fetch in thread to avoid freezing TUI
        self._models = await asyncio.to_thread(fetch_local_models, self.base_url)
        container = self.query_one("#picker-container", Vertical)
        loading = self.query_one("#picker-loading", Static)
        loading.remove()
        if self._models:
            options = [
                Option(f"{name}  [dim]({size})[/dim]", id=name)
                for name, size in self._models
            ]
            container.mount(OptionList(*options, id="model-list"))
            container.mount(Button("Select", variant="primary", id="select"))
        else:
            container.mount(Static(
                "[bold red]No models found[/bold red]\n\n"
                f"Could not reach Ollama at {self.base_url}\n"
                "Make sure Ollama is running: [bold]ollama serve[/bold]\n\n"
                "Then pull a model: [bold]ollama pull qwen3:8b[/bold]"
            ))
            container.mount(Button("Close", variant="error", id="close"))

    def on_button_pressed(self, event: Button.Pressed) -> None:
        if event.button.id == "close":
            self.dismiss("")
            return
        try:
            option_list = self.query_one("#model-list", OptionList)
            if option_list.highlighted is not None:
                idx = option_list.highlighted
                model_id = self._models[idx][0]
                self.dismiss(model_id)
            elif self._models:
                self.dismiss(self._models[0][0])
        except Exception:
            self.dismiss("")
