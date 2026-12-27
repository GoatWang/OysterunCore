// Only frpc's private sockets consume the public hostname supplied by the Relay.
// Direct Dashboard and website TCP listeners never dispatch through this module.
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, readdir, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { websitesOriginForManagedOrigin } from "./site-origin.mjs";

export const MANAGED_TUNNEL_INGRESS_SYMBOL = Symbol.for("oysterun.managed_tunnel_ingress");

// A private directory per process prevents socket reuse during concurrent startup.
// The stack identifier scopes crash cleanup to this Host and keeps names short.
async function removeOrphanSockets(parent, prefix) {
  for (const entry of await readdir(parent, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
    const match = /^(\d+)-[a-zA-Z0-9]{6}$/.exec(entry.name.slice(prefix.length));
    if (!match || Number(match[1]) < 1) continue;
    try {
      process.kill(Number(match[1]), 0);
      continue;
    } catch (error) {
      if (error.code !== "ESRCH") continue;
    }
    const directory = join(parent, entry.name);
    try {
      const stat = await lstat(directory);
      if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) continue;
      const files = await readdir(directory, { withFileTypes: true });
      if (!files.every(file => file.isSocket() && ["dashboard", "sites"].includes(file.name))) continue;
      for (const file of files) await unlink(join(directory, file.name));
      await rmdir(directory);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}

export function managedIngressFailure(error) {
  return {
    alive: false, route_status: "ingress_unavailable",
    last_error: "Managed tunnel ingress could not start" + (error?.code ? ` (${error.code})` : "") + ".",
  };
}

export async function openManagedTunnelIngress(dashboardServer, websiteServer, getNames, stackKey = process.cwd()) {
  const stack = createHash("sha256").update(stackKey).digest("hex").slice(0, 16);
  const prefix = `oysterun-frpc-${stack}-`;
  const processPrefix = prefix + process.pid + "-";
  const parent = Buffer.byteLength(join(tmpdir(), processPrefix)) + 17 < 104 ? tmpdir() : "/tmp";
  await removeOrphanSockets(parent, prefix);
  const directory = await mkdtemp(join(parent, processPrefix));
  const paths = { dashboard: join(directory, "dashboard"), sites: join(directory, "sites") };
  const servers = [];

  async function close() {
    await Promise.all(servers.map(server => new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    })));
    await rmdir(directory);
  }

  async function listen(surface, destination) {
    const ingress = createServer();
    servers.push(ingress);
    function dispatch(event, req, ...args) {
      const carried = req.headers["x-oysterun-public-host"];
      delete req.headers["x-oysterun-public-host"];
      if (typeof carried === "string") {
        const names = getNames();
        const publicNames = [names?.managed_hostname, names?.custom_hostname].filter(Boolean);
        const hostForSurface = name => surface === "dashboard" ? name :
          new URL(websitesOriginForManagedOrigin(`https://${name}`)).hostname;
        if (names?.managed_hostname && req.headers.host === hostForSurface(names.managed_hostname) &&
            publicNames.some(name => carried === hostForSurface(name))) {
          req.headers.host = carried;
          req.headers["x-forwarded-host"] = carried;
        }
      }
      req[MANAGED_TUNNEL_INGRESS_SYMBOL] = {
        surface,
        publicHost: typeof req.headers.host === "string" ? req.headers.host : null,
      };
      destination.emit(event, req, ...args);
    }
    ingress.on("request", (req, res) => dispatch("request", req, res));
    if (surface === "dashboard") {
      ingress.on("upgrade", (req, socket, head) => dispatch("upgrade", req, socket, head));
    }
    ingress.keepAliveTimeout = destination.keepAliveTimeout;
    ingress.headersTimeout = destination.headersTimeout;
    await new Promise((resolve, reject) => {
      ingress.once("error", reject);
      ingress.listen(paths[surface], () => {
        ingress.off("error", reject);
        resolve();
      });
    });
  }

  try {
    await listen("dashboard", dashboardServer);
    if (websiteServer) await listen("sites", websiteServer);
    return { paths, close };
  } catch (error) {
    await close();
    throw error;
  }
}
