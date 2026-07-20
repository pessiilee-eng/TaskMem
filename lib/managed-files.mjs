import { createHash } from 'node:crypto';

export function sha256Text(text) {
  return createHash('sha256').update(String(text)).digest('hex');
}

function newlineFor(text) {
  return String(text).includes('\r\n') ? '\r\n' : '\n';
}

function normalText(text) {
  return text === null || text === undefined ? '' : String(text);
}

function normalizeBlock(block, newline) {
  if (!block || typeof block.open !== 'string' || typeof block.close !== 'string' || typeof block.content !== 'string') {
    throw new Error('Managed block requires open, close, and content strings');
  }
  if (!block.open || !block.close || block.open === block.close) throw new Error('Managed block markers are invalid');
  if (block.content.includes(block.open) || block.content.includes(block.close)) throw new Error('Managed block content cannot contain marker text');
  const content = block.content.replace(/\r?\n/g, newline);
  const body = content.endsWith(newline) ? content : `${content}${newline}`;
  return `${block.open}${newline}${body}${block.close}`;
}

function markerState(text, block) {
  const lineMatches = marker => [...text.matchAll(new RegExp(`^${marker.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}\\r?$`, 'gm'))];
  const opens = lineMatches(block.open);
  const closes = lineMatches(block.close);
  const rawCount = marker => text.split(marker).length - 1;
  if (rawCount(block.open) !== opens.length || rawCount(block.close) !== closes.length) throw new Error('malformed managed marker text');
  if (opens.length !== closes.length) throw new Error('malformed managed block markers');
  if (opens.length > 1) throw new Error('duplicate managed block markers');
  if (opens.length === 0) return null;
  const start = opens[0].index;
  const end = closes[0].index + block.close.length;
  if (closes[0].index < start) throw new Error('malformed managed block markers');
  return { start, end, text: text.slice(start, end) };
}

function markdownLocator(block, managed) {
  return {
    kind: 'markdown-block',
    owner: block.owner || null,
    open: block.open,
    close: block.close,
    managed_sha256: sha256Text(managed),
  };
}

function plan(action, before, after, managed, locator, uninstall = before) {
  return {
    action,
    before_sha256: sha256Text(before),
    after_sha256: sha256Text(after),
    uninstall_sha256: sha256Text(uninstall),
    managed_sha256: sha256Text(managed),
    after,
    locator,
  };
}

export function durableManagedPlan(planEntry) {
  const { action, before_sha256, after_sha256, uninstall_sha256, managed_sha256, locator } = planEntry || {};
  if (![action, before_sha256, after_sha256, uninstall_sha256, managed_sha256, locator].every(Boolean)) throw new Error('Managed plan is incomplete');
  return { action, before_sha256, after_sha256, uninstall_sha256, managed_sha256, locator };
}

function removeMarkdownOwnedBlockText(current, locator) {
  const block = { open: locator.open, close: locator.close };
  const found = markerState(current, block);
  const newline = newlineFor(current);
  const insertion = locator.insertion;
  if (insertion) {
    const prefixStart = found.start - insertion.prefix.length;
    const suffixEnd = found.end + insertion.suffix.length;
    if (prefixStart < 0 || current.slice(prefixStart, found.start) !== insertion.prefix
      || current.slice(found.end, suffixEnd) !== insertion.suffix) throw new Error('Managed block structure differs from the plan');
    return `${current.slice(0, prefixStart)}${current.slice(suffixEnd)}`;
  }
  let before = current.slice(0, found.start);
  let after = current.slice(found.end);
  if (after.startsWith(newline)) after = after.slice(newline.length);
  if (before.endsWith(`${newline}${newline}`)) before = before.slice(0, -newline.length);
  return `${before}${after}`;
}

