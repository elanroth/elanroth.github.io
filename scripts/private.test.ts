// Drives scripts/private.ts against a temporary vault. Never touches the Keychain
// (PRIVATE_KEY and PRIVATE_NO_KEYCHAIN are always set) or src/Private/vault.json.

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..");
const TSX = join(ROOT, "node_modules", ".bin", "tsx");
const SCRIPT = join(ROOT, "scripts", "private.ts");
const dir = mkdtempSync(join(tmpdir(), "private-cli-"));
const VAULT = join(dir, "vault.json");
const KEY = randomBytes(32).toString("base64url");
const PASS = "correct horse battery staple";
const outputs: string[] = [];

type Result = { code: number; out: string; err: string };

function cli(args: string[], extraEnv: Record<string, string> = {}): Promise<Result> {
  return new Promise((res) => {
    execFile(
      TSX,
      [SCRIPT, ...args],
      {
        cwd: ROOT,
        env: { ...process.env, PRIVATE_KEY: KEY, PRIVATE_VAULT: VAULT, PRIVATE_NO_KEYCHAIN: "1", PRIVATE_PASSPHRASE: PASS, ...extraEnv },
        encoding: "utf8",
      },
      (err, stdout, stderr) => {
        outputs.push(stdout, stderr);
        res({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: stdout, err: stderr });
      },
    );
  });
}

