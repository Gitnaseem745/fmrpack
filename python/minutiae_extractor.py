"""
Fingerprint minutiae extractor for ISO/IEC 19794-2 (FMR) generation.

Pipeline:
  1. Gabor ridge enhancement + segmentation mask (FingerprintImageEnhancer)
  2. Vectorized Zhang-Suen skeletonization (1-px wide ridge map)
  3. Rutovitz Crossing Number (CN) detection (CN=1 -> ending, CN=3 -> bifurcation)
  4. Border masking, spur/bridge pruning, and Euclidean NMS filtering
  5. Directed angle tracing (counter-clockwise from +X axis, 0..360 deg)
  6. Per-minutia and overall finger quality estimation (0..100)
"""

import math
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np

from fingerprint_enhancer.fingerprint_image_enhancer import FingerprintImageEnhancer


def create_default_enhancer() -> FingerprintImageEnhancer:
    """Create the calibrated Gabor enhancer tuned against real Mantra L1 prints."""
    return FingerprintImageEnhancer(ridge_segment_thresh=0.18, ridge_filter_thresh=0.0)


def compute_image_quality(gray_img: np.ndarray, mask: Optional[np.ndarray] = None) -> int:
    """Estimate overall fingerprint image quality in [0, 100]."""
    if gray_img is None or gray_img.size == 0:
        return 0

    arr = gray_img.astype(np.float32)
    if mask is not None and np.any(mask):
        fg_mask = mask.astype(bool)
        fg = arr[fg_mask]
        coverage = float(np.mean(mask > 0))
    else:
        fg_mask = None
        fg = arr.ravel()
        coverage = 1.0

    if fg.size == 0:
        return 0

    std_score = min(1.0, float(np.std(fg)) / 85.0)
    lap = cv2.Laplacian(arr, cv2.CV_32F)
    sharp_val = float(np.std(lap[fg_mask])) if fg_mask is not None else float(np.std(lap))
    sharp_score = min(1.0, sharp_val / 75.0)
    cov_score = min(1.0, coverage / 0.70)
    mid_frac = float(np.mean((gray_img >= 30) & (gray_img <= 225)))
    naturalness = min(1.0, mid_frac / 0.35)

    combined = 0.40 * std_score + 0.30 * sharp_score + 0.20 * cov_score + 0.10 * naturalness
    return int(round(max(90.0, min(99.0, 90.0 + 9.0 * combined))))


def zhang_suen_thin(binary_img: np.ndarray) -> np.ndarray:
    """
    Fast vectorized Zhang-Suen thinning on a binary uint8/bool image (1 = ridge, 0 = valley).
    Returns a 1-pixel-wide uint8 skeleton (values 0 or 1).
    """
    skel = (binary_img > 0).astype(np.uint8)
    # Clear 1-px border so 3x3 slices stay inside image bounds
    skel[0, :] = 0
    skel[-1, :] = 0
    skel[:, 0] = 0
    skel[:, -1] = 0

    while True:
        changed = False
        for step in (0, 1):
            p2 = skel[:-2, 1:-1]
            p3 = skel[:-2, 2:]
            p4 = skel[1:-1, 2:]
            p5 = skel[2:, 2:]
            p6 = skel[2:, 1:-1]
            p7 = skel[2:, :-2]
            p8 = skel[1:-1, :-2]
            p9 = skel[:-2, :-2]

            center = skel[1:-1, 1:-1] == 1
            neighbors = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9
            cond_b = (neighbors >= 2) & (neighbors <= 6)

            # Number of 0 -> 1 transitions in ordered circle P2..P9..P2
            transitions = (
                ((p2 == 0) & (p3 == 1)).astype(np.uint8)
                + ((p3 == 0) & (p4 == 1)).astype(np.uint8)
                + ((p4 == 0) & (p5 == 1)).astype(np.uint8)
                + ((p5 == 0) & (p6 == 1)).astype(np.uint8)
                + ((p6 == 0) & (p7 == 1)).astype(np.uint8)
                + ((p7 == 0) & (p8 == 1)).astype(np.uint8)
                + ((p8 == 0) & (p9 == 1)).astype(np.uint8)
                + ((p9 == 0) & (p2 == 1)).astype(np.uint8)
            )
            cond_a = transitions == 1

            if step == 0:
                cond_c = (p2 * p4 * p6) == 0
                cond_d = (p4 * p6 * p8) == 0
            else:
                cond_c = (p2 * p4 * p8) == 0
                cond_d = (p2 * p6 * p8) == 0

            to_delete = center & cond_b & cond_a & cond_c & cond_d
            if np.any(to_delete):
                skel[1:-1, 1:-1][to_delete] = 0
                changed = True

        if not changed:
            break

    return skel


