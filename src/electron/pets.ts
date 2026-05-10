import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { ImportedPet } from "./shared.js";

export const importedPetAssetScheme = "agent-loop-pet";
export const importedPetAssetHost = "imported-pets";
export const customPetAssetHost = "custom-pets";

const asarHeaderStart = 16;
const spritesheetPattern = /^webview\/assets\/(.+)-spritesheet-v\d+-.+\.webp$/;
const macCodexAppAsarPath = "/Applications/Codex.app/Contents/Resources/app.asar";
const unsupportedPetImportMessage =
  "Choose a pet package folder, a folder containing pet packages, or a Codex app.asar archive.";
const require = createRequire(import.meta.url);
const archiveFs = loadArchiveFs();

type AsarDirectoryNode = {
  files?: Record<string, AsarNode>;
};

type AsarFileNode = {
  offset?: string | number;
  size?: number;
};

type AsarNode = AsarDirectoryNode & AsarFileNode;

type AsarFileEntry = {
  path: string;
  offset: number;
  size: number;
};

type CustomPetManifest = {
  id?: unknown;
  displayName?: unknown;
  name?: unknown;
  description?: unknown;
  spritesheetPath?: unknown;
};

export type ParsedAsarPetSprite = {
  id: string;
  name: string;
  sourcePath: string;
  content: Buffer;
};

export type CodexAppPetSource = {
  archivePath: string;
};

export async function findCodexAppPetSource(
  platform: string = process.platform,
  archivePath = macCodexAppAsarPath
): Promise<CodexAppPetSource | null> {
  if (platform !== "darwin") {
    return null;
  }

  try {
    await archiveFs.promises.access(archivePath);
    return { archivePath };
  } catch {
    return null;
  }
}

export function defaultCustomPetsRoot(): string {
  return path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex"), "pets");
}

export async function listCustomPets(rootPath = defaultCustomPetsRoot()): Promise<ImportedPet[]> {
  let entries: nodeFs.Dirent[];
  try {
    entries = await readdir(rootPath, { withFileTypes: true });
  } catch {
    return [];
  }

  const pets: ImportedPet[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    const pet = await readCustomPet(rootPath, entry.name);
    if (pet) {
      pets.push(pet);
    }
  }

  return pets.sort((a, b) => a.name.localeCompare(b.name));
}

export async function importPetsFromAsarFile(
  asarPath: string,
  outputRoot: string
): Promise<ImportedPet[]> {
  if (path.extname(asarPath).toLowerCase() !== ".asar") {
    throw new Error(unsupportedPetImportMessage);
  }

  const buffer = await archiveFs.promises.readFile(asarPath);
  const parsedPets = parseAsarPetSprites(buffer);
  const outputPets: ImportedPet[] = [];

  await mkdir(outputRoot, { recursive: true });

  for (const pet of parsedPets) {
    const id = `imported-${sanitizePetId(pet.id)}`;
    const petDir = path.join(outputRoot, id);
    const outputPath = path.join(petDir, "spritesheet.webp");

    await mkdir(petDir, { recursive: true });
    await writeFile(outputPath, pet.content);
    const assetVersion = createHash("sha256").update(pet.content).digest("hex").slice(0, 12);

    outputPets.push({
      id,
      name: pet.name,
      description: `Imported from ${path.basename(asarPath)}`,
      sourcePath: pet.sourcePath,
      spritesheetUrl: importedPetAssetUrl(outputRoot, outputPath, assetVersion)
    });
  }

  return outputPets;
}

export async function importPetsFromPath(
  sourcePath: string,
  outputRoot: string
): Promise<ImportedPet[]> {
  if (path.extname(sourcePath).toLowerCase() === ".asar") {
    return importPetsFromAsarFile(sourcePath, outputRoot);
  }

  let sourceStats: nodeFs.Stats;
  try {
    sourceStats = await stat(sourcePath);
  } catch {
    throw new Error(unsupportedPetImportMessage);
  }

  if (sourceStats.isDirectory()) {
    return importPetsFromDirectory(sourcePath, outputRoot);
  }

  throw new Error(unsupportedPetImportMessage);
}

