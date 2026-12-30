import io
import json
import os
import sys
import traceback
from typing import Any, Dict, Tuple

import cv2
import numpy as np
from PIL import Image

try:
    import wsq  # Registers WSQ format plugin with Pillow
except ImportError:
    wsq = None

from fingerprint_enhancer.fingerprint_image_enhancer import FingerprintImageEnhancer
from iso_encoder import (
    FIR_COMPRESSION_CODES,
    FINGER_POSITION_NAMES,
    encode_fir,
    encode_fmr,
    resolve_finger_position,
)
from minutiae_extractor import compute_image_quality, create_default_enhancer, extract_minutiae


def load_fingerprint_image(input_path: str, flip: bool = False) -> Tuple[np.ndarray, int, int]:
    """
    Load an image as 8-bit grayscale and detect DPI from metadata (defaulting to 500 ppi).
    """
    dpi_x, dpi_y = 500, 500
    gray = None

    try:
        with Image.open(input_path) as im:
            dpi_info = im.info.get("dpi")
            if dpi_info and len(dpi_info) == 2:
                rx, ry = float(dpi_info[0]), float(dpi_info[1])
                if 72 <= rx <= 4800 and 72 <= ry <= 4800:
                    dpi_x = int(round(rx))
                    dpi_y = int(round(ry))
            if im.mode != "L":
                im_gray = im.convert("L")
            else:
                im_gray = im
            gray = np.array(im_gray, dtype=np.uint8)
    except Exception:
        gray = cv2.imread(input_path, cv2.IMREAD_GRAYSCALE)

    if gray is None:
        raise ValueError(f"Could not read image as grayscale: {input_path}")

    if flip:
        gray = cv2.flip(gray, 1)

    return gray, dpi_x, dpi_y


def render_minutiae_preview(gray: np.ndarray, minutiae: list, output_path: str) -> None:
    """Save a PNG visualization with ridge endings (green) and bifurcations (red)."""
    vis = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
    for m in minutiae:
        cx, cy = int(m["x"]), int(m["y"])
        angle_rad = np.deg2rad(float(m["angle"]))
        # Remember image Y goes down while ISO angle is CCW from +X
        ex = int(round(cx + 12.0 * np.cos(angle_rad)))
        ey = int(round(cy - 12.0 * np.sin(angle_rad)))
        color = (0, 210, 80) if m["type"] == 1 else (40, 80, 255)
        cv2.circle(vis, (cx, cy), 4, color, 1, lineType=cv2.LINE_AA)
        cv2.line(vis, (cx, cy), (ex, ey), color, 1, lineType=cv2.LINE_AA)

    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    cv2.imwrite(output_path, vis)


def encode_fir_payload(gray: np.ndarray, compression: str) -> Tuple[bytes, int]:
    """Encode grayscale pixels into WSQ, raw, PNG, or JPEG bytes for FIR payload."""
    comp_key = str(compression or "wsq").lower()
    if comp_key not in FIR_COMPRESSION_CODES:
        raise ValueError(f"Unsupported FIR compression '{compression}'. Use wsq, raw, png, or jpeg.")

    comp_code = FIR_COMPRESSION_CODES[comp_key]
    if comp_code == 0:
        return gray.tobytes(), 0
    if comp_code == 2:
        if wsq is None:
            raise RuntimeError("WSQ compression requires the 'wsq' Python package (pip install wsq).")
        buf = io.BytesIO()
        Image.fromarray(gray, mode="L").save(buf, format="WSQ")
        return buf.getvalue(), 2
    if comp_code == 5:
        ok, buf = cv2.imencode(".png", gray)
        if not ok:
            raise RuntimeError("Failed to PNG-encode FIR image payload")
        return buf.tobytes(), 5
    if comp_code == 3:
        ok, buf = cv2.imencode(".jpg", gray, [int(cv2.IMWRITE_JPEG_QUALITY), 95])
        if not ok:
            raise RuntimeError("Failed to JPEG-encode FIR image payload")
        return buf.tobytes(), 3
    raise ValueError(f"Unsupported FIR compression code: {comp_code}")