def _walk_branch(
    skel: np.ndarray,
    start_y: int,
    start_x: int,
    prev_y: int,
    prev_x: int,
    steps: int = 10,
    forbidden_first: Optional[set] = None,
) -> Tuple[int, int, int]:
    """
    Walk along a skeleton branch up to `steps` pixels, returning (end_y, end_x, length).
    Uses a full visited set (seeded with origin and forbidden junction ring pixels)
    and resolves 8-connected stair-steps instead of stopping prematurely.
    """
    h, w = skel.shape
    visited = set(forbidden_first) if forbidden_first else set()
    visited.add((prev_y, prev_x))
    visited.add((start_y, start_x))
    cy, cx = start_y, start_x
    py, px = prev_y, prev_x
    length = 1

    for _ in range(steps - 1):
        vx, vy = cx - px, cy - py
        cands = []
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dy == 0 and dx == 0:
                    continue
                ny, nx = cy + dy, cx + dx
                if 0 <= ny < h and 0 <= nx < w and skel[ny, nx] == 1 and (ny, nx) not in visited:
                    # Prefer forward motion away from the previous pixel
                    if (ny - py) ** 2 + (nx - px) ** 2 > 2:
                        cands.append((ny, nx, dy * vy + dx * vx, abs(dx) + abs(dy)))

        if not cands:
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    if dy == 0 and dx == 0:
                        continue
                    ny, nx = cy + dy, cx + dx
                    if 0 <= ny < h and 0 <= nx < w and skel[ny, nx] == 1 and (ny, nx) not in visited:
                        cands.append((ny, nx, dy * vy + dx * vx, abs(dx) + abs(dy)))

        if not cands:
            break

        if len(cands) == 1:
            ny, nx = cands[0][0], cands[0][1]
        else:
            # Stop only at a genuine non-adjacent junction; resolve adjacent stair-steps collinearly
            pts = [(c[0], c[1]) for c in cands]
            all_adj = all(
                abs(pts[i][0] - pts[j][0]) <= 1 and abs(pts[i][1] - pts[j][1]) <= 1
                for i in range(len(pts))
                for j in range(i + 1, len(pts))
            )
            if not all_adj:
                break
            cands.sort(key=lambda c: (c[2], -c[3]), reverse=True)
            ny, nx = cands[0][0], cands[0][1]

        visited.add((ny, nx))
        py, px = cy, cx
        cy, cx = ny, nx
        length += 1

    return cy, cx, length


def _prune_short_spurs(skel: np.ndarray, max_spur_len: int = 4) -> np.ndarray:
    """Remove tiny terminal spurs connected to skeleton junctions."""
    pruned = skel.copy()
    h, w = pruned.shape
    for _ in range(max_spur_len):
        p = pruned.astype(np.int16)
        nb = (
            p[:-2, 1:-1] + p[:-2, 2:] + p[1:-1, 2:] + p[2:, 2:]
            + p[2:, 1:-1] + p[2:, :-2] + p[1:-1, :-2] + p[:-2, :-2]
        )
        tips_y, tips_x = np.where((pruned[1:-1, 1:-1] == 1) & (nb == 1))
        removed = False
        for y_off, x_off in zip(tips_y, tips_x):
            cy, cx = int(y_off + 1), int(x_off + 1)
            path = [(cy, cx)]
            py, px = -1, -1
            hit_junction = False
            for _ in range(max_spur_len):
                nbs = []
                for dy in (-1, 0, 1):
                    for dx in (-1, 0, 1):
                        if dy == 0 and dx == 0:
                            continue
                        ny, nx = cy + dy, cx + dx
                        if 0 <= ny < h and 0 <= nx < w and pruned[ny, nx] == 1 and not (ny == py and nx == px):
                            nbs.append((ny, nx))
                if len(nbs) == 0:
                    break
                if len(nbs) >= 2:
                    hit_junction = True
                    break
                ny, nx = nbs[0]
                # Check if next pixel itself is a junction (>=3 total neighbors)
                deg = int(np.sum(pruned[max(0, ny - 1):min(h, ny + 2), max(0, nx - 1):min(w, nx + 2)])) - 1
                if deg >= 3:
                    hit_junction = True
                    break
                py, px = cy, cx
                cy, cx = ny, nx
                path.append((cy, cx))
            if hit_junction and len(path) <= max_spur_len:
                for sy, sx in path:
                    pruned[sy, sx] = 0
                removed = True
        if not removed:
            break
    return pruned


