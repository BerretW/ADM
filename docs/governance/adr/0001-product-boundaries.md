# ADR 0001 — Separate contract and product ownership

Status: accepted for migration; 2027-01-01.

The repository mixed the normative standard, Blender plugin, Studio, terrain authoring, personal
session records, and development assets. The Python core was physically nested in Blender although
World Tile depended on it. Split into distinct product repos, retain ADM as authority, extract reusable
Python core, and use immutable commit pins for consumers. Keep independent TypeScript implementation
and reference reader for interoperability. Do not delete the migration sources until copied and checked.
Breaking changes are permitted in development; no compatibility promise or certification is added.
