'use strict';

// Zotero RDF/XML export. Resource references are graph edges, not URLs to fetch.
const fs = require('node:fs');
const path = require('node:path');
const { XMLParser, XMLValidator } = require('fast-xml-parser');

const array = value => value == null ? [] : Array.isArray(value) ? value : [value];
const first = value => array(value)[0];
const text = value => {
  const v = first(value);
  return typeof v === 'string' ? v.trim() : (v?.['#text'] || '').trim();
};
const key = node => node?.['@_about'] || (node?.['@_ID'] && '#' + node['@_ID']) ||
  (node?.['@_nodeID'] && '_:' + node['@_nodeID']);
const reference = node => node?.['@_resource'] || key(node);
const nested = node => Object.entries(node || {}).filter(([name]) => !name.startsWith('@') && !name.startsWith('#'))
  .flatMap(([, value]) => array(value)).filter(v => v && typeof v === 'object');

function parseExport(file) {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw new Error('Zotero RDF 不可用或超过 16 MiB');
  const input = fs.readFileSync(file, 'utf8');
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(input) || XMLValidator.validate(input) !== true) {
    throw new Error('不支持含 DTD、实体声明或结构不完整的 RDF 文件');
  }
  const parser = new XMLParser({
    removeNSPrefix: true, ignoreAttributes: false, parseTagValue: false,
    parseAttributeValue: false, maxNestedTags: 64
  });
  const root = parser.parse(input).RDF;
  if (!root) throw new Error('请选择 Zotero 导出的 RDF 文件');
  const resources = new Map();
  function visit(parent, depth) {
    if (depth > 64) throw new Error('RDF 层级过深');
    for (const [name, children] of Object.entries(parent)) {
      for (const child of array(children)) {
        if (!child || typeof child !== 'object') continue;
        const id = key(child);
        if (id && (depth === 0 || child.itemType || name === 'Collection' || !resources.has(id))) {
          resources.set(id, { name, node: child });
        }
        visit(child, depth + 1);
      }
    }
  }
  visit(root, 0);
  if (!resources.size) throw new Error('未找到 Zotero 资源记录');
  return resources;
}

function resolveFile(root, rawPath, maxPdf, validPdf) {
  let rel;
  try {
    rel = decodeURIComponent(rawPath).replaceAll('\\', '/').replace(/^(\.\/)+/, '').replace(/^attachments:/i, 'attachments/');
  } catch { return null; }
  // Never follow external links, file: URLs, drive names, or the user's Zotero profile.
  if (!/^(files|attachments)\/.+\.pdf$/i.test(rel) || /[:\x00-\x1f]/.test(rel) ||
      rel.split('/').some(seg => !seg || seg === '.' || seg === '..' || /[. ]$/.test(seg))) return null;
  const candidate = path.join(root, rel);
  function checkedPath() {
    const file = fs.realpathSync.native(candidate);
    const relative = path.relative(root, file);
    if (path.isAbsolute(relative) || relative.startsWith('..') || !/^(files|attachments)[\\/]/i.test(relative)) {
      throw new Error('附件超出导出目录');
    }
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > maxPdf) throw new Error('PDF 无法读取或超过 256 MiB');
    return file;
  }
  try { checkedPath(); } catch { return null; }
  return {
    pdfName: path.basename(candidate),
    getPdf() {
      const data = fs.readFileSync(checkedPath());
      if (data.length > maxPdf || !validPdf(data)) throw new Error('Zotero 附件不是有效的 PDF');
      return data;
    }
  };
}

