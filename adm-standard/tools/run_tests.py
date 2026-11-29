#!/usr/bin/env python3
import sys, pathlib, json, hashlib, struct, tempfile
from container import (
    verify, AdmError, HEADER, ENTRY, RangeReader, create,
    CODEC_RAW, CODEC_ZSTD, has_zstd, zstd_backend, zstd_compress,
)
root=pathlib.Path(__file__).parent.parent
success=failures=0
for p in sorted((root/'fixtures/valid').iterdir()):
    if p.suffix not in ('.adm','.adm_anim'):continue
    try:
        res=verify(p)
        print('PASS valid',p.name,'chunks',res['chunks']);success+=1
    except Exception as e:
        print('FAIL valid',p.name,repr(e));failures+=1
for p in sorted((root/'fixtures/invalid').iterdir()):
    if p.suffix not in ('.adm','.adm_anim'):continue
    try:
        verify(p)
        print('FAIL invalid accepted',p.name);failures+=1
    except AdmError as e:
        print('PASS rejected',p.name,str(e));success+=1
# Explicit metadata-only parse with no payload reads
anim=root/'fixtures/valid/shader_parameter_tracks.adm_anim';b=anim.read_bytes()
magic,maj,minor,hs,flags,size,mo,ml,do,n,es,r=HEADER.unpack_from(b)
manifest=json.loads(b[mo:mo+ml])
assert manifest['library']['id']=='material@surface@dirty'
assert manifest['clips'][0]['description'].strip()
assert mo+ml<=do and do+n*es<=len(b)
print('PASS metadata-only catalog without reading payload chunks');success+=1
p=root/'fixtures/valid/triangle_split.adm';r=RangeReader(p);initial=r.bytes_read
assert initial < p.stat().st_size
assert len(r.load(2))==6 and r.bytes_read==initial+6
print('PASS targeted chunk read (only 6 payload bytes)');success+=1

# ZSTD (ADM-CODEC-ZSTD-1) positive & negative checks
if has_zstd():
    def _write_raw_zstd(path, stored, raw_length, digest):
        doc = {"asset": {}, "nodes": [], "scenes": [{"nodes": []}], "scene": 0,
               "meshes": [], "accessors": [], "bufferViews": []}
        mb = json.dumps(doc, separators=(",", ":")).encode("utf-8")
        doff = (64 + len(mb) + 15) & ~15
        off = (doff + 80 + 15) & ~15
        total = (off + len(stored) + 15) & ~15
        out = bytearray(total)
        out[:64] = HEADER.pack(b"ADM0", 1, 0, 64, 0, total, 64, len(mb), doff, 1, 80, 0)
        out[64:64 + len(mb)] = mb
        out[doff:doff + 80] = ENTRY.pack(1, b"DATA", 1, CODEC_ZSTD, 0, off, len(stored), raw_length, digest)
        out[off:off + len(stored)] = stored
        path.write_bytes(out)

    with tempfile.TemporaryDirectory(prefix="adm_zstd_tools_") as tmp:
        td = pathlib.Path(tmp)
        raw1 = b"ADM-ZSTD-TOOLS-" * 400
        raw2 = b"RAW-PAYLOAD"
        doc = {"asset": {}, "nodes": [], "scenes": [{"nodes": []}], "scene": 0,
               "meshes": [], "accessors": [], "bufferViews": [
                   {"chunkId": 1, "byteOffset": 0, "byteLength": len(raw1)},
                   {"chunkId": 2, "byteOffset": 0, "byteLength": len(raw2)},
               ]}
        zpath = td / "zstd_mixed.adm"
        create(zpath, b"ADM0", doc, [
            (1, b"GEOM", raw1, True, CODEC_ZSTD),
            (2, b"DATA", raw2, True, CODEC_RAW),
        ])
        res = verify(zpath)
        assert res["chunks"] == 2
        rr = RangeReader(zpath)
        init_read = rr.bytes_read
        stored1_len = rr.chunks[1][3]
        assert stored1_len < len(raw1)
        assert rr.load(1) == raw1 and rr.bytes_read == init_read + stored1_len
        assert rr.load(2) == raw2
        print(f"PASS ZSTD round-trip & targeted RangeReader ({zstd_backend()})"); success += 1

        frame = zstd_compress(raw1)
        digest = hashlib.sha256(raw1).digest()
        skip = struct.pack("<II", 0x184D2A50, 4) + b"skip"
        bad_cases = [
            ("skippable_frame", skip + frame, len(raw1), digest),
            ("non_zstd_magic", b"NOT_ZSTD", len(raw1), digest),
            ("trailing_bytes", frame + b"\x00", len(raw1), digest),
            ("concat_frames", frame + frame, len(raw1), digest),
            ("size_mismatch_small", frame, len(raw1) - 1, digest),
            ("size_mismatch_large", frame, len(raw1) + 1, digest),
            ("sha256_mismatch", frame, len(raw1), bytes([digest[0] ^ 0xFF]) + digest[1:]),
        ]
        if zstd_backend() == "compression.zstd":
            from compression import zstd as std_zstd
            comp = std_zstd.ZstdCompressor()
            bomb = comp.compress(b"\x00" * (1024 * 1024)) + comp.flush()
            bad_cases.append(("zip_bomb_streaming", bomb, 64, hashlib.sha256(b"\x00" * 64).digest()))

        for name, stored, raw_len, sha in bad_cases:
            bad_path = td / f"{name}.adm"
            _write_raw_zstd(bad_path, stored, raw_len, sha)
            try:
                verify(bad_path)
                print("FAIL ZSTD invalid accepted", name); failures += 1
            except AdmError as e:
                print("PASS ZSTD rejected", name, str(e)); success += 1
            try:
                RangeReader(bad_path).load(1)
                print("FAIL ZSTD RangeReader accepted", name); failures += 1
            except AdmError as e:
                success += 1
else:
    print("SKIP ZSTD tests (no zstd backend installed)")

print(f'Total: {success} passed, {failures} failed')
sys.exit(bool(failures))
