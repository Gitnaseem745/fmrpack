<div align="center">
  <img src="public/showcase.png" alt="fmrpack Showcase" width="100%">
  <h1>fmrpack</h1>
  <p><b>BMP/DIB to FIR &amp; FMR Biometric Converter for Node.js and CLI</b></p>
  <p>Convert fingerprint images (<code>.bmp</code>, <code>.dib</code>, <code>.png</code>, <code>.jpg</code>, <code>.tif</code>, <code>.zip</code>) into standards-compliant <b>ISO/IEC 19794-4 (FIR with WSQ)</b> and <b>ISO/IEC 19794-2 (FMR)</b> binary templates.</p>
  <p>
    <a href="https://www.npmjs.com/package/@gitnaseem745/fmrpack"><img src="https://img.shields.io/npm/v/@gitnaseem745/fmrpack.svg" alt="npm version"></a>
    <a href="https://www.npmjs.com/package/@gitnaseem745/fmrpack"><img src="https://img.shields.io/npm/dm/@gitnaseem745/fmrpack.svg" alt="npm downloads"></a>
    <a href="https://github.com/Gitnaseem745/fmrpack/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
    <img src="https://img.shields.io/badge/node-%3E%3D16.0.0-green.svg" alt="Node >= 16">
    <img src="https://img.shields.io/badge/ISO-19794--2%20%7C%2019794--4-cyan.svg" alt="ISO 19794-2 and 19794-4">
  </p>
</div>

---

**`fmrpack`** is a Node.js + Python CLI tool and library for **BMP to FIR** and **BMP to FMR** fingerprint conversion. It extracts ridge endings and bifurcations using Gabor ridge enhancement and Zhang-Suen skeletonization, encodes **ISO/IEC 19794-4:2005 FIR** records (with WSQ, raw, PNG, or JPEG payloads) and **ISO/IEC 19794-2:2005 FMR** minutiae templates, and includes a zero-dependency Node.js binary inspector (`--inspect`).

Ideal for **AFIS**, **RDService / STQC / UIDAI Aadhaar**, **BioEnroll**, and biometric scanner workflows (500 DPI BMP/DIB captures).

## Key Features

- **BMP & DIB to FIR (`ISO/IEC 19794-4:2005`)**: Generates valid 32-byte + 14-byte headers with **WSQ** (default), uncompressed 8-bit **raw**, **PNG**, or **JPEG** image payloads.
- **BMP & DIB to FMR (`ISO/IEC 19794-2:2005`)**: Extracts real ridge endings and bifurcations (X, Y, angle in `360/256`° units, quality) via Gabor filtering + Zhang-Suen thinning + Rutovitz Crossing Number.
- **Batch & ZIP Archive Processing**: Convert single files, recursive directories, or nested `.zip` archives with live progress bars.
- **Smart Finger Position Detection**: Automatically maps filenames (`L2.dib`, `left_thumb.bmp`, `RI.bmp`) to ISO finger position codes (`0–10`).
- **Built-in Binary Inspector & TypeScript Types**: Parse and validate `.fir` / `.fmr` files via `--inspect` or `inspectFile()` with bundled `index.d.ts` definitions.

## FIR vs FMR Format Comparison

| Property | `.fir` (Finger Image Record) | `.fmr` (Finger Minutiae Record) |
| :--- | :--- | :--- |
| **Standard** | `ISO/IEC 19794-4:2005` | `ISO/IEC 19794-2:2005` |
| **File Format** | Big-endian binary (`FIR\0`, `010\0`) | Big-endian binary (`FMR\0`, ` 20\0`) |
| **Stored Data** | Full grayscale image + capture metadata | Extracted minutiae points (no pixels) |
| **Compression** | WSQ (`2`), Raw (`0`), JPEG (`3`), PNG (`5`) | 6 bytes per minutia (up to 255 points) |
| **Typical Size** | ~5–10 KB (WSQ) / ~100 KB (raw) | ~200–400 bytes |

## Requirements

- **Node.js** `>= 16.0.0`
- **Python 3** on `PATH` with the following packages:

```bash
pip install numpy opencv-python scipy pillow wsq
```

## Installation

Install locally in a Node.js / TypeScript project:

```bash
npm install @gitnaseem745/fmrpack
```

Install globally to use the `fmrpack` command directly:

```bash
npm install -g @gitnaseem745/fmrpack
fmrpack <input_path>
```

Or run directly without installing globally via `npx`:

```bash
npx @gitnaseem745/fmrpack <input_path>
```

## CLI Usage

```bash
npx fmrpack <input_path...> [options]
npx fmrpack --inspect <file.fir|file.fmr>
```

**Supported input formats:** `.bmp`, `.dib`, `.png`, `.jpg`, `.jpeg`, `.tif`, `.tiff`, `.zip`

### Examples

