// A new runtime receives its own loopback origin and a separate listener
// identity from the issuing Host. Public links come from the Host address.
export function resolveProductRuntimeHostOrigin({ port }) {
  if (!Number.isInteger(Number(port)) || Number(port) < 1 || Number(port) > 65535)
    throw new Error("Invalid Host listener port");
  return `http://127.0.0.1:${Number(port)}`;
}
