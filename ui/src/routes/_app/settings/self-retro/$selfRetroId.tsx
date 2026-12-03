import { createFileRoute } from "@tanstack/react-router";
import { SelfRetroDetailPage } from "@/features/self-retro/self-retro-detail-page";

/** docs/specs/self-retro.md. One self retro and its findings. */
export const Route = createFileRoute("/_app/settings/self-retro/$selfRetroId")({
  component: function SelfRetro() {
    const { selfRetroId } = Route.useParams();
    return <SelfRetroDetailPage selfRetroId={selfRetroId} />;
  },
});
