import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UpdaterError } from "@/lib/errors";
import { enumerateHosts, scanNetwork } from "@/lib/network/scan";

interface ListeningServer {
  server: net.Server;
  port: number;
  connections: () => number;
}

const servers: net.Server[] = [];

async function listen(host: string, port = 0): Promise<ListeningServer> {
  let connections = 0;
  const server = net.createServer((socket) => {
    connections += 1;
    socket.destroy();
  });
  servers.push(server);

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Expected a TCP address");
  }

  return { server, port: address.port, connections: () => connections };
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
  vi.restoreAllMocks();
});

describe("enumerateHosts", () => {
  it("excludes network and broadcast addresses for /24 through /30", () => {
    expect(enumerateHosts("192.168.1.0/30")).toEqual(["192.168.1.1", "192.168.1.2"]);
    expect(enumerateHosts("192.168.1.0/24")).toHaveLength(254);
    expect(enumerateHosts("192.168.1.0/24")[0]).toBe("192.168.1.1");
    expect(enumerateHosts("192.168.1.0/24").at(-1)).toBe("192.168.1.254");
  });

  it("includes every address for /31 and /32", () => {
    expect(enumerateHosts("192.168.1.10/31")).toEqual(["192.168.1.10", "192.168.1.11"]);
    expect(enumerateHosts("192.168.1.10/32")).toEqual(["192.168.1.10"]);
  });

  it("rejects malformed or out-of-range CIDRs", () => {
    expect(() => enumerateHosts("192.168.1.0/23")).toThrow(UpdaterError);
    expect(() => enumerateHosts("::1/128")).toThrow(UpdaterError);
    expect(() => enumerateHosts("not-a-network")).toThrow(UpdaterError);
  });
});

describe("scanNetwork", () => {
  it("finds an open TCP port on a local /32", async () => {
    const target = await listen("127.0.0.1");

    const result = await scanNetwork({
      cidr: "127.0.0.1/32",
      port: target.port,
    });

    expect(result.hosts).toEqual(["127.0.0.1"]);
    expect(result.scanned).toBe(1);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(target.connections()).toBe(1);
  });

  it("excludes a refused port", async () => {
    const target = await listen("127.0.0.1");

    const result = await scanNetwork({
      cidr: "127.0.0.2/32",
      port: target.port,
    });

    expect(result.hosts).toEqual([]);
    expect(result.scanned).toBe(1);
    expect(target.connections()).toBe(0);
  });

  it("sorts results numerically and does not scan network/broadcast addresses", async () => {
    const first = await listen("127.0.0.1");
    const second = await listen("127.0.0.2", first.port);

    const result = await scanNetwork({ cidr: "127.0.0.0/30", port: first.port });

    expect(result.hosts).toEqual(["127.0.0.1", "127.0.0.2"]);
    expect(result.scanned).toBe(2);
    expect(first.connections()).toBe(1);
    expect(second.connections()).toBe(1);
  });

  it("destroys every socket after success", async () => {
    const target = await listen("127.0.0.1");
    const destroy = vi.spyOn(net.Socket.prototype, "destroy");

    await scanNetwork({ cidr: "127.0.0.1/32", port: target.port });

    expect(destroy).toHaveBeenCalled();
  });

  it("rejects with a typed error when the signal is already aborted", async () => {
    const target = await listen("127.0.0.1");
    const controller = new AbortController();
    controller.abort();

    const promise = scanNetwork(
      { cidr: "127.0.0.1/32", port: target.port },
      { signal: controller.signal },
    );

    await expect(promise).rejects.toBeInstanceOf(UpdaterError);
    await expect(promise).rejects.toMatchObject({ code: "COMMAND_TIMEOUT" });
    expect(target.connections()).toBe(0);
  });

  it("rejects with a typed error when the total timeout expires", async () => {
    const target = await listen("127.0.0.1");

    await expect(
      scanNetwork(
        { cidr: "127.0.0.0/24", port: target.port },
        { concurrency: 1, connectTimeoutMs: 1_000, totalTimeoutMs: 1 },
      ),
    ).rejects.toMatchObject({ code: "COMMAND_TIMEOUT" });
  });

  it("rejects an invalid port before connecting", async () => {
    await expect(scanNetwork({ cidr: "127.0.0.1/32", port: 0 })).rejects.toBeInstanceOf(
      UpdaterError,
    );
  });
});
