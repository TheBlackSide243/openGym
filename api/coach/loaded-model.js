/* "Use the model that is already loaded", for a compatible endpoint that is an Ollama server.
 *
 * Every OpenAI-style request names a model, and Ollama loads whatever it is asked for. On a
 * box that holds one big model at a time, a Coach set to model A and a chat app using model B
 * evict each other on every request: minutes of reloading from disk, and whoever asks next waits.
 *
 * With `useLoadedModel` on, a job first asks Ollama which model it has in memory (GET /api/ps)
 * and uses that one; the configured model is only the fallback when nothing is loaded, the
 * endpoint is not Ollama, or it does not answer quickly. Off by default: a model picked by the
 * admin is the one the Coach's answers were checked against, and another one may answer worse.
 */
import * as cfgStore from './config.js';
import { baseUrlFor, extraHeadersFor } from './core/providers.js';

const PS_TIMEOUT_MS = 3000;

/** Ollama's own /api/ps for a configured base, which may carry the OpenAI prefix (/v1). */
export function psUrl(base) {
  const root = String(base || '').trim().replace(/\/+$/, '').replace(/\/(v1|api)$/i, '');
  return root ? `${root}/api/ps` : null;
}

/** Whether this configuration asks for the loaded model at all. */
export const wantsLoaded = (cfg = cfgStore.load()) => cfg.provider === 'compatible' && cfg.useLoadedModel === true;

/** The model Ollama has in memory right now, or null (none, not Ollama, no answer). */
export async function loadedModel(cfg = cfgStore.load(), fetchImpl = globalThis.fetch) {
  const url = psUrl(baseUrlFor(cfg.provider, cfg));
  if (!url || typeof fetchImpl !== 'function') return null;
  try {
    const res = await fetchImpl(url, {
      headers: { accept: 'application/json', ...extraHeadersFor(cfg.provider, cfg) },
      signal: AbortSignal.timeout(PS_TIMEOUT_MS)
    });
    if (!res || !res.ok) return null;
    const body = await res.json();
    const models = Array.isArray(body && body.models) ? body.models : [];
    // Ollama lists what it holds; with more than one, the first is as good a guess as any, and
    // on the boxes this is for there is only ever one.
    const first = models.find(m => m && typeof (m.model || m.name) === 'string' && (m.model || m.name).trim());
    return first ? String(first.model || first.name).trim().slice(0, 200) : null;
  } catch {
    return null;
  }
}

/** The model a job should name: the loaded one when asked for and there is one, else the configured one. */
export async function modelForJob(cfg = cfgStore.load(), fetchImpl) {
  const chosen = cfgStore.modelFor(cfg);
  if (!wantsLoaded(cfg)) return chosen;
  return (await loadedModel(cfg, fetchImpl)) || chosen;
}
