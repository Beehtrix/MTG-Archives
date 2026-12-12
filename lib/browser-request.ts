/** Browser writes must come from the web origin serving the request. Use the
 * incoming Host for the public port, which may differ from the container port. */
export function hasBrowserOrigin(request: Request) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host) return false;
  try {
    const protocol = new URL(request.url).protocol;
    if (protocol !== "http:" && protocol !== "https:") return false;
    const expected = new URL(`${protocol}//${host}`);
    return origin === expected.origin;
  } catch {
    return false;
  }
}

export function browserWriteError(request: Request, json = false) {
  if (!hasBrowserOrigin(request)) {
    return Response.json({ error: "Request origin unavailable" }, { status: 403 });
  }
  if (json && request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return Response.json({ error: "Use application/json for this request." }, { status: 415 });
  }
  return null;
}
