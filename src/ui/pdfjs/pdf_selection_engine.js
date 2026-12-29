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

  // Flatten page and line breaks only on the way to the clipboard. Keep
  // the underlying quote, annotation coordinates and search offsets intact.
  function clipboardText(text) {
    var rows = String(text || '').split(/[\r\n\f\v\u0085\u2028\u2029]+/)
      .map(function (s) { return s.trim(); }).filter(Boolean);
    var cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}，。！？；：、（）【】《》「」]/u;
    var result = '';
    rows.forEach(function (row, index) {
      var previous = rows[index - 1];
      if (previous) {
        var last = Array.from(previous.slice(-2)).pop(), first = String.fromCodePoint(row.codePointAt(0));
        if (/[-\u2010\u2011\u00ad]/.test(last) && /[\p{L}\p{N}]$/u.test(previous.slice(0, -1)) &&
            /[\p{L}\p{N}]/u.test(first)) {
          // Hard hyphens can also be part of a compound. Preserve acronyms,
          // numeric ranges, nonbreaking hyphens and common compound prefixes.
          if (last === '\u00ad' || (last !== '\u2011' && /[a-z]{2}[-\u2010]$/.test(previous) &&
              /[a-z]/.test(first) && !/\b(?:one|two|three|multi|non|well|real|time|high|low|short|long|upper|lower|first|second|third|cross|self|state|signal|data|model|single|double)[-\u2010]$/i.test(previous))) {
            result = result.slice(0, -1);
          }
        } else if (!cjk.test(last) && !cjk.test(first) && !/[([{“‘]/.test(last) && !/[,.;:!?)\]}”’]/.test(first)) {
          result += ' ';
        }
      }
      result += row;
    });
    return result.replace(/\u00ad/g, '');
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
    return lines;
  }

  // Some journals draw inline mathematics as image masks or paths, with
  // no corresponding characters in getTextContent(). Inspect the unmarked
  // page once, at bounded resolution. Never read pixels while dragging.
  function pageInk(shell, viewport) {
    var source = shell.querySelector('canvas');
    if (!source || !source.width || !source.height) return null;
    var sample = document.createElement('canvas');
    var ratio = Math.min(1, 1050 / source.width, 1400 / source.height);
    sample.width = Math.max(1, Math.round(source.width * ratio));
    sample.height = Math.max(1, Math.round(source.height * ratio));
    try {
      var ctx = sample.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(source, 0, 0, sample.width, sample.height);
      var pixels = ctx.getImageData(0, 0, sample.width, sample.height);
      return { data: pixels.data, width: pixels.width, height: pixels.height,
        sx: pixels.width / viewport.width, sy: pixels.height / viewport.height,
        remaining: pixels.width * pixels.height * 3 };
    } catch (_) {
      return null; // Text-only selection still works without canvas readback.
    } finally {
      sample.width = sample.height = 0;
    }
  }

  // Extend only through actual marks next to a run. A blank gutter, an
  // indentation or a short paragraph ending must stay blank. Vertical
  // contrast works for both dark and light paper.
  function inkEdge(ink, run, direction, limit) {
    var edge = direction < 0 ? run.left : run.right;
    if (!ink || ink.remaining <= 0 || run.typicalHeight * ink.sy < 6) return edge;
    var half = run.typicalHeight * 0.43;
    var y0 = Math.max(0, Math.floor((run.centerY - half) * ink.sy));
    var y1 = Math.min(ink.height - 1, Math.ceil((run.centerY + half) * ink.sy));
    var stop = Math.round(limit * ink.sx);
    var gap = Math.ceil(run.typicalHeight * ink.sx * 0.84);
    var start = Math.round(edge * ink.sx), last = start;
    for (var x = direction < 0 ? start - 1 : start; (stop - x) * direction > 0; x += direction) {
      if (ink.remaining <= 0 || x < 0 || x >= ink.width || Math.abs(x - last) > gap) break;
      var low = 255, high = 0;
      ink.remaining -= y1 - y0 + 1;
      for (var y = y0; y <= y1; y++) {
        var value = ink.data[(y * ink.width + x) * 4 + 1];
        low = Math.min(low, value);
        high = Math.max(high, value);
        if (high - low > 45) { last = x; break; }
      }
    }
    return Math.abs(last - start) < gap * 0.35 ? edge : (last + (direction > 0 ? 1 : 0)) / ink.sx;
  }

  // A stacked limit under a summation can occupy the extra leading
  // between two lines. Only examine the gap between joined text runs,
  // never the whole column or the next line of text.
  function findLowerLimits(ink, row, next) {
    if (!ink || !next || row.runs.length < 2 || next.left >= row.right || next.right <= row.left) return;
    var leading = (next.top - row.bottom) / row.typicalHeight;
    if (leading < 0.42 || leading > 1) return;
    var top = Math.ceil(row.bottom * ink.sy) + 1;
    var bottom = Math.min(ink.height, Math.floor(next.top * ink.sy));
    if (bottom - top < 3) return;
    for (var i = 1; i < row.runs.length; i++) {
      var x0 = Math.ceil(row.runs[i - 1].right * ink.sx);
      var x1 = Math.min(ink.width, Math.floor(row.runs[i].left * ink.sx));
      ink.remaining -= (x1 - x0) * (bottom - top);
      if (ink.remaining < 0) return;
      var left = x1, right = x0;
      for (var x = x0; x < x1; x++) {
        var low = 255, high = 0;
        for (var y = top; y < bottom; y++) {
          var v = ink.data[(y * ink.width + x) * 4 + 1];
          low = Math.min(low, v);
          high = Math.max(high, v);
        }
        if (high - low > 45) { left = Math.min(left, x); right = x + 1; }
      }
      if (right - left < row.typicalHeight * ink.sx * 0.25) continue;
      if (!row.limits) row.limits = [];
      row.limits.push({ left: left / ink.sx, right: right / ink.sx, top: row.bottom,
        bottom: next.top, lowerLimit: true });
    }
  }

  // A display equation can consist entirely of masks, with only its
  // right-aligned number in the text layer. Scan the space between the
  // neighbouring lines in *this column*, excluding the number itself.
  function equationBands(ink, left, right, top, bottom, em, number) {
    var x0 = Math.max(0, Math.ceil(left * ink.sx));
    var x1 = Math.min(ink.width, Math.floor(right * ink.sx));
    var y0 = Math.max(0, Math.ceil(top * ink.sy));
    var y1 = Math.min(ink.height, Math.floor(bottom * ink.sy));
    var w = em * ink.sx, h = em * ink.sy;
    if (h < 5 || x1 - x0 < 5 * w || y1 - y0 < h * 0.5) return;
    ink.remaining -= (x1 - x0) * (y1 - y0);
    if (ink.remaining < 0) return;
    var paper = [];
    for (var i = 0; i < 15; i++) {
      var sample = x0 + Math.floor((x1 - x0) * i / 15);
      paper.push(ink.data[(y0 * ink.width + sample) * 4 + 1]);
    }
    var background = median(paper), bands = [], band;
    for (var y = y0; y < y1; y++) {
      var stop = x1, start = x1, end = x0, count = 0;
      if (number && Math.abs(y / ink.sy - number.centerY) < em * 0.66) {
        stop = Math.min(x1, Math.floor((number.runs[0].left - em * 0.12) * ink.sx));
      }
      for (var x = x0; x < stop; x++) {
        if (Math.abs(ink.data[(y * ink.width + x) * 4 + 1] - background) < 40) continue;
        start = Math.min(start, x);
        end = x + 1;
        count++;
      }
      if (count < 2) continue;
      if (!band || y - band.bottom > h * 0.16) {
        band = { left: start, right: end, top: y, count: 0 };
        bands.push(band);
      }
      band.left = Math.min(band.left, start);
      band.right = Math.max(band.right, end);
      band.bottom = y + 1;
      band.count += count;
    }
    // Reject rules, solid images and large figures. Preserve separate
    // boxes for aligned derivations instead of painting the entire gap.
    var result = [], body = false;
    for (var b = 0; b < bands.length; b++) {
      var part = bands[b], bw = part.right - part.left, bh = part.bottom - part.top;
      if (bw < 0.2 * w || bh < 0.18 * h) continue;
      if (bh > 2.35 * h) return;
      if (part.count > bw * bh * 0.6) {
        if (bw < w && bh < h * 0.5) continue; // Tiny script at low zoom.
        return;
      }
      if (bw >= 2 * w && bh >= 0.42 * h) body = true;
      result.push({ left: part.left / ink.sx, right: part.right / ink.sx,
        top: part.top / ink.sy, bottom: part.bottom / ink.sy, equation: true });
    }
    if (!body || result.length > 8) return;
    if (!number) {
      // Without a number, require one isolated, centred mathematical line.
      if (result.length !== 1 || result[0].left < left + em || result[0].right > right - em ||
          Math.abs(result[0].left + result[0].right - left - right) > (right - left) * 0.2) return;
    }
    return result;
  }

  function detectDisplayEquations(ink, rows, width) {
    if (!ink || ink.remaining <= 0) return;
    function numbered(row) {
      if (!row || row.runs.length !== 1 || row.runs[0].count > 15) return false;
      var left = row.columnLeft || 0, right = row.columnRight || width;
      return row.runs[0].left > left + (right - left) * 0.67 &&
        /^[（(]\d+(?:[.-]\d+)*[a-z]?[)）]$/i.test(row.runs[0].chars.map(function (ch) {
          return ch.c;
        }).join('').replace(/\s/g, ''));
    }
    rows.forEach(function (row, i) {
      var prev = rows[i - 1], next = rows[i + 1], em = row.typicalHeight;
      var left = row.columnLeft || 0, right = row.columnRight || width;
      if (prev && (prev.right <= left || prev.left >= right || prev.centerY >= row.centerY)) prev = null;
      if (next && (next.right <= left || next.left >= right || next.centerY <= row.centerY)) next = null;
      if (numbered(row)) {
        var top = prev ? prev.bottom + em * 0.08 : row.top - em;
        var bottom = next ? next.top - em * 0.08 : row.bottom + em;
        if (numbered(prev)) top = (prev.centerY + row.centerY) / 2;
        if (numbered(next)) bottom = (row.centerY + next.centerY) / 2;
        if (bottom - top > 9 * em) return;
        row.equationRects = equationBands(ink, left, right, top, bottom, em, row);
        if (row.equationRects) row.left = row.runs[0].left;
      } else if (prev && !numbered(prev) && row.top - prev.bottom >= 2 * em &&
                 row.top - prev.bottom <= 4.5 * em && row.left < left + 0.33 * (right - left)) {
        row.beforeRects = equationBands(ink, left, right, prev.bottom + em * 0.15, row.top - em * 0.15, em);
      }
    });
  }

  // PDF text runs on one baseline can differ by a fraction of a pixel at
  // some zoom levels. Bucket by baseline first, then sort within the row.
  // Each run keeps its original DOM offsets, even when painted out of order.
  function visualLines(lines, shell, viewport) {
    var sorted = lines.filter(function (line) { return line.count; })
      .sort(function (a, b) { return a.centerY - b.centerY; });
    var ink = sorted.length > 1 && pageInk(shell, viewport);
    var rows = [];
    for (var i = 0; i < sorted.length;) {
      var first = sorted[i], j = i + 1;
      while (j < sorted.length && sorted[j].centerY - first.centerY <
          Math.min(first.typicalHeight, sorted[j].typicalHeight) * 0.23) j++;
      var band = sorted.slice(i, j).sort(function (a, b) { return a.left - b.left; });
      var row = null;
      band.forEach(function (run, index) {
        var prev = band[index - 1], next = band[index + 1];
        var left = inkEdge(ink, run, -1, prev ? prev.right : 0);
        var right = inkEdge(ink, run, 1, next ? next.left : viewport.width);
        var em = run.typicalHeight;
        // Do not join text across empty space. Only bridge an actual
        // inline graphic, with ink connecting both sides of the gap.
        if (row && run.left >= prev.right && left < prev.right + em * 0.84 &&
            row.right > run.left - em * 0.84 && (left < run.left || row.right > prev.right)) {
          row.runs.push(run);
          row.right = right;
          row.top = Math.min(row.top, run.top);
          row.bottom = Math.max(row.bottom, run.bottom);
          row.slot = Math.min(row.slot, run.id);
        } else {
          row = { runs: [run], slot: run.id, left: left, right: right, top: run.top, bottom: run.bottom,
            centerY: first.centerY, typicalHeight: run.typicalHeight };
          rows.push(row);
        }
      });
      i = j;
    }
    rows.sort(function (a, b) { return a.slot - b.slot; });
    rows.forEach(function (row, id) { row.id = id; });
    rows = columnOrder(rows, viewport.width) || rows;
    detectDisplayEquations(ink, rows, viewport.width);
    rows.forEach(function (row, id) {
      findLowerLimits(ink, row, rows[id + 1]);
      row.runs.forEach(function (run) { run.visualId = id; });
      var last = row.runs[row.runs.length - 1];
      last.chars[last.chars.length - 1].lineBreakAfter = true;
    });
    return rows;
  }

  // Some journal PDFs paint L1 R1 L2 R2. A DOM Range from L1 to L2 then
  // includes R1. Only change order where repeated rows establish a gutter.
  function columnOrder(lines, width) {
    if (lines.length < 4 || !width) return null;
    var sorted = lines.slice()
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
          // Preserve the column bounds even if the PDF already uses column
          // order. A paragraph gap or an equation has no DOM caret of its own.
          var columns = [first, second].map(function (column) {
            var x0 = width, x1 = 0;
            column.forEach(function (line) {
              x0 = Math.min(x0, line.left);
              x1 = Math.max(x1, line.right);
            });
            return { left: x0, right: x1 };
          });
          [first, second].forEach(function (column, side) {
            column.forEach(function (line) {
              line.columnLeft = columns[side].left;
              line.columnRight = columns[side].right;
              line.columns = columns;
              line.rightColumn = side === 1;
            });
          });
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
    return changed ? order : null;
  }

  function readingOrder(order) {
    var offset = 0, changed = false;
    order.forEach(function (row) {
      row.runs.forEach(function (run) {
        run.readStart = offset;
        if (offset !== run.start || row.runs.length > 1) changed = true;
        offset += run.chars.length;
      });
    });
    if (!changed) return null;
    var result = [];
    order.forEach(function (row) {
      row.runs.forEach(function (run) {
        run.chars.forEach(function (ch) { result.push(ch); });
      });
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
    var rows = visualLines(lines, shell, viewport);
    var model = {
      pageIndex: pageIndex,
      pageNumber: pageIndex + 1,
      shell: shell,
      textLayer: shell.querySelector('.text-layer'),
      viewport: viewport,
      chars: chars,
      lines: lines,
      rows: rows,
      reading: readingOrder(rows),
      nodeMaps: nodeMaps
    };
    shell._citeoraTextModel = model;
    return model;
  }

  // In a blank area Chromium can give the entire absolutely-positioned
  // text layer as the focus node. Its child offset follows the PDF painting
  // order, not the column under the mouse. Snap to a physical line first.
  function pointerCaret(shell, clientX, clientY, anchor) {
    var model = shell && shell._citeoraTextModel;
    if (!model || !model.rows.length) return null;
    var bounds = shell.getBoundingClientRect();
    var x = clientX - bounds.left, y = clientY - bounds.top;
    var best = Infinity, index = -1;
    model.rows.forEach(function (row, i) {
      if (row.columns) {
        var cols = row.columns;
        var right = x >= (cols[0].right + cols[1].left) / 2;
        // Hold the original column in the gutter, but allow an intentional
        // cross-column drag as soon as the pointer enters the other column.
        if (anchor && anchor.shell === shell && anchor.side !== undefined &&
            (x < cols[0].left || x > cols[1].right || (x > cols[0].right && x < cols[1].left))) {
          right = anchor.side;
        }
        if (row.rightColumn !== right) return;
      }
      var top = row.top, bottom = row.bottom;
      if (row.equationRects) {
        top = Math.min(top, row.equationRects[0].top);
        bottom = Math.max(bottom, row.equationRects[row.equationRects.length - 1].bottom);
      }
      var dy = Math.max(0, top - y, y - bottom);
      var dx = Math.max(0, row.left - x, x - row.right);
      var distance = dy + Math.min(dx, row.typicalHeight) * 0.12;
      if (distance < best) { best = distance; index = i; }
    });
    if (index < 0) return null;
    var row = model.rows[index], first, last, node, offset;
    best = Infinity;
    row.runs.forEach(function (run) {
      run.chars.forEach(function (ch) {
        if (!isVisibleCharacter(ch)) return;
        if (!first) first = ch;
        last = ch;
        var box = ch.rawRect;
        var left = Math.abs(x - box.left), right = Math.abs(x - box.right);
        if (Math.min(left, right) >= best) return;
        best = Math.min(left, right);
        node = ch.node;
        var rtl = node.parentElement.dir === 'rtl';
        offset = (left < right) !== rtl ? ch.domStart : ch.domEnd;
      });
    });
    if (!first) return null;
    // A displayed image is atomic. Its number is the stable text anchor.
    // For inter-paragraph whitespace, stop at the actual line boundary.
    var equation = row.equationRects && x < row.runs[0].left;
    var margin = x < row.left && y >= row.top && y <= row.bottom;
    if (equation || margin || y < row.top || y > row.bottom) {
      var atEnd = equation || margin ? anchor && (model.pageIndex > anchor.pageIndex ||
        (model.pageIndex === anchor.pageIndex && (index > anchor.index ||
          (index === anchor.index && (equation || anchor.lineEnd))))) : y > row.bottom;
      node = atEnd ? last.node : first.node;
      offset = atEnd ? last.domEnd : first.domStart;
    }
    return { shell: shell, pageIndex: model.pageIndex, side: row.rightColumn, index: index,
      node: node, offset: offset, lineEnd: equation || margin ? last : null };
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
      if (line && i > from && chars[i].lineId !== chars[i - 1].lineId &&
          !/\s$/.test(line) && !/^[\s,.;:!?)]/.test(chars[i].c)) line += ' ';
      line += chars[i].c;
      if (chars[i].lineBreakAfter || i + 1 === to) {
        rows.push(line.trimEnd());
        line = '';
      }
    }
    return rows.join('\n').trim();
  }

  function rectsFromChars(chars, from, to, model) {
    var localRects = [];
    var rect = null;
    // Group consecutive glyphs without allocating an array per line. Leading
    // and trailing spaces stay outside the bounds while internal gaps remain.
    for (var i = from; i < to; i++) {
      var character = chars[i];
      if (!isVisibleCharacter(character)) continue;
      var lineId = model ? model.lines[character.lineId].visualId : character.lineId;
      if (rect && rect.lineId !== lineId) {
        if (rect.right - rect.left >= 0.5 && rect.bottom - rect.top >= 0.5) localRects.push(rect);
        rect = null;
      }
      var bounds = character.rawRect;
      if (!rect) {
        rect = { lineId: lineId, left: bounds.left, top: bounds.top,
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
    var lines = rectsFromChars(chars, from, to, model);
    if (!lines.length) return null;
    // A drag can start or end halfway through a line. Only extend the
    // sides traversed by the selection, never its two actual endpoints.
    var rects = [];
    lines.forEach(function (rect, i) {
      var row = model.rows[rect.lineId];
      if (i > 0 && row.beforeRects) rects.push.apply(rects, row.beforeRects);
      if (row.equationRects && rect.left <= row.runs[0].left + 0.5 &&
          rect.right >= row.runs[0].right - 0.5) rects.push.apply(rects, row.equationRects);
      if (i > 0) rect.left = Math.min(rect.left, row.left);
      if (i + 1 < lines.length) rect.right = Math.max(rect.right, row.right);
      rects.push(rect);
      if (row.limits) row.limits.forEach(function (limit) {
        if (rect.left <= limit.left && rect.right >= limit.right) rects.push(limit);
      });
    });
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
      ? headRange.rects.findLast(function (r) { return !r.lowerLimit; })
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
    clipboardText: clipboardText,
    pointerCaret: pointerCaret,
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
