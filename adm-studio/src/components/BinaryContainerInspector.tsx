import React, { useMemo, useState } from 'react';
import {
  Binary,
  CheckCircle2,
  Code2,
  Database,
  Download,
  FileCode,
  HardDrive,
  XCircle,
} from 'lucide-react';
import { decodeAccessorFlat, ENTRY_SIZE, HEADER_SIZE } from '../adm/container';
import { AdmAnimDocument, AdmModelDocument, ParsedAdmContainer } from '../adm/types';

interface BinaryContainerInspectorProps {
  modelContainer: ParsedAdmContainer<AdmModelDocument>;
  animContainer: ParsedAdmContainer<AdmAnimDocument> | null;
}

function formatHexDump(bytes: Uint8Array, baseOffset = 0, maxBytes = 512): string[] {
  const limit = Math.min(bytes.length, maxBytes);
  const lines: string[] = [];
  for (let i = 0; i < limit; i += 16) {
    const addr = (baseOffset + i).toString(16).padStart(8, '0').toUpperCase();
    let hexPart = '';
    let asciiPart = '';
    for (let j = 0; j < 16; j++) {
      if (i + j < limit) {
        const b = bytes[i + j];
        hexPart += b.toString(16).padStart(2, '0').toUpperCase() + (j === 7 ? '  ' : ' ');
        asciiPart += b >= 32 && b <= 126 ? String.fromCharCode(b) : '.';
      } else {
        hexPart += j === 7 ? '    ' : '   ';
        asciiPart += ' ';
      }
    }
    lines.push(`${addr}  ${hexPart} |${asciiPart}|`);
  }
  if (bytes.length > maxBytes) {
    lines.push(`... (+ dalších ${bytes.length - maxBytes} bajtů zkráceno v náhledu)`);
  }
  return lines;
}