function readRdf(file, maxPdf, validPdf) {
  const resources = parseExport(file);
  const root = fs.realpathSync.native(path.dirname(path.resolve(file)));
  const result = { items: [], collections: [], feeds: [], warnings: [] };
  const folders = new Map(), items = new Map();
  let skipped = 0, missing = 0;

  function resolve(property) {
    const value = first(property);
    if (!value || typeof value !== 'object') return value;
    const target = resources.get(reference(value));
    return target?.node || (value.itemType || value.title || value.value ? value : nested(value)[0] || value);
  }
  function literal(prop) {
    const resolved = resolve(prop);
    return text(prop) || text(resolved?.value) || text(resolved?.name) || text(resolved?.title) ||
      text(resolved) || text(first(prop)?.['@_resource']);
  }
  function authors(node) {
    const names = new Set(), seen = new Set();
    function walk(row, depth) {
      if (!row || depth > 12 || seen.has(row)) return;
      seen.add(row);
      const target = resources.get(reference(row))?.node;
      if (target && target !== row) return walk(target, depth + 1);
      const name = text(row.name) || [text(row.givenName), text(row.surname)].filter(Boolean).join(' ') || text(row);
      if (name) { names.add(name); return; }
      for (const [field, values] of Object.entries(row)) {
        if (/^(?:li|_\d+|Seq|Bag|Person|Organization|Description|creator|author)$/.test(field)) {
          for (const child of array(values)) walk(child, depth + 1);
        }
      }
    }
    for (const field of ['authors', 'creator', 'creators', 'editors', 'contributors']) {
      for (const value of array(node[field])) walk(value, 0);
      if (names.size) break;
    }
    return [...names].join('; ');
  }

  for (const [id, { name, node }] of resources) {
    if (name === 'Collection' || array(node.type).some(t => literal(t).endsWith('#Collection'))) {
      const folder = {
        id: folders.size + 1, name: text(node.title) || '未命名收藏夹',
        parentId: 0, sortOrder: folders.size
      };
      result.collections.push(folder);
      folders.set(id, folder);
      continue;
    }
    const itemType = text(node.itemType);
    if (!itemType || ['attachment', 'note', 'annotation'].includes(itemType)) continue;

    const containers = [];
    let next = resolve(node.isPartOf);
    while (next && next !== node && !containers.includes(next) && containers.length < 4) {
      containers.push(next);
      next = resolve(next.isPartOf);
    }
    const parentField = key => containers.map(obj => text(obj[key])).find(Boolean) || '';
    const ids = [node, ...containers].flatMap(obj => array(obj.identifier).map(literal));
    const doi = [text(node.DOI), ...ids].join(' ').match(/\b10\.\d{4,9}\/[^\s<>]+/i)?.[0] || '';
    const url = [text(node.url), ...ids, id].find(v => /^https?:\/\//i.test(v)) || '';
    const tags = [...new Set(array(node.subject).map(literal).filter(Boolean))];
    const notes = array(node.isReferencedBy).map(note => text(resolve(note)?.value))
      .map(html => html.replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(/<[^>]*>/g, '').trim())
      .filter(Boolean).join('\n\n');
    const date = text(node.date) || text(node.issued) || text(node.dateSubmitted);
    const record = {
      id: items.size + 1, itemType, title: text(node.title) || doi || '未命名文献',
      author: authors(node), year: Number(date.match(/\b(?:1[5-9]|20|21)\d{2}/)?.[0]) || 0,
      publication: parentField('title') || text(node.publicationTitle), summary: text(node.abstract) || text(node.description),
      conference: literal(node.presentedAt), publisher: literal(node.publisher), pages: text(node.pages),
      volume: parentField('volume') || text(node.volume),
      issue: parentField('number') || text(node.number) || text(node.issue),
      place: text(node.place), edition: text(node.edition), accessDate: text(node.accessDate),
      doi, link: url, tags, keywords: tags.join(', '), notes, reader: {}, collectionIds: [], pdfName: ''
    };
    for (const property of array(node.link)) {
      const file = resolve(property);
      if (text(file?.itemType) !== 'attachment') continue;
      const ref = first(file.path) || first(file.resource);
      const raw = text(ref) || ref?.['@_resource'] || '';
      if (!/\.pdf$/i.test(raw) && text(file.type) !== 'application/pdf') continue;
      if (record.getPdf) { skipped++; continue; }
      const attachment = resolveFile(root, raw, maxPdf, validPdf);
      if (attachment) Object.assign(record, attachment);
      else missing++;
    }
    items.set(id, record);
    result.items.push(record);
  }
  for (const [id, parent] of folders) {
    for (const part of array(resources.get(id).node.hasPart)) {
      const child = reference(part) || key(resolve(part));
      if (folders.has(child)) folders.get(child).parentId = parent.id;
      const item = items.get(child);
      if (item && !item.collectionIds.includes(parent.id)) item.collectionIds.push(parent.id);
    }
  }
  if (!items.size && !folders.size) throw new Error('未找到可导入的 Zotero 文献或收藏夹');
  if (missing) result.warnings.push(missing + ' 个 PDF 未找到或不在导出文件夹中');
  if (skipped) result.warnings.push('仅导入首个 PDF，跳过 ' + skipped + ' 个其他附件');
  return result;
}

module.exports = { readRdf };
