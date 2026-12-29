(function (global) {
  'use strict';

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function median(values) {
    if (!values || values.length === 0) return 0;
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    var middle = Math.floor(sorted.length / 2);
    return sorted.length % 2
      ? sorted[middle]
      : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  function codePointLengthAt(text, offset) {
    var point = text.codePointAt(offset);
    return point !== undefined && point > 0xFFFF ? 2 : 1;
  }

  function normalizeText(text) {
    var source = String(text || '')
      .replace(/-(?:\r\n?|\n)\s*/g, '')
      .replace(/-$/g, '');
    var result = '';
    for (var character of source) {
      var normalized = character.normalize ? character.normalize('NFKD') : character;
      for (var unit of normalized) {
        if (!/\s/.test(unit)) result += unit;
      }
    }
    return result;
  }

  function rectFromClientRect(rect, shellRect) {
    var left = clamp(rect.left, shellRect.left, shellRect.right) - shellRect.left;
    var top = clamp(rect.top, shellRect.top, shellRect.bottom) - shellRect.top;
    var right = clamp(rect.right, shellRect.left, shellRect.right) - shellRect.left;
    var bottom = clamp(rect.bottom, shellRect.top, shellRect.bottom) - shellRect.top;
    return {
      left: left,
      top: top,
      right: right,
      bottom: bottom,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top),
      centerY: (top + bottom) / 2
    };
  }

  function localRectToPdf(rect, viewport) {
    var p1 = viewport.convertToPdfPoint(rect.left, rect.top);
    var p2 = viewport.convertToPdfPoint(rect.right, rect.bottom);
    var bounds = [
      Math.min(p1[0], p2[0]),
      Math.min(p1[1], p2[1]),
      Math.max(p1[0], p2[0]),
      Math.max(p1[1], p2[1])
    ];
    var rounded = bounds.map(function (value) { return Number(value.toFixed(3)); });
    // Preserve sub-millipoint geometry when rounding would erase a line.
    return rounded[0] === rounded[2] || rounded[1] === rounded[3] ? bounds : rounded;
  }

  function pdfRectToLocal(rect, viewport) {
    var p1 = viewport.convertToViewportPoint(rect[0], rect[1]);
    var p2 = viewport.convertToViewportPoint(rect[2], rect[3]);
    return {
      left: Math.min(p1[0], p2[0]),
      top: Math.min(p1[1], p2[1]),
      right: Math.max(p1[0], p2[0]),
      bottom: Math.max(p1[1], p2[1])
    };
  }

  function collectTextNodes(textDiv, visited) {
    var nodes = [];
    var walker = document.createTreeWalker(textDiv, NodeFilter.SHOW_TEXT);
    var node;
    while ((node = walker.nextNode())) {
      if (!visited.has(node) && node.nodeValue && node.nodeValue.length > 0) {
        visited.add(node);
        nodes.push(node);
      }
    }
    return nodes;
  }

  function measureCharacter(node, start, end, shellRect) {
    var range = document.createRange();
    try {
      range.setStart(node, start);
      range.setEnd(node, end);
      return rectFromClientRect(range.getBoundingClientRect(), shellRect);
    } catch (error) {
      return null;
    } finally {
      if (range.detach) range.detach();
    }
  }

  function isSameVisualLine(line, rect) {
    var height = Math.max(1, line.typicalHeight, rect.height);
    var overlap = Math.min(line.bottom, rect.bottom) - Math.max(line.top, rect.top);
    if (overlap < Math.min(line.typicalHeight, rect.height) * 0.35 ||
        Math.abs(line.centerY - rect.centerY) > height * 0.55) return false;
    // Synthetic whitespace can be as wide as a column gutter. Measure gaps
    // between visible glyphs in ems, independent of zoom or screen DPI.
    return Math.max(rect.left - line.right, line.left - rect.right) < height * 0.82;
  }

  function isVisibleCharacter(ch) {
    return ch && !ch.ignorable && ch.rawRect && ch.rawRect.height >= 1 && ch.rawRect.width >= 0.1;
  }

  function buildLines(chars) {
    var lines = [], line = null;
    chars.forEach(function (ch, index) {
      var r = ch.rawRect, visible = isVisibleCharacter(ch);
      if (!line || (visible && line.count && !isSameVisualLine(line, r))) {
        line = { id: lines.length, start: index, chars: [], count: 0 };
        lines.push(line);
      }
      ch.lineId = line.id;
      line.chars.push(ch);
      if (!visible) return;
      if (!line.count) {
        line.left = r.left;
        line.right = r.right;
        line.top = r.top;
        line.bottom = r.bottom;
        line.centerY = r.centerY;
        line.typicalHeight = r.height;
      } else {
        line.left = Math.min(line.left, r.left);
        line.right = Math.max(line.right, r.right);
        line.top = Math.min(line.top, r.top);
        line.bottom = Math.max(line.bottom, r.bottom);
        // Keep a running baseline instead of sorting a whole row per glyph.
        line.centerY += (r.centerY - line.centerY) / (line.count + 1);
        line.typicalHeight += (r.height - line.typicalHeight) / (line.count + 1);
      }
      line.count++;
    });
    lines.forEach(function (line) {
      line.chars[line.chars.length - 1].lineBreakAfter = true;
    });
    return lines;
  }

  // Some journal PDFs paint L1 R1 L2 R2. A DOM Range from L1 to L2 then
  // includes R1. Only change order where repeated rows establish a gutter.
  function columnOrder(lines, width) {
    if (lines.length < 4 || !width) return null;
    var sorted = lines.filter(function (l) { return l.count; })
      .sort(function (a, b) { return a.centerY - b.centerY || a.left - b.left; });
    var cuts = [];
    for (var i = 1; i < sorted.length; i++) {
      var a = sorted[i - 1], b = sorted[i];
      var left = a.left < b.left ? a : b, right = left === a ? b : a;
      var em = Math.max(left.typicalHeight, right.typicalHeight);
      if (Math.abs(a.centerY - b.centerY) > em * 0.85 ||
          right.left - left.right < em * 0.8 || right.left < width * 0.32 ||
          right.left > width * 0.73 || left.right - left.left < width * 0.08 ||
          right.right - right.left < width * 0.08) continue;
      cuts.push(right.left - em * 0.4);
    }
    if (cuts.length < 2) return null;
    var cut = median(cuts), order = lines.slice(), changed = false;
    var band = [];
    function finishBand() {
      if (band.length >= 4) {
        var first = band.filter(function (line) { return line.right <= cut; });
        var second = band.filter(function (line) { return line.left >= cut; });
        if (first.length >= 2 && second.length >= 2 &&
            first[0].top < second[second.length - 1].bottom && second[0].top < first[first.length - 1].bottom) {
          // Replace only slots in this band, keeping full-width headings,
          // search offsets and synced annotation anchors in their original order.
          var slots = band.map(function (line) { return line.id; }).sort(function (a,b) { return a-b; });
          first.concat(second).forEach(function (line, index) {
            if (slots[index] !== line.id) changed = true;
            order[slots[index]] = line;
          });
        }
      }
      band = [];
    }
    sorted.forEach(function (line) {
      if (line.left < cut && line.right > cut) finishBand();
      else band.push(line);
    });
    finishBand();
    if (!changed) return null;
    var result = [];
    order.forEach(function (line) {
      line.readStart = result.length;
      line.chars.forEach(function (ch) { result.push(ch); });
    });
    return result;
  }

  function readingOffset(model, node, offset, mapped, start) {
    if (!model.reading) return mapped;
    // The end of a span and the beginning of the next share a numeric
    // offset but can lie in different columns. Use the actual endpoint node.
    var previous = node.nodeType === Node.TEXT_NODE ? offset === node.length : !start;
    var ch = model.chars[previous ? mapped - 1 : mapped];
    if (!ch) return mapped;
    var line = model.lines[ch.lineId];
    return line.readStart + mapped - line.start;
  }

  function buildPageModel(shell, pageIndex, viewport, textContent, textDivs) {
    if (!shell || !viewport) return null;
    var shellRect = shell.getBoundingClientRect();
    var chars = [];
    var nodeMaps = new WeakMap();
    var visited = new WeakSet();
    var items = textContent && Array.isArray(textContent.items) ? textContent.items : [];
    var divs = Array.isArray(textDivs) && textDivs.length
      ? textDivs
      : Array.from(shell.querySelectorAll('.text-layer span'));

    // PDF.js scales spans using canvas font metrics. Chromium may resolve a
    // different fallback font for the absolutely positioned DOM text. Align
    // the hit targets themselves to PDF advances before measuring selections.
    // Batch reads and writes to avoid a layout pass per span.
    var adjustments = [];
    divs.forEach(function (div, index) {
      var item = items[index];
      if (!div || !item || !item.str || !item.str.trim() || item.str !== div.textContent ||
          item.dir === 'ttb' || /rotate|matrix/.test(div.style.transform)) return;
      var width = div.getBoundingClientRect().width;
      var expected = item.width * viewport.scale;
      if (!(width > 0 && expected > 0) || Math.abs(width - expected) < 0.1) return;
      var ratio = expected / width;
      if (ratio > 0.25 && ratio < 4) adjustments.push([div, ratio]);
    });
    adjustments.forEach(function (change) {
      change[0].style.transform += ' scaleX(' + change[1] + ')';
    });

    divs.forEach(function (textDiv, divIndex) {
      if (!textDiv || textDiv.classList.contains('markedContent')) return;
      var textItem = items[divIndex] || null;
      var itemHeight = textItem && Number(textItem.height) > 0
        ? Math.abs(Number(textItem.height) * Number(viewport.scale || 1))
        : 0;
      collectTextNodes(textDiv, visited).forEach(function (node) {
        var text = node.nodeValue || '';
        var nodeStart = chars.length;
        var boundaries = new Array(text.length + 1);
        var offset = 0;
        boundaries[0] = chars.length;
        while (offset < text.length) {
          var length = codePointLengthAt(text, offset);
          var end = Math.min(text.length, offset + length);
          var value = text.slice(offset, end);
          var measured = measureCharacter(node, offset, end, shellRect);
          if (!measured) measured = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, centerY: 0 };
          if (itemHeight >= 1 && itemHeight < shellRect.height * 0.1) {
            measured.top = clamp(measured.centerY - itemHeight / 2, 0, shellRect.height);
            measured.bottom = clamp(measured.centerY + itemHeight / 2, 0, shellRect.height);
            measured.height = Math.max(1, measured.bottom - measured.top);
            measured.centerY = (measured.top + measured.bottom) / 2;
          }
          var charIndex = chars.length;
          chars.push({
            c: value,
            node: node,
            domStart: offset,
            domEnd: end,
            rawRect: measured,
            ignorable: /\s/.test(value),
            lineBreakAfter: false,
            lineId: -1
          });
          for (var boundary = offset; boundary < end; boundary++) boundaries[boundary] = charIndex;
          boundaries[end] = charIndex + 1;
          offset = end;
        }
        nodeMaps.set(node, { start: nodeStart, end: chars.length, boundaries: boundaries });
      });
    });

    var lines = buildLines(chars);
    var model = {
      pageIndex: pageIndex,
      pageNumber: pageIndex + 1,
      shell: shell,
      textLayer: shell.querySelector('.text-layer'),
      viewport: viewport,
      chars: chars,
      lines: lines,
      reading: columnOrder(lines, shellRect.width),
      nodeMaps: nodeMaps
    };
    shell._citeoraTextModel = model;
    return model;
  }

  function firstMappedTextNode(node, model) {
    if (!node) return null;
    if (node.nodeType === Node.TEXT_NODE && model.nodeMaps.has(node)) return node;
    var walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    var current;
    while ((current = walker.nextNode())) {
      if (model.nodeMaps.has(current)) return current;
    }
    return null;
  }

  function lastMappedTextNode(node, model) {
    if (!node) return null;
    if (node.nodeType === Node.TEXT_NODE && model.nodeMaps.has(node)) return node;
    var nodes = [];
    var walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    var current;
    while ((current = walker.nextNode())) {
      if (model.nodeMaps.has(current)) nodes.push(current);
    }
    return nodes.length ? nodes[nodes.length - 1] : null;
  }

  function modelForNode(pagesHost, node) {
    if (!node) return null;
    var element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    var shell = element && element.closest ? element.closest('.page-shell') : null;
    if (!shell || !pagesHost.contains(shell)) return null;
    return shell._citeoraTextModel || null;
  }

  function endpointOffset(model, node, offset, affinity) {
    if (!model || !node) return null;
    if (node.nodeType === Node.TEXT_NODE) {
      var direct = model.nodeMaps.get(node);
      if (!direct) return null;
      var sourceOffset = clamp(Number(offset) || 0, 0, direct.boundaries.length - 1);
      var mapped = direct.boundaries[sourceOffset];
      if (mapped === undefined) return affinity === 'end' ? direct.end : direct.start;
      return mapped;
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      var childOffset = clamp(Number(offset) || 0, 0, node.childNodes.length);
      if (childOffset < node.childNodes.length) {
        var first = firstMappedTextNode(node.childNodes[childOffset], model);
        if (first) return model.nodeMaps.get(first).start;
      }
      if (childOffset > 0) {
        var last = lastMappedTextNode(node.childNodes[childOffset - 1], model);
        if (last) return model.nodeMaps.get(last).end;
      }
    }
    return null;
  }

  function textFromChars(chars, from, to) {
    var line = '', rows = [];
    for (var i = from; i < to; i++) {
      line += chars[i].c;
      if (chars[i].lineBreakAfter || i + 1 === to) {
        rows.push(line.trimEnd());
        line = '';
      }
    }
    return rows.join('\n').trim();
  }

  function rectsFromChars(chars, from, to) {
    var localRects = [];
    var rect = null;
    // Group consecutive glyphs without allocating an array per line. Leading
    // and trailing spaces stay outside the bounds while internal gaps remain.
    for (var i = from; i < to; i++) {
      var character = chars[i];
      if (rect && rect.lineId !== character.lineId) {
        if (rect.right - rect.left >= 0.5 && rect.bottom - rect.top >= 0.5) localRects.push(rect);
        rect = null;
      }
      if (!isVisibleCharacter(character)) continue;
      var bounds = character.rawRect;
      if (!rect) {
        rect = { lineId: character.lineId, left: bounds.left, top: bounds.top,
          right: bounds.right, bottom: bounds.bottom };
      } else {
        rect.left = Math.min(rect.left, bounds.left);
        rect.top = Math.min(rect.top, bounds.top);
        rect.right = Math.max(rect.right, bounds.right);
        rect.bottom = Math.max(rect.bottom, bounds.bottom);
      }
    }
    if (rect && rect.right - rect.left >= 0.5 && rect.bottom - rect.top >= 0.5) localRects.push(rect);
    return localRects;
  }

  function rangeForModel(model, start, end, previewOnly) {
    var from = clamp(Math.min(start, end), 0, model.chars.length);
    var to = clamp(Math.max(start, end), 0, model.chars.length);
    if (from === to) return null;
    var chars = model.reading || model.chars;
    var rects = rectsFromChars(chars, from, to);
    if (!rects.length) return null;
    if (previewOnly) return { page: model.pageNumber, rects: rects };
    return {
      page: model.pageNumber,
      pageIndex: model.pageIndex,
      anchorOffset: start,
      headOffset: end,
      text: textFromChars(chars, from, to),
      rects: rects,
      position: { pageIndex: model.pageIndex,
        rects: rects.map(function (rect) { return localRectToPdf(rect, model.viewport); }) }
    };
  }

  function captureSelection(pagesHost, selection, previewOnly) {
    if (!pagesHost || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    var anchorModel = modelForNode(pagesHost, selection.anchorNode);
    var focusModel = modelForNode(pagesHost, selection.focusNode);
    if (!anchorModel || !focusModel) return null;
    var nativeRange = selection.getRangeAt(0);
    var anchorIsStart = selection.anchorNode === nativeRange.startContainer &&
      selection.anchorOffset === nativeRange.startOffset;
    var anchorOffset = endpointOffset(anchorModel, selection.anchorNode, selection.anchorOffset,
      anchorIsStart ? 'start' : 'end');
    var focusOffset = endpointOffset(focusModel, selection.focusNode, selection.focusOffset,
      anchorIsStart ? 'end' : 'start');
    if (anchorOffset === null || focusOffset === null) return null;

    var anchor = { pageIndex: anchorModel.pageIndex, offset: anchorOffset };
    var head = { pageIndex: focusModel.pageIndex, offset: focusOffset };
    var a = { pageIndex: anchor.pageIndex, offset: readingOffset(anchorModel, selection.anchorNode,
      selection.anchorOffset, anchorOffset, anchorIsStart) };
    var b = { pageIndex: head.pageIndex, offset: readingOffset(focusModel, selection.focusNode,
      selection.focusOffset, focusOffset, !anchorIsStart) };
    anchorIsStart = a.pageIndex < b.pageIndex || (a.pageIndex === b.pageIndex && a.offset <= b.offset);
    var first = anchorIsStart ? a : b, last = anchorIsStart ? b : a;
    var reordered = false;
    var ranges = [];
    for (var pageIndex = first.pageIndex; pageIndex <= last.pageIndex; pageIndex++) {
      var shell = pageIndex === anchorModel.pageIndex ? anchorModel.shell :
        pageIndex === focusModel.pageIndex ? focusModel.shell :
          pagesHost.querySelector('.page-shell[data-page="' + (pageIndex + 1) + '"]');
      var model = shell && shell._citeoraTextModel;
      if (!model) return null;
      var start = pageIndex === first.pageIndex ? first.offset : 0;
      var end = pageIndex === last.pageIndex ? last.offset : model.chars.length;
      if (model.reading) reordered = true;
      var result = rangeForModel(model, start, end, previewOnly);
      if (result) ranges.push(result);
    }
    if (!ranges.length) return null;
    if (previewOnly) return { ranges: ranges };
    var text = ranges.map(function (range) { return range.text; }).join('\n');
    var nativeText = reordered ? '' : selection.toString();
    /* PDF.js can expose ligatures and synthetic spaces differently in the DOM
       selection and text-content model. Geometry is still valid in that case;
       rejecting the whole capture made selected characters appear unpainted. */
    if (nativeText.trim() && normalizeText(nativeText) !== normalizeText(text)) {
      text = nativeText.trim();
    }
    var headRange = anchorIsStart ? ranges[ranges.length - 1] : ranges[0];
    var headRect = anchorIsStart
      ? headRange.rects[headRange.rects.length - 1]
      : headRange.rects[0];
    var headShellRect = focusModel.shell.getBoundingClientRect();
    return {
      schemaVersion: 2,
      page: ranges[0].page,
      pageIndex: ranges[0].pageIndex,
      text: text,
      ranges: ranges,
      positions: ranges.map(function (range) { return range.position; }),
      position: ranges[0].position,
      rects: ranges[0].rects,
      anchor: anchor,
      head: head,
      anchorIsStart: anchorIsStart,
      headClientRect: {
        left: headShellRect.left + headRect.left,
        top: headShellRect.top + headRect.top,
        right: headShellRect.left + headRect.right,
        bottom: headShellRect.top + headRect.bottom
      }
    };
  }

  function legacyPosition(item, shell) {
    var model = shell && shell._citeoraTextModel;
    if (!model || !item || !Array.isArray(item.rects)) return null;
    var width = shell.clientWidth;
    var height = shell.clientHeight;
    if (!(width > 0 && height > 0)) return null;
    var rects = item.rects.map(function (rect) {
      return localRectToPdf({
        left: Number(rect.x) * width,
        top: Number(rect.y) * height,
        right: (Number(rect.x) + Number(rect.w)) * width,
        bottom: (Number(rect.y) + Number(rect.h)) * height
      }, model.viewport);
    });
    // A recycled shell or a degenerate transform must not poison the
    // document. Leave the original rects intact until conversion succeeds.
    if (!rects.length || rects.some(function (r) {
      return !r.every(Number.isFinite) || r[0] === r[2] || r[1] === r[3];
    })) return null;
    // Rendering and hit testing may happen long after load. Neither should
    // change the document (or invalidate an undo snapshot).
    return { pageIndex: Number(item.page || 1) - 1, rects: rects };
  }

  function positionForPage(item, pageIndex, shell) {
    if (!item) return null;
    if (Array.isArray(item.positions)) {
      for (var i = 0; i < item.positions.length; i++) {
        if (Number(item.positions[i].pageIndex) === pageIndex) return item.positions[i];
      }
    }
    if (item.position && Number(item.position.pageIndex) === pageIndex) return item.position;
    if (Array.isArray(item.rects) && Number(item.page || 1) - 1 === pageIndex) {
      return legacyPosition(item, shell);
    }
    return null;
  }

  function positionRectsForView(position, shell) {
    var model = shell && shell._citeoraTextModel;
    if (!position || !model || !Array.isArray(position.rects)) return [];
    return position.rects.map(function (rect) { return pdfRectToLocal(rect, model.viewport); });
  }

  function positionArea(position) {
    if (!position || !Array.isArray(position.rects)) return Number.POSITIVE_INFINITY;
    return position.rects.reduce(function (area, rect) {
      return area + Math.abs((rect[2] - rect[0]) * (rect[3] - rect[1]));
    }, 0);
  }

  function hitTest(item, pageIndex, clientX, clientY, shell, tolerance) {
    var position = positionForPage(item, pageIndex, shell);
    if (!position) return false;
    var shellRect = shell.getBoundingClientRect();
    var x = clientX - shellRect.left;
    var y = clientY - shellRect.top;
    var padding = Number(tolerance) || 0;
    return positionRectsForView(position, shell).some(function (rect) {
      return x >= rect.left - padding && x <= rect.right + padding &&
        y >= rect.top - padding && y <= rect.bottom + padding;
    });
  }

  function findTextInPageModel(model, query) {
    if (!model || !model.chars || model.chars.length === 0) return [];
    var normalized = normalizeText(query);
    if (!normalized) return [];
    var lowerQuery = normalized.toLowerCase();
    var pageText = '';
    var charMap = [];
    for (var i = 0; i < model.chars.length; i++) {
      var ch = model.chars[i];
      var normalizedCh = normalizeText(ch.c);
      for (var j = 0; j < normalizedCh.length; j++) {
        charMap.push(i);
        pageText += normalizedCh[j];
      }
    }
    var lowerText = pageText.toLowerCase();
    var matches = [];
    var searchFrom = 0;
    while (searchFrom < lowerText.length) {
      var foundAt = lowerText.indexOf(lowerQuery, searchFrom);
      if (foundAt === -1) break;
      var startCharIdx = charMap[foundAt];
      var endCharIdx = charMap[foundAt + lowerQuery.length - 1];
      if (startCharIdx === undefined || endCharIdx === undefined) break;
      var rects = rectsFromChars(model.chars, startCharIdx, endCharIdx + 1);
      matches.push({
        charStart: startCharIdx,
        charEnd: endCharIdx,
        rects: rects
      });
      searchFrom = foundAt + lowerQuery.length;
    }
    return matches;
  }

  global.CiteoraPdfSelection = {
    buildPageModel: buildPageModel,
    captureSelection: captureSelection,
    normalizeText: normalizeText,
    positionForPage: positionForPage,
    positionRectsForView: positionRectsForView,
    positionArea: positionArea,
    hitTest: hitTest,
    localRectToPdf: localRectToPdf,
    pdfRectToLocal: pdfRectToLocal,
    findTextInPageModel: findTextInPageModel
  };
})(window);
