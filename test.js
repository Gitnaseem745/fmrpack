const assert = require('assert');
const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const AdmZip = require('adm-zip');

const { convert, inspectFile, parseFir, parseFmr } = require('./index');

const sampleDibSource = path.join('d:', 'Desktop', 'finhance', 'L2.dib');
const testDir = path.join(__dirname, 'test_mock_data');
const outDir = path.join(__dirname, 'test_output');

function createSyntheticBmpBuffer(width = 160, height = 160) {
    // 8-bit grayscale uncompressed BMP with curved ridge-like stripes
    const rowStride = Math.ceil(width / 4) * 4;
    const pixelDataSize = rowStride * height;
    const paletteSize = 256 * 4;
    const headerSize = 14 + 40;
    const pixelOffset = headerSize + paletteSize;
    const fileSize = pixelOffset + pixelDataSize;

    const buf = Buffer.alloc(fileSize);
    // BITMAPFILEHEADER (14 bytes)
    buf.write('BM', 0, 'ascii');
    buf.writeUInt32LE(fileSize, 2);
    buf.writeUInt32LE(pixelOffset, 10);
    // BITMAPINFOHEADER (40 bytes)
    buf.writeUInt32LE(40, 14);
    buf.writeInt32LE(width, 18);
    buf.writeInt32LE(height, 22);
    buf.writeUInt16LE(1, 26); // planes
    buf.writeUInt16LE(8, 28); // bpp
    buf.writeUInt32LE(0, 30); // BI_RGB
    buf.writeUInt32LE(pixelDataSize, 34);
    // 500 DPI = 19685 pixels/meter
    buf.writeInt32LE(19685, 38);
    buf.writeInt32LE(19685, 42);
    buf.writeUInt32LE(256, 46);

    // Grayscale palette
    for (let i = 0; i < 256; i++) {
        const p = headerSize + i * 4;
        buf[p] = i;
        buf[p + 1] = i;
        buf[p + 2] = i;
        buf[p + 3] = 0;
    }

    // Synthetic ridge pattern with a core/fork so minutiae are present
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const dx = x - width / 2;
            const dy = y - height / 2;
            const dist = Math.hypot(dx, dy);
            let val = 235;
            if (dist < width * 0.42) {
                const phase = dist * 0.55 + Math.atan2(dy, dx) * (y < height / 2 ? 0.5 : 0.0);
                val = Math.round(128 + 95 * Math.sin(phase));
            }
            buf[pixelOffset + (height - 1 - y) * rowStride + x] = Math.max(0, Math.min(255, val));
        }
    }
    return buf;
}

async function setup() {
    await fs.mkdir(testDir, { recursive: true });
    await fs.mkdir(outDir, { recursive: true });

    let realDibBuf;
    if (fsSync.existsSync(sampleDibSource)) {
        realDibBuf = await fs.readFile(sampleDibSource);
    } else {
        realDibBuf = createSyntheticBmpBuffer(256, 256);
    }

    await fs.writeFile(path.join(testDir, 'L2.dib'), realDibBuf);
    await fs.writeFile(path.join(testDir, 'left_thumb.bmp'), createSyntheticBmpBuffer(180, 180));

    const nestedDir = path.join(testDir, 'nested');
    await fs.mkdir(nestedDir, { recursive: true });
    await fs.writeFile(path.join(nestedDir, 'right_index.bmp'), createSyntheticBmpBuffer(180, 180));

    const zip = new AdmZip();
    zip.addFile('student_a/LT.bmp', realDibBuf);
    zip.addFile('student_b/RI.bmp', createSyntheticBmpBuffer(180, 180));
    zip.writeZip(path.join(testDir, 'fingers.zip'));
}

async function cleanup() {
    await fs.rm(testDir, { recursive: true, force: true });
    await fs.rm(outDir, { recursive: true, force: true });
}

