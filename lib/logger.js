/**
 * Production-grade CLI logger with ANSI colors and structured output.
 * Zero dependencies — uses raw escape codes.
 */

const path = require('path');

const C = {
    reset:    '\x1b[0m',
    bold:     '\x1b[1m',
    dim:      '\x1b[2m',
    red:      '\x1b[31m',
    green:    '\x1b[32m',
    yellow:   '\x1b[33m',
    blue:     '\x1b[34m',
    magenta:  '\x1b[35m',
    cyan:     '\x1b[36m',
    white:    '\x1b[37m',
    gray:     '\x1b[90m',
};

function timestamp() {
    return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function pad(str, len) {
    return String(str).padEnd(len);
}

function hrLine(char = '─', len = 60) {
    return C.dim + char.repeat(len) + C.reset;
}

function formatBytes(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function formatMs(ms) {
    if (ms < 1000) return ms + 'ms';
    return (ms / 1000).toFixed(2) + 's';
}

function printBanner(version) {
    const banner = `
${C.cyan}${C.bold}    ╔═════════════════════════════════════════════════════════════════╗
    ║                                                                 ║
    ║   ███████╗███╗   ███╗██████╗ ██████╗  █████╗  ██████╗██╗  ██╗   ║
    ║   ██╔════╝████╗ ████║██╔══██╗██╔══██╗██╔══██╗██╔════╝██║ ██╔╝   ║
    ║   █████╗  ██╔████╔██║██████╔╝██████╔╝███████║██║     █████╔╝    ║
    ║   ██╔══╝  ██║╚██╔╝██║██╔══██╗██╔═══╝ ██╔══██║██║     ██╔═██╗    ║
    ║   ██║     ██║ ╚═╝ ██║██║  ██║██║     ██║  ██║╚██████╗██║  ██╗   ║
    ║   ╚═╝     ╚═╝     ╚═╝╚═╝  ╚═╝╚═╝     ╚═╝  ╚═╝ ╚═════╝╚═╝  ╚═╝   ║
    ║                                                                 ║
    ║${C.reset}${C.cyan}   BMP/DIB -> ISO/IEC 19794-4 (FIR) & ISO/IEC 19794-2 (FMR)      ${C.bold}║
    ╚═════════════════════════════════════════════════════════════════╝${C.reset}
`;
    console.log(banner);
    console.log(`  ${C.gray}Version  : ${C.white}${C.bold}v${version}${C.reset}`);
    console.log(`  ${C.gray}Author   : ${C.white}Naseem Ansari (Gitnaseem745)${C.reset}`);
    console.log(`  ${C.gray}License  : ${C.white}MIT${C.reset}`);
    console.log(`  ${C.gray}Standards: ${C.white}ISO/IEC 19794-4 (FIR) & ISO/IEC 19794-2 (FMR)${C.reset}`);
    console.log(`  ${C.gray}Engine   : ${C.white}Gabor Ridge + Zhang-Suen CN (Python/OpenCV)${C.reset}`);
    console.log(`  ${C.gray}Runtime  : ${C.white}Node ${process.version}${C.reset}`);
    console.log();
}

function info(msg) {
    console.log(`  ${C.blue}[INFO]${C.reset}  ${C.gray}${timestamp()}${C.reset}  ${msg}`);
}

function success(msg) {
    console.log(`  ${C.green}[  OK ]${C.reset}  ${C.gray}${timestamp()}${C.reset}  ${msg}`);
}

function warn(msg) {
    console.log(`  ${C.yellow}[WARN]${C.reset}  ${C.gray}${timestamp()}${C.reset}  ${msg}`);
}

function error(msg) {
    console.log(`  ${C.red}[FAIL]${C.reset}  ${C.gray}${timestamp()}${C.reset}  ${msg}`);
}

function section(title) {
    console.log();
    console.log(`  ${C.cyan}${C.bold}▶ ${title}${C.reset}`);
    console.log(`  ${hrLine('─', 58)}`);
}

function printConfig(config) {
    section('Configuration');
    const rows = [
        ['Input',       config.input],
        ['Output Dir',  config.outputDir || '(auto)'],
        ['Format',      (config.format || 'both').toUpperCase()],
        ['FIR Comp.',   config.compression || 'wsq'],
        ['Finger Pos.', config.finger || 'auto'],
        ['DPI',         config.dpi || 'auto (500 fallback)'],
        ['Recursive',   config.recursive ? 'Yes' : 'No'],
        ['Flip',        config.flip ? 'Yes' : 'No'],
        ['Preview PNG', config.preview ? 'Yes' : 'No'],
        ['Cleanup',     config.cleanup !== false ? 'Yes' : 'No'],
    ];
    for (const [key, val] of rows) {
        console.log(`  ${C.gray}  ${pad(key, 12)}${C.reset} : ${C.white}${val}${C.reset}`);
    }
}

function progress(current, total, fileName) {
    const pct = Math.round((current / total) * 100);
    const barLen = 25;
    const filled = Math.round((current / total) * barLen);
    const bar = '█'.repeat(filled) + '░'.repeat(barLen - filled);
    const counter = `[${current}/${total}]`;
    const short = path.basename(fileName);

    console.log(`  ${C.magenta}[PROC]${C.reset}  ${C.gray}${timestamp()}${C.reset}  ${C.cyan}${bar}${C.reset} ${C.bold}${pct}%${C.reset}  ${counter}  ${C.white}${short}${C.reset}`);
}

function printSummary(results, elapsedMs) {
    const total     = results.length;
    const successes = results.filter(r => r.status === 'success');
    const errors    = results.filter(r => r.status !== 'success');

    section('Summary');

    console.log(`  ${C.gray}  Total      ${C.reset} : ${C.bold}${total}${C.reset} image(s)`);
    console.log(`  ${C.green}  Succeeded  ${C.reset} : ${C.bold}${C.green}${successes.length}${C.reset}`);
    if (errors.length > 0) {
        console.log(`  ${C.red}  Failed     ${C.reset} : ${C.bold}${C.red}${errors.length}${C.reset}`);
    }
    console.log(`  ${C.gray}  Elapsed    ${C.reset} : ${C.bold}${formatMs(elapsedMs)}${C.reset}`);

    if (successes.length > 0) {
        const firCount = successes.filter(r => r.fir).length;
        const fmrCount = successes.filter(r => r.fmr).length;
        const minutiaeTotals = successes.filter(r => typeof r.minutiaeCount === 'number').map(r => r.minutiaeCount);
        if (firCount > 0) {
            console.log(`  ${C.gray}  FIR files  ${C.reset} : ${C.white}${firCount}${C.reset}`);
        }
        if (fmrCount > 0) {
            const avgMin = minutiaeTotals.length
                ? Math.round(minutiaeTotals.reduce((a, b) => a + b, 0) / minutiaeTotals.length)
                : 0;
            console.log(`  ${C.gray}  FMR files  ${C.reset} : ${C.white}${fmrCount}${C.reset} (avg ${avgMin} minutiae/finger)`);
        }

        const firstOut = successes[0].fir || successes[0].fmr || successes[0].output;
        console.log();
        console.log(`  ${C.green}${C.bold}  ✔ Output directory:${C.reset} ${C.white}${path.dirname(firstOut)}${C.reset}`);
    }

    if (errors.length > 0) {
        console.log();
        console.log(`  ${C.red}${C.bold}  ✘ Errors:${C.reset}`);
        for (const e of errors.slice(0, 5)) {
            console.log(`    ${C.red}→${C.reset} ${C.gray}${path.basename(e.input)}${C.reset}: ${e.error}`);
        }
        if (errors.length > 5) {
            console.log(`    ${C.gray}... and ${errors.length - 5} more${C.reset}`);
        }
    }
    console.log();
    console.log(`  ${hrLine('═', 58)}`);
    console.log();
}

function printInspection(parsed) {
    section(`Inspecting ${parsed.format} (${parsed.standard})`);
    console.log(`  ${C.gray}  File       ${C.reset} : ${C.white}${parsed.file}${C.reset}`);
    console.log(`  ${C.gray}  Version    ${C.reset} : ${C.white}${parsed.version}${C.reset}`);
    console.log(`  ${C.gray}  Total Size ${C.reset} : ${C.white}${formatBytes(parsed.totalLength)} (${parsed.totalLength} bytes)${C.reset}`);

    if (parsed.format === 'FIR') {
        console.log(`  ${C.gray}  Scale      ${C.reset} : ${C.white}${parsed.imageResolution.x}x${parsed.imageResolution.y} ${parsed.scaleUnits}${C.reset}`);
        console.log(`  ${C.gray}  Pixel Depth${C.reset} : ${C.white}${parsed.pixelDepth}-bit${C.reset}`);
        console.log(`  ${C.gray}  Compression${C.reset} : ${C.white}${parsed.compression}${C.reset}`);
        for (const [idx, img] of parsed.images.entries()) {
            console.log(`  ${C.cyan}  Image #${idx + 1}   ${C.reset} : ${C.white}${img.width}x${img.height}px | Finger: ${img.fingerName} (${img.fingerPosition}) | Quality: ${img.quality} | Payload: ${formatBytes(img.payloadLength)}${C.reset}`);
        }
    } else if (parsed.format === 'FMR') {
        console.log(`  ${C.gray}  Dimensions ${C.reset} : ${C.white}${parsed.width}x${parsed.height}px${C.reset}`);
        console.log(`  ${C.gray}  Resolution ${C.reset} : ${C.white}${parsed.resolutionPpcm.x}x${parsed.resolutionPpcm.y} ppcm (~${parsed.estimatedDpi.x} DPI)${C.reset}`);
        for (const [idx, view] of parsed.views.entries()) {
            console.log(`  ${C.cyan}  View #${idx + 1}    ${C.reset} : ${C.white}Finger: ${view.fingerName} (${view.fingerPosition}) | Quality: ${view.quality} | Minutiae: ${view.numMinutiae}${C.reset}`);
            for (const m of view.minutiae.slice(0, 8)) {
                console.log(`    ${C.gray}→ (${String(m.x).padStart(3)}, ${String(m.y).padStart(3)})  angle=${String(m.angleDeg).padStart(6)}°  q=${String(m.quality).padStart(3)}  [${m.typeName}]${C.reset}`);
            }
            if (view.minutiae.length > 8) {
                console.log(`    ${C.gray}... and ${view.minutiae.length - 8} more minutiae${C.reset}`);
            }
        }
    }
    console.log();
}

module.exports = {
    C,
    printBanner,
    info,
    success,
    warn,
    error,
    section,
    printConfig,
    progress,
    printSummary,
    printInspection,
    formatBytes,
    formatMs,
    hrLine,
};

