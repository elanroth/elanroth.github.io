import { describe, expect, it } from "vitest";
import {
  DEFAULT_ITERATIONS,
  b64decode,
  b64encode,
  b64urlDecode,
  b64urlEncode,
  buildVault,
  emptyData,
  importVaultKey,
  isAllowedUrl,
  keyIdOf,
  newRawKey,
  openData,
  parseVaultFile,
  rawKeyFromText,
  unwrapKeyWithPassphrase,
  unwrapRawWithPassphrase,
  validateData,
  wrapWithPassphrase,
  type PrivateData,
} from "./vault";

const FAST = 1000; // iterations for tests only; the default stays 600 000

function sample(): PrivateData {
  const d = emptyData("2026-12-16");
  d.links = [
    { id: "shelf", title: "Shelf", url: "/pdf-shelf/", note: "Phone reader", group: "read", pin: true, added: "2026-12-16" },
    { id: "hlj", title: "Hi-Lo-Jack", url: "?tab=hilojack", group: "play", added: "2026-12-01" },
    { id: "gh", title: "GitHub", url: "https://github.com/elanroth", group: "backstage", added: "2026-11-30" },
  ];
  return d;
}

describe("encoding", () => {
  it("round-trips base64 and base64url", () => {
    const bytes = new Uint8Array(Array.from({ length: 300 }, (_, i) => (i * 37) & 255));
    expect(b64decode(b64encode(bytes))).toEqual(bytes);
    expect(b64urlDecode(b64urlEncode(bytes))).toEqual(bytes);
    expect(b64urlEncode(bytes)).not.toMatch(/[+/=]/);
  });
  it("a device key is 43 base64url characters", () => {
    const raw = newRawKey();
    const text = b64urlEncode(raw);
    expect(text).toHaveLength(43);
    expect(rawKeyFromText(text)).toEqual(raw);
    expect(() => rawKeyFromText(text.slice(1))).toThrow();
    expect(() => rawKeyFromText(text + "A")).toThrow();
  });
});

describe("data encryption", () => {
  it("round-trips", async () => {
    const raw = newRawKey();
    const vault = await buildVault(raw, sample());
    const back = await openData(await importVaultKey(raw), vault.data);
    expect(back).toEqual(sample());
  });

  it("uses a fresh IV every time", async () => {
    const raw = newRawKey();
    const a = await buildVault(raw, sample());
    const b = await buildVault(raw, sample());
    expect(a.data.iv).not.toBe(b.data.iv);
    expect(a.data.ct).not.toBe(b.data.ct);
  });

  it("fails with the wrong key", async () => {
    const vault = await buildVault(newRawKey(), sample());
    await expect(openData(await importVaultKey(newRawKey()), vault.data)).rejects.toThrow();
  });

  it("fails when the ciphertext is tampered with", async () => {
    const raw = newRawKey();
    const vault = await buildVault(raw, sample());
    const ct = b64decode(vault.data.ct);
    ct[5] ^= 1;
    await expect(openData(await importVaultKey(raw), { iv: vault.data.iv, ct: b64encode(ct) })).rejects.toThrow();
    const iv = b64decode(vault.data.iv);
    iv[0] ^= 1;
    await expect(openData(await importVaultKey(raw), { iv: b64encode(iv), ct: vault.data.ct })).rejects.toThrow();
  });

  it("imports keys as non-extractable by default", async () => {
    const key = await importVaultKey(newRawKey());
    expect(key.extractable).toBe(false);
  });
});

describe("keyId", () => {
  it("is stable and 8 hex digits", async () => {
    const raw = newRawKey();
    const id = await keyIdOf(raw);
    expect(id).toMatch(/^[0-9a-f]{8}$/);
    expect(await keyIdOf(raw)).toBe(id);
    expect(await keyIdOf(new Uint8Array(raw))).toBe(id);
    expect(await keyIdOf(newRawKey())).not.toBe(id);
    expect((await buildVault(raw, sample())).keyId).toBe(id);
  });
  it("matches SHA-256 of the raw key", async () => {
    expect(await keyIdOf(new Uint8Array(32))).toBe("66687aad"); // sha256 of 32 zero bytes
  });
});

