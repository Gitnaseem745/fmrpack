const fs = require('fs').promises;

const FINGER_POSITIONS = {
    0: 'Unknown',
    1: 'Right Thumb',
    2: 'Right Index',
    3: 'Right Middle',
    4: 'Right Ring',
    5: 'Right Little',
    6: 'Left Thumb',
    7: 'Left Index',
    8: 'Left Middle',
    9: 'Left Ring',
    10: 'Left Little',
};

const FIR_COMPRESSIONS = {
    0: 'Uncompressed (raw)',
    1: 'Uncompressed (bit-packed)',
    2: 'WSQ',
    3: 'JPEG',
    4: 'JPEG 2000',
    5: 'PNG',
};

const IMPRESSION_TYPES = {
    0: 'Live-scan plain',
    1: 'Live-scan rolled',
    2: 'Nonlive-scan plain',
    3: 'Nonlive-scan rolled',
    4: 'Latent impression',
    5: 'Latent tracing',
    6: 'Latent photo',
    7: 'Latent lift',
    8: 'Swipe',
};

const MINUTIA_TYPES = {
    0: 'Other',
    1: 'Ridge Ending',
    2: 'Ridge Bifurcation',
};

function readUInt48BE(buf, offset) {
    const high = buf.readUInt16BE(offset);
    const low = buf.readUInt32BE(offset + 2);
    return high * 0x100000000 + low;
}

/**
 * Parse and validate an ISO/IEC 19794-4:2005 FIR buffer.
 */
function parseFir(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 46) {
        throw new Error(`Invalid FIR buffer length: ${buf ? buf.length : 0} bytes (minimum 46)`);
    }

    const magic = buf.subarray(0, 4);
    if (!magic.equals(Buffer.from([0x46, 0x49, 0x52, 0x00]))) {
        throw new Error(`Invalid FIR magic header: ${magic.toString('hex')}`);
    }

    const version = buf.subarray(4, 7).toString('ascii');
    const totalLength = readUInt48BE(buf, 8);
    if (totalLength !== buf.length) {
        throw new Error(`FIR record length mismatch: header=${totalLength}, actual=${buf.length}`);
    }

    const captureDeviceId = buf.readUInt16BE(14);
    const acquisitionLevel = buf.readUInt16BE(16);
    const numImages = buf.readUInt8(18);
    const scaleUnits = buf.readUInt8(19);
    const scanResX = buf.readUInt16BE(20);
    const scanResY = buf.readUInt16BE(22);
    const imgResX = buf.readUInt16BE(24);
    const imgResY = buf.readUInt16BE(26);
    const pixelDepth = buf.readUInt8(28);
    const compressionCode = buf.readUInt8(29);

    const images = [];
    let offset = 32;
    for (let i = 0; i < numImages; i++) {
        if (offset + 14 > buf.length) {
            throw new Error(`Truncated FIR image header at offset ${offset}`);
        }
        const blockLength = buf.readUInt32BE(offset);
        const fingerPos = buf.readUInt8(offset + 4);
        const viewCount = buf.readUInt8(offset + 5);
        const viewNumber = buf.readUInt8(offset + 6);
        const quality = buf.readUInt8(offset + 7);
        const impressionType = buf.readUInt8(offset + 8);
        const width = buf.readUInt16BE(offset + 9);
        const height = buf.readUInt16BE(offset + 11);

        const payloadLength = blockLength - 14;
        if (offset + blockLength > buf.length) {
            throw new Error(`Truncated FIR image payload at offset ${offset}`);
        }

        images.push({
            blockLength,
            payloadLength,
            fingerPosition: fingerPos,
            fingerName: FINGER_POSITIONS[fingerPos] || `Code ${fingerPos}`,
            viewCount,
            viewNumber,
            quality,
            impressionType,
            impressionName: IMPRESSION_TYPES[impressionType] || `Code ${impressionType}`,
            width,
            height,
        });
        offset += blockLength;
    }

    return {
        format: 'FIR',
        standard: 'ISO/IEC 19794-4:2005',
        version,
        totalLength,
        captureDeviceId,
        acquisitionLevel,
        numImages,
        scaleUnits: scaleUnits === 1 ? 'ppi' : scaleUnits === 2 ? 'ppcm' : `code(${scaleUnits})`,
        scanResolution: { x: scanResX, y: scanResY },
        imageResolution: { x: imgResX, y: imgResY },
        pixelDepth,
        compressionCode,
        compression: FIR_COMPRESSIONS[compressionCode] || `Code ${compressionCode}`,
        images,
    };
}

