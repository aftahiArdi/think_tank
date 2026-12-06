import { streamPublicFile } from "@/lib/public-note";

export async function GET(req: Request, { params }: { params: Promise<{ token: string; mediaId: string }> }) {
  const { token, mediaId } = await params;
  return streamPublicFile(req, token, mediaId, "cover");
}
