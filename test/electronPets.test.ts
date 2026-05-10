import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  customPetAssetUrl,
  deleteImportedPet,
  findCodexAppPetSource,
  importedPetAssetUrl,
  importPetPackageDirectory,
  importPetsFromAsarFile,
  importPetsFromPath,
  listCustomPets,
  parseAsarPetSprites
} from "../src/electron/pets.js";

describe("Electron pet asar parser", () => {
  it("parses and imports valid pet spritesheets", async () => {
    const content = Buffer.from("webp bytes");
    const archive = createAsarArchive([
      {
        path: "webview/assets/dewey-spritesheet-v4-gAYk_M9g.webp",
        content
      },
      {
        path: "webview/assets/readme.txt",
        content: Buffer.from("ignored")
      }
    ]);
    const parsed = parseAsarPetSprites(archive);

    expect(parsed).toEqual([
      {
        id: "dewey",
        name: "Dewey",
        sourcePath: "webview/assets/dewey-spritesheet-v4-gAYk_M9g.webp",
        content
      }
    ]);

    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "agent-loop-pets-"));
    try {
      const asarPath = path.join(tmpDir, "app.asar");
      const outputDir = path.join(tmpDir, "imported");
      await writeFile(asarPath, archive);

      const imported = await importPetsFromAsarFile(asarPath, outputDir);
      expect(imported).toHaveLength(1);
      expect(imported[0]).toMatchObject({
        id: "imported-dewey",
        name: "Dewey",
        sourcePath: "webview/assets/dewey-spritesheet-v4-gAYk_M9g.webp"
      });
      expect(imported[0]?.spritesheetUrl).toMatch(
        /^agent-loop-pet:\/\/imported-pets\/imported-dewey\/spritesheet\.webp\?v=[a-f0-9]{12}$/
      );

      const importedPath = path.join(outputDir, "imported-dewey", "spritesheet.webp");
      await expect(readFile(importedPath)).resolves.toEqual(content);
      await expect(importPetsFromPath(asarPath, outputDir)).resolves.toHaveLength(1);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("returns no pets for empty or non-matching archives", () => {
    const archive = createAsarArchive([
      {
        path: "webview/assets/not-a-sprite.txt",
        content: Buffer.from("nope")
      }
    ]);

    expect(parseAsarPetSprites(archive)).toEqual([]);
  });

  it("rejects malformed archives", () => {
    expect(() => parseAsarPetSprites(Buffer.from("bad"))).toThrow(/malformed asar/i);
  });

  it("creates imported pet asset protocol URLs for files under the output root", () => {
    expect(
      importedPetAssetUrl(
        path.join("tmp", "imported"),
        path.join("tmp", "imported", "imported-stacky", "spritesheet.webp"),
        "abc123"
      )
    ).toBe("agent-loop-pet://imported-pets/imported-stacky/spritesheet.webp?v=abc123");

    expect(() =>
      importedPetAssetUrl(
        path.join("tmp", "imported"),
        path.join("tmp", "outside", "spritesheet.webp"),
        "abc123"
      )
    ).toThrow(/inside the imported pets directory/i);
  });

  it("imports pet package directories", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "agent-loop-package-pets-"));
    try {
      const petDir = path.join(tmpDir, "bloomrock");
      const outputDir = path.join(tmpDir, "imported");
      const spriteContent = Buffer.from("webp package");
      await mkdir(petDir, { recursive: true });
      await writeFile(
        path.join(petDir, "pet.json"),
        JSON.stringify({
          id: "bloomrock",
          displayName: "Bloomrock",
          description: "A package pet.",
          spritesheetPath: "spritesheet.webp"
        }),
        "utf8"
      );
      await writeFile(path.join(petDir, "spritesheet.webp"), spriteContent);

      const imported = await importPetPackageDirectory(petDir, outputDir);
      expect(imported).toMatchObject({
        id: "imported-bloomrock",
        name: "Bloomrock",
        description: "A package pet.",
        sourcePath: path.join(petDir, "spritesheet.webp")
      });
      expect(imported.spritesheetUrl).toMatch(
        /^agent-loop-pet:\/\/imported-pets\/imported-bloomrock\/spritesheet\.webp\?v=[a-f0-9]{12}$/
      );
      await expect(
        readFile(path.join(outputDir, "imported-bloomrock", "spritesheet.webp"))
      ).resolves.toEqual(spriteContent);
      await expect(importPetsFromPath(petDir, outputDir)).resolves.toHaveLength(1);
      await expect(importPetsFromPath(tmpDir, outputDir)).resolves.toHaveLength(1);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("validates unsupported pet import paths and malformed packages", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "agent-loop-invalid-pets-"));
    try {
      const outputDir = path.join(tmpDir, "imported");
      const textFile = path.join(tmpDir, "pet.txt");
      const invalidDir = path.join(tmpDir, "invalid-pet");
      await writeFile(textFile, "not a pet", "utf8");
      await mkdir(invalidDir, { recursive: true });

      await expect(importPetsFromPath(textFile, outputDir)).rejects.toThrow(/pet package folder/i);
      await expect(importPetPackageDirectory(invalidDir, outputDir)).rejects.toThrow(
        /contain pet\.json/i
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("deletes imported pet directories only for imported pet ids", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "agent-loop-delete-pets-"));
    try {
      const petDir = path.join(tmpDir, "imported-stacky");
      const spritePath = path.join(petDir, "spritesheet.webp");
      await mkdir(petDir, { recursive: true });
      await writeFile(spritePath, Buffer.from("webp"));

      await deleteImportedPet(tmpDir, "imported-stacky");
      await expect(readFile(spritePath)).rejects.toThrow();
      await expect(deleteImportedPet(tmpDir, "stacky")).rejects.toThrow(/only imported pets/i);
      await expect(deleteImportedPet(tmpDir, "../imported-stacky")).rejects.toThrow(
        /only imported pets/i
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("lists hatch-pet custom pet packages", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "agent-loop-custom-pets-"));
    try {
      const petDir = path.join(tmpDir, "bloomrock");
      await writeFile(path.join(tmpDir, "ignored-file"), "not a pet", "utf8");
      await mkdtemp(path.join(tmpDir, "ignored-dir-"));
      await mkdir(petDir, { recursive: true });
      await writeFile(
        path.join(petDir, "pet.json"),
        JSON.stringify({
          id: "bloomrock",
          displayName: "Bloomrock",
          description: "A little rock.",
          spritesheetPath: "spritesheet.webp"
        }),
        "utf8"
      );
      await writeFile(path.join(petDir, "spritesheet.webp"), Buffer.from("webp"));

      await expect(listCustomPets(tmpDir)).resolves.toEqual([
        expect.objectContaining({
          id: "custom-bloomrock",
          name: "Bloomrock",
          description: "A little rock.",
          sourcePath: path.join(petDir, "spritesheet.webp")
        })
      ]);
      const pets = await listCustomPets(tmpDir);
      expect(pets[0]?.spritesheetUrl).toMatch(
        /^agent-loop-pet:\/\/custom-pets\/bloomrock\/spritesheet\.webp\?v=[a-f0-9]{12}$/
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("creates custom pet asset protocol URLs for files under the custom pets root", () => {
    expect(
      customPetAssetUrl(
        path.join("tmp", "pets"),
        path.join("tmp", "pets", "bloomrock", "spritesheet.webp"),
        "abc123"
      )
    ).toBe("agent-loop-pet://custom-pets/bloomrock/spritesheet.webp?v=abc123");

    expect(() =>
      customPetAssetUrl(
        path.join("tmp", "pets"),
        path.join("tmp", "outside", "spritesheet.webp"),
        "abc123"
      )
    ).toThrow(/inside the custom pets directory/i);
  });

  it("finds Codex.app pet archives only on macOS when present", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "agent-loop-codex-app-"));
    try {
      const archivePath = path.join(tmpDir, "app.asar");
      await writeFile(archivePath, Buffer.from("asar"));

      await expect(findCodexAppPetSource("linux", archivePath)).resolves.toBeNull();
      await expect(
        findCodexAppPetSource("darwin", path.join(tmpDir, "missing.asar"))
      ).resolves.toBeNull();
      await expect(findCodexAppPetSource("darwin", archivePath)).resolves.toEqual({
        archivePath
      });
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});

function createAsarArchive(entries: Array<{ path: string; content: Buffer }>): Buffer {
  const root: AsarNode = { files: {} };
  const payloads: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    addEntry(root, entry.path, {
      offset: String(offset),
      size: entry.content.byteLength
    });
    offset += entry.content.byteLength;
    payloads.push(entry.content);
  }

  const header = Buffer.from(JSON.stringify(root), "utf8");
  const prefix = Buffer.alloc(16);
  prefix.writeUInt32LE(header.byteLength, 12);
  return Buffer.concat([prefix, header, ...payloads]);
}

type AsarNode = {
  files?: Record<string, AsarNode>;
  offset?: string;
  size?: number;
};

function addEntry(root: AsarNode, filePath: string, file: AsarNode): void {
  const parts = filePath.split("/");
  let current = root;
  for (const part of parts.slice(0, -1)) {
    current.files ??= {};
    const files = current.files;
    const next = files[part] ?? { files: {} };
    files[part] = next;
    current = next;
  }
  const fileName = parts.at(-1);
  if (!fileName) {
    throw new Error("asar entry path must not be empty");
  }
  current.files ??= {};
  current.files[fileName] = file;
}
