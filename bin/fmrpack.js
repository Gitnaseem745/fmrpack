#!/usr/bin/env node

const path = require('path');
const fs = require('fs');
const { convert, inspectFile } = require('../index');
const log = require('../lib/logger');
const PKG = require('../package.json');

const args = process.argv.slice(2);

function printHelp() {
    log.printBanner(PKG.version);
    console.log(`${log.C.bold}  USAGE${log.C.reset}`);
    console.log(`    npx fmrpack <input_path...> [options]`);
    console.log(`    npx fmrpack --inspect <file.fir|file.fmr>`);
    console.log();
    console.log(`${log.C.bold}  OPTIONS${log.C.reset}`);
    console.log(`    --output, -o         Output directory (or .fir/.fmr path for single file)`);
    console.log(`    --format, -f         Output format: 'fir', 'fmr', 'both', or 'fir/fmr' (default: both)`);
    console.log(`    --compression, -c    FIR image compression: 'wsq', 'raw', 'png', or 'jpeg' (default: wsq)`);
    console.log(`    --finger             Finger position 0..10 or name e.g. 'left_thumb' (default: unknown)`);
    console.log(`    --dpi                Scanner DPI resolution (default: 500)`);
    console.log(`    --impression         ISO impression type code 0..8 (default: 0 = live-scan plain)`);
    console.log(`    --device-id          FIR capture device ID, decimal or hex (default: 0)`);
    console.log(`    --recursive, -r      Recursively scan directories for images`);
    console.log(`    --flip               Flip images horizontally before conversion`);
    console.log(`    --preview            Generate *_minutiae.png overlay for visual inspection`);
    console.log(`    --max-minutiae       Max minutiae per FMR template, 1..255 (default: 255)`);
    console.log(`    --min-distance       Minimum pixel spacing between minutiae (default: 10)`);
    console.log(`    --keep-temp          Keep temporary zip extraction directory`);
    console.log(`    --inspect, -i        Parse & inspect an existing .fir or .fmr binary file`);
    console.log(`    --version, -v        Show version`);
    console.log(`    --help, -h           Show this help message`);
    console.log();
    console.log(`${log.C.bold}  SUPPORTED INPUTS${log.C.reset}`);
    console.log(`    .bmp  .dib  .png  .jpg  .jpeg  .tif  .tiff  .zip`);
    console.log();
    console.log(`${log.C.bold}  EXAMPLES${log.C.reset}`);
    console.log(`    npx fmrpack ./L2.dib`);
    console.log(`    npx fmrpack ./finger.bmp --format fir --output ./out`);
    console.log(`    npx fmrpack ./finger.bmp --format fmr --finger left_thumb --preview`);
    console.log(`    npx fmrpack ./dataset --recursive --compression png`);
    console.log(`    npx fmrpack ./students.zip --output ./iso_records`);
    console.log(`    npx fmrpack --inspect ./iso_records/L2.fmr`);
    console.log();
}

if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printHelp();
    process.exit(0);
}

if (args.includes('--version') || args.includes('-v')) {
    console.log(`v${PKG.version}`);
    process.exit(0);
}

