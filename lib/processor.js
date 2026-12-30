const fs = require('fs').promises;
const path = require('path');
const { findImages, extractZip, cleanupTemp, ensureDir } = require('./fileHandler');
const { executePythonRunner } = require('./pythonRunner');

const SUPPORTED_FORMATS = new Set(['fir', 'fmr', 'both']);
const SUPPORTED_COMPRESSIONS = new Set(['wsq', 'raw', 'uncompressed', 'png', 'jpeg', 'jpg']);

/**
 * Convert BMP/DIB (or other supported images / ZIP archives) into ISO/IEC 19794-4 (FIR)
 * and/or ISO/IEC 19794-2 (FMR) files.
 *
 * @param {string|string[]} inputPath - File, directory, zip path, or array of paths
 * @param {object} [options]
 * @param {string} [options.outputDir] - Target output directory (or single .fir/.fmr file path for single-file single-format mode; defaults to <input_dir>/fmrpack_output)
 * @param {boolean} [options.recursive=false] - Recurse into subdirectories
 * @param {string} [options.format='both'] - 'fir', 'fmr', or 'both'
 * @param {string} [options.compression='wsq'] - FIR image compression: 'wsq', 'raw', 'png', or 'jpeg'
 * @param {string|number} [options.finger='auto'] - Finger position (0..10, name like 'left_thumb', or 'auto')
 * @param {number} [options.dpi] - Override DPI resolution (auto-detected from BMP header or 500 fallback)
 * @param {number} [options.impressionType=0] - ISO impression type (0 = live-scan plain)
 * @param {number} [options.deviceId=0] - FIR capture device ID (0..65535, default: 0)
 * @param {boolean} [options.flip=false] - Horizontally flip image before encoding/extraction
 * @param {boolean} [options.preview=false] - Also emit a *_minutiae.png visualization
 * @param {number} [options.maxMinutiae=255] - Max minutiae per FMR record (1..255)
 * @param {number} [options.minDistance=10] - Minimum pixel spacing between minutiae
 * @param {boolean} [options.cleanup=true] - Clean up extracted ZIP temp directories
 * @param {Function} [options.onProgress] - Progress callback ({ current, total, file })
 */
