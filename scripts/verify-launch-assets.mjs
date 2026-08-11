#!/usr/bin/env node
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
} from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = realpathSync.native(dirname(dirname(fileURLToPath(import.meta.url))));
const assetsRoot = resolve(root, 'docs', 'assets');
const socialPreview = resolve(assetsRoot, 'social-preview.png');
const rawPrefix = 'https://raw.githubusercontent.com/pessiilee-eng/TaskMem/v0.2.0/';
const failures = [];

function check(condition, message) {
  if (!condition) failures.push(message);
  return condition;
}

function contained(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

function inspectContainedPath(path, label, expectedType) {
  const absolute = resolve(root, path);
  if (!contained(root, absolute)) {
    failures.push(`${label} escapes the repository: ${path}`);
    return null;
  }

  const rel = relative(root, absolute);
  let current = root;
  const segments = rel ? rel.split(sep) : [];
  for (let index = 0; index < segments.length; index += 1) {
    current = resolve(current, segments[index]);
    let entry;
    try {
      entry = lstatSync(current);
    } catch (error) {
      failures.push(`${label} does not exist or cannot be inspected: ${relative(root, current)} (${error.code || error.message})`);
      return null;
    }
    if (entry.isSymbolicLink()) {
      failures.push(`${label} contains a symbolic link: ${relative(root, current)}`);
      return null;
    }
    const leaf = index === segments.length - 1;
    if (!leaf && !entry.isDirectory()) {
      failures.push(`${label} has a non-directory ancestor: ${relative(root, current)}`);
      return null;
    }
    if (leaf && expectedType === 'file' && !entry.isFile()) {
      failures.push(`${label} is not a regular file: ${relative(root, current)}`);
      return null;
    }
    if (leaf && expectedType === 'directory' && !entry.isDirectory()) {
      failures.push(`${label} is not a directory: ${relative(root, current)}`);
      return null;
    }
    let physical;
    try {
      physical = realpathSync.native(current);
    } catch (error) {
      failures.push(`${label} cannot be physically resolved: ${relative(root, current)} (${error.code || error.message})`);
      return null;
    }
    if (!contained(root, physical)) {
      failures.push(`${label} escapes the physical repository: ${relative(root, current)}`);
      return null;
    }
  }
  return absolute;
}

function readContainedFile(path, label) {
  const absolute = inspectContainedPath(path, label, 'file');
  if (!absolute) return null;
  let descriptor;
  try {
    descriptor = openSync(absolute, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
    if (!fstatSync(descriptor).isFile()) {
      failures.push(`${label} changed to a non-regular file before reading`);
      return null;
    }
    return readFileSync(descriptor);
  } catch (error) {
    failures.push(`${label} could not be safely read (${error.code || error.message})`);
    return null;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function verifyPng() {
  const png = readContainedFile(socialPreview, 'social-preview.png');
  if (!png) return null;
  check(png.length < 1024 * 1024, 'social-preview.png must be under 1 MiB');
  check(png.length >= 24, 'social-preview.png is too short to contain a PNG header');
  if (png.length < 24) return null;
  check(png.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', 'social-preview.png has an invalid PNG signature');
  check(png.readUInt32BE(8) === 13, 'social-preview.png has an invalid IHDR length');
  check(png.subarray(12, 16).toString('ascii') === 'IHDR', 'social-preview.png does not begin with IHDR');
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  check(width === 1280 && height === 640, `social-preview.png must be exactly 1280x640, received ${width}x${height}`);
  return { width, height, bytes: png.length };
}

function verifyNoLocalPathMetadataSidecars() {
  const directory = inspectContainedPath(assetsRoot, 'docs/assets', 'directory');
  if (!directory) return;
  const localPath = /(?:file:\/\/|(?:^|[\s"'=:{,])(?:\/(?!\/)|~\/|[A-Za-z]:[\\/]))/m;
  for (const name of readdirSync(directory)) {
    if (!name.startsWith('social-preview') || ['social-preview.png', 'social-preview-brief.md'].includes(name)) continue;
    const contents = readContainedFile(resolve(directory, name), `social-preview metadata sidecar ${name}`);
    if (!contents) continue;
    const normalizedContents = contents.toString('utf8').replace(/\\+\//g, '/');
    check(
      !localPath.test(normalizedContents),
      `social-preview metadata sidecar contains a local path: docs/assets/${name}`,
    );
  }
}

function verifySvgAccessibility(path) {
  const contents = readContainedFile(resolve(root, path), path);
  if (!contents) return;
  const svg = contents.toString('utf8');
  check(/<title(?:\s[^>]*)?>\s*\S[\s\S]*?<\/title>/i.test(svg), `${path} must contain a nonempty <title>`);
  check(/<desc(?:\s[^>]*)?>\s*\S[\s\S]*?<\/desc>/i.test(svg), `${path} must contain a nonempty <desc>`);
}

function decodeAssetPath(encoded, url, readmePath) {
  try {
    return decodeURIComponent(encoded);
  } catch {
    failures.push(`${readmePath} asset has malformed percent encoding: ${url}`);
    return null;
  }
}

function readmeAssetPaths(readmePath) {
  const contents = readContainedFile(resolve(root, readmePath), readmePath);
  if (!contents) return [];
  const readme = contents.toString('utf8');
  const urls = [...readme.matchAll(/!\[[^\]]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g)].map(match => match[1]);
  check(urls.length > 0, `${readmePath} must reference at least one asset`);
  return urls.map((url) => {
    if (url.startsWith(rawPrefix)) return decodeAssetPath(url.slice(rawPrefix.length), url, readmePath);
    if (/^https?:\/\//.test(url)) {
      failures.push(`${readmePath} asset URL is not the immutable TaskMem v0.2.0 raw URL: ${url}`);
      return null;
    }
    return decodeAssetPath(url.split(/[?#]/, 1)[0], url, readmePath);
  }).filter(path => path !== null);
}

function verifyReadmeAssets() {
  const paths = ['README.md', 'README.zh-CN.md'].flatMap(readmePath => (
    readmeAssetPaths(readmePath).map(path => ({ path, readmePath }))
  ));
  for (const { path, readmePath } of paths) {
    inspectContainedPath(resolve(root, path), `${readmePath} asset ${path}`, 'file');
  }
  return paths.map(({ path }) => path);
}

let png = null;
let readmeAssets = [];
try {
  png = verifyPng();
  verifyNoLocalPathMetadataSidecars();
  for (const path of [
    'docs/assets/demo-resume.svg',
    'docs/assets/demo-collaboration.svg',
    'docs/assets/demo-new-project.svg',
    'docs/assets/demo-new-project.zh-CN.svg',
  ]) {
    verifySvgAccessibility(path);
  }
  readmeAssets = verifyReadmeAssets();
} catch (error) {
  failures.push(`Verifier could not complete safely (${error.code || error.message})`);
}

if (failures.length) {
  for (const failure of failures) process.stderr.write(`[launch-assets] ${failure}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`${JSON.stringify({ ok: true, social_preview: png, readme_assets: readmeAssets })}\n`);
}