// Inspect mode
const inspectFlagIdx = args.findIndex(a => a === '--inspect' || a === '-i');
if (inspectFlagIdx !== -1) {
    const target = args[inspectFlagIdx + 1];
    if (!target) {
        log.error('Please provide a .fir or .fmr file path after --inspect.');
        process.exit(1);
    }
    const resolved = path.resolve(target);
    if (!fs.existsSync(resolved)) {
        log.error(`File not found: ${resolved}`);
        process.exit(1);
    }
    log.printBanner(PKG.version);
    inspectFile(resolved)
        .then((parsed) => {
            log.printInspection(parsed);
        })
        .catch((err) => {
            log.error(`Inspection failed: ${err.message}`);
            process.exit(1);
        });
} else {
    if (args[0].startsWith('-')) {
        log.error('Please provide a valid input path as the first argument.');
        printHelp();
        process.exit(1);
    }

    const inputPaths = [args[0]];
    const options = {
        format: 'both',
        compression: 'wsq',
        finger: 'auto',
        dpi: 500,
        recursive: false,
        cleanup: true,
        flip: false,
        preview: false,
    };

    for (let i = 1; i < args.length; i++) {
        switch (args[i]) {
            case '--output': case '-o':
                options.outputDir = args[++i];
                break;
            case '--format': case '-f':
                options.format = args[++i];
                break;
            case '--compression': case '-c':
                options.compression = args[++i];
                break;
            case '--finger':
                options.finger = args[++i];
                break;
            case '--dpi':
                options.dpi = Number(args[++i]);
                break;
            case '--impression':
                options.impressionType = Number(args[++i]);
                break;
            case '--device-id':
                options.deviceId = Number(args[++i]);
                break;
            case '--recursive': case '-r':
                options.recursive = true;
                break;
            case '--flip':
                options.flip = true;
                break;
            case '--preview':
                options.preview = true;
                break;
            case '--max-minutiae':
                options.maxMinutiae = Number(args[++i]);
                break;
            case '--min-distance':
                options.minDistance = Number(args[++i]);
                break;
            case '--keep-temp':
                options.cleanup = false;
                break;
            default:
                if (!args[i].startsWith('-')) {
                    inputPaths.push(args[i]);
                } else {
                    log.warn(`Unknown option ignored: ${args[i]}`);
                }
        }
    }

    const fmt = String(options.format).toLowerCase().trim();
    if (!['fir', 'fmr', 'both', 'all', 'fir/fmr', 'fmr/fir', 'fir,fmr', 'fmr,fir'].includes(fmt)) {
        log.error(`Unsupported format "${options.format}". Use 'fir', 'fmr', 'both', or 'fir/fmr'.`);
        process.exit(1);
    }

    const comp = String(options.compression).toLowerCase();
    if (!['wsq', 'raw', 'uncompressed', 'png', 'jpeg', 'jpg'].includes(comp)) {
        log.error(`Unsupported compression "${options.compression}". Use 'wsq', 'raw', 'png', or 'jpeg'.`);
        process.exit(1);
    }

    async function run() {
        const startTime = Date.now();
        log.printBanner(PKG.version);

        const resolvedInputs = inputPaths.map(p => path.resolve(p));
        log.section('Input Validation');

        for (const resolved of resolvedInputs) {
            if (!fs.existsSync(resolved)) {
                log.error(`Input path not found: ${resolved}`);
                process.exit(1);
            }
            const stat = fs.statSync(resolved);
            const ext = path.extname(resolved).toLowerCase();
            if (stat.isFile()) {
                log.info(`Input type   : ${log.C.white}Single file${log.C.reset}`);
                log.info(`File         : ${log.C.white}${path.basename(resolved)}${log.C.reset}`);
                log.info(`Size         : ${log.C.white}${log.formatBytes(stat.size)}${log.C.reset}`);
                log.info(`Extension    : ${log.C.white}${ext || '(none)'}${log.C.reset}`);
                if (ext === '.zip') {
                    log.info(`Archive mode : ${log.C.yellow}ZIP extraction enabled${log.C.reset}`);
                }
            } else if (stat.isDirectory()) {
                log.info(`Input type   : ${log.C.white}Directory${log.C.reset}`);
                log.info(`Path         : ${log.C.white}${resolved}${log.C.reset}`);
                log.info(`Recursive    : ${log.C.white}${options.recursive ? 'Yes' : 'No'}${log.C.reset}`);
            }
        }

        log.success('Input validated');

        log.printConfig({
            input:       resolvedInputs.length === 1 ? resolvedInputs[0] : `${resolvedInputs.length} inputs (${resolvedInputs.map(p => path.basename(p)).join(', ')})`,
            outputDir:   options.outputDir,
            format:      options.format,
            compression: options.compression,
            finger:      options.finger,
            dpi:         options.dpi,
            recursive:   options.recursive,
            flip:        options.flip,
            preview:     options.preview,
            cleanup:     options.cleanup,
        });

        log.section('Processing');
        log.info('Initializing ISO/IEC 19794 FIR/FMR engine...');

        options.onProgress = (prog) => {
            log.progress(prog.current, prog.total, prog.file);
        };

        const results = await convert(inputPaths.length === 1 ? inputPaths[0] : inputPaths, options);
        const elapsed = Date.now() - startTime;
        log.printSummary(results, elapsed);
    }

    run().catch((err) => {
        log.error(`Fatal: ${err.message}`);
        process.exit(1);
    });
}

