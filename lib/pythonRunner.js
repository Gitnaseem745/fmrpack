const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const readline = require('readline');

function spawnPython(cmd, args) {
    return spawn(cmd, args, {
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
}

/**
 * Execute conversion jobs via the Python runner.
 * @param {Array} jobs
 * @param {Function} [onProgress]
 */
async function executePythonRunner(jobs, onProgress) {
    if (jobs.length === 0) return [];

    const payloadFileName = `fmrpack_payload_${Date.now()}_${Math.floor(Math.random() * 10000)}.json`;
    const payloadPath = path.join(os.tmpdir(), payloadFileName);
    await fs.writeFile(payloadPath, JSON.stringify(jobs), 'utf-8');

    const runnerScript = path.join(__dirname, '..', 'python', 'runner.py');

    const runWithCommand = (pythonCmd) => new Promise((resolve, reject) => {
        const pyProcess = spawnPython(pythonCmd, [runnerScript, payloadPath]);

        let stdoutData = '';
        let stderrData = '';

        const rl = readline.createInterface({
            input: pyProcess.stdout,
            terminal: false,
        });

        rl.on('line', (line) => {
            if (line.startsWith('___FMRPACK_PROGRESS___=')) {
                if (onProgress) {
                    try {
                        const progStr = line.substring('___FMRPACK_PROGRESS___='.length).trim();
                        onProgress(JSON.parse(progStr));
                    } catch (_) {}
                }
            } else {
                stdoutData += line + '\n';
            }
        });

        pyProcess.stderr.on('data', (data) => {
            stderrData += data.toString();
        });

        pyProcess.on('close', (code) => {
            if (code !== 0) {
                return reject(new Error(`Python runner exited with code ${code}\nStderr: ${stderrData}\nStdout: ${stdoutData}`));
            }
            try {
                const marker = '___FMRPACK_OUTPUT___=';
                const markerIndex = stdoutData.lastIndexOf(marker);
                if (markerIndex === -1) {
                    throw new Error('Could not find result JSON marker in Python output.');
                }
                const jsonStr = stdoutData.substring(markerIndex + marker.length).trim();
                const result = JSON.parse(jsonStr);
                if (result.error) {
                    return reject(new Error(result.error));
                }
                resolve(result.results || []);
            } catch (err) {
                reject(new Error(`Failed to parse python runner output: ${err.message}\nStdout: ${stdoutData}`));
            }
        });

        pyProcess.on('error', (err) => {
            reject(err);
        });
    });

    try {
        try {
            return await runWithCommand('python');
        } catch (err) {
            if (err && err.code === 'ENOENT') {
                return await runWithCommand('python3');
            }
            throw err;
        }
    } catch (err) {
        if (err && err.code === 'ENOENT') {
            throw new Error('Failed to start python process. Make sure Python is installed and accessible on PATH.');
        }
        throw err;
    } finally {
        await fs.unlink(payloadPath).catch(() => {});
    }
}

module.exports = {
    executePythonRunner,
};

