## 14. Animation clips and mandatory descriptions

Every `.adm_anim` `clips` entry MUST provide:

```json
{ "id":"walk1", "title":"Wounded walk 1", "description":"Slow limping walk favoring the right leg.",
  "language":"en", "tags":["locomotion","wounded","limping"],
  "duration":1.6, "loop":"REPEAT", "rootMotion":"IN_PLACE", "channels":[], "events":[] }
```

Required fields: `id`, `title`, `description`, `language`, `duration`, `loop`, `rootMotion`, `channels`, `samplers`. `tags`, `events`, `extras` are optional (default empty). Title, description and language follow the library's field constraints. A whitespace-only description is INVALID: exporters MUST prompt authors rather than synthesize text from clip names. `duration` finite float ≥0 seconds. `loop` = `ONCE` or `REPEAT` or `PINGPONG`. `rootMotion` = `IN_PLACE` or `EXTRACT` or `IGNORE`. `tags` unique lowercase segments, sorted lexically on write for deterministic indexing. Clip names are unique inside their library. `clip.id` is NOT a human-readable label.

For t input: ONCE uses clamp(t,0,duration); REPEAT with duration>0 uses t - duration*floor(t/duration), otherwise time0; PINGPONG with duration>0 let r=t - 2duration*floor(t/(2duration)), use `duration-abs(r-duration)`; duration0 always time0. **Events** fire on crossings in advancing time including wrap boundaries according to §17; a viewer seeking to time without playback does not implicitly fire events.

`rootMotion=IN_PLACE` means hips is animated only by non-locomotive offsets; no world displacement is implied. `EXTRACT` declares a dedicated root-motion transform track which the evaluator MUST expose to its host as per-sample displacement; it MUST NOT itself move a game entity. In v1, extraction is supported only for semantic `humanoid.vrm1` libraries with `library.rootMotionSource:"hips"`; EXACT extraction and other root roles are unsupported. If any clip uses `EXTRACT`, the library MUST declare that source. The clip MUST supply exactly one hips translation channel; a rotation channel on hips is optional and, if present, contributes orientation to extracted motion. For `EXTRACT`, the selected channel is removed from the evaluated pose (the hips component uses its neutral value) and emitted separately, preventing double application. `IGNORE` treats ordinary skeletal channels normally but does not emit a root-motion result. A clip without `EXTRACT` MUST NOT be interpreted as root-motion extraction, whether or not its library declares a source. A host may choose to integrate emitted deltas into its scene/object transform, which is not part of ADM.

All numerical metadata must be finite. Search by title, description and tags is an indexer's choice; the source strings are guaranteed available and stable for indexing. Keywords/synonyms and translations MAY be added via separately versioned extension, without changing the primary required description.