export function planMarkdownBlock(currentText, block, { legacyBlocks = [] } = {}) {
  const before = normalText(currentText);
  const newline = newlineFor(before);
  const managed = normalizeBlock(block, newline);
  const found = markerState(before, block);
  const locator = markdownLocator(block, managed);
  if (found) {
    if (found.text !== managed) {
      const digest = sha256Text(found.text);
      const matches = legacyBlocks.filter(entry => entry?.sha256 === digest);
      if (matches.length === 0) throw new Error('managed block differs: unknown managed block digest');
      if (matches.length > 1) throw new Error('ambiguous legacy managed block digest');
      const [legacy] = matches;
      if (typeof legacy.label !== 'string' || !legacy.label || !Array.isArray(legacy.semantic_clause_ids)
        || legacy.semantic_clause_ids.some(id => typeof id !== 'string' || !id)) {
        throw new Error('malformed legacy digest entry');
      }
      if (!Array.isArray(block.clauseIds) || legacy.semantic_clause_ids.some(id => !block.clauseIds.includes(id))) {
        throw new Error('new managed block is not a semantic superset of the recognized legacy block');
      }
      locator.legacy_label = legacy.label;
      locator.legacy_managed_sha256 = digest;
      const after = `${before.slice(0, found.start)}${managed}${before.slice(found.end)}`;
      return plan('replace-legacy-managed-block', before, after, managed, locator);
    }
    return plan('adopt-managed-block', before, before, managed, locator, removeMarkdownOwnedBlockText(before, locator));
  }
  const separator = before === '' ? '' : before.endsWith(newline) ? newline : `${newline}${newline}`;
  locator.insertion = { prefix: separator, suffix: newline };
  return plan('append-managed-block', before, `${before}${separator}${managed}${newline}`, managed, locator);
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

function parseJson(text) {
  try {
    const structure = scanJsonValue(text, 0);
    if (text.slice(structure.end).trim()) throw new Error('trailing data');
    assertNoDuplicateKeys(structure);
    return JSON.parse(text);
  } catch (error) { throw new Error(`Invalid JSON: ${error.message}`); }
}

function normalizeLocator(locator) {
  const raw = Array.isArray(locator) ? { path: locator } : locator;
  if (!raw || !Array.isArray(raw.path) || raw.path.length === 0 || raw.path.some(key => typeof key !== 'string' || !key)) {
    throw new Error('JSON locator requires a non-empty string path');
  }
  if (raw.path.some(key => ['__proto__', 'prototype', 'constructor'].includes(key))) throw new Error('JSON locator contains a forbidden path segment');
  return { path: [...raw.path], collection: raw.collection === 'array' || raw.kind === 'array-entry' ? 'array' : 'value' };
}

function normalizeNestedArrayLocator(locator) {
  if (!locator || !Array.isArray(locator.path) || locator.path.length === 0 || !locator.match || typeof locator.match !== 'object' || Array.isArray(locator.match)
    || !Array.isArray(locator.nestedPath) || locator.nestedPath.length === 0) {
    throw new Error('Nested JSON locator requires path, match, and nestedPath');
  }
  const allSegments = [...locator.path, ...locator.nestedPath];
  if (allSegments.some(key => typeof key !== 'string' || !key || ['__proto__', 'prototype', 'constructor'].includes(key))) {
    throw new Error('Nested JSON locator contains a forbidden path segment');
  }
  return { path: [...locator.path], match: JSON.parse(JSON.stringify(locator.match)), nestedPath: [...locator.nestedPath] };
}

function getAtPath(root, path, create) {
  let node = root;
  for (let index = 0; index < path.length - 1; index += 1) {
    const key = path[index];
    if (!node || Array.isArray(node) || typeof node !== 'object') throw new Error(`JSON locator parent is not an object: ${path.slice(0, index).join('.')}`);
    if (!Object.hasOwn(node, key)) {
      if (!create) return { parent: null, key: path.at(-1), value: undefined };
      Object.defineProperty(node, key, { value: {}, enumerable: true, configurable: true, writable: true });
    }
    node = node[key];
  }
  if (!node || Array.isArray(node) || typeof node !== 'object') throw new Error(`JSON locator parent is not an object: ${path.slice(0, -1).join('.')}`);
  return { parent: node, key: path.at(-1), value: node[path.at(-1)] };
}

function containsTaskmem(value) {
  if (typeof value === 'string') return /taskmem/i.test(value);
  if (Array.isArray(value)) return value.some(containsTaskmem);
  if (value && typeof value === 'object') return Object.values(value).some(containsTaskmem);
  return false;
}

function jsonAfterText(value, current) {
  const newline = newlineFor(current);
  const indent = /\n([ \t]+)"/.exec(current)?.[1] || '  ';
  return `${JSON.stringify(value, null, indent).replace(/\n/g, newline)}${current.endsWith('\n') || current.endsWith('\r') ? newline : ''}`;
}

function scanJsonValue(text, start) {
  let index = start;
  while (/\s/.test(text[index] || '')) index += 1;
  const begin = index;
  const scanString = () => {
    index += 1;
    while (index < text.length) {
      if (text[index] === '\\') index += 2;
      else if (text[index++] === '"') break;
    }
  };
  if (text[index] === '"') { scanString(); return { start: begin, end: index, type: 'scalar' }; }
  if (text[index] === '{') {
    index += 1; const entries = [];
    while (true) {
      while (/\s/.test(text[index] || '')) index += 1;
      if (text[index] === '}') { index += 1; break; }
      const memberStart = index; scanString(); const key = JSON.parse(text.slice(memberStart, index));
      while (/\s/.test(text[index] || '')) index += 1;
      if (text[index++] !== ':') throw new Error('Invalid JSON structure');
      const value = scanJsonValue(text, index); index = value.end;
      entries.push({ key, memberStart, value });
      while (/\s/.test(text[index] || '')) index += 1;
      if (text[index] === ',') { index += 1; continue; }
      if (text[index] === '}') { index += 1; break; }
      throw new Error('Invalid JSON structure');
    }
    return { start: begin, end: index, type: 'object', entries };
  }
  if (text[index] === '[') {
    index += 1; const items = [];
    while (true) {
      while (/\s/.test(text[index] || '')) index += 1;
      if (text[index] === ']') { index += 1; break; }
      const value = scanJsonValue(text, index); index = value.end; items.push(value);
      while (/\s/.test(text[index] || '')) index += 1;
      if (text[index] === ',') { index += 1; continue; }
      if (text[index] === ']') { index += 1; break; }
      throw new Error('Invalid JSON structure');
    }
    return { start: begin, end: index, type: 'array', items };
  }
  while (index < text.length && !/[\s,}\]]/.test(text[index])) index += 1;
  return { start: begin, end: index, type: 'scalar' };
}