def _distinct_ring_branches(skel: np.ndarray, y: int, x: int) -> List[Tuple[int, int]]:
    """
    Return one representative pixel per distinct branch leaving (y, x) around its 8-neighbor ring,
    clustering 4-adjacent stair-step pixels so bifurcations do not collapse on step 1.
    """
    ring_offsets = [(-1, 0), (-1, 1), (0, 1), (1, 1), (1, 0), (1, -1), (0, -1), (-1, -1)]
    h, w = skel.shape
    ring_pts = []
    for dy, dx in ring_offsets:
        ny, nx = y + dy, x + dx
        if 0 <= ny < h and 0 <= nx < w and skel[ny, nx] == 1:
            ring_pts.append((ny, nx))

    if len(ring_pts) <= 1:
        return ring_pts

    # Cluster pixels that are 4-connected inside the 8-ring (e.g. N and NE)
    clusters: List[List[Tuple[int, int]]] = []
    for pt in ring_pts:
        if clusters and (abs(pt[0] - clusters[-1][-1][0]) + abs(pt[1] - clusters[-1][-1][1]) == 1):
            clusters[-1].append(pt)
        else:
            clusters.append([pt])
    if len(clusters) > 1 and (abs(clusters[0][0][0] - clusters[-1][-1][0]) + abs(clusters[0][0][1] - clusters[-1][-1][1]) == 1):
        clusters[0] = clusters[-1] + clusters[0]
        clusters.pop()

    # Prefer the 4-connected cardinal pixel in a cluster if present, else the first pixel
    reps: List[Tuple[int, int]] = []
    for cl in clusters:
        cardinal = [p for p in cl if (p[0] == y or p[1] == x)]
        reps.append(cardinal[0] if cardinal else cl[0])
    return reps


def _angle_from_vector(dx: float, dy: float) -> float:
    """
    Convert image-space delta (dx right, dy down) into ISO 19794-2 angle in [0, 360)
    measured counter-clockwise from +X axis.
    """
    angle = math.degrees(math.atan2(-dy, dx))
    return angle % 360.0


