## 20. IK definitions and runtime parameter contract

IK is standard **model metadata** plus an optional external runtime target input, not a stored scripted behavior. Top-level `ikChains` array contains:

```json
{ "id":"leftLeg", "solver":"TWO_BONE", "root":4, "mid":5, "end":6,
  "effectorOffset":[0,0,0], "pole":[0,0,1], "weight":1.0,
  "stretch":false, "targetSpace":"MODEL" }
```

Fields `id`, `solver`, `root`, `mid`, `end`, `pole` are required. Root/mid/end are unique joint node indices, with mid a descendant of root and end a descendant of mid; in 1.0 the chain MUST consist of **direct parent-child** links, so segment lengths are well-defined. Each root-to-mid and mid-to-effector rest distance MUST be greater than `1e-6` meters; all chain bones MUST have positive uniform scale, and their parent transforms MUST NOT introduce shear. `effectorOffset` defaults to `[0,0,0]` in end local coordinates; the solved end point is the offset transformed by the end node's model matrix, not necessarily the end node origin. `pole` is a unit vector in **model** space. `weight` is in [0,1] and defaults to 1. `stretch` MUST be false in v1. `targetSpace` MUST be `"MODEL"` in v1. A chain is defined in neutral pose; an arbitrary runtime target is an input `(position, optional orientation, optional poleOverride)` supplied in model space. A supplied `poleOverride` MUST be a finite nonzero model-space direction and is normalized before use. A host MUST NOT silently invent a target; if absent, the IK chain is inactive and the FK pose is unchanged.

`ADM-IK-1` standardizes TWO_BONE position-solving only. FABRIK, CCD, gaze constraints, angular joint limits, twist distribution, stretch and chains with more than two segments are **not part of ADM-IK-1**. The core `ikChains` schema has no joint-limit fields; such fields are invalid, not silently ignored. DCC constraints outside this exact subset MUST be reported as unsupported and MUST NOT be exported as ADM IK. Support requires a separately registered, versioned capability and MUST NOT alter ADM-IK-1 results.

### 20.1 Two-bone numerical solver

All vector calculations below are in **model space after animation, retarget and blend but before skinning**, and use f64. Let A be the root origin, B the mid origin, C the end-effector point (`end` node origin transformed by `effectorOffset`), and P the target; `l1=|B−A|`, `l2=|C−B|`, `d=|P−A|`. If either segment length is <=1e-6, the chain is invalid. The physically reachable endpoint interval is `[dmin,dmax]`, where `dmin=abs(l1-l2)` and `dmax=l1+l2`. Set `d_solved=clamp(d,dmin,dmax)`; status is `SOLVED` iff `dmin <= d <= dmax`, otherwise `CLAMPED`. There is no epsilon inset from the reachable interval.

For `d>1e-8`, set `u=(P−A)/d`; otherwise use `normalize(C−A)` if nonzero, else `normalize(B−A)`. Let Q be `poleOverride` when supplied, otherwise the chain's `pole`. Set `v=normalize(Q−u*dot(Q,u))`. If this projected vector has length `<1e-8`, choose the least-aligned model unit axis X, Y, Z (ties in that order), project it onto the plane perpendicular to u, and normalize. Normally set `a=(l1²−l2²+d_solved²)/(2*d_solved)`, `h=sqrt(max(0,l1²−a²))`, `B*=A+a*u+h*v`, and `C*=A+d_solved*u`.

**Zero-fold singularity rule:** if `d_solved <= 1e-8` (the equal-length, zero-distance case), set `B*=B` and `C*=A`. This preserves the neutral fold direction and avoids division by zero; `SOLVED`/`CLAMPED` status still follows the interval test above. A target outside the interval is clamped to the nearer endpoint by the clamp operation. If `weight=0`, return the input FK pose exactly. Report the final end-effector error, solved target and status.

### 20.2 Applying joint rotations without hidden twist

For root joint, find minimal quaternion `swingRoot = FromTo(B−A, B*−A)`; for mid joint after updating root transform, `swingMid = FromTo(C_afterRoot−B*, C*−B*)`. `FromTo(x,y)` is the unique shortest-arc rotation for nonantipodal directions. For antipodal (dot <=−1+1e-8), choose an axis orthogonal to x by selecting least-aligned of X,Y,Z and normalizing cross(x,axis), rotate π. Multiply world rotation on the **left**: `R_root_new=swingRoot×R_root_old`, `R_mid_new=swingMid×R_mid_afterRoot`. Convert back to local rotations via inverse parent world rotations. Apply IK chain weight by shortest-arc SLERP between pre-IK and solved local rotations for **both joints**. End bone's authored local rotation remains unchanged; any requested effector orientation is **not solved** in v1 and MUST be returned as `UNSUPPORTED_ORIENTATION` unless separately authored as FK.

The solver MUST report the final endpoint error, model-space solved target, and `SOLVED` or `CLAMPED` status. Different applications may add terrain queries, but those cannot change the declared solver algorithm. Evaluate chains in ascending lexical `id`; overlapping chain bone sets are invalid in ADM-IK-1, avoiding order-dependent conflict. The chain never changes model root/world entity transform.

**Important offset note:** for v1 the solver places the `end` joint origin, not an arbitrary offset effector. `effectorOffset` MUST equal `[0,0,0]` for the TWO_BONE profile; a nonzero value is reserved for a later IK profile. The field is present to permit future extension but MUST be validated now.


