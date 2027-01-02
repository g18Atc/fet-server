const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');

function buildArgs(input, output, seconds, seed) {
  return ['--inputfile=' + input, '--outputdir=' + output, '--timelimitseconds=' + seconds,
    '--verbose=true', ...['10','11','12','20','21','22'].map(k => '--randomseeds' + k + '=' + seed['s' + k])];
}
function findArtifacts(dir) {
  return fs.readdirSync(dir, {withFileTypes:true}).flatMap(entry => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? findArtifacts(file) : [file];
  });
}
if (require.main === module) {
  const [binary, inputArg, outputArg, secondsArg, seedArg] = process.argv.slice(2);
  if (!binary || !inputArg || !outputArg || !secondsArg || !seedArg) {
    console.error('Usage: node scripts/run-benchmark.js fet-cl input.fet new-output-dir seconds seed.json');
    process.exit(2);
  }
  const seconds = Number(secondsArg), seed = JSON.parse(fs.readFileSync(seedArg,'utf8'));
  if (!Number.isInteger(seconds) || seconds < 1 ||
      ['s10','s11','s12','s20','s21','s22'].some(k => !Number.isSafeInteger(seed[k]) || seed[k] < 1)) {
    throw new Error('A positive time limit and six positive integer seed values are required');
  }
  const input = path.resolve(inputArg), output = path.resolve(outputArg);
  fs.mkdirSync(output); // Refuse to overwrite an existing run.
  const artifacts = path.join(output, 'artifacts');
  fs.mkdirSync(artifacts);
  const version = spawnSync(binary, ['--version'], {encoding:'utf8', timeout:10000});
  const run = spawnSync(binary, buildArgs(input, artifacts, seconds, seed), {
    encoding:'utf8', timeout:(seconds+20)*1000, maxBuffer:64*1024*1024,
    env:{...process.env, QT_QPA_PLATFORM:'offscreen'}
  });
  fs.writeFileSync(path.join(output,'stdout.txt'), run.stdout || '');
  fs.writeFileSync(path.join(output,'stderr.txt'), run.stderr || '');
  const metadata = {fetVersion:(version.stdout || version.stderr || 'unknown').trim(), seed,
    timeLimitSeconds:seconds, inputSha256:crypto.createHash('sha256').update(fs.readFileSync(input)).digest('hex'),
    exitCode:run.status, timedOut:run.error?.code === 'ETIMEDOUT',
    artifacts:findArtifacts(artifacts).map(f=>path.relative(output,f))};
  fs.writeFileSync(path.join(output,'run.json'), JSON.stringify(metadata,null,2));
  if (run.error || run.status !== 0) process.exitCode = 1;
}
module.exports = {buildArgs};
