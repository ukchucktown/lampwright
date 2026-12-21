import { describe, expect, it, vi } from "vitest";
// @ts-expect-error Release helpers are executable JavaScript outside the TypeScript build.
import { waitForPublishedVersion } from "../../scripts/published-availability.mjs";
import {
  name,
  version,
  metadataUrl,
  tarballUrl,
  entry,
} from "../support/published-availability-fixture.js";

function metadata(available: boolean) {
  return Response.json({
    name,
    "dist-tags": { latest: version },
    versions: available ? { [version]: entry } : {},
  });
}

function clock() {
  let elapsed = 0;
  return {
    now: () => elapsed,
    sleep: vi.fn(async (ms: number) => {
      elapsed += ms;
    }),
    log: vi.fn(),
  };
}

describe("public npm release availability", () => {
  it("waits for the exact install metadata and then its tarball, even if latest appears earlier", async () => {
    const time = clock();
    const responses = [
      new Response(null, { status: 404 }),
      metadata(false),
      metadata(true),
      new Response(null, { status: 404 }),
      metadata(true),
      new Response(null, { status: 200 }),
    ];
    const request = vi.fn<
      (url: string, options: RequestInit) => Promise<Response>
    >(async () => responses.shift()!);
    await waitForPublishedVersion(name, version, { ...time, request });
    expect(request.mock.calls.map(([url, init]) => [url, init.method])).toEqual(
      [
        [metadataUrl, "GET"],
        [metadataUrl, "GET"],
        [metadataUrl, "GET"],
        [tarballUrl, "HEAD"],
        [metadataUrl, "GET"],
        [tarballUrl, "HEAD"],
      ],
    );
    expect(request.mock.calls[0]![1].headers).toMatchObject({
      accept: "application/vnd.npm.install-v1+json",
    });
    expect(time.sleep).toHaveBeenCalledTimes(3);
  });

  it("checks an already available release immediately", async () => {
    const time = clock();
    const request = vi
      .fn()
      .mockResolvedValueOnce(metadata(true))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    await waitForPublishedVersion(name, version, { ...time, request });
    expect(time.sleep).not.toHaveBeenCalled();
  });

  it("retries a connection reset and preserves a permanent network error", async () => {
    const time = clock();
    const reset = new TypeError("fetch failed", {
      cause: { code: "ECONNRESET" },
    });
    const tls = new TypeError("invalid certificate", {
      cause: { code: "CERT_HAS_EXPIRED" },
    });
    const request = vi
      .fn()
      .mockRejectedValueOnce(reset)
      .mockRejectedValueOnce(tls);
    await expect(
      waitForPublishedVersion(name, version, { ...time, request }),
    ).rejects.toBe(tls);
    expect(time.sleep).toHaveBeenCalledTimes(1);
  });

  it("names the release and last registry failure when the deadline expires", async () => {
    const time = clock();
    const request = vi.fn(async () => new Response(null, { status: 503 }));
    await expect(
      waitForPublishedVersion(name, version, { ...time, request }),
    ).rejects.toThrow(/fixture-skill@1\.2\.3.*503/);
    expect(time.now()).toBe(30 * 60_000);
  });

  it.each([
    [() => new Response(null, { status: 403 }), /403/],
    [() => Response.json({ name, versions: [] }), /metadata/],
    [
      () =>
        Response.json({
          name,
          versions: { [version]: { ...entry, version: "1.2.2" } },
        }),
      /metadata/,
    ],
    [
      () =>
        Response.json({
          name,
          versions: {
            [version]: {
              ...entry,
              dist: { tarball: "https://example.invalid/archive.tgz" },
            },
          },
        }),
      /tarball/,
    ],
  ] as const)(
    "fails on permanent registry errors without retrying",
    async (response, reason) => {
      const time = clock();
      const request = vi.fn(async () => response());
      await expect(
        waitForPublishedVersion(name, version, { ...time, request }),
      ).rejects.toThrow(reason);
      expect(time.sleep).not.toHaveBeenCalled();
      expect(request).toHaveBeenCalledTimes(1);
    },
  );
});
