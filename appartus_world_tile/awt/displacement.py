"""Bounded terrain material displacement and shared tile coordinates."""

from __future__ import annotations

import numpy as np


def world_tile_uv(uv, ix, iy):
    return np.asarray(uv, dtype=np.float32) + np.asarray([ix, -iy], dtype=np.float32)


def _subdivision_template(level: int) -> tuple[np.ndarray, np.ndarray]:
    steps = 1 << level
    points = []
    indices = {}
    for i in range(steps + 1):
        for j in range(steps + 1 - i):
            indices[i, j] = len(points)
            points.append((1.0 - (i + j) / steps, i / steps, j / steps))
    faces = []
    for i in range(steps):
        for j in range(steps - i):
            faces.append((indices[i, j], indices[i + 1, j], indices[i, j + 1]))
            if i + j < steps - 1:
                faces.append((indices[i + 1, j], indices[i + 1, j + 1], indices[i, j + 1]))
    return np.asarray(points, np.float64), np.asarray(faces, np.int64)


def _sample_repeat_linear(image: np.ndarray, uv: np.ndarray) -> np.ndarray:
    return _sample_level_zero(image, uv, "REPEAT", "REPEAT", "LINEAR")


def _sample_level_zero(image: np.ndarray, uv: np.ndarray, wrap_s: str, wrap_t: str,
                       filter_mode: str) -> np.ndarray:
    if image.ndim != 2 or not image.size:
        raise ValueError("Displacement texture must contain scalar samples")
    if uv.ndim != 2 or uv.shape[1] != 2 or not np.isfinite(uv).all():
        raise ValueError("Displacement texture coordinates must be finite 2D values")
    if wrap_s not in ("REPEAT", "CLAMP_TO_EDGE", "MIRRORED_REPEAT") or wrap_t not in (
            "REPEAT", "CLAMP_TO_EDGE", "MIRRORED_REPEAT"):
        raise ValueError("Unsupported displacement texture addressing mode")
    if filter_mode not in ("NEAREST", "LINEAR"):
        raise ValueError("Unsupported displacement texture filter")
    height, width = image.shape
    reduced = np.empty_like(uv, dtype=np.float64)
    for axis, wrap in enumerate((wrap_s, wrap_t)):
        if wrap == "CLAMP_TO_EDGE":
            reduced[:, axis] = np.clip(uv[:, axis], 0.0, 1.0)
        else:
            reduced[:, axis] = np.remainder(uv[:, axis], 2.0 if wrap == "MIRRORED_REPEAT" else 1.0)
    xy = reduced * (width, height) - 0.5
    def address(indices, size, mode):
        if mode == "CLAMP_TO_EDGE":
            return np.clip(indices, 0, size - 1)
        period = size * (2 if mode == "MIRRORED_REPEAT" else 1)
        indices = np.remainder(indices, period)
        return np.where(indices < size, indices, period - 1 - indices)

    if filter_mode == "NEAREST":
        nearest = np.floor(xy + 0.5).astype(np.int64)
        return image[address(nearest[:, 1], height, wrap_t), address(nearest[:, 0], width, wrap_s)]
    lower = np.floor(xy).astype(np.int64)
    frac = xy - lower
    x0, y0 = address(lower[:, 0], width, wrap_s), address(lower[:, 1], height, wrap_t)
    x1 = address(lower[:, 0] + 1, width, wrap_s)
    y1 = address(lower[:, 1] + 1, height, wrap_t)
    top = image[y0, x0] * (1 - frac[:, 0]) + image[y0, x1] * frac[:, 0]
    bottom = image[y1, x0] * (1 - frac[:, 0]) + image[y1, x1] * frac[:, 0]
    return top * (1 - frac[:, 1]) + bottom * frac[:, 1]


