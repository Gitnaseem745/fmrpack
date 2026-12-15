"""
ISO/IEC 19794-4:2005 (FIR - Finger Image Record) and
ISO/IEC 19794-2:2005 (FMR - Finger Minutiae Record) binary encoders.
"""

import os
import re
import struct
from typing import Dict, List, Optional, Tuple


FINGER_POSITION_NAMES: Dict[int, str] = {
    0: "Unknown",
    1: "Right Thumb",
    2: "Right Index",
    3: "Right Middle",
    4: "Right Ring",
    5: "Right Little",
    6: "Left Thumb",
    7: "Left Index",
    8: "Left Middle",
    9: "Left Ring",
    10: "Left Little",
}

FINGER_ALIASES: List[Tuple[re.Pattern, int]] = [
    (re.compile(r"(right[_\s-]*thumb|thumb[_\s-]*right|\brt\b|\br1\b|^rt[_\s-]|^r1[_\s-])", re.I), 1),
    (re.compile(r"(right[_\s-]*index|index[_\s-]*right|\bri\b|\br2\b|^ri[_\s-]|^r2[_\s-])", re.I), 2),
    (re.compile(r"(right[_\s-]*middle|middle[_\s-]*right|\brm\b|\br3\b|^rm[_\s-]|^r3[_\s-])", re.I), 3),
    (re.compile(r"(right[_\s-]*ring|ring[_\s-]*right|\brr\b|\br4\b|^rr[_\s-]|^r4[_\s-])", re.I), 4),
    (re.compile(r"(right[_\s-]*little|little[_\s-]*right|right[_\s-]*pinky|\brl\b|\br5\b|^rl[_\s-]|^r5[_\s-])", re.I), 5),
    (re.compile(r"(left[_\s-]*thumb|thumb[_\s-]*left|\blt\b|\bl1\b|^lt[_\s-]|^l1[_\s-])", re.I), 6),
    (re.compile(r"(left[_\s-]*index|index[_\s-]*left|\bli\b|\bl2\b|^li[_\s-]|^l2[_\s-])", re.I), 7),
    (re.compile(r"(left[_\s-]*middle|middle[_\s-]*left|\blm\b|\bl3\b|^lm[_\s-]|^l3[_\s-])", re.I), 8),
    (re.compile(r"(left[_\s-]*ring|ring[_\s-]*left|\blr\b|\bl4\b|^lr[_\s-]|^l4[_\s-])", re.I), 9),
    (re.compile(r"(left[_\s-]*little|little[_\s-]*left|left[_\s-]*pinky|\bll\b|\bl5\b|^ll[_\s-]|^l5[_\s-])", re.I), 10),
]

FIR_COMPRESSION_CODES: Dict[str, int] = {
    "raw": 0,
    "uncompressed": 0,
    "wsq": 2,
    "jpeg": 3,
    "jpg": 3,
    "png": 5,
}


def resolve_finger_position(finger_opt: Optional[object], filename: str = "") -> int:
    """Resolve an ISO 19794 finger position code (0..10) from explicit option or filename."""
    if finger_opt is not None and str(finger_opt).strip() != "":
        raw = str(finger_opt).strip().lower()
        if raw != "auto":
            if raw.isdigit():
                code = int(raw)
                if 0 <= code <= 10:
                    return code
                raise ValueError(f"Finger position code must be 0..10, got {code}")
            for pattern, code in FINGER_ALIASES:
                if pattern.search(raw):
                    return code
            normalized = raw.replace("-", "_").replace(" ", "_")
            for code, name in FINGER_POSITION_NAMES.items():
                if normalized == name.lower().replace(" ", "_"):
                    return code
            raise ValueError(f"Unknown finger position: {finger_opt}")

    stem = os.path.splitext(os.path.basename(filename))[0]
    for pattern, code in FINGER_ALIASES:
        if pattern.search(stem):
            return code
    return 0


