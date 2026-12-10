import { streamAuthorizedDocument } from "@/lib/http";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  return streamAuthorizedDocument(id, "download");
}