def _unit_vertex_normals(normals, point_count):
    corner_normals = np.array(normals, dtype=np.float64, copy=True)
    if corner_normals.shape != (point_count, 3) or not np.isfinite(corner_normals).all():
        raise ValueError("Displacement corner normals must contain finite 3D values")
    scales = np.max(np.abs(corner_normals), axis=1)
    if np.any(scales == 0):
        raise ValueError("Displacement corner normals must have finite non-zero length")
    scaled = corner_normals / scales[:, None]
    lengths = np.linalg.norm(scaled, axis=1)
    if np.any(scales <= 1e-12 / lengths):
        raise ValueError("Displacement corner normals must have finite non-zero length")
    return scaled / lengths[:, None]


def displace_mesh(points, faces, uv, weights, settings, samples, triangle_budget, *, displacement_uv=None):
    """Displace a primitive using raw channel samples without mutating its base mesh or weights."""
    return _displace_mesh(points, faces, uv, weights, settings, samples, triangle_budget,
                          displacement_uv=displacement_uv)


def displace_interpolated_mesh(points, faces, uv, weights, normals, settings, samples, triangle_budget,
                               *, displacement_uv=None, wrap_s="REPEAT", wrap_t="REPEAT",
                               filter_mode="LINEAR"):
    """Evaluate the experimental interpolated-normal direction, not the v1 contract."""
    return _displace_mesh(points, faces, uv, weights, settings, samples, triangle_budget,
                          displacement_uv=displacement_uv, normals=normals,
                          sampler=(wrap_s, wrap_t, filter_mode))


def _displace_mesh(points, faces, uv, weights, settings, samples, triangle_budget, *,
                   displacement_uv=None, normals=None, sampler=("REPEAT", "REPEAT", "LINEAR")):
    settings.validate_settings()
    if not settings.enabled or settings.geometry_state != "BASE":
        raise ValueError("Enabled base geometry is required for displacement")
    points = np.asarray(points, dtype=np.float64)
    faces = np.asarray(faces)
    uv = np.asarray(uv, dtype=np.float64)
    weights = np.asarray(weights, dtype=np.float64)
    if points.ndim != 2 or points.shape[1] != 3 or not np.isfinite(points).all():
        raise ValueError("Displacement base positions must be finite 3D values")
    if (faces.ndim != 2 or faces.shape[1] != 3 or not np.issubdtype(faces.dtype, np.integer)
            or np.any(faces < 0) or np.any(faces >= len(points))):
        raise ValueError("Displacement faces must contain valid triangle indices")
    if uv.shape != (len(points), 2) or not np.isfinite(uv).all():
        raise ValueError("Displacement texture coordinates must be finite 2D values")
    if weights.ndim != 2 or len(weights) != len(points) or not np.isfinite(weights).all():
        raise ValueError("Displacement vertex weights must contain finite values")
    source_uv = uv if displacement_uv is None else np.asarray(displacement_uv, dtype=np.float64)
    if source_uv.shape != (len(points), 2) or not np.isfinite(source_uv).all():
        raise ValueError("Displacement texture coordinates must be finite 2D values")
    generated = len(faces) * 4 ** settings.subdivision_level
    if generated > min(1_000_000, triangle_budget):
        raise ValueError(f"Displacement would produce {generated:,} triangles, above the "
                         f"{min(1_000_000, triangle_budget):,}-triangle preview budget")
    if not len(faces):
        raise ValueError("Cannot displace an empty primitive")
    if (samples.ndim != 2 or not samples.size or not np.isfinite(samples).all()
            or np.any(samples < 0) or np.any(samples > 1)):
        raise ValueError("Displacement texture must contain finite scalar samples in [0,1]")
    barycentric, template_faces = _subdivision_template(settings.subdivision_level)
    base = points[faces]
    with np.errstate(over="ignore", invalid="ignore"):
        direction = np.cross(base[:, 1] - base[:, 0], base[:, 2] - base[:, 0])
        lengths = np.linalg.norm(direction, axis=1)
    if not np.isfinite(lengths).all() or np.any(lengths <= 1e-12):
        raise ValueError("Cannot displace a degenerate or non-finite base triangle")
    if normals is None:
        direction = direction[:, None, :] / lengths[:, None, None]
    else:
        corner_normals = _unit_vertex_normals(normals, len(points))
        direction = np.einsum("ij,fjk->fik", barycentric, corner_normals[faces])
        normal_lengths = np.linalg.norm(direction, axis=2)
        if not np.isfinite(normal_lengths).all() or np.any(normal_lengths <= 1e-12):
            raise ValueError("Interpolated displacement normal must have finite non-zero length")
        direction /= normal_lengths[:, :, None]
    positions = np.einsum("ij,fjk->fik", barycentric, base)
    texcoords = np.einsum("ij,fjk->fik", barycentric, uv[faces])
    displacement_coords = np.einsum("ij,fjk->fik", barycentric, source_uv[faces])
    layer_weights = np.einsum("ij,fjk->fik", barycentric, weights[faces])
    values = _sample_level_zero(samples, displacement_coords.reshape(-1, 2), *sampler).reshape(
        positions.shape[:2])
    if settings.invert:
        values = 1.0 - values
    distance = np.clip((values - settings.reference_height) * settings.scale_meters,
                       -settings.max_displacement_meters, settings.max_displacement_meters)
    original_positions = positions.copy()
    positions += direction * distance[:, :, None]
    vertex_count = len(barycentric)
    subdivided_faces = (template_faces[None, :, :] +
                        np.arange(len(faces), dtype=np.int64)[:, None, None] * vertex_count)
    position_dtype = np.float64 if normals is not None else np.float32
    with np.errstate(over="ignore", invalid="ignore"):
        output = (positions.reshape(-1, 3).astype(position_dtype), subdivided_faces.reshape(-1, 3),
                  texcoords.reshape(-1, 2).astype(np.float32),
                  layer_weights.reshape(-1, weights.shape[1]).astype(np.float32),
                  original_positions.reshape(-1, 3).astype(position_dtype),
                  displacement_coords.reshape(-1, 2).astype(position_dtype))
    if not all(np.isfinite(array).all() for array in output):
        raise ValueError("Displacement output contains non-finite values")
    return output