```bash
# Convert a single BMP/DIB fingerprint to both .fir (WSQ) and .fmr
npx fmrpack ./L2.dib

# Convert only to FIR with PNG payload compression
npx fmrpack ./finger.bmp --format fir --compression png --output ./out

# Convert to FMR with explicit finger position and minutiae overlay preview
npx fmrpack ./thumb.bmp --format fmr --finger left_thumb --preview

# Recursively convert a folder of BMP/DIB files
npx fmrpack ./dataset --recursive --output ./iso_records

# Convert all fingerprint images inside a ZIP archive
npx fmrpack ./students.zip --output ./iso_records

# Inspect any .fir or .fmr binary file
npx fmrpack --inspect ./iso_records/L2.fmr
```

### CLI Options

| Option | Alias | Default | Description |
| :--- | :--- | :--- | :--- |
| `--output` | `-o` | `<input_dir>/fmrpack_output` | Output folder (or `.fir`/`.fmr` file path for single-file, single-format mode) |
| `--format` | `-f` | `both` | Output format: `fir`, `fmr`, `both`, or `fir/fmr` |
| `--compression` | `-c` | `wsq` | FIR payload compression: `wsq`, `raw`, `png`, or `jpeg` |
| `--finger` | | `unknown` (`0`) | ISO finger position `0–10` or name (`left_thumb`, `right_index`, `L2`) |
| `--dpi` | | `500` | Scanner resolution in DPI |
| `--impression` | | `0` | ISO impression type (`0` = live-scan plain) |
| `--device-id` | | `0` | FIR capture device ID (decimal or `0x` hex) |
| `--recursive` | `-r` | `false` | Recursively scan subdirectories |
| `--flip` | | `false` | Horizontally flip image before encoding/extraction |
| `--preview` | | `false` | Save `*_minutiae.png` showing ridge endings (green) & bifurcations (red) |
| `--max-minutiae` | | `255` | Maximum minutiae encoded per FMR record (`1–255`) |
| `--min-distance` | | `10` | Minimum pixel spacing between extracted minutiae |
| `--keep-temp` | | `false` | Preserve temporary ZIP extraction folders |
| `--inspect` | `-i` | | Parse and print metadata & minutiae from a `.fir` or `.fmr` file |
| `--version` | `-v` | | Print package version |
| `--help` | `-h` | | Show CLI help |

## Programmatic API (Node.js & TypeScript)

```javascript
const { convert, inspectFile } = require('@gitnaseem745/fmrpack');

async function main() {
    const results = await convert('./L2.dib', {
        outputDir: './iso_out',
        format: 'both',
        compression: 'wsq',
        finger: 'auto',
        preview: true,
    });

    console.log(results);

    // Parse the generated .fmr file into a structured JS object
    const parsedFmr = await inspectFile(results[0].fmr);
    console.log(parsedFmr.views[0].minutiae.slice(0, 5));
}

main();
```

### Exported Functions

- **`convert(inputPath, [options])`** — Converts a file, array of paths, directory, or `.zip` archive into `.fir` and/or `.fmr` files.
- **`inspectFile(filePath)`** — Auto-detects and parses a `.fir` or `.fmr` file into a structured object.
- **`parseFir(buffer)`** — Parses an ISO/IEC 19794-4 FIR `Buffer`.
- **`parseFmr(buffer)`** — Parses an ISO/IEC 19794-2 FMR `Buffer`.

## FAQ

### What is the difference between `.fir` and `.fmr` files?

A **`.fir` (Finger Image Record)** file conforms to ISO/IEC 19794-4 and stores the full fingerprint raster image (typically WSQ-compressed grayscale) with capture metadata. A **`.fmr` (Finger Minutiae Record)** file conforms to ISO/IEC 19794-2 and stores only compact minutiae coordinates, angles, and quality scores without image pixels.

### Are `.fir` and `.fmr` files JSON or binary?

`.fir` and `.fmr` files are **raw big-endian binary files**, not JSON or text. They begin with 4-byte ASCII magic headers (`FIR\0` or `FMR\0`) followed by fixed-offset binary headers and image or minutiae payloads. Use `fmrpack --inspect <file>` or `inspectFile()` to decode them into readable JSON-compatible objects.

### Which ISO finger position codes are supported?

`fmrpack` supports all standard ISO/IEC 19794 finger codes (`0` = Unknown, `1–5` = Right Thumb to Right Little, `6–10` = Left Thumb to Left Little) and automatically detects common naming conventions such as `L1`–`L5`, `R1`–`R5`, `LT`, `RT`, `left_thumb`, and `right_index`.

## Author

Developed by **Naseem Ansari** ([Gitnaseem745](https://github.com/Gitnaseem745)).

## License

This project is licensed under the **MIT License** — see [LICENSE](./LICENSE) for details.