function assertNoDuplicateKeys(node) {
  if (node.type === 'object') {
    const keys = new Set();
    for (const entry of node.entries) {
      if (keys.has(entry.key)) throw new Error(`duplicate JSON key: ${entry.key}`);
      keys.add(entry.key);
      assertNoDuplicateKeys(entry.value);
    }
  } else if (node.type === 'array') {
    for (const item of node.items) assertNoDuplicateKeys(item);
  }
}

function findJsonRange(text, path) {
  let node = scanJsonValue(text, 0);
  for (let index = 0; index < path.length; index += 1) {
    if (node.type !== 'object') throw new Error(`JSON locator parent is not an object: ${path.slice(0, index).join('.')}`);
    const entry = node.entries.find(item => item.key === path[index]);
    if (!entry) return { parent: node, missing: path[index], remaining: path.slice(index) };
    node = entry.value;
  }
  return { value: node };
}

function jsonLocator(locator, managed) {
  return { kind: 'json-entry', path: locator.path, collection: locator.collection, managed_sha256: sha256Text(stableJson(managed)) };
}

function nestedJsonLocator(locator, managed) {
  return { kind: 'json-nested-array-entry', path: locator.path, match: locator.match, nestedPath: locator.nestedPath, managed_sha256: sha256Text(stableJson(managed)) };
}

function partialJsonMatch(value, match) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.entries(match).every(([key, expected]) => {
    if (key === 'matcher' && expected === '' && !Object.hasOwn(value, key)) return true;
    return stableJson(value[key]) === stableJson(expected);
  });
}

function nestedArrayAt(root, locator, create) {
  const { parent: groupParent, key, value } = getAtPath(root, locator.path, create);
  if (value === undefined) {
    if (!create) throw new Error(`JSON matcher group is missing: ${locator.path.join('.')}`);
    groupParent[key] = [];
  }
  const groups = groupParent[key];
  if (!Array.isArray(groups)) throw new Error(`JSON matcher group is not an array: ${locator.path.join('.')}`);
  const matches = groups.filter(entry => partialJsonMatch(entry, locator.match));
  if (matches.length > 1) throw new Error('ambiguous JSON matcher group');
  let group = matches[0];
  if (!group) {
    if (!create) return { group: null, entries: null };
    group = { ...locator.match };
    groups.push(group);
  }
  let parent = group;
  for (let index = 0; index < locator.nestedPath.length - 1; index += 1) {
    const key = locator.nestedPath[index];
    if (!Object.hasOwn(parent, key)) {
      if (!create) return { group, entries: null };
      parent[key] = {};
    }
    if (!parent[key] || typeof parent[key] !== 'object' || Array.isArray(parent[key])) throw new Error('JSON nested matcher parent is not an object');
    parent = parent[key];
  }
  const nestedKey = locator.nestedPath.at(-1);
  if (!Object.hasOwn(parent, nestedKey)) {
    if (!create) return { group, entries: null };
    parent[nestedKey] = [];
  }
  if (!Array.isArray(parent[nestedKey])) throw new Error('JSON nested matcher target is not an array');
  return { group, entries: parent[nestedKey] };
}

