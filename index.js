const { convert } = require('./lib/processor');
const { inspectFile, parseFir, parseFmr } = require('./lib/isoParser');

module.exports = {
    convert,
    inspectFile,
    parseFir,
    parseFmr,
};

