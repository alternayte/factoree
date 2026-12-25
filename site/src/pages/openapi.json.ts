import type { APIRoute } from "astro";
import document from "../../../api/openapi.json";

export const GET: APIRoute = () => new Response(JSON.stringify(document, null, 2), { headers: { "Content-Type": "application/json" } });