function nestedJsonValue(segments, leaf) {
  return segments.reduceRight((value, key) => ({ [key]: value }), leaf);
}

function appendMissingJsonPath(before, range, normalized, ownedValue, structuralLocator) {
  if (!range.parent || range.parent.type !== 'object' || !range.remaining?.length) return null;
  const leaf = normalized.collection === 'array' ? [ownedValue] : ownedValue;
  const nested = nestedJsonValue(range.remaining.slice(1), leaf);
  const fragment = `${range.parent.entries.length ? ',' : ''}${JSON.stringify(range.missing)}:${JSON.stringify(nested)}`;
  const parentPath = normalized.path.slice(0, normalized.path.length - range.remaining.length);
  const position = range.parent.end - 1;
  structuralLocator.insertion = { kind: 'object-end', fragment, parent_path: parentPath };
  return `${before.slice(0, position)}${fragment}${before.slice(position)}`;
}

export function planJsonEntry(currentText, locator, ownedValue) {
  const before = normalText(currentText);
  const normalized = normalizeLocator(locator);
  const parsed = before === '' ? {} : parseJson(before);
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error('JSON root must be an object');
  const { parent, key, value } = getAtPath(parsed, normalized.path, true);
  const managed = stableJson(ownedValue);
  const structuralLocator = jsonLocator(normalized, ownedValue);
  const wasEmpty = before === '';
  if (normalized.collection === 'array') {
    if (value === undefined) parent[key] = [];
    if (!Array.isArray(parent[key])) throw new Error(`JSON locator is not an array: ${normalized.path.join('.')}`);
    const entries = parent[key];
    const exact = entries.filter(item => stableJson(item) === managed);
    if (exact.length > 1) throw new Error('duplicate managed JSON entry');
    if (exact.length === 1) {
      entries.splice(entries.indexOf(exact[0]), 1);
      return plan('adopt-managed-json-entry', before, before, managed, structuralLocator, jsonAfterText(parsed, before));
    }
    if (entries.some(containsTaskmem)) throw new Error('managed JSON entry differs from the expected TaskMem-owned content');
    entries.push(ownedValue);
    if (wasEmpty) {
      structuralLocator.insertion = { kind: 'empty-document' };
      return plan('append-managed-json-entry', before, jsonAfterText(parsed, before), managed, structuralLocator);
    }
    const range = findJsonRange(before, normalized.path);
    if (!range.value || range.value.type !== 'array') {
      const after = appendMissingJsonPath(before, range, normalized, ownedValue, structuralLocator);
      return plan('append-managed-json-entry', before, after ?? jsonAfterText(parsed, before), managed, structuralLocator);
    }
    const rendered = JSON.stringify(ownedValue);
    const fragment = `${range.value.items.length ? ',' : ''}${rendered}`;
    const position = range.value.end - 1;
    structuralLocator.insertion = { kind: 'array-end', fragment };
    const after = `${before.slice(0, position)}${fragment}${before.slice(position)}`;
    return plan('append-managed-json-entry', before, after, managed, structuralLocator);
  }
  if (value !== undefined) {
    if (stableJson(value) !== managed) throw new Error('managed JSON entry differs from the expected TaskMem-owned content');
    delete parent[key];
    return plan('adopt-managed-json-entry', before, before, managed, structuralLocator, jsonAfterText(parsed, before));
  }
  parent[key] = ownedValue;
  if (wasEmpty) {
    structuralLocator.insertion = { kind: 'empty-document' };
    return plan('append-managed-json-entry', before, jsonAfterText(parsed, before), managed, structuralLocator);
  }
  const range = findJsonRange(before, normalized.path);
  if (range.value) throw new Error('managed JSON entry differs from the expected TaskMem-owned content');
  if (range.remaining.length !== 1 || range.parent.type !== 'object') {
    const after = appendMissingJsonPath(before, range, normalized, ownedValue, structuralLocator);
    return plan('append-managed-json-entry', before, after ?? jsonAfterText(parsed, before), managed, structuralLocator);
  }
  const rendered = `${JSON.stringify(key)}:${JSON.stringify(ownedValue)}`;
  const fragment = `${range.parent.entries.length ? ',' : ''}${rendered}`;
  const position = range.parent.end - 1;
  structuralLocator.insertion = { kind: 'object-end', fragment, parent_path: normalized.path.slice(0, -1) };
  const after = `${before.slice(0, position)}${fragment}${before.slice(position)}`;
  return plan('append-managed-json-entry', before, after, managed, structuralLocator);
}