describe("passphrase wrap", () => {
  it("defaults to 600 000 iterations", () => {
    expect(DEFAULT_ITERATIONS).toBe(600_000);
  });

  it("round-trips, and the iteration count comes from the wrap", async () => {
    const raw = newRawKey();
    const wrap = await wrapWithPassphrase(raw, "correct horse battery staple", FAST);
    expect(wrap.iterations).toBe(FAST);
    expect(wrap.kind).toBe("passphrase");
    expect(await unwrapRawWithPassphrase(wrap, "correct horse battery staple")).toEqual(raw);

    const vault = await buildVault(raw, sample(), [wrap]);
    const key = await unwrapKeyWithPassphrase(vault.wraps[0], "correct horse battery staple");
    expect(key.extractable).toBe(false);
    expect(await openData(key, vault.data)).toEqual(sample());
  });

  it("fails with the wrong passphrase", async () => {
    const wrap = await wrapWithPassphrase(newRawKey(), "correct horse battery staple", FAST);
    await expect(unwrapRawWithPassphrase(wrap, "correct horse battery stapler")).rejects.toThrow();
    await expect(unwrapKeyWithPassphrase(wrap, "")).rejects.toThrow();
  });

  it("fails if the iteration count is changed", async () => {
    const wrap = await wrapWithPassphrase(newRawKey(), "correct horse battery staple", FAST);
    await expect(unwrapRawWithPassphrase({ ...wrap, iterations: FAST + 1 }, "correct horse battery staple")).rejects.toThrow();
  });
});

describe("validation", () => {
  it("accepts the sample and the empty list", () => {
    expect(validateData(sample())).toEqual(sample());
    expect(validateData(emptyData("2026-01-01")).groups.map((g) => g.id)).toEqual(["read", "play", "people", "backstage"]);
  });

  it("rejects bad urls", () => {
    for (const url of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,hi",
      "http://example.com",
      "//evil.example",
      "/\\evil.example",
      "pdf-shelf/",
      "https://user:pw@example.com/",
      "https://exa mple.com",
      "",
      " /pdf-shelf/",
    ]) {
      expect(isAllowedUrl(url), url).toBe(false);
      const d = sample();
      d.links[0].url = url;
      expect(() => validateData(d), url).toThrow();
    }
    for (const url of ["/pdf-shelf/", "?tab=games", "https://example.com/a?b=c#d"]) expect(isAllowedUrl(url), url).toBe(true);
  });

  it("rejects unknown groups", () => {
    const d = sample();
    d.links[1].group = "nope";
    expect(() => validateData(d)).toThrow(/not a group/);
  });

  it("rejects duplicate ids", () => {
    const d = sample();
    d.links[1].id = "shelf";
    expect(() => validateData(d)).toThrow(/Duplicate link id/);
    const g = sample();
    g.groups.push({ id: "read", title: "Again" });
    expect(() => validateData(g)).toThrow(/Duplicate group id/);
  });

  it("rejects bad dates, unknown fields and wrong types", () => {
    expect(() => validateData({ ...sample(), updated: "2026-02-30" })).toThrow();
    expect(() => validateData({ ...sample(), extra: 1 })).toThrow(/unknown field/);
    const d = sample() as unknown as { links: Record<string, unknown>[] };
    d.links[0].pin = "yes";
    expect(() => validateData(d)).toThrow();
    expect(() => validateData({ ...sample(), version: 2 })).toThrow();
    expect(() => validateData(null)).toThrow();
  });

  it("validates the vault file shape", async () => {
    const raw = newRawKey();
    const vault = await buildVault(raw, sample(), [await wrapWithPassphrase(raw, "x".repeat(12), FAST)]);
    expect(parseVaultFile(JSON.parse(JSON.stringify(vault)))).toEqual(vault);
    expect(() => parseVaultFile({ ...vault, keyId: "XYZ" })).toThrow();
    expect(() => parseVaultFile({ ...vault, wraps: [{ ...vault.wraps[0], iterations: 0 }] })).toThrow();
    expect(() => parseVaultFile({ ...vault, wraps: [{ ...vault.wraps[0], kind: "other" }] })).toThrow();
  });
});
