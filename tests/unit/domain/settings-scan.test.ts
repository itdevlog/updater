import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, settingsSchema } from "@/lib/domain/settings";

function parseScanNetworks(scanNetworks: unknown) {
  return settingsSchema.safeParse({ ...DEFAULT_SETTINGS, scanNetworks });
}

describe("scanNetworks settings schema", () => {
  it("defaults to an empty list", () => {
    expect(DEFAULT_SETTINGS.scanNetworks).toEqual([]);
  });

  it("normalizes host bits to the IPv4 network address", () => {
    const result = parseScanNetworks([
      { cidr: "192.168.1.42/24", port: 22 },
      { cidr: "172.20.5.9/28", port: 2222 },
      { cidr: "169.254.10.7/32", port: 22 },
    ]);

    expect(result.success).toBe(true);
    if (!result.success) {
      return;
    }

    expect(result.data.scanNetworks).toEqual([
      { cidr: "192.168.1.0/24", port: 22 },
      { cidr: "172.20.5.0/28", port: 2222 },
      { cidr: "169.254.10.7/32", port: 22 },
    ]);
  });

  it("accepts every allowed private, loopback and link-local range", () => {
    const result = parseScanNetworks([
      { cidr: "10.1.2.0/24", port: 22 },
      { cidr: "172.16.0.0/24", port: 22 },
      { cidr: "172.31.255.0/24", port: 22 },
      { cidr: "192.168.0.0/24", port: 22 },
      { cidr: "127.0.0.1/32", port: 22 },
      { cidr: "169.254.0.0/24", port: 22 },
      { cidr: "192.168.1.0/31", port: 2222 },
      { cidr: "192.168.1.0/30", port: 2222 },
    ]);

    expect(result.success).toBe(true);
  });

  it.each([
    ["a network wider than /24", [{ cidr: "192.168.1.0/23", port: 22 }]],
    ["an invalid prefix", [{ cidr: "192.168.1.0/33", port: 22 }]],
    ["a public network", [{ cidr: "8.8.8.0/24", port: 22 }]],
    ["a public address next to 172.16/12", [{ cidr: "172.32.0.0/24", port: 22 }]],
    ["a public address next to 192.168/16", [{ cidr: "192.169.0.0/24", port: 22 }]],
    ["IPv6", [{ cidr: "::1/128", port: 22 }]],
    ["a hostname", [{ cidr: "server.lan/24", port: 22 }]],
    ["port zero", [{ cidr: "192.168.1.0/24", port: 0 }]],
    ["port above 65535", [{ cidr: "192.168.1.0/24", port: 65_536 }]],
    ["a fractional port", [{ cidr: "192.168.1.0/24", port: 22.5 }]],
    [
      "duplicate normalized cidr and port",
      [
        { cidr: "192.168.1.10/24", port: 22 },
        { cidr: "192.168.1.20/24", port: 22 },
      ],
    ],
    [
      "more than eight networks",
      Array.from({ length: 9 }, (_, index) => ({
        cidr: `192.168.${index}.0/24`,
        port: 22,
      })),
    ],
  ])("rejects %s", (_label, scanNetworks) => {
    expect(parseScanNetworks(scanNetworks).success).toBe(false);
  });

  it("allows the same normalized network on different ports", () => {
    const result = parseScanNetworks([
      { cidr: "192.168.1.42/24", port: 22 },
      { cidr: "192.168.1.7/24", port: 2222 },
    ]);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.scanNetworks).toEqual([
        { cidr: "192.168.1.0/24", port: 22 },
        { cidr: "192.168.1.0/24", port: 2222 },
      ]);
    }
  });
});
