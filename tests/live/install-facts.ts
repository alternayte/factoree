/**
 * docs/specs/live-matrix.md, DI-21.397, amending DI-14.56. The live check reads the sandbox provider
 * and the sandbox image from the administration API of the install, under `install.*` names, and
 * merges them with the environment. It no longer opens the install database. The first enabled
 * provider by priority is the one a run starts on when nothing is full
 * (docs/specs/sandbox-provider-spillover.md). The API never returns a key, so the key fact is
 * "set" when the provider holds one.
 */
import type { FactoreeApi } from "./factoree-api.js";
import {
  INSTALL_SANDBOX_API_KEY,
  INSTALL_SANDBOX_IMAGE,
  INSTALL_SANDBOX_PROVIDER,
  INSTALL_SANDBOX_URL,
} from "./required-credentials.js";

export const readInstallFacts = async (api: FactoreeApi): Promise<Record<string, string>> => {
  const [providers, settings] = await Promise.all([api.sandboxProviders(), api.installSettings()]);
  const provider = providers.filter((entry) => entry.enabled).sort((a, b) => a.priority - b.priority)[0];
  const image = settings.sandbox.image ?? settings.sandbox.pinnedImage;
  return Object.fromEntries(
    Object.entries({
      [INSTALL_SANDBOX_PROVIDER]: provider?.type ?? null,
      [INSTALL_SANDBOX_API_KEY]: provider?.apiKeySet === true ? "set" : null,
      [INSTALL_SANDBOX_URL]: provider?.url ?? null,
      [INSTALL_SANDBOX_IMAGE]: image,
    }).filter((entry): entry is [string, string] => entry[1] !== null),
  );
};
