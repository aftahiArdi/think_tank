# Spike: uploads through Tailscale straight to tusd

2026-12-04. tusd v2.10.4, bound to 127.0.0.1:8760, `tailscale serve --https=8443
--set-path /files http://127.0.0.1:8760/files/` (tailnet only). tus-js-client 4.

## Result: the route works
- A 500 MB upload killed at about 51% resumed and finished; SHA-256 matched.
  Same result directly against tusd (killed at 54%).
- The target URL used repeats `/files/` after the mount path.
- `Location` came back as `https://ardi.tail351339.ts.net:8443/files/<id>`.
- A `Cookie` header reached the pre-create, post-create and post-finish hooks.
- No `chunkSize` was needed.

## Not tested
- Public Funnel (would expose an upload endpoint before authentication exists).
- Real network speed: the client ran on the server itself.
- A browser sending the app's own login cookie; the test set the header by hand.
- Resume after restarting tusd.

## For stage 4
- tusd runs with `-behind-proxy -base-path /files/`.
- Changing Tailscale Serve needs root (or `tailscale set --operator`).
