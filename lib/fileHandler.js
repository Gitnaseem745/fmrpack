const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const AdmZip = require('adm-zip');

const VALID_EXTENSIONS = new Set(['.bmp', '.dib', '.png', '.jpg', '.jpeg', '.tif', '.tiff']);
const IGNORED_NAMES = new Set(['__macosx', '.ds_store', 'thumbs.db']);

function isIgnoredEntry(name) {
    const lower = name.toLowerCase();
    return name.startsWith('.') || IGNORED_NAMES.has(lower);
}

/**
 * Ensures a directory exists.
 */
async function ensureDir(dirPath) {
    try {
        await fs.mkdir(dirPath, { recursive: true });
    } catch (e) {
        if (e.code !== 'EEXIST') throw e;
    }
}

/**
 * Recursively find all supported image files in a directory.
 */
async function findImages(dir) {
    let results = [];
    const entries = await fs.readdir(dir, { withFileTypes: true });

    for (const entry of entries) {
        if (isIgnoredEntry(entry.name)) continue;
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            const subResults = await findImages(fullPath);
            results = results.concat(subResults);
        } else {
            const ext = path.extname(entry.name).toLowerCase();
            if (VALID_EXTENSIONS.has(ext)) {
                results.push(fullPath);
            }
        }
    }
    return results;
}

/**
 * Find images and zip archives in a directory.
 */
async function findImagesAndZips(dir, recursive = true) {
    const images = [];
    const zips = [];
    const entries = await fs.readdir(dir, { withFileTypes: true });

    for (const entry of entries) {
        if (isIgnoredEntry(entry.name)) continue;
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (recursive) {
                const sub = await findImagesAndZips(fullPath, true);
                images.push(...sub.images);
                zips.push(...sub.zips);
            }
        } else {
            const ext = path.extname(entry.name).toLowerCase();
            if (VALID_EXTENSIONS.has(ext)) {
                images.push(fullPath);
            } else if (ext === '.zip') {
                zips.push(fullPath);
            }
        }
    }
    return { images, zips };
}

/**
 * Extract a zip archive and recursively unpack nested zips up to depth 3.
 */
async function extractZipInto(zipPath, targetDir, depth = 0) {
    await ensureDir(targetDir);
    const zip = new AdmZip(zipPath);
    zip.extractAllTo(targetDir, true);

    if (depth >= 3) return;

    const { zips } = await findImagesAndZips(targetDir, true);
    for (const nestedZip of zips) {
        const nestedBase = path.basename(nestedZip, path.extname(nestedZip));
        const nestedTarget = path.join(path.dirname(nestedZip), nestedBase);
        await extractZipInto(nestedZip, nestedTarget, depth + 1);
        await fs.unlink(nestedZip).catch(() => {});
    }
}

/**
 * Extract a zip file to a temp folder and return its path.
 */
async function extractZip(zipPath, keepTemp = false) {
    const zipName = path.basename(zipPath, path.extname(zipPath));
    const baseTemp = keepTemp ? path.join(process.cwd(), 'temp') : os.tmpdir();
    const extractPath = path.join(
        baseTemp,
        `fmrpack_extracted_${Date.now()}_${Math.floor(Math.random() * 1000)}_${zipName}`
    );
    await extractZipInto(zipPath, extractPath, 0);
    return extractPath;
}

/**
 * Remove a temporary directory.
 */
async function cleanupTemp(dirPath) {
    try {
        await fs.rm(dirPath, { recursive: true, force: true });
    } catch (error) {
        console.error(`Failed to cleanup temp path: ${dirPath}`, error);
    }
}

module.exports = {
    findImages,
    findImagesAndZips,
    extractZip,
    extractZipInto,
    cleanupTemp,
    ensureDir,
    VALID_EXTENSIONS,
};

