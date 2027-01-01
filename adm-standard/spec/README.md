# Normative chapter sources

Edit the numbered files in `chapters/` independently. Section 8 is split into subchapters.
The assembled publication `../ADM-1.0-SPEC.md` is checked in for stable links and distribution;
regenerate it with `python adm-standard/tools/build_spec.py` from repository root.
The generator checks section numbering, order and reproducibility. Use the source chapters and
incorporated annexes as the authoritative inputs. A generated-file conflict is solved by regeneration.