async function runTests() {
    console.log('Setting up test fixtures...');
    await setup();

    try {
        console.log('\n--- Test 1: Single DIB -> FIR + FMR + preview ---');
        const singleOut = path.join(outDir, 'single');
        let res = await convert(path.join(testDir, 'L2.dib'), {
            outputDir: singleOut,
            format: 'both',
            preview: true,
        });
        assert.strictEqual(res.length, 1);
        assert.strictEqual(res[0].status, 'success');
        assert.strictEqual(res[0].fingerPosition, 0, 'Default finger position should be Unknown (0)');
        assert.ok(res[0].quality >= 90 && res[0].quality <= 99, `Expected quality 90..99, got ${res[0].quality}`);
        assert.ok(fsSync.existsSync(res[0].fir), 'FIR file should exist');
        assert.ok(fsSync.existsSync(res[0].fmr), 'FMR file should exist');
        assert.ok(fsSync.existsSync(res[0].preview), 'Preview PNG should exist');

        const firInfo = await inspectFile(res[0].fir);
        assert.strictEqual(firInfo.format, 'FIR');
        assert.strictEqual(firInfo.version, '010');
        assert.strictEqual(firInfo.captureDeviceId, 0, 'Default capture device ID should be 0x0000');
        assert.strictEqual(firInfo.acquisitionLevel, 31, 'Acquisition level should be 31');
        assert.strictEqual(firInfo.compressionCode, 2, 'Default FIR compression should be WSQ (2)');
        assert.strictEqual(firInfo.images[0].fingerPosition, 0);
        assert.ok(firInfo.images[0].payloadLength > 1000 && firInfo.images[0].payloadLength < res[0].width * res[0].height);

        const fmrInfo = await inspectFile(res[0].fmr);
        assert.strictEqual(fmrInfo.format, 'FMR');
        assert.strictEqual(fmrInfo.version, ' 20');
        assert.strictEqual(fmrInfo.views[0].fingerPosition, 0);
        assert.ok(fmrInfo.views[0].numMinutiae > 5, `Expected >5 minutiae, got ${fmrInfo.views[0].numMinutiae}`);
        for (const m of fmrInfo.views[0].minutiae) {
            assert.ok(m.x >= 0 && m.x < res[0].width, 'Minutia X in bounds');
            assert.ok(m.y >= 0 && m.y < res[0].height, 'Minutia Y in bounds');
            assert.ok(m.type === 1 || m.type === 2, 'Minutia type is ending or bifurcation');
        }
        console.log(`Passed (FIR=${res[0].firBytes}B, FMR=${res[0].fmrBytes}B, minutiae=${fmrInfo.views[0].numMinutiae})`);

        console.log('\n--- Test 2: Direct single-file output & FIR PNG compression ---');
        const directFir = path.join(outDir, 'direct_custom.fir');
        res = await convert(path.join(testDir, 'left_thumb.bmp'), {
            outputDir: directFir,
            format: 'fir',
            compression: 'png',
            dpi: 500,
        });
        assert.strictEqual(res[0].status, 'success');
        assert.strictEqual(res[0].fir, directFir);
        const firPng = parseFir(await fs.readFile(directFir));
        assert.strictEqual(firPng.compressionCode, 5);
        assert.strictEqual(firPng.images[0].fingerPosition, 0, 'Default finger position should be Unknown (0)');
        assert.ok(firPng.images[0].payloadLength < 180 * 180, 'PNG payload should be smaller than raw');
        console.log('Passed');

        console.log('\n--- Test 3: Recursive directory conversion ---');
        const dirOut = path.join(outDir, 'dir_rec');
        res = await convert(testDir, { outputDir: dirOut, recursive: true, format: 'fmr' });
        assert.strictEqual(res.length, 3);
        assert.ok(res.every(r => r.status === 'success'));
        assert.ok(fsSync.existsSync(path.join(dirOut, 'nested', 'right_index.fmr')));
        const riFmr = parseFmr(await fs.readFile(path.join(dirOut, 'nested', 'right_index.fmr')));
        assert.strictEqual(riFmr.views[0].fingerPosition, 0, 'Default finger position should be Unknown (0)');
        console.log('Passed');

        console.log('\n--- Test 4: ZIP archive conversion (format: fir/fmr) ---');
        const zipOut = path.join(outDir, 'zip_out');
        res = await convert(path.join(testDir, 'fingers.zip'), { outputDir: zipOut, format: 'fir/fmr' });
        assert.strictEqual(res.length, 2);
        assert.ok(res.every(r => r.status === 'success' && r.dpi === 500));
        assert.ok(fsSync.existsSync(path.join(zipOut, 'student_a', 'LT.fir')));
        assert.ok(fsSync.existsSync(path.join(zipOut, 'student_b', 'RI.fmr')));
        console.log('Passed');

        console.log('\n--- Test 5: CLI conversion and --inspect ---');
        const cliOut = path.join(outDir, 'cli_out');
        execFileSync('node', [
            path.join(__dirname, 'bin', 'fmrpack.js'),
            path.join(testDir, 'L2.dib'),
            '--output', cliOut,
            '--format', 'both',
            '--finger', 'left_index',
        ], { stdio: 'pipe' });
        const cliFir = path.join(cliOut, 'L2.fir');
        const cliFmr = path.join(cliOut, 'L2.fmr');
        assert.ok(fsSync.existsSync(cliFir) && fsSync.existsSync(cliFmr));

        const inspectStdout = execFileSync('node', [
            path.join(__dirname, 'bin', 'fmrpack.js'),
            '--inspect', cliFmr,
        ], { encoding: 'utf-8' });
        assert.ok(inspectStdout.includes('ISO/IEC 19794-2:2005'));
        assert.ok(inspectStdout.includes('Left Index'));
        console.log('Passed');

        console.log('\n--- Test 6: Raw FIR compression & demo file parsing ---');
        const rawFirPath = path.join(outDir, 'raw_test.fir');
        res = await convert(path.join(testDir, 'left_thumb.bmp'), {
            outputDir: rawFirPath,
            format: 'fir',
            compression: 'raw',
        });
        const rawFir = parseFir(await fs.readFile(rawFirPath));
        assert.strictEqual(rawFir.compressionCode, 0);
        assert.strictEqual(rawFir.images[0].payloadLength, 180 * 180);

        const demoFir = path.join(__dirname, 'demo', '21987363547.fir');
        const demoFmr = path.join(__dirname, 'demo', '21987363547.fmr');
        if (fsSync.existsSync(demoFir) && fsSync.existsSync(demoFmr)) {
            const dfir = await inspectFile(demoFir);
            const dfmr = await inspectFile(demoFmr);
            assert.strictEqual(dfir.format, 'FIR');
            assert.strictEqual(dfir.compressionCode, 2);
            assert.strictEqual(dfmr.format, 'FMR');
            assert.strictEqual(dfmr.views[0].numMinutiae, 35);
        }
        console.log('Passed');

        console.log('\nAll Tests Passed Successfully!');
    } catch (err) {
        console.error('\nTest Failed:', err);
        process.exitCode = 1;
    } finally {
        await cleanup();
    }
}

runTests();