/**
 * Parse and validate an ISO/IEC 19794-2:2005 FMR buffer.
 */
function parseFmr(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 30) {
        throw new Error(`Invalid FMR buffer length: ${buf ? buf.length : 0} bytes (minimum 30)`);
    }

    const magic = buf.subarray(0, 4);
    if (!magic.equals(Buffer.from([0x46, 0x4d, 0x52, 0x00]))) {
        throw new Error(`Invalid FMR magic header: ${magic.toString('hex')}`);
    }

    const version = buf.subarray(4, 7).toString('ascii');
    const totalLength = buf.readUInt32BE(8);
    if (totalLength !== buf.length) {
        throw new Error(`FMR record length mismatch: header=${totalLength}, actual=${buf.length}`);
    }

    const captureEquipment = buf.readUInt16BE(12);
    const width = buf.readUInt16BE(14);
    const height = buf.readUInt16BE(16);
    const xPpcm = buf.readUInt16BE(18);
    const yPpcm = buf.readUInt16BE(20);
    const numViews = buf.readUInt8(22);

    const views = [];
    let offset = 24;
    for (let v = 0; v < numViews; v++) {
        if (offset + 4 > buf.length) {
            throw new Error(`Truncated FMR view header at offset ${offset}`);
        }
        const fingerPos = buf.readUInt8(offset);
        const viewImp = buf.readUInt8(offset + 1);
        const viewNumber = (viewImp >> 4) & 0x0f;
        const impressionType = viewImp & 0x0f;
        const quality = buf.readUInt8(offset + 2);
        const numMinutiae = buf.readUInt8(offset + 3);
        offset += 4;

        const minutiae = [];
        for (let m = 0; m < numMinutiae; m++) {
            if (offset + 6 > buf.length) {
                throw new Error(`Truncated minutia record #${m} at offset ${offset}`);
            }
            const fieldX = buf.readUInt16BE(offset);
            const fieldY = buf.readUInt16BE(offset + 2);
            const angleRaw = buf.readUInt8(offset + 4);
            const mQuality = buf.readUInt8(offset + 5);
            offset += 6;

            const mType = (fieldX >> 14) & 0x03;
            const x = fieldX & 0x3fff;
            const y = fieldY & 0x3fff;
            const angleDeg = Number(((angleRaw * 360) / 256).toFixed(2));

            minutiae.push({
                type: mType,
                typeName: MINUTIA_TYPES[mType] || 'Other',
                x,
                y,
                angleRaw,
                angleDeg,
                quality: mQuality,
            });
        }

        if (offset + 2 > buf.length) {
            throw new Error(`Missing FMR extended data length at offset ${offset}`);
        }
        const extendedLength = buf.readUInt16BE(offset);
        offset += 2 + extendedLength;

        views.push({
            fingerPosition: fingerPos,
            fingerName: FINGER_POSITIONS[fingerPos] || `Code ${fingerPos}`,
            viewNumber,
            impressionType,
            impressionName: IMPRESSION_TYPES[impressionType] || `Code ${impressionType}`,
            quality,
            numMinutiae,
            extendedLength,
            minutiae,
        });
    }

    return {
        format: 'FMR',
        standard: 'ISO/IEC 19794-2:2005',
        version,
        totalLength,
        captureEquipment,
        width,
        height,
        resolutionPpcm: { x: xPpcm, y: yPpcm },
        estimatedDpi: { x: Math.round(xPpcm * 2.54), y: Math.round(yPpcm * 2.54) },
        numViews,
        views,
    };
}

/**
 * Auto-detect and parse a .fir or .fmr file from disk.
 */
async function inspectFile(filePath) {
    const buf = await fs.readFile(filePath);
    if (buf.length < 4) {
        throw new Error(`File too small to be FIR or FMR: ${filePath}`);
    }
    const magic = buf.subarray(0, 4).toString('ascii');
    if (magic === 'FIR\x00') {
        return { file: filePath, ...parseFir(buf) };
    }
    if (magic === 'FMR\x00') {
        return { file: filePath, ...parseFmr(buf) };
    }
    throw new Error(`Unrecognized biometric record header in ${filePath} (expected FIR\\0 or FMR\\0)`);
}

module.exports = {
    parseFir,
    parseFmr,
    inspectFile,
    FINGER_POSITIONS,
    FIR_COMPRESSIONS,
    IMPRESSION_TYPES,
    MINUTIA_TYPES,
};

