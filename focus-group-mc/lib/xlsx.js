/**
 * Browser-native XLSX exporter for transcript tables.
 * No network, dependencies, formulas, macros, or external workbook links.
 * Every value is an OOXML inline string, including text starting with '='.
 * Long cells and ZIP size limits throw rather than silently discarding text.
 *
 * createXlsx([{name,columns:[{key,header,width}],rows:[object|array]}]) -> Blob
 * buildXlsxBytes(sheets,{title}) -> Uint8Array (also usable in Node tests)
 */
const encoder = new TextEncoder();
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const SS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_REL = "http://schemas.openxmlformats.org/package/2006/relationships";
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});

function crc32(data) {
  let n = 0xffffffff;
  for (const byte of data) n = CRC_TABLE[(n ^ byte) & 255] ^ (n >>> 8);
  return (n ^ 0xffffffff) >>> 0;
}
function xml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
}
function xtext(value) {
  const s = String(value ?? "");
  if (s.length > 32767) throw new RangeError("엑셀 한 셀에 들어갈 수 있는 32,767자를 넘는 항목이 있습니다. 해당 전사 구간을 검토하고 나누어 주세요.");
  // A character reference preserves CR through XML newline normalization.
  return xml(
    s
      .replace(/_x[0-9A-Fa-f]{4}_/g, (match) => "_x005F_" + match.slice(1))
      .replace(
        /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g,
        (c) => "_x" + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0") + "_"
      )
  ).replace(/\r/g, "&#13;");
}
function columnName(index) {
  let result = "";
  for (let n = index + 1; n; n = Math.floor((n - 1) / 26)) result = String.fromCharCode(65 + ((n - 1) % 26)) + result;
  return result;
}
function u16(view, offset, value) {
  view.setUint16(offset, value, true);
}
function u32(view, offset, value) {
  view.setUint32(offset, value >>> 0, true);
}
function concat(parts) {
  const n = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(n);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** Stored ZIP members: a valid OOXML package, without compression dependencies. */
function zip(files) {
  const local = [],
    central = [];
  let offset = 0;
  const now = new Date();
  const date = ((Math.max(1980, now.getFullYear()) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  if (files.length > 65535) throw new RangeError("엑셀 파일의 구성 항목 수가 너무 많습니다.");
  for (const { path, content } of files) {
    const name = encoder.encode(path),
      data = typeof content === "string" ? encoder.encode(content) : content;
    if (data.length > 0xffffffff || offset > 0xffffffff) throw new RangeError("엑셀 파일이 ZIP 크기 제한을 넘었습니다. 파일을 나눠 내보내 주세요.");
    const checksum = crc32(data),
      header = new Uint8Array(30),
      h = new DataView(header.buffer);
    u32(h, 0, 0x04034b50);
    u16(h, 4, 20);
    u16(h, 6, 0x800);
    u16(h, 8, 0);
    u16(h, 10, time);
    u16(h, 12, date);
    u32(h, 14, checksum);
    u32(h, 18, data.length);
    u32(h, 22, data.length);
    u16(h, 26, name.length);
    u16(h, 28, 0);
    local.push(header, name, data);
    const dir = new Uint8Array(46),
      d = new DataView(dir.buffer);
    u32(d, 0, 0x02014b50);
    u16(d, 4, 20);
    u16(d, 6, 20);
    u16(d, 8, 0x800);
    u16(d, 10, 0);
    u16(d, 12, time);
    u16(d, 14, date);
    u32(d, 16, checksum);
    u32(d, 20, data.length);
    u32(d, 24, data.length);
    u16(d, 28, name.length);
    u32(d, 42, offset);
    central.push(dir, name);
    offset += header.length + name.length + data.length;
  }
  const center = concat(central),
    end = new Uint8Array(22),
    view = new DataView(end.buffer);
  if (offset + center.length > 0xffffffff) throw new RangeError("엑셀 파일이 너무 큽니다. 녹음별로 나누어 주세요.");
  u32(view, 0, 0x06054b50);
  u16(view, 8, files.length);
  u16(view, 10, files.length);
  u32(view, 12, center.length);
  u32(view, 16, offset);
  return concat([...local, center, end]);
}

function sheetXml(sheet) {
  const cols = sheet.columns,
    rows = sheet.rows || [];
  if (!cols?.length || cols.length > 16384) throw new RangeError("엑셀 열 구성이 올바르지 않습니다.");
  if (rows.length > 1048575) throw new RangeError("한 시트의 행 수가 엑셀 최대 행 수를 넘습니다.");
  const last = columnName(cols.length - 1),
    lastRow = rows.length + 1;
  const colXml = cols.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${Number(c.width) || 20}" customWidth="1"/>`).join("");
  const header = cols
    .map((c, i) => `<c r="${columnName(i)}1" s="1" t="inlineStr"><is><t xml:space="preserve">${xtext(c.header ?? c.key)}</t></is></c>`)
    .join("");
  const body = rows
    .map((row, i) => {
      const values = cols.map((c, j) => (Array.isArray(row) ? row[j] : row[c.key]));
      const maxLines = Math.max(
        1,
        ...values.map((v, j) =>
          String(v ?? "")
            .split(/\r\n|\r|\n/)
            .reduce(
              (n, line) =>
                n +
                Math.max(
                  1,
                  Math.ceil([...line].reduce((w, ch) => w + (ch.codePointAt(0) > 255 ? 1.8 : 1), 0) / Math.max(8, (Number(cols[j].width) || 20) - 2))
                ),
              0
            )
        )
      );
      const height = Math.min(360, Math.max(30, maxLines * 14 + 8));
      return `<row r="${i + 2}" ht="${height}" customHeight="1">${values.map((value, j) => `<c r="${columnName(j)}${i + 2}" s="${i % 2 ? 3 : 2}" t="inlineStr"><is><t xml:space="preserve">${xtext(value)}</t></is></c>`).join("")}</row>`;
    })
    .join("");
  return (
    XML +
    `<worksheet xmlns="${SS}"><dimension ref="A1:${last}${lastRow}"/><sheetViews><sheetView showGridLines="0" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${colXml}</cols><sheetData><row r="1" ht="32" customHeight="1">${header}</row>${body}</sheetData><autoFilter ref="A1:${last}${lastRow}"/><pageMargins left="0.35" right="0.35" top="0.5" bottom="0.5" header="0.2" footer="0.2"/><pageSetup orientation="landscape" paperSize="9" fitToWidth="1" fitToHeight="0"/></worksheet>`
  );
}

const STYLES =
  XML +
  `<styleSheet xmlns="${SS}"><fonts count="2"><font><sz val="10"/><color rgb="FF37455B"/><name val="Helvetica Neue"/><family val="2"/></font><font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Helvetica Neue"/><family val="2"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF17263E"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF4F7FC"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="hair"><color rgb="FFE1E7F0"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="1" fillId="2" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="49" fontId="0" fillId="3" borderId="1" xfId="0" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="0"/><tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/></styleSheet>`;

export function buildXlsxBytes(sheets, options = {}) {
  if (!Array.isArray(sheets) || !sheets.length) throw new TypeError("내보낼 시트가 없습니다.");
  const seen = new Set();
  for (const sheet of sheets) {
    if (
      typeof sheet.name !== "string" ||
      !sheet.name.length ||
      sheet.name.length > 31 ||
      /[\[\]:*?/\\]/.test(sheet.name) ||
      seen.has(sheet.name.toLowerCase())
    )
      throw new TypeError("엑셀 시트 이름이 올바르지 않거나 중복됩니다.");
    seen.add(sheet.name.toLowerCase());
  }
  const now = new Date().toISOString();
  const files = [
    {
      path: "[Content_Types].xml",
      content:
        XML +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`,
    },
    {
      path: "_rels/.rels",
      content:
        XML +
        `<Relationships xmlns="${PACKAGE_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/></Relationships>`,
    },
    {
      path: "docProps/core.xml",
      content:
        XML +
        `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xml(options.title || "Focus Room 전사 검토")}</dc:title><dc:creator>Focus Room</dc:creator><cp:lastModifiedBy>Focus Room</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`,
    },
    {
      path: "docProps/app.xml",
      content:
        XML +
        '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Focus Room</Application></Properties>',
    },
    {
      path: "xl/workbook.xml",
      content:
        XML +
        `<workbook xmlns="${SS}" xmlns:r="${REL}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${sheets.map((sheet, i) => `<sheet name="${xml(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets><calcPr calcId="191029" fullCalcOnLoad="1" forceFullCalc="1"/></workbook>`,
    },
    {
      path: "xl/_rels/workbook.xml.rels",
      content:
        XML +
        `<Relationships xmlns="${PACKAGE_REL}">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    },
    { path: "xl/styles.xml", content: STYLES },
    ...sheets.map((sheet, i) => ({ path: `xl/worksheets/sheet${i + 1}.xml`, content: sheetXml(sheet) })),
  ];
  return zip(files);
}

export function createXlsx(sheets, options = {}) {
  return new Blob([buildXlsxBytes(sheets, options)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