async function convert(inputPath, options = {}) {
    const inputList = (Array.isArray(inputPath) ? inputPath : [inputPath]).map(p => path.resolve(p));

    const rawFormat = String(options.format ?? 'both').toLowerCase().trim();
    const bothAliases = new Set(['both', 'all', 'fir/fmr', 'fmr/fir', 'fir,fmr', 'fmr,fir']);
    const normalizedFormat = bothAliases.has(rawFormat) ? 'both' : rawFormat;
    if (!SUPPORTED_FORMATS.has(normalizedFormat)) {
        throw new Error(`Unsupported format "${options.format}". Use 'fir', 'fmr', 'both', or 'fir/fmr'.`);
    }

    const rawCompression = String(options.compression ?? 'wsq').toLowerCase();
    if (!SUPPORTED_COMPRESSIONS.has(rawCompression)) {
        throw new Error(`Unsupported FIR compression "${options.compression}". Use 'wsq', 'raw', 'png', or 'jpeg'.`);
    }

    const config = {
        outputDir: options.outputDir ? path.resolve(options.outputDir) : null,
        recursive: Boolean(options.recursive ?? false),
        format: normalizedFormat,
        compression: rawCompression,
        finger: options.finger ?? 'auto',
        dpi: options.dpi ? Number(options.dpi) : 500,
        impressionType: Number(options.impressionType ?? 0),
        deviceId: Number.isFinite(Number(options.deviceId)) ? (Number(options.deviceId) & 0xFFFF) : 0,
        flip: Boolean(options.flip ?? false),
        preview: Boolean(options.preview ?? false),
        maxMinutiae: Math.max(1, Math.min(255, Number(options.maxMinutiae ?? 255))),
        minDistance: Math.max(1, Number(options.minDistance ?? 10)),
        cleanup: options.cleanup ?? true,
    };

    const tempDirsToCleanup = [];
    const collectedItems = [];
    let defaultBaseDir = null;

    try {
        for (const rootInput of inputList) {
            const stat = await fs.stat(rootInput);

            if (stat.isFile()) {
                if (!defaultBaseDir) defaultBaseDir = path.dirname(rootInput);
                const ext = path.extname(rootInput).toLowerCase();
                if (ext === '.zip') {
                    const zipBase = path.basename(rootInput, ext);
                    const extractionTempPath = await extractZip(rootInput, !config.cleanup);
                    tempDirsToCleanup.push(extractionTempPath);
                    const imgs = await findImages(extractionTempPath);
                    for (const img of imgs) {
                        const rel = path.relative(extractionTempPath, img);
                        collectedItems.push({
                            filePath: img,
                            relativePath: rel,
                            outputRelativePath: inputList.length > 1 ? path.join(zipBase, rel) : rel,
                        });
                    }
                } else {
                    const fileName = path.basename(rootInput);
                    collectedItems.push({
                        filePath: rootInput,
                        relativePath: fileName,
                        outputRelativePath: fileName,
                    });
                }
            } else if (stat.isDirectory()) {
                if (!defaultBaseDir) defaultBaseDir = rootInput;
                const allImgs = await findImages(rootInput);
                const dirImages = config.recursive
                    ? allImgs
                    : allImgs.filter(f => path.dirname(f) === rootInput);

                for (const img of dirImages) {
                    const rel = path.relative(rootInput, img);
                    collectedItems.push({
                        filePath: img,
                        relativePath: rel,
                        outputRelativePath: inputList.length > 1 ? path.join(path.basename(rootInput), rel) : rel,
                    });
                }
            } else {
                throw new Error(`Invalid input type for ${rootInput}`);
            }
        }

        if (collectedItems.length === 0) {
            return [];
        }

        const wantFir = config.format === 'fir' || config.format === 'both';
        const wantFmr = config.format === 'fmr' || config.format === 'both';

        // Support direct file path output when converting 1 file in single-format mode
        const directSingleFileOut =
            collectedItems.length === 1 &&
            config.outputDir &&
            ((config.format === 'fir' && config.outputDir.toLowerCase().endsWith('.fir')) ||
             (config.format === 'fmr' && config.outputDir.toLowerCase().endsWith('.fmr')));

        const destinationRoot = directSingleFileOut
            ? path.dirname(config.outputDir)
            : (config.outputDir || path.join(defaultBaseDir, 'fmrpack_output'));

        await ensureDir(destinationRoot);

        const jobs = collectedItems.map((item) => {
            const parsed = path.parse(item.outputRelativePath);
            const targetDir = path.join(destinationRoot, parsed.dir);

            let firOutput = null;
            let fmrOutput = null;

            if (directSingleFileOut) {
                if (wantFir) firOutput = config.outputDir;
                if (wantFmr) fmrOutput = config.outputDir;
            } else {
                if (wantFir) firOutput = path.join(targetDir, `${parsed.name}.fir`);
                if (wantFmr) fmrOutput = path.join(targetDir, `${parsed.name}.fmr`);
            }

            const previewOutput = config.preview
                ? path.join(targetDir, `${parsed.name}_minutiae.png`)
                : null;

            return {
                input: item.filePath,
                fir_output: firOutput,
                fmr_output: fmrOutput,
                preview_output: previewOutput,
                flip: config.flip,
                dpi: config.dpi,
                finger: config.finger,
                impression_type: config.impressionType,
                device_id: config.deviceId,
                compression: config.compression,
                max_minutiae: config.maxMinutiae,
                min_distance: config.minDistance,
            };
        });

        return await executePythonRunner(jobs, options.onProgress);
    } catch (e) {
        throw new Error(`fmrpack failed: ${e.message}`);
    } finally {
        if (config.cleanup) {
            for (const tempDir of tempDirsToCleanup) {
                await cleanupTemp(tempDir);
            }
        }
    }
}

module.exports = {
    convert,
};

