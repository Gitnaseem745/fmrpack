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


def compute_image_quality(gray_img: np.ndarray, mask: Optional[np.ndarray] = None) -> int:
    """Estimate overall fingerprint image quality in [0, 100]."""
    if gray_img is None or gray_img.size == 0:
        return 0

    arr = gray_img.astype(np.float32)
    if mask is not None and np.any(mask):
        fg = arr[mask.astype(bool)]
        coverage = float(np.mean(mask > 0))
    else:
        fg = arr.ravel()
        coverage = 1.0

    if fg.size == 0:
        return 0

    std_score = min(1.0, float(np.std(fg)) / 55.0)
    lap = cv2.Laplacian(arr, cv2.CV_32F)
    sharp_val = float(np.std(lap[mask.astype(bool)])) if (mask is not None and np.any(mask)) else float(np.std(lap))
    sharp_score = min(1.0, sharp_val / 28.0)
    cov_score = min(1.0, coverage / 0.45)

    combined = 0.45 * std_score + 0.35 * sharp_score + 0.20 * cov_score
    return int(round(max(10.0, min(99.0, combined * 100.0))))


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


def _walk_branch(skel: np.ndarray, start_y: int, start_x: int, prev_y: int, prev_x: int, steps: int = 8) -> Tuple[int, int, int]:
    """Walk along a skeleton branch up to `steps` pixels, returning (end_y, end_x, length)."""
    h, w = skel.shape
    cy, cx = start_y, start_x
    py, px = prev_y, prev_x
    length = 1

    for _ in range(steps - 1):
        next_candidates = []
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dy == 0 and dx == 0:
                    continue
                ny, nx = cy + dy, cx + dx
                if 0 <= ny < h and 0 <= nx < w and skel[ny, nx] == 1:
                    if not (ny == py and nx == px):
                        next_candidates.append((ny, nx))
        if len(next_candidates) != 1:
            break
        py, px = cy, cx
        cy, cx = next_candidates[0]
        length += 1

    return cy, cx, length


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
) -> Tuple[float, bool]:
    """
    Compute minutia direction angle [0, 360) and whether the branch length looks valid
    (not a tiny spur/island).
    """
    h, w = skel.shape
    neighbors = []
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dy == 0 and dx == 0:
                continue
            ny, nx = y + dy, x + dx
            if 0 <= ny < h and 0 <= nx < w and skel[ny, nx] == 1:
                neighbors.append((ny, nx))

    if mtype == 1 and len(neighbors) >= 1:
        # Ridge ending: trace along the ridge away from endpoint, then point opposite (into continuation)
        ny, nx = neighbors[0]
        ey, ex, length = _walk_branch(skel, ny, nx, y, x, steps=8)
        if length < 4:
            return 0.0, False
        return _angle_from_vector(x - ex, y - ey), True

    if mtype == 2 and len(neighbors) >= 3:
        # Bifurcation: trace all 3 branches; reject tiny spurs (<4 px)
        branch_vecs = []
        for ny, nx in neighbors[:3]:
            ey, ex, length = _walk_branch(skel, ny, nx, y, x, steps=8)
            if length < 4:
                return 0.0, False
            vx, vy = float(ex - x), float(ey - y)
            norm = math.hypot(vx, vy)
            if norm > 0:
                branch_vecs.append((vx / norm, vy / norm))

        if len(branch_vecs) == 3:
            # Find the two branches that are closest in direction (forming the valley) and average them
            best_pair = None
            best_dot = -2.0
            for i in range(3):
                for j in range(i + 1, 3):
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

    enhancer = enhancer or FingerprintImageEnhancer()
    enhanced_bool = enhancer.enhance(gray_img, resize=False, invert_output=False)
    mask = np.asarray(enhancer._mask, dtype=np.uint8)
    orientim = np.asarray(enhancer._orientim, dtype=np.float32) if len(enhancer._orientim) > 0 else None

    # Keep only foreground ridges and remove tiny isolated specks
    ridges = (enhanced_bool.astype(np.uint8)) & (mask > 0)
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(ridges, connectivity=8)
    cleaned_ridges = np.zeros_like(ridges)
    for lbl in range(1, num_labels):
        if stats[lbl, cv2.CC_STAT_AREA] >= 12:
            cleaned_ridges[labels == lbl] = 1

    skel = zhang_suen_thin(cleaned_ridges)

    # Erode foreground mask so boundary cutoffs don't produce false endings
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (21, 21))
    inner_mask = cv2.erode(mask, kernel, iterations=1)
    if np.sum(inner_mask) < 100:
        inner_mask = cv2.erode(mask, np.ones((9, 9), dtype=np.uint8), iterations=1)

    # Distance from mask boundary for quality scoring
    dist_transform = cv2.distanceTransform((mask > 0).astype(np.uint8), cv2.DIST_L2, 5)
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

    candidates: List[Dict] = []

    for y_off, x_off in zip(end_ys, end_xs):
        y, x = int(y_off + 1), int(x_off + 1)
        if x < 10 or x >= w - 10 or y < 10 or y >= h - 10:
            continue
        angle, valid = _compute_minutia_angle(skel, orientim, y, x, mtype=1)
        if not valid:
            continue
        border_q = min(1.0, float(dist_transform[y, x]) / (0.45 * max_dist))
        qual = int(round(max(25.0, min(98.0, 45.0 + 50.0 * border_q))))
        candidates.append({"x": x, "y": y, "type": 1, "angle": round(angle, 2), "quality": qual})

    for y_off, x_off in zip(bif_ys, bif_xs):
        y, x = int(y_off + 1), int(x_off + 1)
        if x < 10 or x >= w - 10 or y < 10 or y >= h - 10:
            continue
        angle, valid = _compute_minutia_angle(skel, orientim, y, x, mtype=2)
        if not valid:
            continue
        border_q = min(1.0, float(dist_transform[y, x]) / (0.45 * max_dist))
        # Bifurcations slightly prioritized in tie-breaks
        qual = int(round(max(30.0, min(99.0, 50.0 + 48.0 * border_q))))
        candidates.append({"x": x, "y": y, "type": 2, "angle": round(angle, 2), "quality": qual})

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