def verify_tile_boundaries(tiles):
    """Reject adjacent selected tiles unless all subdivided boundary vertices match."""
    for (ix, iy), parts in tiles.items():
        for dx, dy in ((1, 0), (0, 1)):
            other = tiles.get((ix + dx, iy + dy))
            if other is None:
                continue
            axis = 0 if dx else 1
            first = np.concatenate(parts)
            second = np.concatenate(other)
            edge = np.max(first[:, axis])
            if edge != np.min(second[:, axis]):
                raise ValueError("Displacement tile boundaries do not have matching positions")
            first = np.unique(first[first[:, axis] == edge], axis=0)
            second = np.unique(second[second[:, axis] == edge], axis=0)
            if first.shape != second.shape or not np.array_equal(first, second):
                raise ValueError("Displacement tile boundaries have mismatched vertices, UVs, or offsets")


def verify_internal_continuity(parts):
    """Reject differing displaced positions at the same base vertex within a tile."""
    records = np.concatenate(parts)
    if len(records) < 2:
        return
    order = np.lexsort((records[:, 2], records[:, 1], records[:, 0]))
    base = records[order, :3]
    displaced = records[order, 5:8]
    starts = np.r_[0, np.flatnonzero(np.any(base[1:] != base[:-1], axis=1)) + 1]
    if np.any(np.maximum.reduceat(displaced, starts, axis=0)
              - np.minimum.reduceat(displaced, starts, axis=0) > 1e-6):
        raise ValueError("Material displacement separates adjacent base triangles within a tile; "
                         "the geometric-normal contract cannot preserve this surface")