def encode_fir(
    image_bytes: bytes,
    width: int,
    height: int,
    dpi_x: int = 500,
    dpi_y: int = 500,
    finger_position: int = 0,
    quality: int = 80,
    impression_type: int = 0,
    compression_code: int = 0,
    capture_device_id: int = 0x0102,
    acquisition_level: Optional[int] = None,
    view_count: int = 1,
    view_number: int = 1,
    pixel_depth: int = 8,
) -> bytes:
    """
    Encode a Finger Image Record (FIR) compliant with ISO/IEC 19794-4:2005.

    Layout:
      - 32-byte General Record Header ('FIR\\0', '010\\0', 6-byte total length, ...)
      - 14-byte Finger Image Header (4-byte block length, position, views, quality, ...)
      - Image payload bytes (raw 8-bit grayscale, PNG, or JPEG)
    """
    if width <= 0 or height <= 0 or width > 65535 or height > 65535:
        raise ValueError(f"Invalid image dimensions for FIR: {width}x{height}")

    if acquisition_level is None:
        # ISO 19794-4 Table 1: 30 = 500 ppi (standard), 20 = 250/300 ppi
        acquisition_level = 30 if max(dpi_x, dpi_y) >= 450 else 20

    finger_position = max(0, min(10, int(finger_position)))
    quality = max(0, min(100, int(quality)))
    impression_type = max(0, min(255, int(impression_type)))
    dpi_x = max(1, min(65535, int(round(dpi_x))))
    dpi_y = max(1, min(65535, int(round(dpi_y))))

    image_header_size = 14
    general_header_size = 32
    block_length = image_header_size + len(image_bytes)
    total_length = general_header_size + block_length

    general_header = struct.pack(
        ">4s4s6sHHBBHHHHBBH",
        b"FIR\x00",
        b"010\x00",
        total_length.to_bytes(6, "big"),
        capture_device_id & 0xFFFF,
        acquisition_level & 0xFFFF,
        1,  # Number of finger/palm images
        1,  # Scale units: 1 = pixels per inch (ppi)
        dpi_x,
        dpi_y,
        dpi_x,
        dpi_y,
        pixel_depth & 0xFF,
        compression_code & 0xFF,
        0,  # Reserved
    )

    image_header = struct.pack(
        ">IBBBBBHHB",
        block_length,
        finger_position,
        view_count & 0xFF,
        view_number & 0xFF,
        quality,
        impression_type,
        width,
        height,
        0,  # Reserved
    )

    return general_header + image_header + image_bytes


def encode_fmr(
    minutiae: List[Dict],
    width: int,
    height: int,
    dpi_x: int = 500,
    dpi_y: int = 500,
    finger_position: int = 0,
    finger_quality: int = 80,
    impression_type: int = 0,
    view_number: int = 0,
    capture_equipment: int = 0,
) -> bytes:
    """
    Encode a Finger Minutiae Record (FMR) compliant with ISO/IEC 19794-2:2005.

    Layout:
      - 24-byte Record Header ('FMR\\0', ' 20\\0', 4-byte total length, ...)
      - 4-byte Finger View Header (finger_position, view|impression, quality, count)
      - N * 6-byte Minutia Data Records (type+x, y, angle[0..255], quality[0..100])
      - 2-byte Extended Data Block Length (0x0000)
    """
    if width <= 0 or height <= 0 or width > 16383 or height > 16383:
        raise ValueError(f"Invalid image dimensions for FMR (max 16383x16383): {width}x{height}")

    # ISO 19794-2 stores resolution in pixels per centimeter (ppcm)
    x_ppcm = max(1, min(65535, int(round(dpi_x / 2.54))))
    y_ppcm = max(1, min(65535, int(round(dpi_y / 2.54))))

    capped_minutiae = minutiae[:255]
    num_minutiae = len(capped_minutiae)

    record_header_size = 24
    view_header_size = 4
    minutiae_bytes_size = num_minutiae * 6
    extended_len_size = 2
    total_length = record_header_size + view_header_size + minutiae_bytes_size + extended_len_size

    record_header = struct.pack(
        ">4s4sIHHHHHBB",
        b"FMR\x00",
        b" 20\x00",
        total_length,
        capture_equipment & 0xFFFF,
        width & 0xFFFF,
        height & 0xFFFF,
        x_ppcm,
        y_ppcm,
        1,  # Number of finger views
        0,  # Reserved
    )

    view_and_imp = ((view_number & 0x0F) << 4) | (impression_type & 0x0F)
    view_header = struct.pack(
        ">BBBB",
        max(0, min(10, int(finger_position))),
        view_and_imp,
        max(0, min(100, int(finger_quality))),
        num_minutiae,
    )

    minutiae_chunks = []
    for m in capped_minutiae:
        mtype = int(m.get("type", 1)) & 0x03
        x = max(0, min(width - 1, int(round(m["x"])))) & 0x3FFF
        y = max(0, min(height - 1, int(round(m["y"])))) & 0x3FFF
        angle_deg = float(m.get("angle", 0.0)) % 360.0
        angle_iso = int(round(angle_deg * 256.0 / 360.0)) % 256
        m_quality = max(1, min(100, int(round(m.get("quality", 60)))))

        field_x = (mtype << 14) | x
        field_y = y
        minutiae_chunks.append(struct.pack(">HHBB", field_x, field_y, angle_iso, m_quality))

    extended_data_length = struct.pack(">H", 0)
    return record_header + view_header + b"".join(minutiae_chunks) + extended_data_length