function nestedOwnedGroup(locator, ownedValue) {
  return { ...locator.match, ...nestedJsonValue(locator.nestedPath, [ownedValue]) };
}

function insertJsonFragment(before, position, fragment, structuralLocator) {
  structuralLocator.undo = { kind: 'remove-inserted-fragment', offset: position, fragment };
  return `${before.slice(0, position)}${fragment}${before.slice(position)}`;
}

function parsedJsonItems(text, arrayNode) {
  return arrayNode.items.map(item => ({ node: item, value: JSON.parse(text.slice(item.start, item.end)) }));
}

export function planJsonNestedArrayEntry(currentText, locator, ownedValue, { legacyValues = [] } = {}) {
  const before = normalText(currentText);
  const normalized = normalizeNestedArrayLocator(locator);
  const parsed = before === '' ? {} : parseJson(before);
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error('JSON root must be an object');
  const managed = stableJson(ownedValue);
  const structuralLocator = nestedJsonLocator(normalized, ownedValue);
  const normalizedLegacy = legacyValues.map((entry, index) => Object.hasOwn(entry || {}, 'value')
    ? entry
    : { id: `legacy-${index}`, value: entry });
  if (before === '') {
    const root = nestedJsonValue(normalized.path, [nestedOwnedGroup(normalized, ownedValue)]);
    const after = jsonAfterText(root, before);
    structuralLocator.undo = { kind: 'restore-empty-document' };
    return plan('append-managed-json-entry', before, after, managed, structuralLocator);
  }

  const groupRange = findJsonRange(before, normalized.path);
  if (!groupRange.value) {
    if (!groupRange.parent || groupRange.parent.type !== 'object') throw new Error(`JSON matcher group is missing: ${normalized.path.join('.')}`);
    const group = nestedOwnedGroup(normalized, ownedValue);
    const value = nestedJsonValue(groupRange.remaining.slice(1), [group]);
    const rendered = `${JSON.stringify(groupRange.missing)}:${JSON.stringify(value)}`;
    const fragment = `${groupRange.parent.entries.length ? ',' : ''}${rendered}`;
    const position = groupRange.parent.end - 1;
    const after = insertJsonFragment(before, position, fragment, structuralLocator);
    return plan('append-managed-json-entry', before, after, managed, structuralLocator);
  }
  if (groupRange.value.type !== 'array') throw new Error(`JSON matcher group is not an array: ${normalized.path.join('.')}`);
  const groups = parsedJsonItems(before, groupRange.value);
  const matches = groups.filter(entry => partialJsonMatch(entry.value, normalized.match));
  if (matches.length > 1) throw new Error('ambiguous JSON matcher group');
  if (matches.length === 0) {
    const rendered = JSON.stringify(nestedOwnedGroup(normalized, ownedValue));
    const fragment = `${groups.length ? ',' : ''}${rendered}`;
    const position = groupRange.value.end - 1;
    const after = insertJsonFragment(before, position, fragment, structuralLocator);
    return plan('append-managed-json-entry', before, after, managed, structuralLocator);
  }

  const groupNode = matches[0].node;
  if (groupNode.type !== 'object') throw new Error('JSON matcher group is not an object');
  const groupText = before.slice(groupNode.start, groupNode.end);
  const nestedRange = findJsonRange(groupText, normalized.nestedPath);
  if (!nestedRange.value) {
    if (!nestedRange.parent || nestedRange.parent.type !== 'object') throw new Error('JSON nested matcher parent is not an object');
    const value = nestedJsonValue(nestedRange.remaining.slice(1), [ownedValue]);
    const fragment = `${nestedRange.parent.entries.length ? ',' : ''}${JSON.stringify(nestedRange.missing)}:${JSON.stringify(value)}`;
    const position = groupNode.start + nestedRange.parent.end - 1;
    const after = insertJsonFragment(before, position, fragment, structuralLocator);
    return plan('append-managed-json-entry', before, after, managed, structuralLocator);
  }
  if (nestedRange.value.type !== 'array') throw new Error('JSON nested matcher target is not an array');
  const entries = parsedJsonItems(groupText, nestedRange.value);
  const exact = entries.filter(entry => stableJson(entry.value) === managed);
  if (exact.length > 1) throw new Error('duplicate managed JSON entry');
  if (exact.length === 1) {
    return plan('adopt-managed-json-entry', before, before, managed, structuralLocator, removeNestedEntryText(before, structuralLocator));
  }
  const legacy = entries.flatMap(entry => normalizedLegacy
    .filter(candidate => stableJson(entry.value) === stableJson(candidate.value))
    .map(candidate => ({ ...entry, legacy: candidate })));
  if (legacy.length > 1) throw new Error('ambiguous legacy managed JSON entry');
  if (legacy.length === 1) {
    const start = groupNode.start + legacy[0].node.start;
    const end = groupNode.start + legacy[0].node.end;
    const rendered = JSON.stringify(ownedValue);
    structuralLocator.legacy_managed_sha256 = sha256Text(stableJson(legacy[0].legacy.value));
    structuralLocator.undo = { kind: 'restore-legacy-json', legacy_id: legacy[0].legacy.id };
    return plan('replace-legacy-managed-json-entry', before, `${before.slice(0, start)}${rendered}${before.slice(end)}`, managed, structuralLocator);
  }
  if (entries.some(entry => containsTaskmem(entry.value))) throw new Error('managed JSON entry differs from the expected TaskMem-owned content');
  const fragment = `${entries.length ? ',' : ''}${JSON.stringify(ownedValue)}`;
  const position = groupNode.start + nestedRange.value.end - 1;
  const after = insertJsonFragment(before, position, fragment, structuralLocator);
  return plan('append-managed-json-entry', before, after, managed, structuralLocator);
}

