/*
 * Mixpanel to PAP SKU Formatter: parser.
 * Turns text copied from a Mixpanel table (productIds column, with or without the metric column)
 * into a clean SKU list. Pure function, no network, no product data.
 * Works as a classic browser script (window.MixpanelParser) and in Node (module.exports).
 *
 * Two passes: (1) classify each line, (2) read the row structure.
 * Mixpanel copies a two-column selection as TWO BLOCKS (all productIds, then all values), and the
 * blocks need not cover the same rows. Values are
 * paired ONLY when the structure proves it: same line (tab or space) or strict SKU/value alternation.
 */
(function (root) {
  "use strict";

  // SKUs have 2 to 9 digits and no leading zero.
  var SKU_RE = /^[1-9]\d{1,8}$/;
  // Alone on a line, 4 to 9 digits is a SKU. 1 to 3 digits may be a short SKU or a small
  // Mixpanel count, so it is "short" and its role is decided by the structure around it.
  var LINE_SKU_RE = /^[1-9]\d{3,8}$/;
  var SHORT_RE = /^(?:0|[1-9]\d{0,2})$/;
  // Groups of up to 3 integer digits prevent a SKU joined to a percentage from being read as a value.
  var PCT_RE = /^[-+]?\d{1,3}(?:,\d{3})*(?:\.\d+)?\s?%$/;
  var COUNT_RE = /^[-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
  var DECIMAL_RE = /^[-+]?\d{1,3}(?:,\d{3})*\.\d+$/;
  var LETTER_RE = /\p{L}/u;
  var DIGIT_RE = /\d/;
  var LONG_DIGITS_RE = /\d{6,}/;
  var BARE_ID_RE = /^\d{4,}$/;
  var STUCK_RE = /\d{10,}/;
  var OVERALL_RE = /^overall\b/i;

  var MSG = {
    text: "Text line",
    overall: "Overall row",
    overallValue: "Overall value",
    stuck: "These numbers are stuck together. Copy again from Mixpanel and paste here directly, not through PAP.",
    notSku: "Not a SKU. SKUs have 2 to 9 digits and do not start with 0.",
    orphanValue: "A Mixpanel value, but no SKU was pasted.",
    afterSku: "A SKU followed by something unexpected. Put one SKU per line.",
    manyIds: "Several IDs on one line. Put one SKU per line.",
    listToken: "This list has an item that is not a SKU.",
    hiddenNumber: "This line has a long number inside text. Check it by hand.",
    tinyNumber: "A 1 to 3 digit number: a very short SKU or a Mixpanel count? Not used. If it is a SKU, add it by hand.",
    unknown: "Could not read this line.",
  };

  function isValue(s) {
    return PCT_RE.test(s) || COUNT_RE.test(s) || DECIMAL_RE.test(s);
  }

  function isValueish(it) {
    return it.t === "value" || it.t === "short";
  }

  function normalize(text) {
    return String(text == null ? "" : text)
      .replace(/\r\n?/g, "\n")
      .replace(/[\u2028\u2029]/g, "\n")
      .replace(/[\u00A0\u202F\u2007]/g, " ")
      .replace(/[\u200B-\u200D\uFEFF]/g, "");
  }

  // Pass 1: what is this line on its own?
  function classify(line) {
    if (OVERALL_RE.test(line)) return { t: "overall", inline: DIGIT_RE.test(line.replace(OVERALL_RE, "")) };
    if (STUCK_RE.test(line)) return { t: "error", reason: "stuck" };

    // Tab-separated row: cell 1 is the SKU, the other cells are Mixpanel values (or text columns).
    if (line.indexOf("\t") !== -1) {
      var cells = line.split("\t").map(function (c) { return c.trim(); }).filter(Boolean);
      if (cells.length > 1) {
        var first = cells[0], rest = cells.slice(1);
        if (SKU_RE.test(first)) {
          // A bare 4+ digit number in a value cell is another ID, not a Mixpanel value (Mixpanel writes 1,234).
          if (rest.some(function (c) { return BARE_ID_RE.test(c); })) return { t: "error", reason: "manyIds" };
          return { t: "pair", sku: first, value: rest.join(" ") };
        }
        if (!DIGIT_RE.test(first) && !LONG_DIGITS_RE.test(line)) return { t: "text" };
        return { t: "error", reason: DIGIT_RE.test(first) ? "notSku" : "unknown" };
      }
      line = cells[0] || "";
    }

    if (isValue(line)) return { t: "value" };
    if (SHORT_RE.test(line)) return { t: "short" };
    if (LINE_SKU_RE.test(line)) return { t: "sku", sku: line };

    // "<SKU> <value>" split by spaces.
    var m = /^([1-9]\d{1,8})\s+(\S.*)$/.exec(line);
    if (m) {
      if (isValue(m[2])) return { t: "pair", sku: m[1], value: m[2] };
      if (line.indexOf(",") === -1) return { t: "error", reason: "afterSku" };
    }

    // Several SKUs split ONLY by commas (re-pasting an existing list).
    if (line.indexOf(",") !== -1 && line.indexOf("%") === -1 && !LETTER_RE.test(line)) {
      var tokens = line.split(/\s*,\s*/).filter(Boolean);
      var ok = tokens.length > 1 && tokens.every(function (x) { return SKU_RE.test(x); });
      return ok ? { t: "list", skus: tokens } : { t: "error", reason: "listToken" };
    }

    if (!DIGIT_RE.test(line)) return { t: "text" };
    if (LETTER_RE.test(line)) return LONG_DIGITS_RE.test(line) ? { t: "error", reason: "hiddenNumber" } : { t: "text" };
    return { t: "error", reason: /^\d+$/.test(line) ? "notSku" : "unknown" };
  }

  function parseMixpanel(text) {
    var lines = normalize(text).split("\n");
    var items = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      var it = classify(line);
      it.lineNo = i + 1;
      it.line = line;
      items.push(it);
    }

    // Pass 2: row structure. Text lines (headers) and same-line pairs/lists do not take part.
    var seq = items.filter(function (x) {
      return x.t === "sku" || x.t === "short" || x.t === "value" || x.t === "overall" || x.t === "error";
    });
    var hasValueish = seq.some(isValueish);
    var alternating = false;
    var k, a, b;
    if (hasValueish) {
      // Strict alternation: every SKU line is directly followed by exactly one value line.
      alternating = true;
      for (k = 0; k < seq.length;) {
        a = seq[k]; b = seq[k + 1];
        if (a.t === "error") { k += 1; continue; }
        if (a.t === "overall") { k += (!a.inline && b && isValueish(b)) ? 2 : 1; continue; }
        if (a.t === "sku" && b && isValueish(b)) { k += 2; continue; }
        alternating = false;
        break;
      }
    }
    if (alternating) {
      for (k = 0; k < seq.length;) {
        a = seq[k]; b = seq[k + 1];
        if (a.t === "error") { k += 1; continue; }
        if (a.t === "overall") {
          if (!a.inline && b && isValueish(b)) { b.role = "overallValue"; k += 2; } else { k += 1; }
          continue;
        }
        a.value = b.line;
        b.role = "pairedValue";
        k += 2;
      }
    } else {
      // Column blocks (or no values). A lone 1 to 3 digit number is ambiguous; a run of values is the value column.
      var run = [];
      var flush = function () {
        if (run.length === 1 && run[0].t === "short") run[0].role = "tinyNumber";
        else run.forEach(function (x) { x.role = "columnValue"; });
        run = [];
      };
      seq.forEach(function (x) { if (isValueish(x)) run.push(x); else flush(); });
      flush();
    }

    var anySku = items.some(function (x) { return x.t === "sku" || x.t === "pair" || x.t === "list"; });
    var rows = [];
    var seen = Object.create(null);
    var duplicates = 0, skuLines = 0, columnValues = 0;
    var skipped = [], errors = [];

    function addSku(sku, value) {
      if (seen[sku]) { duplicates += 1; return; }
      seen[sku] = true;
      rows.push({ n: rows.length + 1, sku: sku, value: value || "" });
    }
    function skip(x, reason) { skipped.push({ lineNo: x.lineNo, line: x.line, reason: MSG[reason], reasonKey: reason }); }
    function fail(x, reason) { errors.push({ lineNo: x.lineNo, line: x.line, reason: MSG[reason], reasonKey: reason }); }

    items.forEach(function (x) {
      switch (x.t) {
        case "text": skip(x, "text"); break;
        case "overall": skip(x, "overall"); break;
        case "error": fail(x, x.reason); break;
        case "sku": skuLines += 1; addSku(x.sku, x.value); break;
        case "pair": addSku(x.sku, x.value); break;
        case "list": x.skus.forEach(function (s) { addSku(s, ""); }); break;
        default: // value or short
          if (x.role === "pairedValue") break;
          if (x.role === "overallValue") { skip(x, "overallValue"); break; }
          if (x.role === "tinyNumber") { fail(x, "tinyNumber"); break; }
          if (!anySku) { fail(x, "orphanValue"); break; }
          columnValues += 1;
      }
    });

    var hasValues = rows.some(function (r) { return r.value !== ""; });
    var header = hasValues ? "#\tSKU\tMixpanel Value" : "#\tSKU";
    var tsv = [header].concat(rows.map(function (r) {
      return hasValues ? r.n + "\t" + r.sku + "\t" + r.value : r.n + "\t" + r.sku;
    })).join("\n");

    return {
      rows: rows,
      hasValues: hasValues,
      duplicates: duplicates,
      skipped: skipped,
      errors: errors,
      linesIn: items.length,
      mode: alternating ? "alternating" : (columnValues ? "columns" : "simple"),
      // Values copied as a separate block are left out: their rows cannot be matched to the SKU rows.
      notice: columnValues ? { kind: "columnsNotPaired", skuRows: skuLines, valueRows: columnValues } : null,
      commaList: rows.map(function (r) { return r.sku; }).join(","),
      tsv: rows.length ? tsv : "",
    };
  }

  var api = { parseMixpanel: parseMixpanel, isValue: isValue, SKU_RE: SKU_RE };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.MixpanelParser = api;
})(typeof window !== "undefined" ? window : null);