export async function importPetsFromDirectory(
  directoryPath: string,
  outputRoot: string
): Promise<ImportedPet[]> {
  if (await hasPetManifest(directoryPath)) {
    return [await importPetPackageDirectory(directoryPath, outputRoot)];
  }

  const entries = await readdir(directoryPath, { withFileTypes: true });
  const petDirectories = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(directoryPath, entry.name));
  const pets: ImportedPet[] = [];

  for (const petDirectory of petDirectories) {
    if (await hasPetManifest(petDirectory)) {
      pets.push(await importPetPackageDirectory(petDirectory, outputRoot));
    }
  }

  if (pets.length === 0) {
    throw new Error(unsupportedPetImportMessage);
  }

  return pets.sort((a, b) => a.name.localeCompare(b.name));
}

export async function importPetPackageDirectory(
  petDir: string,
  outputRoot: string
): Promise<ImportedPet> {
  const manifest = await readPetManifestOrThrow(petDir);
  const manifestId = stringOrUndefined(manifest.id) ?? path.basename(petDir);
  const sanitizedId = sanitizePetId(manifestId);
  if (!sanitizedId) {
    throw new Error("Pet package id must contain at least one letter or number.");
  }

  const spritesheetPath = stringOrUndefined(manifest.spritesheetPath) ?? "spritesheet.webp";
  if (path.extname(spritesheetPath).toLowerCase() !== ".webp") {
    throw new Error("Pet package spritesheetPath must point to a .webp file.");
  }

  const assetPath = path.resolve(petDir, spritesheetPath);
  const relativeToPetDir = path.relative(petDir, assetPath);
  if (relativeToPetDir.startsWith("..") || path.isAbsolute(relativeToPetDir)) {
    throw new Error("Pet package spritesheetPath must stay inside the pet package folder.");
  }

  let content: Buffer;
  try {
    content = await readFile(assetPath);
  } catch {
    throw new Error("Pet package must contain its spritesheet.webp file.");
  }

  const id = `imported-${sanitizedId}`;
  const petOutputDir = path.join(outputRoot, id);
  const outputPath = path.join(petOutputDir, "spritesheet.webp");
  await mkdir(petOutputDir, { recursive: true });
  await writeFile(outputPath, content);

  const assetVersion = createHash("sha256").update(content).digest("hex").slice(0, 12);
  const name =
    stringOrUndefined(manifest.displayName) ??
    stringOrUndefined(manifest.name) ??
    titleCase(manifestId);

  return {
    id,
    name,
    description: stringOrUndefined(manifest.description) ?? "Imported pet package",
    sourcePath: assetPath,
    spritesheetUrl: importedPetAssetUrl(outputRoot, outputPath, assetVersion)
  };
}

export async function deleteImportedPet(outputRoot: string, petId: string): Promise<void> {
  if (!petId.startsWith("imported-") || sanitizePetId(petId) !== petId) {
    throw new Error("Only imported pets can be deleted.");
  }

  const petDir = path.join(outputRoot, petId);
  const relativePath = path.relative(outputRoot, petDir);
  if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    throw new Error("Imported pet directory must be inside the imported pets directory.");
  }

  await rm(petDir, { recursive: true, force: true });
}

export function importedPetAssetUrl(rootPath: string, assetPath: string, version: string): string {
  const relativePath = path.relative(rootPath, assetPath);
  if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    throw new Error("Imported pet asset must be inside the imported pets directory.");
  }

  const encodedPath = relativePath.split(path.sep).map(encodeURIComponent).join("/");
  return `${importedPetAssetScheme}://${importedPetAssetHost}/${encodedPath}?v=${encodeURIComponent(version)}`;
}

export function customPetAssetUrl(rootPath: string, assetPath: string, version: string): string {
  const relativePath = path.relative(rootPath, assetPath);
  if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    throw new Error("Custom pet asset must be inside the custom pets directory.");
  }

  const encodedPath = relativePath.split(path.sep).map(encodeURIComponent).join("/");
  return `${importedPetAssetScheme}://${customPetAssetHost}/${encodedPath}?v=${encodeURIComponent(version)}`;
}

