import { createFileRoute } from "@tanstack/react-router";
import { SelfRetroPage } from "@/features/self-retro/self-retro-page";

/** docs/specs/self-retro.md. The self retro of the install, under Install settings. */
export const Route = createFileRoute("/_app/settings/self-retro/")({
  component: SelfRetroPage,
});