def verify_terrain_topology(points, faces, size_m):
    """Reject internal open edges and non-manifold edges in a rectangular terrain tile."""
    points = np.asarray(points, dtype=np.float32)
    faces = np.asarray(faces, dtype=np.int64)
    if not len(faces):
        raise ValueError("Material displacement cannot check an empty terrain mesh")
    if not np.isfinite(points).all() or np.any(faces < 0) or np.any(faces >= len(points)):
        raise ValueError("Material displacement terrain has invalid positions or face indices")
    vertices, vertex_ids = np.unique(points, axis=0, return_inverse=True)
    mapped = vertex_ids[faces]
    if np.any((mapped[:, 0] == mapped[:, 1]) | (mapped[:, 1] == mapped[:, 2])
              | (mapped[:, 2] == mapped[:, 0])):
        raise ValueError("Material displacement cannot use a degenerate base triangle")
    triangles = points[faces].astype(np.float64)
    if np.any(np.linalg.norm(np.cross(triangles[:, 1] - triangles[:, 0],
                                      triangles[:, 2] - triangles[:, 0]), axis=1) <= 1e-12):
        raise ValueError("Material displacement cannot use a degenerate base triangle")
    edges = np.concatenate((mapped[:, (0, 1)], mapped[:, (1, 2)], mapped[:, (2, 0)]))
    edges.sort(axis=1)
    unique_edges, counts = np.unique(edges, axis=0, return_counts=True)
    if np.any(counts > 2):
        raise ValueError("Material displacement cannot use a non-manifold terrain edge")
    open_edges = vertices[unique_edges[counts == 1]]
    if not len(open_edges):
        return
    half_x, half_z = float(size_m[0]) / 2.0, float(size_m[1]) / 2.0
    boundary = np.zeros(len(open_edges), dtype=bool)
    for axis, coordinate in ((0, -half_x), (0, half_x), (2, -half_z), (2, half_z)):
        boundary |= np.all(open_edges[:, :, axis] == np.float32(coordinate), axis=1)
    if not np.all(boundary):
        raise ValueError("Material displacement terrain has an internal open edge or T-junction; "
                         "rebuild a conforming tile mesh")


