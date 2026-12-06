/**
 * engine/providers/names.ts — which provider names CynCo has, and the refusal
 * for one it does not. No imports, so `engine/config.ts` can read a name
 * without loading a provider.
 *
 * Until 2026-11-17 the type also named `lmstudio`, `llamacpp`, `vllm` and
 * `openai-compat`. None of them was ever built: `bootstrapProvider` has two
 * paths, llama.cpp and "everything else", and everything else is the Ollama
 * client. A profile that said `vllm` ran the Ollama client against its base
 * URL and nothing said so. The owner's decision (decision sheet row 4): the
 * names come out, and a name CynCo does not have is refused where the
 * configuration is read.
 *
 * `openai-compat` came back on 2026-12-06 as a provider of its own
 * (`openaiCompat.ts`, decision D1 of the leaderboard plan): a model server CynCo
 * does not run, reached by the OpenAI Chat Completions API.
 */
export const PROVIDER_TYPES = ['ollama', 'llama-cpp', 'openai-compat'] as const
export type ProviderType = (typeof PROVIDER_TYPES)[number]

/** Names of servers that speak the OpenAI API, accepted until 2026-11-17 as the Ollama client. */
const OPENAI_SPEAKERS = new Set(['lmstudio', 'vllm', 'sglang'])

/**
 * The provider a configured name asks for, or why CynCo has no such provider,
 * with what to set instead. Pure; the caller decides how to refuse.
 */
export function providerFromName(raw: string): { ok: true; provider: ProviderType } | { ok: false; reason: string } {
  const name = raw.trim()
  const known = PROVIDER_TYPES.find(p => p === name)
  if (known) return { ok: true, provider: known }
  const has = 'CynCo has "llama-cpp" (its own llama-server), "ollama" and "openai-compat" (a server it does not run, by the OpenAI API)'
  if (name === 'llamacpp') {
    return { ok: false, reason: `provider "llamacpp" is not one of CynCo's: its own llama-server is spelled "llama-cpp". ${has}.` }
  }
  if (OPENAI_SPEAKERS.has(name)) {
    return {
      ok: false,
      reason: `provider "${name}" is not one of CynCo's. ${has}. A ${name} server speaks the OpenAI API: set the provider to "openai-compat" and LOCALCODE_BASE_URL to its base, version path included (http://host:port/v1).`,
    }
  }
  return { ok: false, reason: `provider "${name}" is not one of CynCo's. ${has}. Set LOCALCODE_PROVIDER, or \`provider:\` in the profile, to one of them.` }
}