function validateTargetMetadata(metadata, text) {
  if (!metadata) throw new Error('Target metadata is required at the apply boundary');
  if (!Object.hasOwn(metadata, 'exists') || !Object.hasOwn(metadata, 'type') || !Object.hasOwn(metadata, 'mode') || !Object.hasOwn(metadata, 'owner') || !Object.hasOwn(metadata, 'sha256')) throw new Error('Target metadata is incomplete');
  if (metadata.type === 'symlink' || metadata.isSymbolicLink === true) throw new Error('Refusing symbolic link target');
  if (metadata.exists === false) {
    if (metadata.type !== 'absent' || metadata.mode !== null || metadata.owner !== null || metadata.sha256 !== null) throw new Error('Target metadata is incomplete');
    return;
  }
  if (metadata.exists !== true || metadata.type !== 'file' || !Number.isInteger(metadata.mode) || !Number.isInteger(metadata.owner) || !/^[a-f0-9]{64}$/.test(metadata.sha256)) throw new Error('Target metadata is incomplete or target is not a regular file');
  if (metadata.sha256 !== sha256Text(text)) throw new Error('Target metadata hash differs from current content');
  if (metadata.expected_type && metadata.type && metadata.expected_type !== metadata.type) throw new Error('Target type drift detected');
}

function regionFor(text, locator) {
  if (locator?.kind === 'markdown-block') {
    const block = { open: locator.open, close: locator.close };
    const found = markerState(text, block);
    if (!found) throw new Error('managed block is missing');
    return found.text;
  }
  if (locator?.kind === 'json-entry') {
    const parsed = parseJson(text);
    const normalized = normalizeLocator(locator);
    const { value } = getAtPath(parsed, normalized.path, false);
    if (normalized.collection === 'array') {
      if (!Array.isArray(value)) throw new Error('managed JSON entry is missing');
      const matches = value.filter(item => sha256Text(stableJson(item)) === locator.managed_sha256);
      if (matches.length !== 1) throw new Error(matches.length > 1 ? 'duplicate managed JSON entry' : 'managed JSON entry is missing');
      return stableJson(matches[0]);
    }
    if (value === undefined) throw new Error('managed JSON entry is missing');
    return stableJson(value);
  }
  if (locator?.kind === 'json-nested-array-entry') {
    const parsed = parseJson(text);
    const { entries } = nestedArrayAt(parsed, normalizeNestedArrayLocator(locator), false);
    if (!entries) throw new Error('managed JSON entry is missing');
    const matches = entries.filter(item => sha256Text(stableJson(item)) === locator.managed_sha256);
    if (matches.length !== 1) throw new Error(matches.length > 1 ? 'duplicate managed JSON entry' : 'managed JSON entry is missing');
    return stableJson(matches[0]);
  }
  if (locator?.kind === 'json-composite') {
    if (!Array.isArray(locator.entries) || locator.entries.length === 0) throw new Error('Composite JSON locator is incomplete');
    return locator.entries.map(entry => sha256Text(regionFor(text, entry.locator))).join(':');
  }
  throw new Error('Unknown managed region locator');
}

