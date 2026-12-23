/**
 * Scripted model answers for the T-728 system test (D12 amendment). The responders live in
 * fixtures/llm-script and are loaded through a computed specifier, so the deployed bundle never
 * contains them and no production module imports them (a dependency-cruiser rule also forbids it).
 * Config refuses LLM_MODE=scripted outside dev and test, in a deployed process, and without a
 * literal loopback FIXTURE_NETWORK_ORIGIN; buildModels also checks localOnly.
 */
import type { ModelTransport } from '@autopilot/llm-gateway';

interface ScriptModule {
  createSystemTestTransport(): ModelTransport;
}

export function lazyScriptedTransport(
  load: () => Promise<ScriptModule> = async () => {
    const spec = new URL('../../../../fixtures/llm-script/src/index.ts', import.meta.url).href;
    return (await import(spec)) as ScriptModule;
  },
): ModelTransport {
  let inner: Promise<ModelTransport> | undefined;
  return {
    kind: 'scripted',
    async send(request) {
      inner ??= load().then((m) => m.createSystemTestTransport());
      return (await inner).send(request);
    },
  };
}