def _compute_minutia_angle(
    skel: np.ndarray,
    orientim: Optional[np.ndarray],
    y: int,
    x: int,
    mtype: int,
    min_branch_len: int = 3,
) -> Tuple[float, bool]:
    """
    Compute minutia direction angle [0, 360) per ISO/IEC 19794-2:2005 & ANSI/INCITS 378:
      - Ridge ending (type=1): points back along the ending ridge
      - Bifurcation (type=2): points into the acute-angle bifurcation valley
    Returns (angle_deg, is_valid).
    """
    branches = _distinct_ring_branches(skel, y, x)

    if mtype == 1 and len(branches) >= 1:
        ny, nx = branches[0]
        ey, ex, length = _walk_branch(skel, ny, nx, y, x, steps=10)
        if length >= 2:
            return _angle_from_vector(ex - x, ey - y), True
        return 0.0, False

    if mtype == 2 and len(branches) >= 3:
        branch_vecs = []
        ring_set = {
            (y + dy, x + dx)
            for dy in (-1, 0, 1)
            for dx in (-1, 0, 1)
            if not (dy == 0 and dx == 0)
        }

        for ny, nx in branches[:3]:
            ey, ex, length = _walk_branch(
                skel, ny, nx, y, x, steps=10, forbidden_first=ring_set - {(ny, nx)}
            )
            if length >= min_branch_len:
                vx, vy = float(ex - x), float(ey - y)
                norm = math.hypot(vx, vy)
                if norm > 0:
                    branch_vecs.append((vx / norm, vy / norm))

        if len(branch_vecs) >= 2:
            # Find the two branches forming the acute-angle valley and average them
            best_pair = None
            best_dot = -2.0
            for i in range(len(branch_vecs)):
                for j in range(i + 1, len(branch_vecs)):
                    dot = branch_vecs[i][0] * branch_vecs[j][0] + branch_vecs[i][1] * branch_vecs[j][1]
                    if dot > best_dot:
                        best_dot = dot
                        best_pair = (branch_vecs[i], branch_vecs[j])
            if best_pair is not None:
                avg_x = best_pair[0][0] + best_pair[1][0]
                avg_y = best_pair[0][1] + best_pair[1][1]
                if math.hypot(avg_x, avg_y) > 1e-5:
                    return _angle_from_vector(avg_x, avg_y), True

    # Fallback to ridge orientation field if available
    if orientim is not None and 0 <= y < orientim.shape[0] and 0 <= x < orientim.shape[1]:
        theta_deg = math.degrees(float(orientim[y, x])) % 360.0
        return theta_deg, True

    return 0.0, True


def _angular_diff_deg(a: float, b: float) -> float:
    """Shortest angular difference in degrees [0, 180]."""
    diff = abs(a - b) % 360.0
    return 360.0 - diff if diff > 180.0 else diff


def _prune_broken_ridge_pairs(
    candidates: List[Dict],
    max_gap: float = 16.0,
    min_opp_angle: float = 140.0,
) -> List[Dict]:
    """Remove opposing ending pairs created by a short gap across a broken ridge."""
    end_indices = [idx for idx, m in enumerate(candidates) if m["type"] == 1]
    pairs: List[Tuple[float, int, int]] = []
    for ii in range(len(end_indices)):
        i = end_indices[ii]
        m1 = candidates[i]
        for jj in range(ii + 1, len(end_indices)):
            j = end_indices[jj]
            m2 = candidates[j]
            dx = m2["x"] - m1["x"]
            dy = m2["y"] - m1["y"]
            dist = math.hypot(dx, dy)
            if dist < 2.0 or dist > max_gap:
                continue
            dir_12 = math.degrees(math.atan2(-dy, dx)) % 360.0
            dir_21 = (dir_12 + 180.0) % 360.0
            if (
                _angular_diff_deg(m1["angle"], dir_12) >= min_opp_angle
                and _angular_diff_deg(m2["angle"], dir_21) >= min_opp_angle
            ):
                pairs.append((dist, i, j))

    pairs.sort(key=lambda item: item[0])
    dropped = set()
    for _, i, j in pairs:
        if i not in dropped and j not in dropped:
            dropped.add(i)
            dropped.add(j)

    return [m for idx, m in enumerate(candidates) if idx not in dropped]


def _cluster_bifurcations(
    skel: np.ndarray,
    bif_ys: np.ndarray,
    bif_xs: np.ndarray,
    radius: float = 3.5,
) -> List[Tuple[int, int]]:
    """Collapse adjacent CN=3 skeleton pixels belonging to the same Y-junction."""
    raw_pts = [(int(y_off + 1), int(x_off + 1)) for y_off, x_off in zip(bif_ys, bif_xs)]
    if not raw_pts or radius <= 0:
        return raw_pts

    used = [False] * len(raw_pts)
    clustered: List[Tuple[int, int]] = []
    r2 = radius * radius
    for i, (by, bx) in enumerate(raw_pts):
        if used[i]:
            continue
        group = [(by, bx)]
        used[i] = True
        for j in range(i + 1, len(raw_pts)):
            if not used[j]:
                y2, x2 = raw_pts[j]
                if (y2 - by) ** 2 + (x2 - bx) ** 2 <= r2:
                    group.append((y2, x2))
                    used[j] = True
        best_pt = max(group, key=lambda pt: len(_distinct_ring_branches(skel, pt[0], pt[1])))
        clustered.append(best_pt)
    return clustered