export function parseAsarPetSprites(buffer: Buffer): ParsedAsarPetSprite[] {
  if (buffer.byteLength < asarHeaderStart) {
    throw new Error("Malformed asar archive: missing header.");
  }

  const headerSize = buffer.readUInt32LE(12);
  const dataStart = asarHeaderStart + headerSize;
  if (headerSize <= 0 || dataStart > buffer.byteLength) {
    throw new Error("Malformed asar archive: invalid header size.");
  }

  const header = parseAsarHeader(buffer.subarray(asarHeaderStart, dataStart));
  const files: AsarFileEntry[] = [];
  walkAsar(header, "", files);

  return files
    .filter((file) => spritesheetPattern.test(file.path))
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((file) => {
      const match = file.path.match(spritesheetPattern);
      const id = match?.[1] ?? path.posix.basename(file.path, ".webp");
      const start = dataStart + file.offset;
      const end = start + file.size;
      if (file.offset < 0 || file.size < 0 || end > buffer.byteLength) {
        throw new Error(`Malformed asar archive: invalid file bounds for ${file.path}.`);
      }

      return {
        id,
        name: titleCase(id),
        sourcePath: file.path,
        content: Buffer.from(buffer.subarray(start, end))
      };
    });
}

async function readCustomPet(rootPath: string, directoryName: string): Promise<ImportedPet | null> {
  const petDir = path.join(rootPath, directoryName);
  let manifest: CustomPetManifest;

  try {
    manifest = await readPetManifestOrThrow(petDir);
  } catch {
    return null;
  }

  const manifestId = typeof manifest.id === "string" ? manifest.id : directoryName;
  const id = `custom-${sanitizePetId(manifestId)}`;
  if (id === "custom-") {
    return null;
  }

  const spritesheetPath =
    typeof manifest.spritesheetPath === "string" ? manifest.spritesheetPath : "spritesheet.webp";
  const assetPath = path.resolve(petDir, spritesheetPath);
  const relativeToPetDir = path.relative(petDir, assetPath);
  if (relativeToPetDir.startsWith("..") || path.isAbsolute(relativeToPetDir)) {
    return null;
  }

  let content: Buffer;
  try {
    content = await readFile(assetPath);
  } catch {
    return null;
  }

  const assetVersion = createHash("sha256").update(content).digest("hex").slice(0, 12);
  const name =
    stringOrUndefined(manifest.displayName) ??
    stringOrUndefined(manifest.name) ??
    titleCase(manifestId);
  return {
    id,
    name,
    description: stringOrUndefined(manifest.description) ?? "Custom Codex pet",
    sourcePath: assetPath,
    spritesheetUrl: customPetAssetUrl(rootPath, assetPath, assetVersion)
  };
}

async function readPetManifestOrThrow(petDir: string): Promise<CustomPetManifest> {
  const manifestPath = path.join(petDir, "pet.json");
  let raw: string;
  try {
    raw = await readFile(manifestPath, "utf8");
  } catch {
    throw new Error("Pet package must contain pet.json.");
  }

  try {
    return JSON.parse(raw) as CustomPetManifest;
  } catch {
    throw new Error("Pet package pet.json must be valid JSON.");
  }
}

async function hasPetManifest(petDir: string): Promise<boolean> {
  try {
    const manifestStats = await stat(path.join(petDir, "pet.json"));
    return manifestStats.isFile();
  } catch {
    return false;
  }
}

function loadArchiveFs(): typeof nodeFs {
  try {
    return require("original-fs") as typeof nodeFs;
  } catch {
    return nodeFs;
  }
}

function parseAsarHeader(headerBuffer: Buffer): AsarNode {
  try {
    return JSON.parse(headerBuffer.toString("utf8")) as AsarNode;
  } catch (error) {
    throw new Error(
      `Malformed asar archive: header is not valid JSON (${formatErrorMessage(error)}).`
    );
  }
}

function walkAsar(node: AsarNode, prefix: string, files: AsarFileEntry[]): void {
  if (node.files) {
    for (const [name, child] of Object.entries(node.files)) {
      walkAsar(child, prefix ? `${prefix}/${name}` : name, files);
    }
    return;
  }

  const offset = Number(node.offset);
  const size = node.size;
  if (!Number.isFinite(offset) || typeof size !== "number" || !Number.isInteger(size)) {
    return;
  }

  files.push({
    path: prefix,
    offset,
    size
  });
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function sanitizePetId(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function titleCase(value: string): string {
  return value
    .split("-")
    .filter(Boolean)
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(" ");
}

function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