export const BinaryContainerInspector: React.FC<BinaryContainerInspectorProps> = ({
  modelContainer,
  animContainer,
}) => {
  const [targetKind, setTargetKind] = useState<'adm' | 'adm_anim'>('adm');
  const [detailTab, setDetailTab] = useState<'hex' | 'accessors' | 'manifest'>('hex');
  const [selectedHexRegion, setSelectedHexRegion] = useState<string>('header');
  const [selectedAccessorIdx, setSelectedAccessorIdx] = useState<number>(0);

  const activeContainer: ParsedAdmContainer<any> =
    targetKind === 'adm_anim' && animContainer ? animContainer : modelContainer;

  const header = activeContainer.header;
  const raw = activeContainer.rawBytes;
  const chunks = activeContainer.chunks;
  const doc = activeContainer.doc;

  const hexRegions = useMemo(() => {
    const list: { id: string; label: string; start: number; end: number }[] = [];
    if (!header) {
      list.push({ id: 'raw', label: 'Celý soubor', start: 0, end: raw.length });
      return list;
    }
    list.push({
      id: 'header',
      label: `64B Hlavička (0x00..0x${HEADER_SIZE.toString(16)})`,
      start: 0,
      end: Math.min(raw.length, HEADER_SIZE),
    });
    const mStart = Math.min(raw.length, header.manifestOffset);
    const mEnd = Math.min(raw.length, header.manifestOffset + header.manifestLength);
    list.push({
      id: 'manifest',
      label: `JSON Manifest (${mStart}..${mEnd} B)`,
      start: mStart,
      end: mEnd,
    });
    const dStart = Math.min(raw.length, header.directoryOffset);
    const dEnd = Math.min(raw.length, header.directoryOffset + header.chunkCount * ENTRY_SIZE);
    list.push({
      id: 'directory',
      label: `Adresář chunků (${dStart}..${dEnd} B)`,
      start: dStart,
      end: dEnd,
    });
    for (const c of chunks) {
      list.push({
        id: `chunk_${c.chunkId}`,
        label: `Chunk #${c.chunkId} [${c.chunkType}] (${c.fileOffset}..${
          c.fileOffset + c.storedLength
        } B)`,
        start: Math.min(raw.length, c.fileOffset),
        end: Math.min(raw.length, c.fileOffset + c.storedLength),
      });
    }
    return list;
  }, [header, raw, chunks]);

  const currentRegion =
    hexRegions.find((r) => r.id === selectedHexRegion) || hexRegions[0] || {
      id: 'header',
      label: 'Hlavička',
      start: 0,
      end: Math.min(64, raw.length),
    };

  const hexLines = useMemo(() => {
    const slice = raw.subarray(currentRegion.start, currentRegion.end);
    return formatHexDump(slice, currentRegion.start, 1024);
  }, [raw, currentRegion]);

  const decodedAccessorPreview = useMemo(() => {
    if (!doc) return null;
    const dec = decodeAccessorFlat(doc, chunks, selectedAccessorIdx);
    if (!dec) return null;
    const rows: string[] = [];
    const maxItems = Math.min(dec.count, 32);
    for (let i = 0; i < maxItems; i++) {
      const tuple: string[] = [];
      for (let c = 0; c < dec.itemSize; c++) {
        const val = dec.array[i * dec.itemSize + c];
        tuple.push(Number.isInteger(val) ? String(val) : val.toFixed(4));
      }
      rows.push(`[${String(i).padStart(3, '0')}] (${tuple.join(', ')})`);
    }
    if (dec.count > maxItems) {
      rows.push(`... (+ dalších ${dec.count - maxItems} prvků)`);
    }
    return rows;
  }, [doc, chunks, selectedAccessorIdx]);

  const handleDownloadBinary = () => {
    const blob = new Blob([activeContainer.rawBytes as unknown as BlobPart], {
      type: 'application/octet-stream',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeContainer.fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col h-full bg-[#111827] border-l border-slate-800 text-slate-200">
      {/* Top Switcher (.adm vs .adm_anim) + Download button */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-slate-800 bg-[#0B0F17]/60">
        <div className="flex items-center gap-1 bg-[#0B0F17] p-1 rounded-lg border border-slate-800">
          <button
            type="button"
            onClick={() => {
              setTargetKind('adm');
              setSelectedHexRegion('header');
              setSelectedAccessorIdx(0);
            }}
            className={`px-3 py-1.5 text-xs font-mono rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              targetKind === 'adm'
                ? 'bg-sky-500 text-slate-950 font-semibold'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            ADM0: {modelContainer.fileName} ({modelContainer.rawBytes.length} B)
          </button>

          {animContainer && (
            <button
              type="button"
              onClick={() => {
                setTargetKind('adm_anim');
                setSelectedHexRegion('header');
                setSelectedAccessorIdx(0);
              }}
              className={`px-3 py-1.5 text-xs font-mono rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                targetKind === 'adm_anim'
                  ? 'bg-sky-500 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              AMA0: {animContainer.fileName} ({animContainer.rawBytes.length} B)
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={handleDownloadBinary}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-100 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5 text-sky-400" />
          <span>Stáhnout {activeContainer.fileName}</span>
        </button>
      </div>

      {/* Main Scrollable Content */}
      <div className="flex-1 overflow-y-auto p-5 space-y-6">
        {/* 1. 64-Byte Container Header Breakdown */}
        {header && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-sky-400" />
                <span>64bajtová binární hlavička kontejneru (struct &lt;4sHHIIQQQQIIQ)</span>
              </h2>
              <span className="text-xs font-mono text-slate-400">
                 Zarovnání: 16 B · Little-Endian
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {[
                { off: '0x00 (4B)', label: 'magic', val: `"${header.magic}"` },
                {
                  off: '0x04 (4B)',
                  label: 'version',
                  val: `${header.versionMajor}.${header.versionMinor}`,
                },
                {
                  off: '0x08 (8B)',
                  label: 'headerSize / flags',
                  val: `${header.headerSize} B / 0x${header.flags.toString(16)}`,
                },
                {
                  off: '0x10 (8B)',
                  label: 'fileSize',
                  val: `${header.fileSize} B (skut. ${raw.length} B)`,
                },
                {
                  off: '0x18 (8B)',
                  label: 'manifestOffset',
                  val: `${header.manifestOffset} (0x${header.manifestOffset.toString(16)})`,
                },
                {
                  off: '0x20 (8B)',
                  label: 'manifestLength',
                  val: `${header.manifestLength} B`,
                },
                {
                  off: '0x28 (8B)',
                  label: 'directoryOffset',
                  val: `${header.directoryOffset} (0x${header.directoryOffset.toString(16)})`,
                },
                {
                  off: '0x30 (8B)',
                  label: 'chunkCount / entrySize',
                  val: `${header.chunkCount} × ${header.entrySize} B`,
                },
              ].map((item) => (
                <div
                  key={item.label}
                  className="p-2.5 bg-[#0B0F17] border border-slate-800 rounded-lg font-mono text-xs"
                >
                  <div className="text-slate-500 flex justify-between">
                    <span>{item.label}</span>
                    <span>{item.off}</span>
                  </div>
                  <div className="text-slate-100 font-semibold mt-1 truncate">{item.val}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 2. Chunk Directory Table (80 bytes per entry, SHA-256 verification) */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <Database className="w-4 h-4 text-sky-400" />
              <span>Adresář chunků ({chunks.length} záznamů × 80 B, SHA-256 verifikace)</span>
            </h2>
            <span className="text-xs font-mono text-slate-400">
              Povolené FourCC: GEOM · ANIM · IMAG · DATA
            </span>
          </div>

          {chunks.length === 0 ? (
            <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg text-xs text-slate-400">
              Kontejner neobsahuje žádné binární chunky.
            </div>
          ) : (
            <div className="overflow-x-auto bg-[#0B0F17] border border-slate-800 rounded-lg">
              <table className="w-full text-left text-xs font-mono border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="py-2.5 px-3">ID</th>
                    <th className="py-2.5 px-3">FourCC</th>
                    <th className="py-2.5 px-3">Required</th>
                    <th className="py-2.5 px-3">Kodek</th>
                    <th className="py-2.5 px-3 text-right">Offset</th>
                    <th className="py-2.5 px-3 text-right">Délka (RAW)</th>
                    <th className="py-2.5 px-3">SHA-256 Otisk</th>
                    <th className="py-2.5 px-3">Integrita</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {chunks.map((c) => (
                    <tr
                      key={c.chunkId}
                      onClick={() => {
                        setDetailTab('hex');
                        setSelectedHexRegion(`chunk_${c.chunkId}`);
                      }}
                      className="text-slate-200 hover:bg-slate-800/50 cursor-pointer transition-colors"
                    >
                      <td className="py-2 px-3 font-semibold text-sky-300">#{c.chunkId}</td>
                      <td className="py-2 px-3">{c.chunkType}</td>
                      <td className="py-2 px-3">{c.required ? 'true (1)' : 'false (0)'}</td>
                      <td className="py-2 px-3">{c.codec === 0 ? '0 (RAW)' : c.codec}</td>
                      <td className="py-2 px-3 text-right tabular-nums">
                        {c.fileOffset} (0x{c.fileOffset.toString(16)})
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums">{c.rawLength} B</td>
                      <td className="py-2 px-3 text-slate-400" title={c.sha256Hex}>
                        {c.sha256Hex.slice(0, 20)}…
                      </td>
                      <td className="py-2 px-3">
                        {c.hashValid ? (
                          <span className="inline-flex items-center gap-1 text-emerald-400">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>SHA-256 OK</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-red-400">
                            <XCircle className="w-3.5 h-3.5" />
                            <span>CHYBA HASHE</span>
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* 3. Sub-Inspector Tabs: Hex Dump / BufferViews & Accessors / JSON Manifest */}
        <div className="space-y-3 pt-2 border-t border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 bg-[#0B0F17] p-1 rounded-lg border border-slate-800">
              <button
                type="button"
                onClick={() => setDetailTab('hex')}
                className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  detailTab === 'hex'
                    ? 'bg-sky-500 text-slate-950 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Binary className="w-3.5 h-3.5" />
                <span>Hex & ASCII Náhled</span>
              </button>

              <button
                type="button"
                onClick={() => setDetailTab('accessors')}
                className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  detailTab === 'accessors'
                    ? 'bg-sky-500 text-slate-950 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Code2 className="w-3.5 h-3.5" />
                <span>
                  BufferViews ({doc?.bufferViews?.length || 0}) & Accessors (
                  {doc?.accessors?.length || 0})
                </span>
              </button>

              <button
                type="button"
                onClick={() => setDetailTab('manifest')}
                className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  detailTab === 'manifest'
                    ? 'bg-sky-500 text-slate-950 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <FileCode className="w-3.5 h-3.5" />
                <span>JSON Manifest</span>
              </button>
            </div>

            {detailTab === 'hex' && (
              <select
                value={currentRegion.id}
                onChange={(e) => setSelectedHexRegion(e.target.value)}
                className="bg-[#0B0F17] text-xs font-mono text-slate-200 border border-slate-700 rounded-md px-2.5 py-1.5"
              >
                {hexRegions.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            )}
          </div>

          {detailTab === 'hex' && (
            <div className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg overflow-x-auto">
              <pre className="text-xs font-mono leading-relaxed text-slate-300">
                {hexLines.join('\n')}
              </pre>
            </div>
          )}

          {detailTab === 'accessors' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-[#0B0F17] border border-slate-800 rounded-lg overflow-hidden">
                <div className="px-3 py-2 border-b border-slate-800 text-xs font-semibold text-slate-300">
                  Seznam Accessorů (klikněte pro dekódování hodnot)
                </div>
                <div className="max-h-72 overflow-y-auto divide-y divide-slate-800/60">
                  {(doc?.accessors || []).map((acc: any, idx: number) => {
                    const bv = doc?.bufferViews?.[acc.bufferView];
                    const isSel = selectedAccessorIdx === idx;
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setSelectedAccessorIdx(idx)}
                        className={`w-full text-left px-3 py-2 text-xs font-mono flex items-center justify-between transition-colors cursor-pointer ${
                          isSel ? 'bg-sky-500/20 text-white' : 'text-slate-300 hover:bg-slate-800/50'
                        }`}
                      >
                        <span>
                          Accessor #{idx} · {acc.type}&lt;{acc.componentType}&gt;[{acc.count}]
                        </span>
                        <span className="text-slate-400">
                          view #{acc.bufferView} (chunk #{bv?.chunkId ?? '?'})
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="bg-[#0B0F17] border border-slate-800 rounded-lg p-3.5">
                <div className="text-xs font-semibold text-slate-300 mb-2">
                  Dekódované n-tice Accessoru #{selectedAccessorIdx}:
                </div>
                {decodedAccessorPreview ? (
                  <pre className="text-xs font-mono text-sky-200 max-h-64 overflow-y-auto leading-relaxed">
                    {decodedAccessorPreview.join('\n')}
                  </pre>
                ) : (
                  <div className="text-xs text-slate-500 font-mono">
                    Žádná data accessoru k zobrazení.
                  </div>
                )}
              </div>
            </div>
          )}

          {detailTab === 'manifest' && (
            <div className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg overflow-x-auto max-h-96">
              <pre className="text-xs font-mono text-slate-300 leading-relaxed">
                {doc ? JSON.stringify(doc, null, 2) : activeContainer.manifestRawText}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