const vaultJson = () => JSON.parse(readFileSync(VAULT, "utf8"));

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("private CLI", { timeout: 60_000 }, () => {
  it("prints help", async () => {
    const r = await cli(["--help"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/init \[--force\]/);
    expect(r.out).toMatch(/rotate/);
  });

  it("init writes an empty vault with the four groups, and refuses to overwrite", async () => {
    const r = await cli(["init"]);
    expect(r.code).toBe(0);
    const v = vaultJson();
    expect(v.v).toBe(1);
    expect(v.keyId).toMatch(/^[0-9a-f]{8}$/);
    expect(v.wraps).toEqual([]);
    const again = await cli(["init"]);
    expect(again.code).not.toBe(0);
    expect(again.err).toMatch(/already exists/);
    const exp = await cli(["export"]);
    const data = JSON.parse(exp.out);
    expect(data.groups.map((g: { id: string }) => g.id)).toEqual(["read", "play", "people", "backstage"]);
    expect(data.links).toEqual([]);
  });

  it("add, duplicate refused, set, remove", async () => {
    expect((await cli(["add", "--title", "Shelf", "--url", "/pdf-shelf/", "--note", "Phone reader", "--pin"])).code).toBe(0);
    expect((await cli(["add", "--title", "Games", "--url", "?tab=games", "--group", "play"])).code).toBe(0);
    expect((await cli(["add", "--title", "First", "--url", "https://example.com/", "--before", "shelf"])).code).toBe(0);

    const dupId = await cli(["add", "--title", "Shelf", "--url", "/other/"]);
    expect(dupId.code).not.toBe(0);
    expect(dupId.err).toMatch(/id "shelf" already exists/);
    const dupUrl = await cli(["add", "--title", "Another", "--url", "/pdf-shelf/"]);
    expect(dupUrl.code).not.toBe(0);
    expect(dupUrl.err).toMatch(/already in the list as "shelf"/);
    const bad = await cli(["add", "--title", "Bad", "--url", "javascript:alert(1)"]);
    expect(bad.code).not.toBe(0);
    const noGroup = await cli(["add", "--title", "X", "--url", "/x/", "--group", "nope"]);
    expect(noGroup.code).not.toBe(0);

    const list = await cli(["list"]);
    expect(list.out.trim().split("\n").map((l) => l.split(/\s+/)[0])).toEqual(["first", "shelf", "games"]);
    expect(list.out).toMatch(/shelf\s+read\s+pin\s+Shelf\s+\/pdf-shelf\//);

    const before = vaultJson().data.iv;
    expect((await cli(["set", "shelf", "--title", "The Shelf", "--no-pin", "--group", "play", "--note", ""])).code).toBe(0);
    expect(vaultJson().data.iv).not.toBe(before);
    let data = JSON.parse((await cli(["export"])).out);
    const shelf = data.links.find((l: { id: string }) => l.id === "shelf");
    expect(shelf).toMatchObject({ title: "The Shelf", group: "play" });
    expect(shelf.pin).toBeUndefined();
    expect(shelf.note).toBeUndefined();
    expect(data.updated).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    expect((await cli(["remove", "first"])).code).toBe(0);
    expect((await cli(["remove", "first"])).code).not.toBe(0);
    data = JSON.parse((await cli(["export"])).out);
    expect(data.links.map((l: { id: string }) => l.id)).toEqual(["shelf", "games"]);
  });

  it("groups: add, rename, refuse to remove a non-empty one", async () => {
    expect((await cli(["group", "add", "work", "--title", "Work", "--before", "read"])).code).toBe(0);
    expect((await cli(["group", "rename", "work", "--title", "Work things"])).code).toBe(0);
    const busy = await cli(["group", "remove", "play"]);
    expect(busy.code).not.toBe(0);
    expect(busy.err).toMatch(/still has/);
    expect((await cli(["group", "remove", "work"])).code).toBe(0);
  });

  it("export to a file and apply it back; apply validates first", async () => {
    const file = join(dir, "plain.json");
    expect((await cli(["export", "-o", file])).code).toBe(0);
    const data = JSON.parse(readFileSync(file, "utf8"));
    data.links.push({ id: "new", title: "New", url: "/new/", group: "read", added: "2026-12-16" });
    writeFileSync(file, JSON.stringify(data));
    expect((await cli(["apply", file])).code).toBe(0);
    expect((await cli(["list"])).out).toMatch(/^new\s/m);

    const keyIdBefore = vaultJson().keyId;
    const ctBefore = vaultJson().data.ct;
    data.links.push({ id: "evil", title: "Evil", url: "javascript:alert(1)", group: "read", added: "2026-12-16" });
    writeFileSync(file, JSON.stringify(data));
    const r = await cli(["apply", file]);
    expect(r.code).not.toBe(0);
    expect(vaultJson().data.ct).toBe(ctBefore);
    expect(vaultJson().keyId).toBe(keyIdBefore);
  });

  it("passphrase: set (and the browser path can unwrap it), refuse a short one, remove", async () => {
    const short = await cli(["passphrase"], { PRIVATE_PASSPHRASE: "too short" });
    expect(short.code).not.toBe(0);
    expect(vaultJson().wraps).toEqual([]);

    expect((await cli(["passphrase"])).code).toBe(0);
    const v = vaultJson();
    expect(v.wraps).toHaveLength(1);
    expect(v.wraps[0].iterations).toBe(600_000);

    const { unwrapKeyWithPassphrase, openData, parseVaultFile } = await import("../src/Private/vault");
    const vault = parseVaultFile(v);
    const key = await unwrapKeyWithPassphrase(vault.wraps[0], PASS);
    const data = await openData(key, vault.data);
    expect(data.links.length).toBeGreaterThan(0);

    const status = await cli(["status"]);
    expect(status.out).toMatch(/Passphrase: set/);
    expect(status.out).toMatch(/matches/);

    expect((await cli(["passphrase", "--remove"])).code).toBe(0);
    expect(vaultJson().wraps).toEqual([]);
  });

  it("refuses with a key that does not match", async () => {
    const other = randomBytes(32).toString("base64url");
    const r = await cli(["list"], { PRIVATE_KEY: other });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/does not match/);
    expect(r.err).not.toContain(other);
  });

  it("keychain commands refuse while PRIVATE_KEY is set", async () => {
    for (const cmd of ["login", "rotate"]) {
      const r = await cli([cmd]);
      expect(r.code).not.toBe(0);
      expect(r.err).toMatch(/Keychain/);
    }
  });

  it("init --force keeps nothing from the old vault", async () => {
    expect((await cli(["init", "--force"])).code).toBe(0);
    expect(JSON.parse((await cli(["export"])).out).links).toEqual([]);
  });

  it("never prints the key or the passphrase", () => {
    const all = outputs.join("\n");
    expect(all.length).toBeGreaterThan(0);
    expect(all).not.toContain(KEY);
    expect(all).not.toContain(PASS);
    expect(all).not.toContain(Buffer.from(KEY, "base64url").toString("base64"));
  });
});
