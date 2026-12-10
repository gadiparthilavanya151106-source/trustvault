import { getCurrentUser } from "@/lib/session";
import { jsonNoStore } from "@/lib/http";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, 401);
  }
  return jsonNoStore({ user }, 200);
}