def verify_displaced_internal_edges(points, faces, uv, settings, samples, sample_error=0.0,
                                    check_cancelled=None, *, unknown_runtime_mips=False,
                                    normals=None, sampler=("REPEAT", "REPEAT", "LINEAR")):
    """Compare both sides of each shared subdivided edge using bounded batches."""
    points = np.asarray(points, dtype=np.float64)
    faces = np.asarray(faces)
    uv = np.asarray(uv, dtype=np.float64)
    if points.ndim != 2 or points.shape[1] != 3 or not np.isfinite(points).all():
        raise ValueError("Displacement base positions must contain finite 3D values")
    if (faces.ndim != 2 or faces.shape[1] != 3 or not len(faces)
            or not np.issubdtype(faces.dtype, np.integer)
            or np.any(faces < 0) or np.any(faces >= len(points))):
        raise ValueError("Displacement faces must contain valid triangle indices")
    if uv.shape != (len(points), 2) or not np.isfinite(uv).all():
        raise ValueError("Displacement texture coordinates must be finite 2D values")
    if (samples.ndim != 2 or not samples.size or not np.isfinite(samples).all()
            or np.any(samples < 0) or np.any(samples > 1)):
        raise ValueError("Displacement texture must contain finite scalar samples in [0,1]")
    if (isinstance(sample_error, (bool, np.bool_))
            or not isinstance(sample_error, (int, float, np.integer, np.floating))
            or not np.isfinite(sample_error) or not 0 <= sample_error <= 1):
        raise ValueError("Displacement sample uncertainty must be finite and in [0,1]")
    triangles = points[faces]
    with np.errstate(over="ignore", invalid="ignore"):
        geometric_normals = np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])
        lengths = np.linalg.norm(geometric_normals, axis=1)
    if not np.isfinite(lengths).all() or np.any(lengths <= 1e-12):
        raise ValueError("Cannot displace a degenerate or non-finite base triangle")
    geometric_normals /= lengths[:, None]
    vertex_normals = _unit_vertex_normals(normals, len(points)) if normals is not None else None
    if vertex_normals is not None:
        settings.validate_settings()
        barycentric, _ = _subdivision_template(settings.subdivision_level)
        batch_size = max(1, 8192 // len(barycentric))
        for offset in range(0, len(faces), batch_size):
            if check_cancelled is not None:
                check_cancelled()
            direction = np.einsum("ij,fjk->fik", barycentric,
                                  vertex_normals[faces[offset:offset + batch_size]])
            lengths = np.linalg.norm(direction, axis=2)
            if not np.isfinite(lengths).all() or np.any(lengths <= 1e-12):
                raise ValueError("Interpolated displacement normal must have finite non-zero length")
    _, vertex_ids = np.unique(points, axis=0, return_inverse=True)
    original_edges = np.concatenate((faces[:, (0, 1)], faces[:, (1, 2)], faces[:, (2, 0)]))
    edge_faces = np.tile(np.arange(len(faces)), 3)
    edges = vertex_ids[original_edges]
    reverse = edges[:, 0] > edges[:, 1]
    edges[reverse] = edges[reverse, ::-1]
    original_edges[reverse] = original_edges[reverse, ::-1]
    order = np.lexsort((edges[:, 1], edges[:, 0]))
    edges, original_edges, edge_faces = edges[order], original_edges[order], edge_faces[order]
    _, starts, counts = np.unique(edges, axis=0, return_index=True, return_counts=True)
    if np.any(counts > 2):
        raise ValueError("Material displacement cannot use a non-manifold terrain edge")
    shared = starts[counts == 2]
    if not len(shared):
        return
    steps = 1 << settings.subdivision_level
    fraction = np.arange(steps + 1, dtype=np.float64)[None, :, None] / steps
    batch_size = max(1, 8192 // (steps + 1))
    for offset in range(0, len(shared), batch_size):
        if check_cancelled is not None:
            check_cancelled()
        first = shared[offset:offset + batch_size]
        second = first + 1
        edge_uv = uv[original_edges[np.stack((first, second), axis=1)]]
        coordinates = edge_uv[:, :, 0, None, :] * (1.0 - fraction) + edge_uv[:, :, 1, None, :] * fraction
        if unknown_runtime_mips:
            lower = np.zeros((len(first), 2, steps + 1), dtype=np.float64)
            upper = np.ones_like(lower)
        else:
            heights = _sample_level_zero(samples, coordinates.reshape(-1, 2), *sampler).reshape(
                len(first), 2, steps + 1)
            lower = np.clip(heights - sample_error, 0.0, 1.0)
            upper = np.clip(heights + sample_error, 0.0, 1.0)
        if settings.invert:
            lower, upper = 1.0 - upper, 1.0 - lower
        lower = np.clip((lower - settings.reference_height) * settings.scale_meters,
                        -settings.max_displacement_meters, settings.max_displacement_meters)
        upper = np.clip((upper - settings.reference_height) * settings.scale_meters,
                        -settings.max_displacement_meters, settings.max_displacement_meters)
        if vertex_normals is None:
            n0 = geometric_normals[edge_faces[first]][:, None, :]
            n1 = geometric_normals[edge_faces[second]][:, None, :]
        else:
            edge_normals = vertex_normals[original_edges[np.stack((first, second), axis=1)]]
            directions = (edge_normals[:, :, 0, None, :] * (1.0 - fraction)
                          + edge_normals[:, :, 1, None, :] * fraction)
            direction_lengths = np.linalg.norm(directions, axis=3)
            if not np.isfinite(direction_lengths).all() or np.any(direction_lengths <= 1e-12):
                raise ValueError("Interpolated displacement normal must have finite non-zero length")
            directions /= direction_lengths[:, :, :, None]
            n0, n1 = directions[:, 0], directions[:, 1]
        same_uv = np.all(edge_uv[:, 0] == edge_uv[:, 1], axis=(1, 2))[:, None, None]
        gap = np.zeros((len(first), steps + 1, 3), dtype=np.float64)
        for a in (lower[:, 0], upper[:, 0]):
            for b in (lower[:, 1], upper[:, 1]):
                difference = np.abs(n0 * a[..., None] - n1 * b[..., None])
                correlated = np.abs((n0 - n1) * a[..., None])
                gap = np.maximum(gap, np.where(same_uv, correlated, difference))
        if np.any(gap > 1e-6):
            cause = ("including possible runtime-generated mip samples" if unknown_runtime_mips
                     else "including texture decoding uncertainty")
            raise ValueError(f"Material displacement separates adjacent base triangles at an internal edge ({cause})")
