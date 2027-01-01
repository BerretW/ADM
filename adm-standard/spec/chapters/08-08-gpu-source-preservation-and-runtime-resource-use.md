### 8.8 GPU source preservation and runtime resource use

ADM GPU texture sources are individual 2D images. Texture arrays, cubemaps, and 3D images are
not part of ADM 1.0, including the version 2 texture capability. The image's declared format,
dimensions, color space, channel interpretation, and stored mip levels define its source data.

An authoring writer that receives a valid, unchanged GPU source MUST preserve its encoded source
bytes and mip chain by default when the selected output profile can represent that source. A writer
MUST NOT silently discard mip levels, reduce R16 or multichannel 16-bit precision, or replace a
compatible GPU primary with a lower-precision source. If the requested output requires conversion,
the writer MUST make the conversion explicit and report any precision loss. A preserved source that
no longer matches edited image pixels MUST NOT be reused.

Readers MAY keep images separate or pack them into renderer-local resources. Packing MUST NOT alter
the serialized ADM sources. A reader that packs scalar maps MUST preserve their decoded sample values
and MUST NOT resample maps to make their dimensions match. It MAY pack maps with different source
encodings only when decoding and channel selection produce equivalent linear sampling semantics;
otherwise it MUST keep them separate. Texture arrays MAY be used as an internal optimization only
when the implementation can honor each source's dimensions, format, color-space interpretation,
mip chain, channel role, and sampler behavior. An implementation MUST keep incompatible resources
separate rather than silently changing those properties. These internal choices MUST NOT increase
the number of material layers or change the physical classification of geometry.

ADM does not prescribe a renderer's memory or texture-unit budget. A renderer MAY impose explicit
resource limits. A reference preview that cannot satisfy a limit MUST report the exceeded limit and
an actionable remedy; it MUST NOT silently omit maps, resample inputs, disable a material feature,
or change physical assignments to fit the budget.