def process_job(job: Dict[str, Any], enhancer: FingerprintImageEnhancer) -> Dict[str, Any]:
    input_path = job.get("input", "")
    fir_output = job.get("fir_output")
    fmr_output = job.get("fmr_output")
    preview_output = job.get("preview_output")
    flip = bool(job.get("flip", False))
    dpi_override = job.get("dpi")
    finger_opt = job.get("finger", "auto")
    impression_type = int(job.get("impression_type", 0))
    capture_device_id = int(job.get("device_id", 0))
    compression = job.get("compression", "wsq")
    max_minutiae = int(job.get("max_minutiae", 255))
    min_distance = float(job.get("min_distance", 10.0))

    if not os.path.exists(input_path):
        return {"status": "error", "input": input_path, "error": f"Input file not found: {input_path}"}

    try:
        gray, dpi_x, dpi_y = load_fingerprint_image(input_path, flip=flip)
        if dpi_override:
            dpi_x = dpi_y = int(dpi_override)

        height, width = gray.shape[:2]
        finger_pos = resolve_finger_position(finger_opt, input_path)

        extraction = None
        if fmr_output or preview_output:
            extraction = extract_minutiae(
                gray,
                enhancer=enhancer,
                max_minutiae=max_minutiae,
                min_distance=min_distance,
            )
            quality = extraction["finger_quality"]
            minutiae = extraction["minutiae"]
        else:
            quality = compute_image_quality(gray)
            minutiae = []

        outputs = {}

        if fir_output:
            os.makedirs(os.path.dirname(fir_output), exist_ok=True)
            img_bytes, comp_code = encode_fir_payload(gray, compression)
            fir_bytes = encode_fir(
                image_bytes=img_bytes,
                width=width,
                height=height,
                dpi_x=dpi_x,
                dpi_y=dpi_y,
                finger_position=finger_pos,
                quality=quality,
                impression_type=impression_type,
                compression_code=comp_code,
                capture_device_id=capture_device_id,
            )
            with open(fir_output, "wb") as f:
                f.write(fir_bytes)
            outputs["fir"] = fir_output
            outputs["firBytes"] = len(fir_bytes)

        if fmr_output:
            os.makedirs(os.path.dirname(fmr_output), exist_ok=True)
            fmr_bytes = encode_fmr(
                minutiae=minutiae,
                width=width,
                height=height,
                dpi_x=dpi_x,
                dpi_y=dpi_y,
                finger_position=finger_pos,
                finger_quality=quality,
                impression_type=impression_type,
            )
            with open(fmr_output, "wb") as f:
                f.write(fmr_bytes)
            outputs["fmr"] = fmr_output
            outputs["fmrBytes"] = len(fmr_bytes)

        if preview_output:
            render_minutiae_preview(gray, minutiae, preview_output)
            outputs["preview"] = preview_output

        primary_out = outputs.get("fir") or outputs.get("fmr") or outputs.get("preview")
        return {
            "status": "success",
            "input": input_path,
            "output": primary_out,
            **outputs,
            "width": width,
            "height": height,
            "dpi": dpi_x,
            "quality": quality,
            "fingerPosition": finger_pos,
            "fingerName": FINGER_POSITION_NAMES.get(finger_pos, "Unknown"),
            "minutiaeCount": len(minutiae) if (fmr_output or preview_output) else None,
        }
    except Exception as e:
        return {
            "status": "error",
            "input": input_path,
            "error": str(e),
            "traceback": traceback.format_exc(),
        }


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "Missing JSON payload argument"}))
        sys.exit(1)

    json_path = sys.argv[1]
    if not os.path.exists(json_path):
        print(json.dumps({"error": f"JSON payload file not found: {json_path}"}))
        sys.exit(1)

    with open(json_path, "r", encoding="utf-8") as f:
        jobs = json.load(f)

    needs_enhancer = any(bool(j.get("fmr_output") or j.get("preview_output")) for j in jobs)
    enhancer = create_default_enhancer() if needs_enhancer else None

    results = []
    total = len(jobs)
    for idx, job in enumerate(jobs):
        file_name = os.path.basename(job.get("input", ""))
        progress_msg = {"current": idx + 1, "total": total, "file": file_name}
        print(f"___FMRPACK_PROGRESS___={json.dumps(progress_msg)}", flush=True)

        res = process_job(job, enhancer)
        results.append(res)

    print("___FMRPACK_OUTPUT___=" + json.dumps({"results": results}), flush=True)


if __name__ == "__main__":
    main()