export function verifyManagedRegion(currentText, manifestEntry, targetMetadata = undefined) {
  const current = normalText(currentText);
  if (!manifestEntry?.before_sha256 || !manifestEntry?.after_sha256 || !manifestEntry?.managed_sha256 || !manifestEntry?.locator) {
    throw new Error('Managed manifest entry is incomplete');
  }
  validateTargetMetadata(targetMetadata, current);
  const digest = sha256Text(current);
  if (targetMetadata.exists === false) {
    if (digest === manifestEntry.after_sha256) throw new Error('After verification requires an existing regular target');
    if (current !== '' || digest !== manifestEntry.before_sha256 || digest === manifestEntry.after_sha256) {
      throw new Error('Absent target metadata is valid only for the empty before phase');
    }
    return { verified: true, phase: 'before', sha256: digest };
  }
  if (digest === manifestEntry.before_sha256 && digest !== manifestEntry.after_sha256) {
    return { verified: true, phase: 'before', sha256: digest };
  }
  if (digest !== manifestEntry.after_sha256) throw new Error('Managed region after hash differs from the plan');
  const region = regionFor(current, manifestEntry.locator);
  if (sha256Text(region) !== manifestEntry.locator.managed_sha256) throw new Error('locator managed hash differs from the plan');
  if (sha256Text(region) !== manifestEntry.managed_sha256) throw new Error('managed hash differs from the plan');
  return { verified: true, phase: 'after', sha256: digest };
}

function nestedEntryRange(text, locator) {
  const groupRange = findJsonRange(text, locator.path);
  if (!groupRange.value || groupRange.value.type !== 'array') throw new Error('JSON matcher group is missing');
  const groups = parsedJsonItems(text, groupRange.value).filter(entry => partialJsonMatch(entry.value, locator.match));
  if (groups.length !== 1) throw new Error(groups.length > 1 ? 'ambiguous JSON matcher group' : 'JSON matcher group is missing');
  const group = groups[0].node;
  const groupText = text.slice(group.start, group.end);
  const nested = findJsonRange(groupText, locator.nestedPath);
  if (!nested.value || nested.value.type !== 'array') throw new Error('managed JSON entry is missing');
  const entries = parsedJsonItems(groupText, nested.value);
  const matches = entries.filter(entry => sha256Text(stableJson(entry.value)) === locator.managed_sha256);
  if (matches.length !== 1) throw new Error(matches.length > 1 ? 'duplicate managed JSON entry' : 'managed JSON entry is missing');
  return { group, nested: nested.value, entries, match: matches[0] };
}

function removeNestedEntryText(text, locator) {
  const { group, entries, match } = nestedEntryRange(text, locator);
  const index = entries.indexOf(match);
  let start = match.node.start;
  let end = match.node.end;
  if (entries.length > 1 && index > 0) start = entries[index - 1].node.end;
  else if (entries.length > 1) end = entries[1].node.start;
  return `${text.slice(0, group.start + start)}${text.slice(group.start + end)}`;
}

function undoLocator(text, locator, legacyResolver) {
  const undo = locator.undo;
  if (!undo) return removeNestedEntryText(text, locator);
  if (undo.kind === 'restore-empty-document') return '';
  if (undo.kind === 'remove-inserted-fragment') {
    if (!Number.isInteger(undo.offset) || typeof undo.fragment !== 'string'
      || text.slice(undo.offset, undo.offset + undo.fragment.length) !== undo.fragment) {
      throw new Error('managed insertion provenance differs from current content');
    }
    return `${text.slice(0, undo.offset)}${text.slice(undo.offset + undo.fragment.length)}`;
  }
  if (undo.kind === 'restore-legacy-json') {
    const legacy = legacyResolver?.(undo.legacy_id);
    if (!legacy) throw new Error('recognized legacy JSON shape is unavailable');
    const { group, match } = nestedEntryRange(text, locator);
    const start = group.start + match.node.start;
    const end = group.start + match.node.end;
    return `${text.slice(0, start)}${JSON.stringify(legacy)}${text.slice(end)}`;
  }
  throw new Error('Unknown managed undo provenance');
}

function undoNestedPlan(text, entry, legacyResolver) {
  const locator = entry.locator;
  const { match } = nestedEntryRange(text, locator);
  const ownedValue = match.value;
  const next = undoLocator(text, locator, legacyResolver);
  if (entry.action === 'adopt-managed-json-entry') return next;
  const legacy = entry.action === 'replace-legacy-managed-json-entry'
    ? legacyResolver?.(locator.undo?.legacy_id)
    : null;
  const replay = planJsonNestedArrayEntry(next, {
    path: locator.path,
    match: locator.match,
    nestedPath: locator.nestedPath,
  }, ownedValue, {
    legacyValues: legacy ? [{ id: locator.undo.legacy_id, value: legacy }] : [],
  });
  if (replay.action !== entry.action || replay.after !== text || replay.managed_sha256 !== entry.managed_sha256
    || stableJson(replay.locator) !== stableJson(locator)) {
    throw new Error('Nested JSON undo provenance failed canonical replay');
  }
  return next;
}

