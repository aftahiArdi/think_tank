const CAPTURE_ROUTES = new Set([
  "/api/flask/add_note",
  "/api/flask/ideas",
  "/api/flask/upload",
]);

export function captureAuthorization(request: Request, pathname: string): string | null {
  if (request.method !== "POST" || !CAPTURE_ROUTES.has(pathname)) return null;
  const authorization = request.headers.get("authorization");
  return authorization && /^Bearer [a-f0-9]{64}$/i.test(authorization) ? authorization : null;
}
