// Takes the shots of the catalog, one after the other, from two installs that already run.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Browser } from "./browser.js";
import type { Demo } from "./seed/index.js";
import type { Shot, Stage } from "./shots.js";
import type { Stack } from "./stack.js";

export const takeShots = async (browser: Browser, stack: Pick<Stack, "demo" | "fresh" | "masterKey" | "githubApiUrl">, demo: Demo, shots: readonly Shot[], folder: string): Promise<string[]> => {
  const failures: string[] = [];
  let signedIn: boolean | null = null;
  const stage: Stage = { browser, ids: demo.ids, cookie: demo.cookie, stack };
  for (const shot of shots) {
    try {
      const wanted = shot.signedOut !== true;
      if (signedIn !== wanted) {
        await browser.clearCookies();
        // better-auth adds the prefix, because the public URL is https.
        if (wanted) await browser.cookie("__Secure-better-auth.session_token", demo.cookie, stack.demo.url);
        signedIn = wanted;
      }
      await browser.forgetAnswers();
      await shot.answers?.(stage);
      const install = shot.install === "fresh" ? stack.fresh : stack.demo;
      const url = `${install.url}${typeof shot.path === "string" ? shot.path : shot.path(demo.ids)}`;
      await browser.open(url, shot.width);
      if (shot.folded === true) {
        await browser.foldSidebar(true);
        await browser.open(url, shot.width);
        await browser.foldSidebar(false);
      }
      await shot.before?.(stage);
      const image = await browser.shoot({ crop: shot.crop ?? null, marks: shot.marks ?? [], height: shot.height ?? null, padding: shot.padding ?? 14, grow: shot.dialog !== true });
      await shot.after?.(stage);
      await writeFile(join(folder, `${shot.name}.png`), image);
      console.log(`${shot.name} ${Math.round(image.byteLength / 1024)} KB`);
    } catch (error) {
      failures.push(`${shot.name}: ${error instanceof Error ? error.message : String(error)}`);
      console.error(failures.at(-1));
    }
  }
  return failures;
};