function nestedOutcomeEntries(text, locator) {
  const parsed = parseJson(text);
  try {
    return nestedArrayAt(parsed, normalizeNestedArrayLocator(locator), false).entries || [];
  } catch (error) {
    if (/JSON matcher group is missing/.test(error.message)) return [];
    throw error;
  }
}

function assertCompositeRemovalOutcome(text, entries, legacyResolver) {
  for (const entry of entries) {
    const locator = entry.locator;
    const values = nestedOutcomeEntries(text, locator);
    const managed = values.filter(value => sha256Text(stableJson(value)) === locator.managed_sha256);
    if (managed.length !== 0) throw new Error('Managed JSON region remains after structural undo');
    if (entry.action === 'replace-legacy-managed-json-entry') {
      const legacy = legacyResolver?.(locator.undo?.legacy_id);
      if (!legacy || sha256Text(stableJson(legacy)) !== locator.legacy_managed_sha256
        || values.filter(value => stableJson(value) === stableJson(legacy)).length !== 1) {
        throw new Error('Exact legacy JSON region was not restored after structural undo');
      }
    }
  }
}

export function removeManagedRegion(currentText, manifestEntry, targetMetadata = undefined, { legacyResolver } = {}) {
  const current = normalText(currentText);
  const verification = verifyManagedRegion(current, manifestEntry, targetMetadata);
  if (verification.phase !== 'after') throw new Error('Managed region must be applied before it can be removed');
  const locator = manifestEntry.locator;
  if (locator.kind === 'markdown-block') {
    const block = { open: locator.open, close: locator.close };
    const found = markerState(current, block);
    if (locator.legacy_label) {
      const legacy = legacyResolver?.(locator.legacy_label);
      if (typeof legacy !== 'string' || sha256Text(legacy) !== locator.legacy_managed_sha256) throw new Error('recognized legacy block shape is unavailable');
      const next = `${current.slice(0, found.start)}${legacy}${current.slice(found.end)}`;
      return plan('restore-legacy-managed-block', current, next, legacy, locator);
    }
    const next = removeMarkdownOwnedBlockText(current, locator);
    return plan('remove-managed-block', current, next, '', locator);
  }
  if (locator.kind === 'json-entry') {
    const parsed = parseJson(current);
    const normalized = normalizeLocator(locator);
    const { parent, key, value } = getAtPath(parsed, normalized.path, false);
    if (!parent) throw new Error('managed JSON entry is missing');
    const insertion = locator.insertion;
    if (insertion?.kind === 'empty-document') return plan('remove-managed-json-entry', current, '', '', locator);
    if (insertion) {
      let node;
      if (insertion.kind === 'object-end') {
        node = insertion.parent_path?.length ? findJsonRange(current, insertion.parent_path).value : scanJsonValue(current, 0);
      } else {
        const range = findJsonRange(current, normalized.path);
        node = range.value;
      }
      if (!node || (insertion.kind === 'object-end' && node.type !== 'object') || (insertion.kind !== 'object-end' && node.type !== 'array')) throw new Error('Managed JSON structure differs from the plan');
      const position = (normalized.collection === 'array' ? node.end : node.end) - 1;
      const start = position - insertion.fragment.length;
      if (current.slice(start, position) !== insertion.fragment) throw new Error('Managed JSON structure differs from the plan');
      const next = `${current.slice(0, start)}${current.slice(position)}`;
      return plan('remove-managed-json-entry', current, next, '', locator);
    }
    if (normalized.collection === 'array') parent[key] = value.filter(item => sha256Text(stableJson(item)) !== locator.managed_sha256);
    else delete parent[key];
    return plan('remove-managed-json-entry', current, jsonAfterText(parsed, current), '', locator);
  }
  if (locator.kind === 'json-nested-array-entry') {
    const next = undoNestedPlan(current, manifestEntry, legacyResolver);
    return plan('remove-managed-json-entry', current, next, '', locator);
  }
  if (locator.kind === 'json-composite') {
    let next = current;
    for (const entry of [...locator.entries].reverse()) next = undoNestedPlan(next, entry, legacyResolver);
    assertCompositeRemovalOutcome(next, locator.entries, legacyResolver);
    return plan('remove-managed-json-entries', current, next, '', locator);
  }
  throw new Error('Unknown managed region locator');
}