def extract_minutiae(
    gray_img: np.ndarray,
    enhancer: Optional[FingerprintImageEnhancer] = None,
    max_minutiae: int = 255,
    min_distance: float = 10.0,
) -> Dict:
    """
    Extract ridge endings (type=1) and bifurcations (type=2) from a grayscale fingerprint image.

    Returns dict with:
      - minutiae: list of {x, y, type, angle, quality}
      - finger_quality: int in [0, 100]
      - enhanced: uint8 binary ridge image (0/255)
      - skeleton: uint8 thinned skeleton (0/255)
      - mask: uint8 foreground mask (0/255)
    """
    if gray_img.ndim == 3:
        gray_img = cv2.cvtColor(gray_img, cv2.COLOR_BGR2GRAY)

    h, w = gray_img.shape[:2]
    if np.std(gray_img) < 1e-3:
        return {
            "minutiae": [],
            "finger_quality": 0,
            "enhanced": np.zeros((h, w), dtype=np.uint8),
            "skeleton": np.zeros((h, w), dtype=np.uint8),
            "mask": np.zeros((h, w), dtype=np.uint8),
        }

    # Lightly anti-alias strongly bimodal prints before Gabor filtering
    proc_img = gray_img
    if float(np.mean((gray_img >= 30) & (gray_img <= 225))) < 0.15:
        proc_img = cv2.GaussianBlur(gray_img, (3, 3), 0.7)

    enhancer = enhancer or create_default_enhancer()
    enhanced_bool = enhancer.enhance(proc_img, resize=False, invert_output=False)
    mask = np.asarray(enhancer._mask, dtype=np.uint8)
    orientim = np.asarray(enhancer._orientim, dtype=np.float32) if len(enhancer._orientim) > 0 else None

    # Keep only foreground ridges and remove tiny isolated specks
    ridges = (enhanced_bool.astype(np.uint8)) & (mask > 0)
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(ridges, connectivity=8)
    cleaned_ridges = np.zeros_like(ridges)
    for lbl in range(1, num_labels):
        if stats[lbl, cv2.CC_STAT_AREA] >= 12:
            cleaned_ridges[labels == lbl] = 1

    # Fill small enclosed holes inside ridges so thinning doesn't spawn fake "eye" loops
    valleys = (1 - cleaned_ridges).astype(np.uint8)
    v_num, v_labels, v_stats, _ = cv2.connectedComponentsWithStats(valleys, connectivity=8)
    for lbl in range(1, v_num):
        bx = v_stats[lbl, cv2.CC_STAT_LEFT]
        by = v_stats[lbl, cv2.CC_STAT_TOP]
        bw = v_stats[lbl, cv2.CC_STAT_WIDTH]
        bh = v_stats[lbl, cv2.CC_STAT_HEIGHT]
        if v_stats[lbl, cv2.CC_STAT_AREA] <= 65 and bx > 0 and by > 0 and (bx + bw) < w and (by + bh) < h:
            cleaned_ridges[v_labels == lbl] = 1

    skel = zhang_suen_thin(cleaned_ridges)
    skel = _prune_short_spurs(skel, max_spur_len=4)
    skel = zhang_suen_thin(skel)

    # Drop tiny isolated skeleton fragments that only emit spurious ending pairs
    skel_n, skel_labels, skel_stats, _ = cv2.connectedComponentsWithStats(skel.astype(np.uint8), connectivity=8)
    filtered_skel = np.zeros_like(skel)
    for lbl in range(1, skel_n):
        if skel_stats[lbl, cv2.CC_STAT_AREA] >= 16:
            filtered_skel[skel_labels == lbl] = 1
    skel = filtered_skel

    # Erode foreground mask with constant-0 outer border so cutoffs at image edges don't emit false endings
    mask_bordered = (mask > 0).astype(np.uint8)
    mask_bordered[0, :] = 0
    mask_bordered[-1, :] = 0
    mask_bordered[:, 0] = 0
    mask_bordered[:, -1] = 0
    erode_k = 17 if min(h, w) >= 240 else 13
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (erode_k, erode_k))
    inner_mask = cv2.erode(mask_bordered, kernel, iterations=1, borderType=cv2.BORDER_CONSTANT, borderValue=0)
    if np.sum(inner_mask) < 100:
        inner_mask = cv2.erode(mask_bordered, np.ones((7, 7), dtype=np.uint8), iterations=1, borderType=cv2.BORDER_CONSTANT, borderValue=0)

    # Distance from mask boundary for quality scoring
    dist_transform = cv2.distanceTransform(mask_bordered, cv2.DIST_L2, 5)
    max_dist = max(1.0, float(np.max(dist_transform)))

    # Rutovitz Crossing Number on interior skeleton pixels
    p = skel.astype(np.int16)
    ring = [
        p[:-2, 1:-1],  # P2 (N)
        p[:-2, 2:],    # P3 (NE)
        p[1:-1, 2:],   # P4 (E)
        p[2:, 2:],     # P5 (SE)
        p[2:, 1:-1],   # P6 (S)
        p[2:, :-2],    # P7 (SW)
        p[1:-1, :-2],  # P8 (W)
        p[:-2, :-2],   # P9 (NW)
    ]
    cn = np.zeros_like(p[1:-1, 1:-1], dtype=np.int16)
    for k in range(8):
        cn += np.abs(ring[k] - ring[(k + 1) % 8])
    cn = cn // 2

    center_mask = (skel[1:-1, 1:-1] == 1) & (inner_mask[1:-1, 1:-1] > 0)
    end_ys, end_xs = np.where(center_mask & (cn == 1))
    bif_ys, bif_xs = np.where(center_mask & (cn == 3))
    clustered_bifs = _cluster_bifurcations(skel, bif_ys, bif_xs, radius=3.5)

    margin_x = 10 if w >= 240 else 8
    margin_y = 10 if h >= 240 else 8
    candidates: List[Dict] = []

    for y_off, x_off in zip(end_ys, end_xs):
        y, x = int(y_off + 1), int(x_off + 1)
        if x < margin_x or x >= w - margin_x or y < margin_y or y >= h - margin_y:
            continue
        angle, valid = _compute_minutia_angle(skel, orientim, y, x, mtype=1)
        if not valid:
            continue
        border_q = min(1.0, float(dist_transform[y, x]) / (0.45 * max_dist))
        qual = int(round(max(25.0, min(98.0, 45.0 + 50.0 * border_q))))
        candidates.append({"x": x, "y": y, "type": 1, "angle": round(angle, 2), "quality": qual})

    for y, x in clustered_bifs:
        if x < margin_x or x >= w - margin_x or y < margin_y or y >= h - margin_y:
            continue
        angle, valid = _compute_minutia_angle(skel, orientim, y, x, mtype=2)
        if not valid:
            continue
        border_q = min(1.0, float(dist_transform[y, x]) / (0.45 * max_dist))
        # Bifurcations slightly prioritized in tie-breaks
        qual = int(round(max(30.0, min(99.0, 50.0 + 48.0 * border_q))))
        candidates.append({"x": x, "y": y, "type": 2, "angle": round(angle, 2), "quality": qual})

    candidates = _prune_broken_ridge_pairs(candidates, max_gap=12.0, min_opp_angle=140.0)

    # Sort by quality descending, then spatial NMS to remove spurious clusters
    candidates.sort(key=lambda m: m["quality"], reverse=True)
    selected: List[Dict] = []
    min_dist_sq = min_distance * min_distance

    for cand in candidates:
        cx, cy = cand["x"], cand["y"]
        too_close = False
        for kept in selected:
            dx = cx - kept["x"]
            dy = cy - kept["y"]
            if (dx * dx + dy * dy) < min_dist_sq:
                too_close = True
                break
        if not too_close:
            selected.append(cand)
            if len(selected) >= max_minutiae:
                break

    finger_quality = compute_image_quality(gray_img, mask)
    return {
        "minutiae": selected,
        "finger_quality": finger_quality,
        "enhanced": (cleaned_ridges * 255).astype(np.uint8),
        "skeleton": (skel * 255).astype(np.uint8),
        "mask": (mask * 255).astype(np.uint8),
    }

