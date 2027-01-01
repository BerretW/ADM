## 27. Examples — independent files and library lookup

**Model manifest excerpt** (supplemental fields; merge with §§4–8 required core members; the node numbers below are placeholders and must resolve):

```json
{
  "skeletonProfiles": [{
    "id":"humanoid.vrm1","skin":0,"referencePose":"T",
    "roles":{"hips":0,"spine":1,"head":2,"leftUpperLeg":3,"leftLowerLeg":4,"leftFoot":5,
             "rightUpperLeg":6,"rightLowerLeg":7,"rightFoot":8,"leftUpperArm":9,
             "leftLowerArm":10,"leftHand":11,"rightUpperArm":12,"rightLowerArm":13,"rightHand":14}
  }],
  "facialProfiles":[{"id":"face.arkit52.v1","coverage":"partial",
     "bindings":[{"channel":"jawOpen","node":20,"target":"jawOpen"}]}],
  "ikChains":[{"id":"leftLeg","solver":"TWO_BONE","root":3,"mid":4,"end":5,"pole":[0,0,1]}]
}
```

**Animation manifest excerpt** (clip samplers omitted because chunk-addressed animation data must be supplied by actual exporter):

```json
{
  "asset":{"generator":"ADM example"},
  "library":{"id":"human@walking@wounded","title":"Wounded walk set",
    "description":"Locomotion clips for wounded human characters.","language":"en",
    "targetProfile":"humanoid.vrm1","binding":"SEMANTIC"},
  "clips":[{"id":"walk1","title":"Limp left","description":"Slow walk favoring right leg.",
    "language":"en","duration":1.6,"loop":"REPEAT","rootMotion":"IN_PLACE",
    "channels":[],"samplers":[],"tags":["limping","locomotion","wounded"]}],
  "bufferViews":[],"accessors":[]
}
```

The full identifier is `human@walking@wounded:walk1`. The application may show the text description for catalog search without loading animation keyframes. An empty `channels` array is a valid *metadata-only/no-op clip*, useful for testing the catalog; a real movement clip MUST contain data-bearing channels.

**Model instantiation:** a single `.adm` may have hundreds of nodes and many meshes. The `.adm_anim` library does not reference the model filename, uses the target profile, and may animate any model validating against that profile. Nothing in this example causes an NPC to move automatically; a host chooses when/where it evaluates the clip.


