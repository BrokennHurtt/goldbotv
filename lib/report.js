'use strict';

function xml(v) {
  return String(v ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function crc32(b) {
  let c = 0xffffffff;
  for (const x of b) {
    c ^= x;
    for (let i = 0; i < 8; i++)
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function zip(files) {
  const chunks = [], central = [];
  let offset = 0, size = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name);
    const b = Buffer.from(text);
    const crc = crc32(b);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(b.length, 18);
    h.writeUInt32LE(b.length, 22);
    h.writeUInt16LE(n.length, 26);
    chunks.push(h, n, b);
    const d = Buffer.alloc(46);
    d.writeUInt32LE(0x02014b50, 0);
    d.writeUInt16LE(20, 4);
    d.writeUInt16LE(20, 6);
    d.writeUInt32LE(crc, 16);
    d.writeUInt32LE(b.length, 20);
    d.writeUInt32LE(b.length, 24);
    d.writeUInt16LE(n.length, 28);
    d.writeUInt32LE(offset, 42);
    central.push(d, n);
    offset += h.length + n.length + b.length;
    size += d.length + n.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...central, end]);
}

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

function number(v) {
  if (v === null || v === undefined || v === '') return '';
  return Number.isFinite(Number(v)) ? Number(v) : '';
}

function date(v) {
  if (!v || !Number.isFinite(Number(v))) return '';
  const d = new Date(Number(v) + 7 * 3600000);
  return Number.isFinite(d.getTime())
    ? d.toISOString().slice(0,19).replace('T',' ') : '';
}

function sheet(rows, widths, filter) {
  const cols = widths.map((w,i) =>
    `<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`
  ).join('');
  const data = rows.map((row,i) => {
    const cells = row.map((v,j) => {
      const ref = String.fromCharCode(65+j)+(i+1);
      let s = i===0 ? 1 : 0;
      if (v==='WIN') s=2;
      if (v==='LOSS') s=3;
      if (v==='EXPIRED') s=4;
      if (v==='OPEN') s=5;
      if (v==='PENDING') s=6;
      if (typeof v==='number' && Number.isFinite(v))
        return `<c r="${ref}" s="${s}"><v>${v}</v></c>`;
      return `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
    }).join('');
    return `<row r="${i+1}" ht="${i===0?28:21}" customHeight="1">${cells}</row>`;
  }).join('');
  const last = String.fromCharCode(64+widths.length);
  return DECL+`<worksheet xmlns="${NS}">
  <sheetViews><sheetView workbookViewId="0">
  <pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>
  </sheetView></sheetViews>
  <cols>${cols}</cols><sheetData>${data}</sheetData>
  ${filter?`<autoFilter ref="A1:${last}${rows.length}"/>`:''}
  </worksheet>`;
}

function buildReport(rows, days=90) {
  rows = Array.isArray(rows) ? rows : [];
  const count = s => rows.filter(r=>r.status===s).length;
  const win=count('win'), loss=count('loss');
  const closed=win+loss;
  const sum=rows.filter(r=>['win','loss'].includes(r.status))
    .reduce((a,r)=>a+(Number(r.result_r)||0),0);
  const summary = [
    ['GOLDBOT PERFORMANCE','VALUE'],
    ['Report generated (UTC+7)',date(Date.now())],
    ['Period (days)',days],
    ['Total signals',rows.length],
    ['WIN',win],
    ['LOSS',loss],
    ['EXPIRED',count('expired')],
    ['OPEN',count('open')],
    ['PENDING',count('pending')],
    ['Closed trades',closed],
    ['Win rate',closed?(win/closed*100).toFixed(1)+'%':'N/A'],
    ['Total R',Number(sum.toFixed(3))],
    ['Average R',closed?Number((sum/closed).toFixed(3)):'N/A']
  ];
  const history = [[
    'ID','Date / Time (UTC+7)','Symbol','TF','Direction',
    'Confidence','Entry Low','Entry High','Stop Loss',
    'TP1','Status','Result R','Filled (UTC+7)',
    'Closed (UTC+7)','Level','Source','Telegram Sent'
  ]];
  for (const r of [...rows].sort((a,b)=>Number(b.at)-Number(a.at))) {
    history.push([
      String(r.id??''),date(r.at),r.symbol,r.tf,r.verdict,
      number(r.confidence)===''?'':number(r.confidence)+'%',
      number(r.entry_low),number(r.entry_high),number(r.sl),
      number(r.tp1),String(r.status||'').toUpperCase(),
      number(r.result_r),date(r.filled_at),date(r.closed_at),
      r.level_name,r.src,r.sent===true?'YES':'NO'
    ]);
  }
  const colors=['FFFFFFFF','FF17365D','FFDCFCE7','FFFEE2E2',
    'FFE5E7EB','FFDBEAFE','FFFEF3C7'];
  const fills='<fill><patternFill patternType="none"/></fill>'+
    '<fill><patternFill patternType="gray125"/></fill>'+
    colors.slice(1).map(c=>`<fill><patternFill patternType="solid"><fgColor rgb="${c}"/><bgColor indexed="64"/></patternFill></fill>`).join('');
  const styles=DECL+`<styleSheet xmlns="${NS}">
  <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>
  <font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts>
  <fills count="8">${fills}</fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="7">${Array.from({length:7},(_,i)=>
    `<xf numFmtId="0" fontId="${i===1?1:0}" fillId="${i?i+1:0}" borderId="0" xfId="0" applyFill="1" applyFont="1"/>`).join('')}</cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
  </styleSheet>`;
  const files={
    '[Content_Types].xml':DECL+
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'+
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'+
      '<Default Extension="xml" ContentType="application/xml"/>'+
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'+
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'+
      [1,2].map(i=>`<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')+'</Types>',
    '_rels/.rels':DECL+`<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml':DECL+`<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/><sheet name="Signal History" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels':DECL+`<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml':styles,
    'xl/worksheets/sheet1.xml':sheet(summary,[36,30],false),
    'xl/worksheets/sheet2.xml':sheet(history,[10,25,14,9,15,14,14,14,14,14,14,12,25,25,25,12,18],true)
  };
  return zip(files);
}

module.exports={buildReport};
